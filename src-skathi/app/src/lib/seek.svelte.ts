/**
 * Everything that moves the playhead (docs/rules/mpv-playback.md, "Seek flags are a performance contract"):
 *
 *   - **One seek in flight**, never a timer: a queue of seeks plays on after the gesture stops.
 *   - **The mode belongs to the file**, measured to the frame's arrival (`SeekCost`, `DragPace`).
 *   - **While a gesture owns the position, `time-pos` must not write `value`**, until its last seek lands
 *     (`settling`).
 *   - **A shared room hears of a gesture when it ends** (`onSeekUp`, `endScrub`): each position of a drag would be
 *     a seek on somebody else's machine.
 */

import { tick } from 'svelte';
import { command, getProperty, setProperty } from '$host/mpv';

import { barMoving } from './bar-motion';
import { cast, castSeek } from './cast.svelte';
import { previewWidth } from './floating';
import { formatTime } from './format';
import { frameStepBeforeSeek } from './frame-step.svelte';
import { forgetPendingChapter, gateChapterSeeks } from './player/chapters';
import { t } from './i18n.svelte';
import { osdSeq, showOsd } from './osd.svelte';
import { isNetworkSource, player, soundOnly, waitPlaybackSettled } from './player.svelte';
import { ScrubEngine } from './scrub-engine';
import { DragPace, PROBE_LIMIT_MS, SeekCost } from './seek-cost';
import { publishState, wire } from './sync/wire.svelte';
import { requestThumb, thumbs } from './thumbs.svelte';
import { began, noteSeek, whereNow } from './undo-log';
import { PRECISE_FULL_PX, PreciseDrag, pastThreshold, preciseFactor, type PrecisePlace } from './precise-seek';
import { precisePrefs } from './precise-prefs.svelte';

/**
 * What the seek code needs from the sidecar stepper (`step-engine.svelte.ts`, off by default): a seek has to
 * cancel a step in progress.
 */
export interface SeekHooks {
  stepMode: () => boolean;
  cancelStep: () => void;
  flushStepThenCancel: () => void;
  schedulePrewarm: () => void;
  useStepEngine: boolean;
}

let hooks: SeekHooks = {
  stepMode: () => false,
  cancelStep: () => {},
  flushStepThenCancel: () => {},
  schedulePrewarm: () => {},
  useStepEngine: false,
};

export function initSeek(config: SeekHooks) {
  // A service's chapter is sought to by time, past the same gate.
  // Any chapter is the newer word on where the knob belongs.
  gateChapterSeeks(frameStepBeforeSeek, () => (seek.landing = null));
  hooks = config;
}

/// The hover preview at full size, outline included.
const PREVIEW_MAX_W = 184;
/// How far above the seekbar's bottom edge the popup ends (`.hovertip`'s `bottom` in SeekBar.svelte).
const PREVIEW_LIFT = 18;
/// What the popup stacks under the frame: a 6px gap and the timestamp line on its plate (5px of padding),
/// and, when the file has chapters, a 2px gap and the chapter line.
const PREVIEW_TEXT = 27;
const PREVIEW_CHAPTER = 17;
/// Below this the popup is the time alone: a picture a few dozen pixels wide reads as broken.
const PREVIEW_MIN_W = 48;

/// The knob's place `to`, sent to at `at` (ms) from `was`.
interface Landing {
  to: number;
  was: number;
  at: number;
}

class Seek {
  /// Where the knob sits: a gesture's while one runs (`dragging`, `scrubbing`, `settling`), else `time-pos`'s.
  value = $state(0);
  dragging = $state(false);
  /// Precise seeking is switched on where the bar is held (`precise-prefs.svelte.ts`): the drag is relative
  /// from the press. Off, it is absolute.
  preciseOn = $state(false);
  /// The pointer is past the threshold above the held bar: the drag is the precise one (`precise-seek.ts`).
  precise = $state(false);
  /// The share of the pointer's movement the playhead takes while `precise` is set, for the hint.
  preciseScale = $state(1);
  hoverTime = $state<number | null>(null);
  hoverX = $state(0);
  /// A press has held the bar and the pointer has not moved over it since. With the preview switched off for
  /// a drag (`seekbarLook.dragPreview`), a release must not bring it back under a still pointer.
  held = $state(false);
  /// The hover has rested on the bar long enough for its preview: written by the gate in `seekbar.svelte.ts`
  /// (`hoverRest`). A press opens it at once.
  rested = $state(false);
  /// The hover preview's width, outline included; 0 when there is no room for a frame. See `onSeekHover`.
  thumbW = $state(PREVIEW_MAX_W);
  /// The width the frame has, or would have if it were shown. The popup's text is capped by it, so the time
  /// and the chapter keep one width through a drag, which takes the frame away.
  frameW = $state(PREVIEW_MAX_W);
  wrapEl = $state<HTMLElement | null>(null);

  /// A resume holds the knob while its film opens (`resume.svelte.ts`).
  private opening = $state(false);
  /// A gesture's last seek is on its way (`holdKnob`).
  landing = $state.raw<Landing | null>(null);
  /// Holds the knob where it was put until playback is there.
  get settling(): boolean {
    return this.opening || this.landing !== null;
  }
  set settling(on: boolean) {
    this.opening = on;
    this.landing = null;
  }
  /// A wheel scrub is running.
  scrubbing = $state(false);
  /// The scrub muted mpv for itself, which the volume bar must not show: it reads `playback.muted`.
  gestureMuted = $state(false);
  /// Fingers on the trackpad (NSEvent.phase, from the host). While true the gesture cannot end by timeout:
  /// fingers stopped mid-seek must not resume playback.
  fingersDown = false;
}

export const seek = new Seek();

/// Set once the drag paused playback, so releasing knows to resume.
let dragResume = false;
/// The drag has moved at all — a plain click must not touch playback.
let seekMoved = false;
/// Where the bar was pressed, and how far (px) a pointer strays from there in a click: a hand moves it a little.
let pressX = 0;
const CLICK_SLOP_PX = 3;

function seekFrac(e: PointerEvent): number {
  const el = seek.wrapEl ?? (e.currentTarget as HTMLElement);
  const rect = el.getBoundingClientRect();
  return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
}

// ---- Seek mode selection (shared by the seekbar and the wheel scrub) -----
// Whether an exact seek is expensive is a property of the FILE, not of the jump. mpv 0.42, hardware
// decoding, from the command to the frame:
//
//   h264 1080p, GOP 3 s     exact 145 ms    keyframe  37 ms
//   HEVC 2160p, GOP 3 s     exact 103 ms    keyframe  34 ms
//   HEVC 2160p, GOP 12 s    exact 1.4 s     keyframe  60 ms  (up to 2.7 s)
const cost = new SeekCost();
const pace = new DragPace();

export function resetSeekProbe() {
  cost.reset();
}

/// Watch an exact seek mpv has just taken, to `target`. Local files only: over a network the wait is the
/// network's. Nor at the very end, where mpv may have no frame to land on.
function watchSeekCost(id: number, startedAt: number, target: number) {
  if (cost.slow || soundOnly(player) || isNetworkSource(player.filePath)) return;
  if (target > player.duration - 1) return;
  void waitPlaybackSettled(PROBE_LIMIT_MS).then(() => cost.landed(id, performance.now() - startedAt));
}

/// How long the knob waits for playback to come to it, and for the position after mpv's word that it has.
const HOLD_MS = 4000;
const REPORT_MS = 300;

/// The gesture's last seek, `sent`, goes to `to`: the knob stays there until mpv reports the place. The command
/// is answered while mpv is still where it was, and the knob would go back there for a moment.
function holdKnob(to: number, sent: Promise<unknown>) {
  const mine: Landing = { to, was: player.timePos, at: performance.now() };
  if (arrived(mine)) return;
  seek.landing = mine;
  void sent
    .then(() => waitPlaybackSettled(HOLD_MS))
    .then(() => new Promise((done) => setTimeout(done, REPORT_MS)))
    .then(() => {
      // mpv landed somewhere else: a film with a picture every few seconds, the end of an A–B loop.
      if (seek.landing !== mine) return;
      seek.landing = null;
      if (!seek.settling && !seek.dragging && !seek.scrubbing) seek.value = player.timePos;
    });
}

function arrived({ to, was, at }: Landing): boolean {
  const pos = player.timePos;
  const played = ((performance.now() - at) / 1000) * Math.max(1, player.speed);
  // A short jump begins within these bounds: then it is there once nearer to the place than to the start. Not from a
  // start that is the place itself, a frame off.
  const near = pos > to - 0.3 && pos < to + played + 0.5;
  return near && (Math.abs(was - to) < 0.1 || Math.abs(pos - to) <= Math.abs(pos - was));
}

/// mpv has reported a position. Called before the knob is given it.
export function noteSeekReport() {
  if (seek.landing && arrived(seek.landing)) seek.landing = null;
}

export function issueSeek(pos: number, exact: boolean): Promise<unknown> {
  // The newer word on where the knob belongs.
  seek.landing = null;
  forgetPendingChapter();
  // A frame-stepping session hands mpv back first, or the seek is lost to the one the turn queues. Null
  // outside a session, which keeps this synchronous. A turn mpv refused drops this seek, which would run
  // backward.
  const settle = frameStepBeforeSeek();
  if (settle) return settle.then(() => sendSeek(pos, exact), () => {});
  return sendSeek(pos, exact);
}

function sendSeek(pos: number, exact: boolean): Promise<unknown> {
  seekRun++;
  const startedAt = performance.now();
  const id = cost.sent();
  return command('seek', [pos, exact ? 'absolute+exact' : 'absolute+keyframes']).then(
    () => {
      if (exact) watchSeekCost(id, startedAt, pos);
    },
    () => {},
  );
}

/// On a slow file only for "show me this frame", never for a preview mid-gesture.
export function wantExact(isPreview: boolean): boolean {
  return !cost.slow || !isPreview;
}

/// A preview of the seekbar's drag: as above, and a keyframe while the drag runs through the film.
function wantExactDrag(): boolean {
  return wantExact(true) && !pace.fast;
}

/// The pictures of a gesture where the scrub engine takes the film (macOS): mpv is sent one seek, at its end.
const engine = new ScrubEngine();

/// The film, where the engine may be asked for it at all.
function engineFilm(): string {
  const local = !cast.remote && !soundOnly(player) && !isNetworkSource(player.filePath);
  return local ? (player.filePath ?? '') : '';
}

function armEngine(from: number | null = null): Promise<boolean> {
  return engine.arm(engineFilm(), from);
}

/// Counts the seeks sent: a picture waited for is not of a later one's place.
let seekRun = 0;

/// A key's jump to `target` with the engine's picture of it, until mpv has landed there. False where the
/// engine is not at hand. `step`: a short one, whose way there is not shown.
function engineJump(target: number, step: boolean): boolean {
  // At the very end mpv may have no frame to land on, and the picture would wait for one.
  if (seek.dragging || seek.scrubbing || target > player.duration - 1) return false;
  const film = engineFilm();
  if (!engine.ready(film)) return false;
  // Asked for all the same: a color or a crop may have changed since.
  void armEngine();
  if (!engine.go(film, target, step)) return false;
  engine.end(true);
  return true;
}

/// The first jump over a film has gone to mpv, and the engine is opened for the next one. Its picture of this
/// one is shown if it is there first and mpv is on its way to the same frame (`exact`).
function engineCatchUp(target: number, step: boolean, exact: boolean) {
  const film = engineFilm();
  if (!film || engine.unanswered(film) || seek.dragging || seek.scrubbing || target > player.duration - 1) return;
  const run = seekRun;
  void armEngine().then((ok) => {
    if (!ok || !exact || run !== seekRun || seek.dragging || seek.scrubbing || engine.shows) return;
    if (engine.go(film, target, step)) engine.end(false);
  });
}

/// Only the room's host may seek. Refused at the *start* of the gesture, or this player would be left somewhere
/// else in the film with nothing to say why. `playback`'s `refusedByRoom` cannot be used: it imports this module.
function roomRefuses(): boolean {
  // A guest's own film is theirs: see `refusedByRoom`.
  if (!wire.shared || wire.mayDrive) return false;
  showOsd(t('sync.host_only'));
  return true;
}

function shareSeek(position: number) {
  if (!wire.shared) return;
  // The room's speed: mpv's may be bent by drift correction. And a pause the gesture made for itself is not
  // the viewer's.
  publishState(player.paused && !dragResume && !scrubResume, Math.max(0, position), wire.timeline.speed || 1);
}

export function onSeekDown(e: PointerEvent, place: PrecisePlace = 'window') {
  if (!player.hasFile || player.duration <= 0) return;
  // Not while the bar travels to another layout: the track goes on moving under a still pointer.
  if (barMoving()) return;
  if (roomRefuses()) return;
  if (hooks.stepMode()) hooks.cancelStep();
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  // Before the origin is read: undo goes back to where the held key had brought the film.
  endKeyScrub();
  began.drag = whereNow();
  seek.landing = null;
  seek.dragging = true;
  seek.held = true;
  pressX = e.clientX;
  seek.precise = false;
  seekMoved = false;
  dragShownAt = null;
  dragShownExact = false;
  pace.reset();
  dragResting = false;
  // From where the film is: a keyframe farther off than that would flash up before the first picture.
  void armEngine(began.drag?.pos ?? null);
  const frac = seekFrac(e);
  const prefs = precisePrefs[place];
  seek.preciseOn = prefs.on;
  precise = prefs.on ? new PreciseDrag(frac, e.clientX, prefs.start, PRECISE_FULL_PX[place]) : null;
  seek.value = frac * player.duration;
}

/// The drag in progress where precise seeking is on: relative from the press, finer past the threshold.
let precise: PreciseDrag | null = null;

/// Where a held pointer puts the playhead: under it, or with precise seeking on, the press's place moved by
/// the pointer's movement, scaled by how far above the bar it is (`preciseFactor`).
function dragFrac(e: PointerEvent): number {
  if (!seek.preciseOn) return seekFrac(e);
  const el = seek.wrapEl ?? (e.currentTarget as HTMLElement);
  const rect = el.getBoundingClientRect();
  const lift = Math.max(0, rect.top - e.clientY);
  if (!precise) return seekFrac(e);
  seek.precise = pastThreshold(lift, precise.start);
  seek.preciseScale = preciseFactor(lift, precise.start, precise.full);
  return precise.move(e.clientX, lift, rect.width);
}

/// Pause for the duration of the drag: playing video drifts forward between preview seeks and the next one
/// yanks it back. Armed on the first move, so a plain click does not touch playback. The scrub does not
/// pause: it ends by itself, and playing on is what adds motion between its landings.
function beginDragPause() {
  if (cast.remote) return;
  // Asked of mpv: the mirror goes stale after an event queue overflow.
  void getProperty('pause', 'flag')
    .then((p) => {
      if (!p && seek.dragging) {
        dragResume = true;
        void setProperty('pause', true);
      }
    })
    .catch(() => {});
}

// ---- Drag previews ------------------------------------------------------
// One seek in flight, not "once every 80 ms": a throttle leaves the shown frame behind the cursor, which on a
// 57-minute video is 3.8 s per pixel.
//
// In flight until the frame is there (`playback-restart`), not until mpv took the command: the host runs a
// command on the page's thread, and mpv answers it only between two steps of its work, so a seek sent while
// the last one decodes holds the page (KNOWN-ISSUES 66). One that never lands frees the pump after
// `DRAG_LAND_MS`; an exact one is given as long as it is watched for, or the next would hide its answer.
const DRAG_LAND_MS = 250;
const landWithin = (exact: boolean) => (exact ? PROBE_LIMIT_MS : DRAG_LAND_MS);
let dragInFlight = false;
let dragPending = false;
/// The cursor rests: what is asked for next is the exact frame, a preview still in flight or not.
let dragResting = false;
/// Where the preview in flight goes.
let dragSentTo: number | null = null;
/// Where the displayed frame sits, and whether it is exact.
let dragShownAt: number | null = null;
let dragShownExact = false;
let dragSettleTimer: ReturnType<typeof setTimeout> | undefined;
/// Positions equal to within float jitter.
const SAME_POS = 1e-6;

function pumpDragSeek(exact: boolean) {
  // A preview would be a seek on the TV, seconds of buffering each: the remote gesture is release-only.
  if (cast.remote) return;
  if (dragInFlight) {
    dragPending = true;
    return;
  }
  const target = seek.value;
  // A repeat seek would only blink.
  if (dragShownAt !== null && Math.abs(dragShownAt - target) < SAME_POS && (dragShownExact || !exact)) {
    return;
  }
  dragInFlight = true;
  dragSentTo = target;
  void issueSeek(target, exact).then(() => waitPlaybackSettled(landWithin(exact))).finally(() => {
    dragShownAt = target;
    dragShownExact = exact;
    dragInFlight = false;
    const again = dragPending;
    dragPending = false;
    // Under the engine's pictures mpv is sent only where the cursor rests.
    if (again && seek.dragging) pumpDragSeek(engine.shows || dragResting || wantExactDrag());
  });
}

/// The cursor stopped: show the EXACT frame it rests on, which a moving one cannot afford. It also leaves
/// nothing to settle on release.
function scheduleDragSettle() {
  clearTimeout(dragSettleTimer);
  dragResting = false;
  dragSettleTimer = setTimeout(() => {
    dragResting = true;
    if (seek.dragging) pumpDragSeek(true);
  }, 120);
}

export function onSeekMove(e: PointerEvent) {
  if (!seek.dragging) {
    onSeekHover(e);
    return;
  }
  if (!seekMoved) {
    if (Math.abs(e.clientX - pressX) < CLICK_SLOP_PX) return;
    beginDragPause();
  }
  seekMoved = true;
  seek.value = dragFrac(e) * player.duration;
  pace.move(seek.value, performance.now());
  // The popup follows the playhead, not the pointer.
  onSeekHover(e, seek.value);
  if (cast.remote || !engine.go(player.filePath ?? '', seek.value)) pumpDragSeek(wantExactDrag());
  // With the engine too: a rest takes mpv there under its picture, and the release then waits for nothing.
  scheduleDragSettle();
}

export function onSeekUp(e: PointerEvent) {
  if (!seek.dragging) return;
  (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
  // A plain click lands under the pointer; a drag where its movement took the playhead.
  seek.value = (seekMoved ? dragFrac(e) : seekFrac(e)) * player.duration;
  precise = null;
  seek.precise = false;
  seek.preciseOn = false;
  // One SEEK to the TV. cast.time is set optimistically on send, so the knob holds without `settling`.
  if (cast.remote) {
    seek.dragging = false;
    clearTimeout(dragSettleTimer);
    castSeek(seek.value);
    noteSeek(began.drag, seek.value);
    shareSeek(seek.value);
    if (seek.wrapEl && !seek.wrapEl.matches(':hover')) seek.hoverTime = null;
    return;
  }
  // Releasing means "I want this timestamp", so the final seek is exact. An exact seek after keyframe
  // previews can blink a frame: on a slow file that one transition is the price, on a fast one the previews
  // were exact already.
  seek.dragging = false;
  clearTimeout(dragSettleTimer);
  // The exact frame is already shown (the cursor rested before release): a superfluous seek looks like a
  // jump to another frame.
  const alreadyThere =
    dragShownExact && dragShownAt !== null && Math.abs(dragShownAt - seek.value) < SAME_POS;
  // Now rather than in the `finally` below, where `settling` still holds the reconciler back from acting on
  // the answer.
  shareSeek(seek.value);
  noteSeek(began.drag, seek.value);
  // The engine's picture of the place until mpv's seek has landed. A click has no way there to show: a keyframe
  // on it would be a flash of another picture.
  if (!alreadyThere) engine.go(player.filePath ?? '', seek.value, !seekMoved);
  engine.end(!alreadyThere);
  const sent = alreadyThere ? Promise.resolve() : issueSeek(seek.value, true);
  // Or `time-pos` writes the old (preview) position into the knob.
  if (!alreadyThere) holdKnob(seek.value, sent);
  void sent.finally(() => {
    if (dragResume) {
      dragResume = false;
      void setProperty('pause', false);
    }
  });
  if (player.paused && hooks.useStepEngine) hooks.schedulePrewarm();
  if (seek.wrapEl && !seek.wrapEl.matches(':hover')) seek.hoverTime = null;
}

/**
 * The drag ended without a release (`pointercancel`). The gesture holds the player
 * paused and the chrome on screen, so both are let go here, or nothing ever would.
 * No seek: a canceled gesture never said where it wanted to land.
 */
export function onSeekCancel() {
  if (!seek.dragging) return;
  seek.dragging = false;
  // The previews have moved playback all the same, one still on its way included.
  const went = dragInFlight ? dragSentTo : dragShownAt;
  if (went !== null) noteSeek(began.drag, went);
  // Under the engine's pictures mpv has not moved, and no `time-pos` comes to put the knob back.
  else if (engine.shows) seek.value = player.timePos;
  engine.end(false);
  precise = null;
  seek.precise = false;
  seek.preciseOn = false;
  clearTimeout(dragSettleTimer);
  if (dragResume) {
    dragResume = false;
    void setProperty('pause', false);
  }
  if (seek.wrapEl && !seek.wrapEl.matches(':hover')) seek.hoverTime = null;
}

/// The last real aspect of the video: `dwidth`/`dheight` go unavailable whenever the VO reconfigures.
let previewAspect = 16 / 9;

/// Where the last hover without a press was, to fit the popup again under a still pointer.
let lastHoverX: number | null = null;

/// The rest gate has just opened (`hoverRest` in `seekbar.svelte.ts`): fit the popup, now in the document,
/// and make the storyboard request the hover held back.
export function refitHover() {
  void tick().then(rehover);
}

/// The popup placed again for the hover it has: the rest gate opening, and the bar laid out anew under a still
/// pointer (bar-motion.ts).
export function rehover() {
  const wrap = seek.wrapEl;
  if (!wrap || lastHoverX === null || seek.hoverTime === null || seek.dragging) return;
  // A refit is not a new hover: the onboarding demo's press, held without a drag, stays held.
  const held = seek.held;
  onSeekHover({ currentTarget: wrap, clientX: lastHoverX } as unknown as MouseEvent);
  seek.held = held;
}

export function onSeekHover(e: MouseEvent, at?: number) {
  if (player.duration <= 0) return;
  if (at === undefined) lastHoverX = e.clientX;
  const wrap = seek.wrapEl ?? (e.currentTarget as HTMLElement);
  const rect = wrap.getBoundingClientRect();
  const frac = at !== undefined ? at / player.duration : Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  const x = rect.left + frac * rect.width;
  seek.hoverTime = frac * player.duration;
  if (!seek.dragging) seek.held = false;
  // The frame shrinks when the window cannot hold it: a mini player dragged small.
  if (player.videoW > 0 && player.videoH > 0) previewAspect = player.videoW / player.videoH;
  // The popup's bottom edge is its own once it is on the page: a stylesheet may hang it higher than
  // SeekBar.svelte's default. The first hover has no popup to ask, and is sized again before the paint.
  const fit = (tip: Element | null) => {
    const width = previewWidth({
      max: PREVIEW_MAX_W,
      across: rect.width,
      above: tip ? tip.getBoundingClientRect().bottom : rect.bottom - PREVIEW_LIFT,
      below: PREVIEW_TEXT + (player.chapters.length > 0 ? PREVIEW_CHAPTER : 0),
      aspect: previewAspect,
    });
    seek.frameW = width;
    seek.thumbW = width >= PREVIEW_MIN_W && !seek.dragging ? width : 0;
    // Clamped by half the popup's width: with a frame, the frame's; without one, its text's as last laid out,
    // or a bare timestamp would stop following the cursor well before the bar's ends.
    const text = tip?.querySelector('.tiptext')?.getBoundingClientRect().width ?? 0;
    const half = thumbs.available && seek.thumbW > 0 ? Math.max(seek.thumbW / 2, 30) : Math.max(30, text / 2 + 6);
    seek.hoverX = Math.min(rect.width - half, Math.max(half, x - rect.left));
  };
  // A closed popup is in the document and has no box.
  const tip = wrap.querySelector('.hovertip:not(.closed)');
  fit(tip);
  // Again once laid out: the first hover had no popup to ask, and a held bar's text may have changed its width.
  if (!tip || seek.thumbW === 0) {
    void tick().then(() => {
      const now = wrap.querySelector('.hovertip:not(.closed)');
      if (now) fit(now);
    });
  }
  // A pointer passing over the bar decodes nothing: the gate makes the first request when it opens.
  if (thumbs.available && !seek.dragging && seek.rested) requestThumb(seek.hoverTime, () => seek.hoverTime);
}

export function showSeekOsd(target: number) {
  if (player.duration <= 0) return;
  const pos = Math.min(player.duration, Math.max(0, target));
  showOsd(`${formatTime(pos)} / ${formatTime(player.duration)}`, { progress: pos / player.duration });
}

/**
 * Bounds for the wheel scrub: the file, or the A–B segment while one is set. A
 * continuous gesture is CLAMPED where a key press wraps: fingers traveling right
 * mean "later", and a clamped key would go dead at the edge under repeats.
 *
 * The upper bound stops short of B: landing on it disarms the loop (mpv arms on
 * `position < B` at seek time).
 */
function scrubRange(): { min: number; max: number } {
  if (player.loopA !== null && player.loopB !== null && player.loopB > player.loopA) {
    return { min: player.loopA, max: Math.max(player.loopA, player.loopB - 0.05) };
  }
  return { min: 0, max: player.duration };
}

/// Where `seekRelative(delta)` sent now goes, from `from` (`whereNow`): mpv adds it to the seek still on its way.
export function relativeLanding(from: number, delta: number): number {
  return wrapInAbLoop(from + delta) ?? from + delta;
}

/// Where a relative seek past an A–B loop's end lands: mpv disarms the loop there, which is right for a
/// destination and wrong for a nudge. Modulo rather than a clamp: five seconds forward are still five.
function wrapInAbLoop(target: number): number | null {
  if (player.loopA === null || player.loopB === null) return null;
  const span = player.loopB - player.loopA;
  if (span <= 0) return null;
  if (target >= player.loopA && target < player.loopB) return null;
  return player.loopA + (((target - player.loopA) % span) + span) % span;
}

/// Relative seek with a popup, for the arrows and the trackpad. True when mpv lands on the very place, and not
/// on a keyframe near it.
export function seekRelative(delta: number, exact = false): boolean {
  if (!player.hasFile) return false;
  // A finished scrub's seek still waiting is of the past. `from` is read before the gate below: by the time it
  // opens undo has written this very step down.
  if (!seek.scrubbing) scrubTarget = null;
  const from = whereNow()?.pos ?? player.timePos;
  seek.landing = null;
  if (hooks.stepMode()) hooks.flushStepThenCancel();
  // A relative seek after the turn is still right: mpv adds it to the absolute one the turn queued.
  const settle = frameStepBeforeSeek();
  if (settle) {
    void settle.then(() => seekRelativeNow(delta, exact, from, false), () => {});
    return false;
  }
  return seekRelativeNow(delta, exact, from, true);
}

/// `from`: where the last step is taking the film. `gated`: no frame-stepping session was in the way; the seek
/// that ends one lands before ours, and the engine would take it for ours.
function seekRelativeNow(delta: number, exact: boolean, from: number, gated: boolean): boolean {
  if (!player.hasFile) return false;
  const target = from + delta;
  const wrapped = wrapInAbLoop(target);
  const next = wrapped ?? Math.max(0, target);
  // Under the engine's picture an exact landing costs the viewer nothing.
  if (gated && engineJump(next, true)) {
    void issueSeek(next, true);
    showSeekOsd(next);
    return true;
  }
  if (wrapped !== null) {
    // Absolute: it is no longer `delta` away from here.
    void issueSeek(wrapped, true);
    showSeekOsd(wrapped);
    return true;
  }
  // Exact where that is free: a keyframe landing is up to a GOP away, 6 s for a 5 s arrow on an ordinary file
  // and 10 on a network stream with long fragments. A bare `relative` would obey `hr-seek=yes`.
  const wantsExact = exact || !cost.slow;
  const startedAt = performance.now();
  const id = cost.sent();
  forgetPendingChapter();
  seekRun++;
  const sent = command('seek', [delta, wantsExact ? 'relative+exact' : 'relative+keyframes'])
    // Arrows are often the first seek on a file, so they are watched too.
    .then(() => {
      if (wantsExact) watchSeekCost(id, startedAt, target);
    })
    .catch(() => {});
  if (gated) engineCatchUp(next, true, wantsExact);
  showSeekOsd(target);
  if (!wantsExact) refineSeekOsd(sent);
  return wantsExact;
}

/**
 * Correct the optimistic popup once a keyframe seek has landed. The command
 * resolves when mpv ACCEPTS it, with `time-pos` still before the jump, so
 * `playback-restart` is waited for, with a timeout. The sequence guard keeps an
 * earlier correction off a newer press's popup.
 */
function refineSeekOsd(seek: Promise<unknown>) {
  const shown = osdSeq();
  void seek
    .then(() => waitPlaybackSettled(500))
    .then(() => getProperty('time-pos', 'double'))
    .then((pos) => {
      if (typeof pos === 'number' && osdSeq() === shown) showSeekOsd(pos);
    })
    .catch(() => {});
}

/// Jump to a percentage of the file (digit keys, Home/End), in the arrows' seek mode.
export function seekPercent(percent: number) {
  if (!player.hasFile || player.duration <= 0) return;
  if (hooks.stepMode()) hooks.flushStepThenCancel();
  const target = (player.duration * Math.min(100, Math.max(0, percent))) / 100;
  // The newer word wins over a finished scrub's seek still waiting. One still going on keeps its target,
  // which its end writes down for undo.
  if (!seek.scrubbing) scrubTarget = null;
  seek.landing = null;
  const settle = frameStepBeforeSeek();
  const shown = !settle && engineJump(target, false);
  const exact = shown || wantExact(true);
  forgetPendingChapter();
  const sent = settle ? settle.then(() => sendSeek(target, exact), () => {}) : sendSeek(target, exact);
  if (!settle && !shown) engineCatchUp(target, false, exact);
  showSeekOsd(target);
  if (!exact) refineSeekOsd(sent);
}

/// To this very position, exact whatever the file costs: undo and redo.
export function seekExactly(target: number) {
  if (!player.hasFile || player.duration <= 0) return;
  if (hooks.stepMode()) hooks.flushStepThenCancel();
  scrubTarget = null;
  void issueSeek(Math.min(player.duration, Math.max(0, target)), true);
}

/// The film's picture at `target` while a mark is dragged over the filmstrip: resolves once it is there. Not a
/// gesture's last word: `landAt` is.
export function previewAt(target: number): Promise<unknown> {
  const exact = wantExact(true);
  return issueSeek(target, exact).then(() => waitPlaybackSettled(landWithin(exact)));
}

/// To this very position on a click's word: the knob waits there, undo knows the way back and a room hears of it.
/// `origin`: where that way back leads, for a gesture that has moved the film already.
export function landAt(target: number, origin = whereNow()) {
  if (!player.hasFile || player.duration <= 0 || roomRefuses()) return;
  if (hooks.stepMode()) hooks.flushStepThenCancel();
  scrubTarget = null;
  const to = Math.min(player.duration, Math.max(0, target));
  seek.value = to;
  shareSeek(to);
  noteSeek(origin, to);
  holdKnob(to, issueSeek(to, true));
}

// ---- Horizontal-gesture scrub -------------------------------------------
// One seek in flight, as the seekbar's drag, and its seek mode (`wantExact`).
let scrubTarget: number | null = null;
/// The file the target is a place in: the next one of an album may start while a seek waits for its turn.
let scrubFile: string | null = null;
let scrubUnmute = false;
let scrubInFlight = false;
/// Under the engine's pictures mpv stays where the gesture began, so it is paused, or it would play on to the
/// end of the film under a hand still on the wheel. `scrubResume`: it was playing.
let scrubHeld = false;
let scrubResume = false;
/// How long a song plays between two seeks of the gesture, at least: its seeks land in a few milliseconds, and
/// cut that often the sound is a buzz.
const SOUND_BIT_MS = 100;
/// Ends that wait at once: the gesture is over, and its last seek goes out as a film's does.
let endSoundBit = () => {};
let scrubSeekedTo: number | null = null;

let scrubEndTimer: ReturnType<typeof setTimeout> | undefined;

export function scheduleScrubEnd() {
  clearTimeout(scrubEndTimer);
  if (seek.fingersDown) return;
  if (keyHeld) {
    scrubEndTimer = setTimeout(endScrub, KEY_LOST_MS);
    return;
  }
  // After lifting the fingers too: inertial scrolling follows.
  scrubEndTimer = setTimeout(endScrub, 180);
}

/// A seek key is held down: the scrub is its, and its release ends it.
let keyHeld = false;
/// …or this long without a repeat: the release went to somebody else (macOS keeps a letter's while ⌘ is down).
/// Longer than the slowest repeat the systems offer.
const KEY_LOST_MS = 2500;

/// A repeat of a held seek key: the film runs under it as under the wheel, and mpv is sent one seek, at the
/// release. False where the engine is not at hand, and in an A–B loop, where a key's steps go round.
export function holdSeek(delta: number): boolean {
  if (!player.hasFile || player.duration <= 0 || hooks.stepMode() || seek.dragging) return false;
  if (!keyHeld && (seek.scrubbing || player.loopA !== null || player.loopB !== null || !engine.ready(engineFilm()))) return false;
  keyHeld = true;
  scrubBy(delta);
  return true;
}

/// The key is up, or something else begins.
export function endKeyScrub() {
  if (!keyHeld) return;
  endScrub();
  // At once, whatever seek is still in flight: what is pressed next may be the pause.
  letGo();
}

export function scrubBy(deltaSeconds: number) {
  if (!player.hasFile || player.duration <= 0) return;
  if (roomRefuses()) return;
  if (scrubFile !== player.filePath) scrubTarget = scrubSeekedTo = null;
  scrubFile = player.filePath;
  // A step before it may still be on its way.
  const base = scrubTarget ?? whereNow()?.pos ?? player.timePos;
  const range = scrubRange();
  scrubTarget = Math.min(range.max, Math.max(range.min, base + deltaSeconds));

  if (!seek.scrubbing) {
    seek.landing = null;
    began.scrub = whereNow();
    seek.scrubbing = true;
    void armEngine(base);
    // Playback is NOT stopped: on a file with sparse keyframes the frames between landings are what makes the
    // motion continuous. The sound is muted, since 10 seeks a second machine-gun it, but not over a song,
    // where it is all there is to go by (`SOUND_BIT_MS`). Mute is asked of mpv: the mirror may be stale.
    if (!soundOnly(player)) {
      void getProperty('mute', 'flag')
        .then((m) => {
          if (!m && seek.scrubbing) {
            scrubUnmute = true;
            seek.gestureMuted = true;
            void setProperty('mute', true);
          }
        })
        .catch(() => {});
    }
  }

  showSeekOsd(scrubTarget);
  seek.value = scrubTarget;
  pumpScrubSeek();
  scheduleScrubEnd();
}

function holdForEngine() {
  if (scrubHeld) return;
  scrubHeld = true;
  void getProperty('pause', 'flag')
    .then((p) => {
      if (!p && scrubHeld) {
        scrubResume = true;
        void setProperty('pause', true);
      }
    })
    .catch(() => {});
}

function letGo() {
  scrubHeld = false;
  if (!scrubResume) return;
  scrubResume = false;
  void setProperty('pause', false);
  // Ahead of mpv's word: a pause pressed in the same turn is read against it.
  player.paused = false;
}

function soundBit(): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, SOUND_BIT_MS);
    endSoundBit = () => {
      clearTimeout(timer);
      done();
    };
  });
}

/// Keeps exactly one seek in flight, always aimed at the freshest target.
function pumpScrubSeek() {
  // The engine shows the way, and mpv is sent only to the end of it.
  if (seek.scrubbing && scrubTarget !== null && scrubFile === player.filePath && engine.go(player.filePath ?? '', scrubTarget)) {
    holdForEngine();
    // The picture is not where mpv was last sent, and that place is to be shown if the gesture comes back to it.
    scrubSeekedTo = null;
    return;
  }
  if (scrubInFlight) return;
  if (scrubFile !== player.filePath) scrubTarget = scrubSeekedTo = null;
  if (scrubTarget === null || scrubTarget === scrubSeekedTo) {
    // If the gesture is over, the next one starts from the actual position.
    if (!seek.scrubbing) {
      scrubTarget = scrubSeekedTo = null;
      engine.end(false);
      letGo();
    }
    return;
  }
  if (!seek.scrubbing) engine.end(true);
  scrubInFlight = true;
  scrubSeekedTo = scrubTarget;
  // Previews while the gesture runs; the last seek after it is exact, since that frame stays.
  const exact = wantExact(seek.scrubbing);
  const sent = issueSeek(scrubTarget, exact);
  if (!seek.scrubbing) holdKnob(scrubTarget, sent);
  // Behind the seek, not once it has landed: a pause pressed meanwhile is the viewer's.
  if (!seek.scrubbing) letGo();
  void sent
    .then(() => waitPlaybackSettled(landWithin(exact)))
    .then(() => (soundOnly(player) && seek.scrubbing ? soundBit() : undefined))
    .finally(() => {
      scrubInFlight = false;
      // The target may have moved meanwhile; this also finishes the last position of a gesture ended mid-seek.
      pumpScrubSeek();
    });
}

export function endScrub() {
  if (!seek.scrubbing) return;
  // Before `scrubTarget` is cleared below, and before `scrubbing` goes false.
  if (scrubTarget !== null && scrubFile === player.filePath) {
    // A held key goes on from its own first step: one entry.
    noteSeek(began.scrub, scrubTarget, keyHeld ? 'step' : 'scrub', true);
    shareSeek(scrubTarget);
  }
  seek.scrubbing = false;
  keyHeld = false;
  clearTimeout(scrubEndTimer);
  endSoundBit();
  const preview = scrubInFlight;
  pumpScrubSeek();
  // A film's target still on its way as a preview is sent once more, exactly. A song's plays there already, and
  // again would be heard.
  if (preview && !soundOnly(player)) scrubSeekedTo = null;
  // Until that one goes out, or for good where nothing more is sent.
  if (preview && scrubTarget !== null) holdKnob(scrubTarget, Promise.resolve());
  if (scrubUnmute) {
    scrubUnmute = false;
    // At once in the mirror too, or the volume bar is drawn at zero until mpv reports it.
    player.muted = false;
    void setProperty('mute', false);
  }
  seek.gestureMuted = false;
}
