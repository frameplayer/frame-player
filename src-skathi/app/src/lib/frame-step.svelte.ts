/**
 * Frame stepping through mpv, made fast where mpv's own is slow (docs/rules/mpv-playback.md, "Frame
 * stepping"). The decoder goes to software for the session and comes back only while mpv is paused.
 * Where a step back is still slow, mpv decodes backward from the second step back in a row, inside
 * a memory budget; every landing is checked, and a bad one ends it for the file.
 *
 * Both are written through `file-local-options/…`, so mpv puts them back when the file changes.
 * Everything else that moves the playhead goes through `frameStepBeforeSeek` first.
 */

import { frameStepProbe, type GopProbe } from '$host/step-engine';
import { torrentLocalPath } from '$host/torrents';
import { command, getProperty, setProperty } from '$host/mpv';

import {
  frameDuration,
  groupSpan,
  landedRight,
  probeCovers,
  reversalBudget,
  reversalNeed,
  shouldReverse,
  SLOW_BACKSTEP_MS,
  stretchInBands,
  swapsDecoder,
} from './frame-step-plan';
import { t } from './i18n.svelte';
import { motionTakeMixed } from './motion.svelte';
import { dismissOsd, osdSeq, showOsd } from './osd.svelte';
import { isNetworkSource, player, waitPlaybackSettled, waitTimePosChange } from './player.svelte';
import { parseTorrentUrl } from './source';
import { torrent } from './torrent.svelte';

const PREFS_KEY = 'frameplayer.frameStep';
/// A step that never reports must not hold the keys for ever.
const STEP_TIMEOUT_MS = 4000;
/// Turning backward decodes a whole group before anything is shown: 2.3 s on a 1080p60 AV1 file
/// with ten-second groups.
const ENTER_TIMEOUT_MS = 8000;
/// A `pause` flicker of our own step can arrive just after the step resolved.
const OWN_FLICKER_MS = 150;
/// How often a step that plays a frame looks at the position.
const POLL_MS = 25;
/// How long a step waits for the group probe before it goes native this time. The probe reads
/// packets only, so one this slow is a busy disk; the next press has it.
const PROBE_WAIT_MS = 1000;

class FrameStep {
  /// mpv is decoding backward for us.
  reverse = $state(false);
  /// The viewer's switch: Settings → Video → fast stepping back.
  enabled = $state(true);
}

export const frameStep = new FrameStep();

(() => {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as { reverse?: boolean };
    if (typeof saved.reverse === 'boolean') frameStep.enabled = saved.reverse;
  } catch {
    // a damaged entry is the default
  }
})();

export function setFastBackStep(on: boolean) {
  frameStep.enabled = on;
  localStorage.setItem(PREFS_KEY, JSON.stringify({ reverse: on }));
  if (on) return;
  // A step deciding to turn, or turning, stops by this; one already backward is turned forward
  // here.
  session++;
  if (frameStep.reverse) void leaveReverse(false);
}

/// What is known about the file being stepped through.
interface FileState {
  path: string;
  /// A native step back was slow (null: not measured yet).
  slow: boolean | null;
  /// Where the bytes sit on this disk (`diskFile`); null until asked, or when there is no such
  /// file.
  disk: DiskFile | null;
  probe: Promise<GopProbe | null> | null;
  /// The probe backward decoding was last sized from, while it holds.
  sized: GopProbe | null;
  /// The longest group the probe measured, for the checks at every step on a torrent still
  /// downloading.
  longest: number;
  /// Backward playback misbehaved here; native from now on.
  broken: boolean;
}

let file: FileState | null = null;
/// The `hwdec` value to give back, while the session holds the decoder in software.
let swappedFrom: string | null = null;
/// Playback has run since the decoder was taken: it goes back the next time mpv is paused.
let resumedSinceSwap = false;
/// Giving it back is an exact seek; a step waits for it, or mpv would drop the step's own.
let restoring: Promise<void> | null = null;
/// The audio track to give back, while backward decoding has it switched off.
let audioFrom: string | null = null;
/// Steps back in a row, reset by a step forward.
let backRun = 0;
/// One step at a time; a held key drops presses instead of queueing them.
let busy = false;
/// A step of ours is in flight: its `pause` flicker and restart are ours.
let stepping = false;
let lastStepEnd = 0;
/// The viewer moved the playhead while a step was in flight: its landing is no longer the step's to
/// check or correct.
let superseded = false;
let leaving: Promise<void> | null = null;
/// Moves on whenever a stepping session ends under a step that is waiting (a new file, a resume,
/// the viewer's seek). A step compares it after each wait and leaves mpv alone once it has moved.
let session = 0;
/// A step is waiting for the group probe and has not touched mpv yet: an unpause now is somebody
/// else's.
let probing = false;
/// Moves on with every file mpv loads, the same path reopened included.
let loads = 0;

/// The file mpv has loaded now, as a token: equal before and after a wait means nothing was opened
/// in between.
export function frameStepLoadToken(): number {
  return loads;
}

function fileState(path: string): FileState {
  if (!file || file.path !== path) file = { path, slow: null, disk: null, probe: null, sized: null, longest: 0, broken: false };
  return file;
}

async function fresh(name: string): Promise<number | null> {
  const v = await getProperty(name, 'double').catch(() => null);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

async function fps(): Promise<number | null> {
  return (await fresh('container-fps')) ?? (await fresh('estimated-vf-fps'));
}

/**
 * Until `time-pos` reads something other than `before`, or `ms` runs out. A step played forward is
 * not a seek, so no `playback-restart` says it is done; and mpv's observer compares with the last
 * value it sent, so a step back and forth can be no event at all. The event only wakes this up, and
 * a fresh read decides.
 *
 * True when it moved. `gaveUp`, read after each look, ends the wait with false.
 */
async function waitMovedFrom(before: number | null, ms: number, gaveUp?: () => boolean): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += POLL_MS) {
    await waitTimePosChange(POLL_MS);
    const now = await fresh('time-pos');
    if (now !== null && now !== before) return true;
    if (gaveUp?.()) return false;
  }
  return false;
}

function probe(path: string, pos: number): Promise<GopProbe | null> {
  return frameStepProbe({ path, pos }).catch(() => null);
}

interface DiskFile {
  path: string;
  complete: boolean;
}

/**
 * Where the bytes of what mpv plays sit on this disk, or null. A torrent plays from the loopback
 * server, but its file is in the cache; one still downloading reads back as zeros where nothing has
 * arrived, so a stretch of it is asked about first (`stretchOnDisk`).
 */
async function diskFile(path: string): Promise<DiskFile | null> {
  if (!isNetworkSource(path)) return { path, complete: true };
  const ref = parseTorrentUrl(path);
  if (!ref) return null;
  return torrentLocalPath<DiskFile | null>({ infoHash: ref.infoHash, index: ref.index }).catch(
    () => null,
  );
}

/// Has the stretch `[from, to]` of the file, in seconds, arrived? By the map of bytes on a torrent
/// still downloading.
function stretchOnDisk(f: FileState, from: number, to: number): boolean {
  if (!f.disk) return false;
  if (f.disk.complete) return true;
  const total = player.duration;
  if (!(total > 0)) return false;
  return stretchInBands(torrent.buffered, Math.max(0, from) / total, to / total);
}

/// What backward decoding from `here` would read: the group being stepped through and the one
/// before it, which mpv starts as soon as the current one is handed out. Two of the longest groups,
/// and a second over.
function reverseStretch(f: FileState, here: number): [number, number] {
  return [here - 2 * f.longest - 1, here];
}

/// The group probe, only on a file that is all there: the demuxer cannot be kept inside what has
/// arrived (it reads ahead, and its seeks go where the index says), and a hole reads back as zeros.
/// A torrent still downloading steps natively, and is asked about again at each probe.
function probeFile(f: FileState, pos: number): Promise<GopProbe | null> {
  const run = (async () => {
    if (!f.disk?.complete) f.disk = await diskFile(f.path);
    if (!f.disk?.complete) return null;
    const gop = await probe(f.disk.path, pos);
    if (gop) f.longest = gop.longest;
    return gop;
  })();
  void run.then((gop) => {
    if (!gop && f.disk && !f.disk.complete && f.probe === run) f.probe = null;
  });
  return run;
}

/// After this long a step on a torrent still downloading says it is waiting: the loopback server
/// holds a read until its piece arrives, which looks like a hang.
const WAITING_AFTER_MS = 1000;

/** Step one frame. False when the press was turned away (no file, a step still running). */
export async function frameStepBy(delta: number): Promise<boolean> {
  const path = player.filePath;
  if (!player.hasFile || !path || busy) return false;
  busy = true;
  stepping = true;
  superseded = false;
  const f = fileState(path);
  const mine = session;
  // Read, not the mirror, which can lag a step.
  const before = await fresh('time-pos');
  const downloading = !!parseTorrentUrl(path) && !(f.disk ??= await diskFile(path))?.complete;
  let waitingSeq: number | null = null;
  const waiting = downloading
    ? setTimeout(() => {
        showOsd(t('step.waiting_data'), { sticky: true });
        waitingSeq = osdSeq();
      }, WAITING_AFTER_MS)
    : undefined;
  try {
    if (restoring) await restoring;
    await seekLanded();
    backRun = delta > 0 ? 0 : backRun + 1;
    if (delta > 0) await stepForward();
    else await stepBack(f, mine);
  } finally {
    clearTimeout(waiting);
    if (waitingSeq !== null) {
      // The sticky popup owes a replacement: nothing if the step got there, a word if it gave up.
      const now = await fresh('time-pos');
      if (now === null || now === before) showOsd(t('step.no_data'));
      else dismissOsd(waitingSeq);
    }
    stepping = false;
    busy = false;
    lastStepEnd = performance.now();
  }
  return true;
}

/// A seek still running when the step is pressed lands first: `frame-step` unpauses for one frame,
/// and the seek would swallow it, leaving mpv playing and the step waiting. The waiter goes in
/// before the read, so a seek that lands in between still releases it.
async function seekLanded() {
  const settled = waitPlaybackSettled(STEP_TIMEOUT_MS);
  if ((await getProperty('seeking', 'flag').catch(() => false)) === true) await settled;
}

async function stepForward() {
  // mpv parks on the last frame (`keep-open=always`): nothing comes after it.
  if (player.eofReached && !frameStep.reverse) return;
  if (frameStep.reverse || leaving) await leaveReverse(true);
  // A turn mpv refused leaves it backward: a step now would run back.
  if (frameStep.reverse) return;
  const before = await fresh('time-pos');
  // Smooth motion's frames may be waiting in mpv or on screen, and a step is to the film's own next
  // frame: an exact seek to just past this moment finds it (on a pause the filter gives no others).
  // 10 ms, because mpv takes a frame up to 5 ms before the target for it.
  if (motionTakeMixed() && before !== null) {
    // `frame-step` ends on a pause, and a seek does not.
    if (!player.paused) await setProperty('pause', true).catch(() => {});
    const settled = waitPlaybackSettled(STEP_TIMEOUT_MS);
    const sought = await command('seek', [before + 0.01, 'absolute+exact']).then(() => true, () => false);
    if (sought) await settled;
    return;
  }
  // A seek that mpv starts after the one `seekLanded` waited for swallows the frame the same way:
  // the decoder given back by an arrow key's seek (`restoreHardware`) queues one. A step is not a
  // seek, so a `playback-restart` with the position where it was is that seek, and the step goes
  // out once more.
  for (let tries = 0; tries < 2; tries++) {
    let landed = false;
    // Longer than the wait below, so that only a restart can set it in time.
    void waitPlaybackSettled(2 * STEP_TIMEOUT_MS).then(() => {
      landed = true;
    });
    // `mute`: the step plays one frame, and with it a frame's worth of sound.
    await command('frame-step', [1, 'mute']).catch(() => {});
    if (await waitMovedFrom(before, STEP_TIMEOUT_MS, () => landed)) return;
    if (!landed) return;
  }
}

/// The stepping session this step began in has ended under it (`session`).
function lost(f: FileState, mine: number): boolean {
  return session !== mine || file !== f || superseded;
}

async function stepBack(f: FileState, mine: number) {
  const frame = frameDuration(await fps());
  const here = (await fresh('time-pos')) ?? player.timePos;
  // Nothing before the first frame; backward, mpv would take the start of the file for its end.
  if (here < frame * 0.5) return;
  await holdSoftware();
  if (frameStep.reverse) {
    // Before mpv decodes the next group: it has to have arrived, or the step waits on the network,
    // and its size has to be known, for walking back leaves the groups the turn was sized from.
    // Otherwise turn forward and step natively.
    const measured =
      frameStep.enabled &&
      stretchOnDisk(f, ...reverseStretch(f, here)) &&
      ((f.sized !== null && probeCovers(f.sized, here)) || (await reverseBudgetFor(f, here)) !== null);
    if (lost(f, mine)) return;
    if (measured) {
      await reverseStep(f, here, frame, mine);
      return;
    }
    await leaveReverse(true);
    // The turn's seek is waited out: a new file, a seek or a resume during it ends the step here,
    // and a turn mpv refused leaves it backward, where a native step would run the wrong way.
    if (lost(f, mine) || frameStep.reverse) return;
    await nativeBack(f, here);
    return;
  }
  const budget = backRun >= 2 ? await reverseBudgetFor(f, here) : null;
  if (lost(f, mine)) return;
  if (budget !== null) {
    await enterReverse(f, here, frame, budget, mine);
    return;
  }
  await nativeBack(f, here);
}

/// mpv's own step back, timed for the slow-file verdict.
async function nativeBack(f: FileState, here: number) {
  // Asked for once per file, beside the first step, so the second press has it; not while the
  // switch is off.
  if (frameStep.enabled) f.probe ??= probeFile(f, here);
  const settled = waitPlaybackSettled(STEP_TIMEOUT_MS);
  const startedAt = performance.now();
  await command('frame-back-step', []).catch(() => {});
  await settled;
  // Later measurements only tighten the verdict: a first step just after a keyframe is fast on a
  // file whose later steps are not.
  const slowNow = performance.now() - startedAt > SLOW_BACKSTEP_MS;
  f.slow = f.slow === null ? slowNow : f.slow || slowNow;
}

/// Take the decoder to software for the session, if it is in hardware (`swapsDecoder`). The change
/// queues an exact seek to the current frame, and mpv drops a `frame-back-step` that arrives while
/// a precise seek is running (`add_step_frame` checks `hrseek_active`), so this waits for it to
/// land.
async function holdSoftware() {
  resumedSinceSwap = false;
  if (swappedFrom !== null) return;
  const current = await getProperty('hwdec-current', 'string').catch(() => null);
  const w = await fresh('video-params/w');
  const h = await fresh('video-params/h');
  if (!swapsDecoder(current, w ?? 0, h ?? 0)) return;
  const original = await getProperty('hwdec', 'string').catch(() => null);
  if (!original) return;
  const settled = waitPlaybackSettled(STEP_TIMEOUT_MS);
  await setProperty('file-local-options/hwdec', 'no').catch(() => {});
  swappedFrom = original;
  await settled;
}

/// Only while paused: a decoder changed during playback is fed packets from the middle of a group,
/// and a hardware AV1 or VP9 one fails on them for the rest of the file. `untilShown` waits out the
/// exact seek the change queues; without it the caller's own seek replaces that one.
function restoreHardware(untilShown: boolean): Promise<void> {
  const original = swappedFrom;
  swappedFrom = null;
  resumedSinceSwap = false;
  if (!original) return Promise.resolve();
  const settled = untilShown ? waitPlaybackSettled(STEP_TIMEOUT_MS) : null;
  const done = setProperty('file-local-options/hwdec', original)
    .catch(() => {})
    .then(() => settled ?? undefined);
  if (untilShown) {
    restoring = done.finally(() => {
      restoring = null;
    });
  }
  return done;
}

/// The reversal buffer to ask for, or null when this step should stay native.
async function reverseBudgetFor(f: FileState, here: number): Promise<number | null> {
  if (!frameStep.enabled || f.slow !== true || f.broken || !f.probe) return null;
  // One wait for the step, however many probes it takes.
  const deadline = new Promise<undefined>((r) => setTimeout(r, PROBE_WAIT_MS));
  const answered = (p: Promise<GopProbe | null>) => Promise.race([p, deadline]);
  probing = true;
  let gop: GopProbe | null | undefined;
  try {
    gop = await answered(f.probe);
    // After a seek, or a walk back out of its groups, the file's probe describes others.
    if (gop && !probeCovers(gop, here)) {
      f.probe = probeFile(f, here);
      gop = await answered(f.probe);
    }
  } finally {
    probing = false;
  }
  if (gop === undefined || (gop && !probeCovers(gop, here))) return null;
  // The step has not unpaused mpv yet, so playing now is a resume of somebody else's (the room, a
  // remote): no moment to turn. Read afresh, since its event may still be on the way.
  if ((await getProperty('pause', 'flag').catch(() => true)) === false) return null;
  const decoder = await getProperty('hwdec-current', 'string').catch(() => null);
  const graph = await getProperty('lavfi-complex', 'string').catch(() => null);
  const [w, h, bpp, rate] = await Promise.all([
    fresh('video-params/w'),
    fresh('video-params/h'),
    fresh('video-params/average-bpp'),
    fps(),
  ]);
  const need =
    gop && w && h && bpp && rate
      ? reversalNeed({ w, h, bpp, fps: rate }, groupSpan(gop, player.duration))
      : null;
  const budget = reversalBudget(gop?.ram ?? 0);
  const go = shouldReverse({
    enabled: frameStep.enabled,
    slow: f.slow,
    broken: f.broken,
    onDisk: !!gop && stretchOnDisk(f, ...reverseStretch(f, here)),
    abLoop: player.loopA !== null && player.loopB !== null,
    audioGraph: !!graph,
    software: !decoder || decoder === 'no',
    need,
    budget,
  });
  if (go) f.sized = gop;
  return go ? budget : null;
}

async function enterReverse(f: FileState, here: number, frame: number, budget: number, mine: number) {
  // An unpause until the turn is written is somebody else's resume (`frameStepNotePause`).
  probing = true;
  let playing = false;
  let sized = false;
  try {
    // Refused, backward decoding would run on mpv's default buffer, which the plan did not size.
    sized = await setProperty('file-local-options/video-reversal-buffer', String(budget)).then(
      () => true,
      () => false,
    );
    if (sized) await silenceTrack(f, mine);
    if (sized && !lost(f, mine)) playing = (await getProperty('pause', 'flag').catch(() => true)) === false;
  } finally {
    probing = false;
  }
  // Something ended the session meanwhile: no turn, and the track switched off above comes back. On
  // the same file only: a new one has its own.
  if (lost(f, mine) || !frameStep.enabled || playing) {
    if (file === f) await restoreTrack();
    return;
  }
  if (!sized) {
    await nativeBack(f, here);
    return;
  }
  const settled = waitPlaybackSettled(ENTER_TIMEOUT_MS);
  // The turn is an exact seek to the current position, decoded backward; the step proper follows.
  // Marked before the write, so a switch turned off meanwhile turns it back.
  frameStep.reverse = true;
  const turned = await setProperty('file-local-options/play-direction', 'backward').then(
    () => true,
    () => false,
  );
  if (!turned) {
    // mpv is still forward and no seek is coming: stepping as if backward would go the wrong way.
    frameStep.reverse = false;
    if (file === f) await restoreTrack();
    if (lost(f, mine)) return;
    await nativeBack(f, here);
    return;
  }
  await settled;
  if (lost(f, mine)) return;
  const landed = await fresh('time-pos');
  if (lost(f, mine)) return;
  if (!landedRight(here, landed, frame)) {
    await abandonReverse(f, here, mine);
    return;
  }
  await reverseStep(f, here, frame, mine);
}

/**
 * Switch the audio track off for backward decoding, for the rest of the session. mpv decodes audio
 * backward too, which makes the entry three times slower and some steps skip frames; the steps are
 * muted anyway. It stays off for the forward steps after the turn, because giving it back is a seek
 * that undoes a step, and comes back where the session ends (`restoreTrack`).
 */
async function silenceTrack(f: FileState, mine: number) {
  if (audioFrom !== null) return;
  const aid = await getProperty('aid', 'string').catch(() => null);
  if (!aid || aid === 'no' || lost(f, mine)) return;
  // Saved before the write, so a new file arriving during it clears it with the rest
  // (`frameStepFileChanged`).
  audioFrom = aid;
  await setProperty('file-local-options/aid', 'no').catch(() => {});
}

/**
 * Give the audio track back, only once mpv is turned forward: selecting a track queues a seek to
 * the current position, and while mpv decodes backward that seek lands on the next keyframe. Every
 * caller turns first.
 */
async function restoreTrack() {
  // A turn mpv refused.
  if (frameStep.reverse) return;
  const aid = audioFrom;
  if (!aid) return;
  // Kept until mpv takes it, so a refused write is tried again at the next clean-up.
  const taken = await setProperty('file-local-options/aid', aid).then(
    () => true,
    () => false,
  );
  if (taken && audioFrom === aid) audioFrom = null;
}

/// Turn forward for a seek or a play of the viewer's, and fail if mpv refused: it would run it
/// backward. The next one tries again.
async function turnedForward() {
  await leaveReverse(false);
  if (frameStep.reverse) throw new Error('mpv refused to turn forward');
}

/// Backward, a step in the playing direction is a step back in time, out of the decoded group.
async function reverseStep(f: FileState, here: number, frame: number, mine: number) {
  await command('frame-step', [1, 'mute']).catch(() => {});
  await waitMovedFrom(here, STEP_TIMEOUT_MS);
  if (lost(f, mine)) return;
  const landed = await fresh('time-pos');
  if (landedRight(here - frame, landed, frame)) return;
  // Not moved at all on a torrent still downloading is the network, not the file: backward decoding
  // stays available for later.
  if (landed === here && f.disk && !f.disk.complete) {
    await leaveReverse(false);
    return;
  }
  await abandonReverse(f, here - frame, mine);
}

/// The buffer overflowed or the file does not decode backward: go forward, put the picture where
/// the step should have landed, and stop trying on this file.
async function abandonReverse(f: FileState, target: number, mine: number) {
  f.broken = true;
  console.warn('frame step: backward decoding misbehaved here, stepping natively');
  await leaveReverse(false);
  // Only on this file, and not backward after a turn mpv refused.
  if (lost(f, mine) || frameStep.reverse) return;
  const settled = waitPlaybackSettled(STEP_TIMEOUT_MS);
  await command('seek', [Math.max(0, target), 'absolute+exact']).catch(() => {});
  await settled;
}

/// Turn mpv forward again. Resolves once the turn is queued, or, with `untilShown`, once its seek
/// has landed: a forward step sent before that is undone by it.
function leaveReverse(untilShown: boolean): Promise<void> {
  if (!frameStep.reverse) return leaving ?? Promise.resolve();
  frameStep.reverse = false;
  const settled = untilShown ? waitPlaybackSettled(STEP_TIMEOUT_MS) : null;
  // Refused, mpv is still backward: the next clean-up (a play, a seek, a resume, a step) tries
  // again.
  leaving = setProperty('file-local-options/play-direction', 'forward')
    .then(
      () => settled ?? undefined,
      () => {
        frameStep.reverse = true;
      },
    )
    .finally(() => {
      leaving = null;
    });
  return leaving;
}

/**
 * Before any seek of the viewer's: bring mpv forward and give the decoder back, before the seek is
 * sent. The turn queues an exact seek of its own, which would replace the viewer's. Null when there
 * is nothing to wait for, so callers stay synchronous outside a stepping session.
 */
export function frameStepBeforeSeek(): Promise<void> | null {
  session++;
  if (!frameStep.reverse && !leaving && audioFrom === null && (swappedFrom === null || !player.paused)) {
    return null;
  }
  if (busy) {
    // Mid-step: turn forward so the seek is not lost, and leave the decoder and the audio track,
    // which the step is still using, to the end of the session.
    superseded = true;
    if (!frameStep.reverse && !leaving) return null;
    return turnedForward();
  }
  return (async () => {
    await turnedForward();
    await restoreTrack();
    // Paused, the seek that follows replaces the one the change queues. Playing, the decoder waits
    // for the next pause.
    if (swappedFrom !== null && player.paused) await restoreHardware(false);
  })();
}

/**
 * Before playback resumes through our own controls (`togglePlayback`), while mpv is still paused,
 * the one moment the decoder can change: turn forward, give the decoder back, and wait for the seek
 * that queues. A resume that does not come through here (the room, the end of a cast) gives it back
 * at the next pause.
 */
export function frameStepBeforePlay(): Promise<void> | null {
  session++;
  if (!frameStep.reverse && !leaving && swappedFrom === null && audioFrom === null) return null;
  return (async () => {
    if (restoring) await restoring;
    const hardware = swappedFrom !== null;
    // Before the commands, so the restart they cause cannot slip past.
    const settled = hardware ? waitPlaybackSettled(STEP_TIMEOUT_MS) : null;
    await turnedForward();
    await restoreTrack();
    if (hardware) {
      await restoreHardware(false);
      await settled;
    }
  })();
}

/// Counts the choices of an audio track: only the newest one may give the old track back.
let audioChoices = 0;

/**
 * Before an audio track is chosen in the middle of a session: the track switched off for stepping is not given
 * back over the choice, and mpv is turned forward first, for the reason in `restoreTrack`. Null when there is
 * nothing to wait for; otherwise resolves to what gives the old track back, for a choice mpv refuses.
 */
export function frameStepBeforeAudio(): Promise<() => Promise<void>> | null {
  const choice = ++audioChoices;
  if (!frameStep.reverse && !leaving && audioFrom === null) return null;
  session++;
  const was = audioFrom;
  const load = loads;
  audioFrom = null;
  return leaveReverse(false).then(() => async () => {
    if (load !== loads || choice !== audioChoices || audioFrom !== null) return;
    audioFrom = was;
    await restoreTrack();
  });
}

/// A new file: mpv has already put the file-local options back.
export function frameStepFileChanged() {
  session++;
  loads++;
  frameStep.reverse = false;
  swappedFrom = null;
  audioFrom = null;
  resumedSinceSwap = false;
  backRun = 0;
  file = null;
}

/// From the bridge's `pause`.
export function frameStepNotePause() {
  if (player.paused) {
    // Our own steps pause mpv too; only a pause after playback ran counts.
    if (!stepping && !busy && resumedSinceSwap && swappedFrom !== null) void restoreHardware(true);
    return;
  }
  // A forward step unpauses mpv for one frame, and the event may land just after the step. A step
  // waiting for the probe has sent nothing yet, so that unpause is a resume.
  if (stepping && !probing) return;
  const sinceStep = performance.now() - lastStepEnd;
  if (sinceStep < OWN_FLICKER_MS) {
    setTimeout(() => {
      if (!player.paused && !stepping) resumed();
    }, OWN_FLICKER_MS - sinceStep);
    return;
  }
  resumed();
}

/// From the bridge's `playback-restart`: a seek of somebody else's (a chapter, the room, the end of
/// a cast) landed while mpv was going backward.
export function frameStepNoteRestart() {
  if (frameStep.reverse && !stepping) void leaveReverse(false);
}

/// Playback runs again without `frameStepBeforePlay`: turned forward here, and the decoder stays in
/// software until the next pause.
function resumed() {
  session++;
  backRun = 0;
  // Turned first, for the reason in `restoreTrack`.
  void leaveReverse(false).then(restoreTrack);
  if (swappedFrom !== null) resumedSinceSwap = true;
}
