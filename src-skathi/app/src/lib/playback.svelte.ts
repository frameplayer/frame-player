/**
 * Playback as one thing, whichever machine is decoding it: mpv here, or a
 * television. Everything above the transport asks this module where the position
 * is and what the session can do; **a read of `player` in its place fails
 * silently**, since mpv is parked paused at a plausible value.
 *
 * The verbs are also where a shared room is told what happened, so a control that
 * calls one is shared by itself; `CAST_BEHAVIOR` and `SYNC_BEHAVIOR` make a new
 * hotkey action a compile error until it is classified.
 *
 * Not here: the seekbar's gesture (`seek.svelte.ts`), where a preview costs a
 * television seconds of buffering, and what *arrives* from a room, which goes to
 * mpv from `sync/apply.svelte.ts`: it is not a gesture and must not be published
 * back. This module reads `seek`, `player`, `cast` and the sync leaf; none of
 * them may read it.
 */

import { command, getProperty } from '$host/mpv';

import {
  cast,
  castAdvance,
  castFollow,
  castNudgeVolume,
  castSeek,
  castSeekBy,
  castSetVolume,
  castUnmute,
  castToggleMute,
  castTogglePause,
} from './cast.svelte';
import { holdDuring, holdFor, publishCount, publishState, roomMoveCount, wire } from './sync/wire.svelte';
import { beforeClose } from './before-close';
import { raiseCurtain } from './curtain.svelte';
import { formatTime } from './format';
import { nextSpeed } from './speed';
import { t } from './i18n.svelte';
import type { ActionId } from './keys.svelte';
import { showOsd } from './osd.svelte';
import { showVolumeOsd } from './volume-osd';
import {
  type Chapter,
  applySpeed,
  setSpeed as mpvSetSpeed,
  chapterAt,
  chapterTitle,
  jumpChapter,
  player,
  positionNow,
  seekChapter,
  setDubMatching,
  setVolume as mpvSetVolume,
  toggleMute as mpvToggleMute,
  unmute as mpvUnmute,
} from './player.svelte';
import { claimStep, entryApart, goneFromChosen, opensBack, stepTarget, type PlaylistEntry, playEntry, queueAim, queueFrom } from './playlist.svelte';
import { isPluginRef } from './plugins/sources';
import type { QueueStep } from './queue-ref';
import { endKeyScrub, holdSeek, relativeLanding, seek, seekExactly, seekPercent, seekRelative } from './seek.svelte';
import { sourceId } from './source';
import { stepBy, togglePlayback } from './step-engine.svelte';
import { headFor, noteSeek, whereNow } from './undo-log';

/**
 * The scale of the volume bar and keys on both transports. mpv goes to
 * `VOLUME_MAX`; a receiver has no amplification, so 100 is its ceiling.
 */
export const VOLUME_SCALE = 100;

/**
 * Something a session can or cannot do. A receiver may declare its volume fixed,
 * and over DLNA the television picks the track itself; the rest need the local
 * decoder, which is parked while the television plays.
 */
export type Feature =
  | 'volume'
  | 'trackChoice'
  | 'subChoice'
  | 'speed'
  | 'frameStep'
  | 'zoom'
  | 'loop'
  | 'delays'
  | 'screenshot'
  | 'trash'
  | 'picture'
  | 'audioMix'
  | 'leveling'
  | 'secondSub';

class Playback {
  /// The television owns playback. False while connecting or preparing: local playback keeps running
  /// then, and everything below must drive mpv.
  get remote(): boolean {
    return cast.remote;
  }

  /// A session exists at all, handed over or not. The queue follows *this*: the next episode must not
  /// open locally under a session still preparing.
  get session(): boolean {
    return cast.active;
  }

  get position(): number {
    return cast.remote ? cast.time : player.timePos;
  }

  get duration(): number {
    return cast.remote ? cast.duration : player.duration;
  }

  /// Parked on the last frame counts as paused: mpv sets `pause=yes` at eof (`keep-open=always`).
  get paused(): boolean {
    return cast.remote ? cast.paused : player.paused || player.eofReached;
  }

  /// 0..`VOLUME_SCALE`. Locally above it only from the viewer's own mpv.conf; the bar pins at its
  /// maximum.
  get volume(): number {
    return cast.remote ? cast.volume * VOLUME_SCALE : player.volume;
  }

  /// "Shows as silent": a local volume of zero too, but not the mute a scrub puts on for itself
  /// (`seek.gestureMuted`).
  get muted(): boolean {
    if (cast.remote) return cast.muted;
    return (player.muted && !seek.gestureMuted) || player.volume === 0;
  }

  /// mpv's `chapter` mirror is frozen at the handoff while casting: the list stays valid, the position
  /// comes from whoever is playing.
  get chapterIndex(): number {
    if (cast.remote) return chapterAt(cast.time)?.index ?? -1;
    // A service's chapters are not mpv's, whose `chapter` says nothing of them.
    return player.chaptersFromService ? (chapterAt(player.timePos)?.index ?? -1) : player.chapterIndex;
  }

  /// Read by the controls to disable themselves and by the hotkeys to refuse, so the two agree.
  get can(): Record<Feature, boolean> {
    const remote = cast.remote;
    return {
      volume: !remote || cast.volumeAdjustable,
      trackChoice: !remote || cast.transport !== 'dlna',
      // Over AirPlay a subtitle reaches the set only inside the HLS rendition, not with the MP4 copy.
      subChoice: !remote || cast.transport !== 'airplay' || cast.airplayTracks,
      speed: !remote,
      frameStep: !remote,
      zoom: !remote,
      loop: !remote,
      delays: !remote,
      screenshot: !remote,
      // `active`: even while a session is being prepared the television may be fetching this file.
      trash: !cast.active,
      picture: !remote,
      // `active`: a mix started while a session is being prepared is never heard by the receiver.
      audioMix: !cast.active,
      leveling: !remote,
      // A television is sent one subtitle track.
      secondSub: !remote,
    };
  }
}

export const playback = new Playback();

// ---- Verbs ------------------------------------------------------------------

/**
 * Tell the room where this gesture put the film.
 *
 * Every caller passes what it *intends*: an mpv command is asynchronous, so the
 * mirrors still describe the state being left, and publishing that would drag
 * everybody back to it. Without a position, a seek still on its way gives its own
 * place, or else the extrapolated position is used, `time-pos` being tens of
 * milliseconds behind.
 */
function share(next: { paused?: boolean; position?: number; speed?: number }) {
  // Not while this viewer watches something else: the position would be in their film.
  if (!wire.shared) return;
  publishState(
    next.paused ?? playback.paused,
    clampPosition(next.position ?? (cast.remote ? playback.position : (whereNow()?.pos ?? positionNow()))),
    // The room's speed, never mpv's, which is *bent* while this player catches up: published, it would
    // become the base every peer corrects around, and the room would speed up by itself.
    next.speed ?? (wire.timeline.speed || 1),
  );
}

function clampPosition(pos: number): number {
  const end = playback.duration;
  return Math.max(0, end > 0 ? Math.min(end, pos) : pos);
}

export function togglePause() {
  if (refusedByRoom()) return;
  // The pause of a held seek key is not the viewer's: they are pausing a film that plays.
  endKeyScrub();
  const paused = !playback.paused;
  if (cast.remote) castTogglePause();
  else void togglePlayback();
  share({ paused });
}

/// `precise` asks for an exact seek where the coarse step may land on a keyframe; a television has no
/// such distinction. `held`: a repeat of a key held down.
export function seekBy(delta: number, precise = false, held = false) {
  if (refusedByRoom()) return;
  // Undo and the room hear of a held key once, where it is let go (`endScrub`).
  if (held && !cast.remote && holdSeek(delta)) return;
  const origin = whereNow();
  const landing = origin && !cast.remote ? relativeLanding(origin.pos, delta) : null;
  let exact = false;
  if (cast.remote) castSeekBy(delta);
  else exact = seekRelative(delta, precise);
  if (origin) noteSeek(origin, landing ?? origin.pos + delta, 'step', exact);
  // The intended landing: a coarse seek may land on a keyframe up to a GOP away, and everyone else's
  // position must not depend on this machine's codec.
  share({ position: landing ?? playback.position + delta });
}

/// A jump to a fraction of the file: the digit keys, Home and End. End stops a few seconds short on a
/// television, which reads the last frame as the file being over.
export function seekFraction(percent: number) {
  if (refusedByRoom()) return;
  const origin = whereNow();
  if (!cast.remote) {
    const position = (playback.duration * Math.min(100, Math.max(0, percent))) / 100;
    seekPercent(percent);
    noteSeek(origin, position);
    share({ position });
    return;
  }
  const total = cast.duration;
  const target = percent >= 100 ? Math.max(0, total - 5) : (total * percent) / 100;
  castSeek(target);
  noteSeek(origin, target);
  share({ position: target });
}

/// A jump to a time in the file that is no chapter: the skip button (`skip-detect.svelte.ts`).
export function seekToTime(target: number) {
  if (refusedByRoom()) return;
  const origin = whereNow();
  if (!cast.remote) {
    if (playback.duration <= 0) return;
    seekPercent((target / playback.duration) * 100);
  } else {
    castSeek(target);
  }
  noteSeek(origin, target);
  share({ position: target });
}

/// Exactly back to `target`, for undo and redo (`undo.ts`), which keep their own account of it. False
/// when the room has refused it.
export function returnTo(target: number): boolean {
  if (refusedByRoom()) return false;
  if (cast.remote) castSeek(target);
  else seekExactly(target);
  if (player.filePath) headFor(sourceId(player.filePath), target);
  share({ position: target });
  return true;
}

/// The queue is moving on under a cast: the chapters are the next film's already.
const chaptersAhead = () => cast.remote && cast.following > 0;

/// Go to a chapter by its entry in the list. Locally by mpv's `chapter`, not a seek to its time: with
/// ordered chapters (MKV) the content can live in another file. The popup is raised here for a
/// television because `seekChapter` raises its own.
export function jumpToChapter(chapter: Chapter) {
  if (refusedByRoom() || chaptersAhead()) return;
  const origin = whereNow();
  if (!cast.remote) {
    seekChapter(chapter.index);
  } else {
    castSeek(chapter.time);
    showOsd(chapterTitle(chapter), { sub: formatTime(chapter.time) });
  }
  // The timestamp, not the index, which means something only to a player holding this exact release.
  noteSeek(origin, chapter.time);
  share({ position: chapter.time });
}

/// Clamped at both ends: mpv's own `add chapter ±1` walks off into the neighboring playlist entry.
export function stepChapter(dir: 1 | -1) {
  if (refusedByRoom() || chaptersAhead()) return;
  if (!cast.remote) {
    const origin = whereNow();
    const chapter = jumpChapter(dir);
    if (!chapter) return;
    noteSeek(origin, chapter.time);
    share({ position: chapter.time });
    return;
  }
  const list = player.chapters;
  if (!list.length) return;
  // Half a second short of a boundary counts as past it, or "next" would land where it already is.
  const here = list.filter((c) => c.time <= cast.time + 0.5).length - 1;
  const target = dir === 1 ? here + 1 : here - 1;
  if (target >= list.length) return;
  jumpToChapter(list[Math.max(0, target)]);
}

/// Previous/next entry in the queue. `cast.active`, not `remote`: the queue is the session's from the
/// moment it is being prepared.
export function advance(dir: 1 | -1) {
  if (refusedByRoom()) return;
  if (cast.active) {
    void castAdvance(dir);
    return;
  }
  // Dark first, then the command (curtain.svelte.ts); the poster of the file being left is taken
  // meanwhile (before-close.ts).
  const target = stepTarget(dir);
  // Opened by `playEntry`, not by mpv's step: a plugin's episode, queued by reference; an entry mpv
  // does not hold (a torrent waiting its turn); a link gone back onto.
  if (target && (isPluginRef(target.path) || entryApart(target) || opensBack(target.path, dir))) {
    void playEntry(target, dir);
    return;
  }
  const wanted = target ? claimStep(target.index) : () => true;
  const step = () => void Promise.all([raiseCurtain(), beforeClose(), target && setDubMatching(target.path)]).then(() => (wanted() ? command(dir === 1 ? 'playlist-next' : 'playlist-prev', []) : undefined));
  if (!target || queueFrom() !== 'chosen') return step();
  queueAim.path = target.path;
  void goneFromChosen(target.path).then((gone) => {
    if (!wanted()) return;
    if (gone) void playEntry(target, dir);
    else step();
  });
}

/// How long after the last frame step its position goes to the room: a held key steps several times a
/// second.
const STEP_SHARE_MS = 250;
/// How long the reconciler leaves a step alone before it is published.
const STEP_HOLD_MS = 1000;
let stepShareTimer: ReturnType<typeof setTimeout> | undefined;
/// The latest accepted step: a publication of an earlier one, still in flight, must not land after it.
let stepGen = 0;
/// Steps pressed and not yet finished. A pending publication waits for them, and goes out after all if
/// the step was turned away.
let stepsInFlight = 0;
/// What had happened when the run of steps began: this player's publications, the other members' moves,
/// the film. Kept from its first press, not each press's own: another member's seek between two
/// presses would become the baseline, and the frame published would undo it for everybody.
let stepRun: { since: number; moves: number; film: string } | null = null;

/**
 * A frame forward or back, and in a room the room's: mpv pauses for a step, so
 * what is published is a pause at the frame reached, once the steps stop. Until
 * then the reconciler stands down (`holdFor`), or in a playing room it would
 * unpause this player and seek it back.
 */
export async function stepFrame(delta: number) {
  if (refusedByRoom()) return;
  if (!wire.shared) {
    stepRun = null;
    await stepBy(delta);
    return;
  }
  // Held for the whole step (the stepper may wait seconds for mpv), then for `STEP_HOLD_MS`.
  // Anything published or moved after this baseline supersedes the pause, so it is read before the
  // first step. The film too: the pause must not land on another one.
  stepRun ??= { since: publishCount(), moves: roomMoveCount(), film: JSON.stringify(wire.timeline.content) };
  const { since, moves, film } = stepRun;
  stepsInFlight += 1;
  let accepted = false;
  try {
    accepted = await holdDuring(stepBy(delta));
  } finally {
    stepsInFlight -= 1;
  }
  if (!wire.shared) {
    stepRun = null;
    return;
  }
  // Turned away: the step that is running publishes when it ends. With none running (no file) the
  // baseline must not outlive the press.
  if (!accepted) {
    if (stepsInFlight === 0) stepRun = null;
    return;
  }
  const gen = ++stepGen;
  clearTimeout(stepShareTimer);
  holdFor(STEP_HOLD_MS);
  const later = () => (stepShareTimer = setTimeout(share, STEP_SHARE_MS));
  const share = () => {
    if (gen !== stepGen) return;
    if (stepsInFlight > 0) return void later();
    void (async () => {
      // Read, not the mirror: it can lag a step.
      const pos = await getProperty('time-pos', 'double').catch(() => null);
      if (gen !== stepGen) return;
      if (stepsInFlight > 0) return void later();
      // The run ends here, published or not.
      stepRun = null;
      if (!wire.shared || !playback.paused) return;
      if (publishCount() !== since || roomMoveCount() !== moves) return;
      if (JSON.stringify(wire.timeline.content) !== film) return;
      publishState(true, clampPosition(typeof pos === 'number' ? pos : player.timePos), wire.timeline.speed || 1);
    })();
  };
  later();
}

/// Open a queue entry: the panel's rows, Enter on the end screen. `step`: the queue going on by itself,
/// which passes over an entry that does not open.
export function openEntry(entry: PlaylistEntry, step: QueueStep = null) {
  if (refusedByRoom()) return;
  if (cast.active) {
    void castFollow(entry);
    return;
  }
  void playEntry(entry, step);
}

/** The OSD every volume change raises but the slider's. */
export function osdVolume(v: number) {
  showVolumeOsd(v, Math.min(1, v / VOLUME_SCALE));
}

/// The slider: silent, being its own readout. Above zero it takes the mute off: a muted player's bar
/// stands at zero.
export function setVolume(v: number) {
  if (cast.remote) {
    if (v > 0) castUnmute();
    castSetVolume(v / VOLUME_SCALE);
    return;
  }
  if (v > 0) mpvUnmute();
  mpvSetVolume(v);
}

/// The keys and the wheel, which raise the popup; `castNudgeVolume` says so itself when a receiver's
/// volume is fixed.
export function nudgeVolume(delta: number) {
  if (cast.remote) {
    if (delta > 0) castUnmute();
    castNudgeVolume(delta / VOLUME_SCALE);
    return;
  }
  if (delta > 0) mpvUnmute();
  osdVolume(mpvSetVolume(player.volume + delta));
}

export function toggleMute() {
  if (cast.remote) {
    castToggleMute();
    return;
  }
  mpvToggleMute();
}

/**
 * Speed is a verb because a room shares it: it is on the timeline side of "sync
 * the timeline, not the presentation". It publishes the speed the *viewer* asked
 * for; drift correction writes mpv's `speed` too and must not come through here,
 * or every peer would chase every other.
 */
export function setSpeed(value: number) {
  if (refusedByRoom()) return;
  // A speed asked for while one is held is the viewer's new one: the release has nothing to undo.
  held = null;
  released = null;
  share({ speed: mpvSetSpeed(value) });
}

/// What a held key or a held press on the picture plays at.
const HOLD_SPEED = 2;

/// The speed to go back to when the hold ends, and the one it plays at.
export type SpeedHold = { base: number; fast: number };
let held = $state.raw<SpeedHold | null>(null);

/// The speed a hold plays at, for the pill (SpeedPill.svelte), or null. Asked of what plays too: a
/// pause, the film's end, a television or a room leaves nothing faster though the key is still down.
export function heldSpeed(): number | null {
  if (!held || !player.hasFile || playback.paused || !playback.can.speed || wire.shared) return null;
  return held.fast;
}

/// The last hold, while mpv's report of the speed it went back to may be on its way: a second hold
/// right after it would take the mirror's old 2× for the viewer's own speed.
let released: { base: number; fast: number; at: number } | null = null;
const REPORT_MS = 1000;

/**
 * Play faster until `releaseSpeed`; already at 2× or above, one rung more. Answers the hold, or null:
 * not while paused, casting, or in a room, whose speed is everybody's.
 */
export function holdSpeed(): SpeedHold | null {
  if (held || !player.hasFile || playback.paused || !playback.can.speed || wire.shared) return null;
  const late = released && player.speed === released.fast && performance.now() - released.at < REPORT_MS;
  const base = late ? released!.base : player.speed || 1;
  const fast = base < HOLD_SPEED ? HOLD_SPEED : nextSpeed(base, 1);
  if (fast <= base) return null;
  applySpeed(fast);
  held = { base, fast };
  return held;
}

/// Back to the speed from before the hold; a room joined meanwhile has its own. A hold that a chosen
/// speed has already ended does nothing.
export function releaseSpeed(hold: SpeedHold | null) {
  if (!hold || hold !== held) return;
  const { base, fast } = hold;
  held = null;
  released = { base, fast, at: performance.now() };
  applySpeed(wire.shared ? wire.timeline.speed || 1 : base);
}

/// What is left is in real time: at 2× a minute of film takes thirty seconds.
export function showTime() {
  const dur = playback.duration;
  if (!(dur > 0)) return;
  const pos = Math.min(dur, Math.max(0, playback.position));
  const speed = playback.remote ? 1 : player.speed || 1;
  const left = formatTime((dur - pos) / speed);
  showOsd(t('osd.time', { pos: formatTime(pos), dur: formatTime(dur) }), {
    sub: speed === 1 ? t('osd.time_left', { time: left }) : t('osd.time_left_speed', { time: left, speed }),
    progress: pos / dur,
  });
}

/// One rung of `SPEED_LADDER` up or down, from the room's speed while in one: mpv's own may be
/// mid-correction.
export function stepSpeed(dir: 1 | -1) {
  setSpeed(nextSpeed(wire.shared ? wire.timeline.speed || 1 : player.speed, dir));
}

// ---- Hotkeys while a television owns playback -------------------------------

/**
 * What every hotkey action does while casting. A `Record<ActionId, …>`, so a new
 * action is a compile error until it is classified.
 *
 * - `'local'`: the ordinary dispatch runs. The action is about this *window*, or
 *   it is one of the verbs above, which route themselves; an action the
 *   television can answer earns a verb, not a third label.
 * - a `Feature`: it needs the local decoder, which is parked. Refused out loud.
 */
const CAST_BEHAVIOR: Record<ActionId, 'local' | Feature> = {
  pause: 'local',
  seek_back: 'local',
  seek_fwd: 'local',
  seek_back_precise: 'local',
  seek_fwd_precise: 'local',
  seek_back_10: 'local',
  seek_fwd_10: 'local',
  seek_start: 'local',
  seek_end: 'local',
  undo: 'local',
  redo: 'local',
  frame_prev: 'frameStep',
  frame_next: 'frameStep',
  chapter_prev: 'local',
  chapter_next: 'local',
  playlist_prev: 'local',
  playlist_next: 'local',
  speed_down: 'speed',
  speed_up: 'speed',
  speed_reset: 'speed',
  speed_hold: 'speed',
  loop: 'loop',
  ab_loop: 'loop',
  ab_clear: 'loop',
  volume_up: 'local',
  volume_down: 'local',
  mute: 'local',
  normalize: 'leveling',
  audio_delay_down: 'delays',
  audio_delay_up: 'delays',
  sub_delay_down: 'delays',
  sub_delay_up: 'delays',
  subs_toggle: 'local',
  subs_next: 'local',
  subs_prev: 'local',
  subs2_toggle: 'secondSub',
  sub_scale_up: 'delays',
  sub_scale_down: 'delays',
  fullscreen: 'local',
  // A remote's too: the casting screen has a layout for it (CastScreen.svelte).
  mini: 'local',
  info: 'local',
  show_time: 'local',
  open_settings: 'local',
  reset_zoom: 'zoom',
  win_fit: 'local',
  picture_menu: 'local',
  brightness_down: 'picture',
  brightness_up: 'picture',
  contrast_down: 'picture',
  contrast_up: 'picture',
  saturation_down: 'picture',
  saturation_up: 'picture',
  gamma_down: 'picture',
  gamma_up: 'picture',
  hue_down: 'picture',
  hue_up: 'picture',
  adjust_reset: 'picture',
  upscale_cycle: 'picture',
  open_file: 'local',
  back_to_start: 'local',
  quit: 'local',
  open_link: 'local',
  screenshot: 'screenshot',
  screenshot_subs: 'screenshot',
  copy_frame: 'screenshot',
  trash_file: 'trash',
};

// ---- Hotkeys while a room is watching along ---------------------------------

/**
 * What every hotkey action means to a shared room; as in `CAST_BEHAVIOR`, a new
 * action is a compile error until it is classified.
 *
 * - `'shared'`: it moves the timeline, and the verb publishes; a change of file is
 *   published when the file loads.
 * - `'personal'`: it is about this machine (*sync the timeline, not the
 *   presentation*). Repeat mode too: a viewer left on other content is healed by
 *   `apply`, which opens what the room is watching.
 * - `'solo'`: refused out loud in a room. Drift correction would fight the A–B
 *   loop once a second; the room would follow this player off a trashed file.
 */
const SYNC_BEHAVIOR: Record<ActionId, 'shared' | 'personal' | 'solo'> = {
  pause: 'shared',
  seek_back: 'shared',
  seek_fwd: 'shared',
  seek_back_precise: 'shared',
  seek_fwd_precise: 'shared',
  seek_back_10: 'shared',
  seek_fwd_10: 'shared',
  seek_start: 'shared',
  seek_end: 'shared',
  undo: 'shared',
  redo: 'shared',
  chapter_prev: 'shared',
  chapter_next: 'shared',
  playlist_prev: 'shared',
  playlist_next: 'shared',
  speed_down: 'shared',
  speed_up: 'shared',
  speed_reset: 'shared',
  // Two changes of everybody's speed for one viewer's skim.
  speed_hold: 'solo',
  ab_loop: 'solo',
  ab_clear: 'solo',
  frame_prev: 'shared',
  frame_next: 'shared',
  loop: 'personal',
  volume_up: 'personal',
  volume_down: 'personal',
  mute: 'personal',
  normalize: 'personal',
  audio_delay_down: 'personal',
  audio_delay_up: 'personal',
  sub_delay_down: 'personal',
  sub_delay_up: 'personal',
  subs_toggle: 'personal',
  subs_next: 'personal',
  subs_prev: 'personal',
  subs2_toggle: 'personal',
  sub_scale_up: 'personal',
  sub_scale_down: 'personal',
  fullscreen: 'personal',
  mini: 'personal',
  info: 'personal',
  show_time: 'personal',
  open_settings: 'personal',
  reset_zoom: 'personal',
  win_fit: 'personal',
  picture_menu: 'personal',
  brightness_down: 'personal',
  brightness_up: 'personal',
  contrast_down: 'personal',
  contrast_up: 'personal',
  saturation_down: 'personal',
  saturation_up: 'personal',
  gamma_down: 'personal',
  gamma_up: 'personal',
  hue_down: 'personal',
  hue_up: 'personal',
  adjust_reset: 'personal',
  upscale_cycle: 'personal',
  open_file: 'personal',
  back_to_start: 'personal',
  quit: 'personal',
  open_link: 'personal',
  screenshot: 'personal',
  screenshot_subs: 'personal',
  copy_frame: 'personal',
  trash_file: 'solo',
};

/**
 * Refuse an action the session cannot carry. True when the ordinary dispatch must
 * not run. A television and a room can both be on; the casting table goes first.
 */
export function refusedBySession(id: ActionId): boolean {
  const how = CAST_BEHAVIOR[id];
  if (how !== 'local' && !playback.can[how]) {
    showOsd(t('cast.not_while_casting'));
    return true;
  }
  if (wire.shared && SYNC_BEHAVIOR[id] === 'solo') {
    showOsd(t('sync.not_in_room'));
    return true;
  }
  return false;
}

/**
 * The room has handed control to its host. True when the gesture was refused and
 * must not run locally. Checked at the *gesture*, not inside `share`: acting
 * locally without telling anybody leaves the viewer elsewhere in the film.
 */
export function refusedByRoom(): boolean {
  // Host-only is a rule about the room's film: a guest's own is theirs.
  if (!wire.shared || wire.mayDrive) return false;
  showOsd(t('sync.host_only'));
  return true;
}
