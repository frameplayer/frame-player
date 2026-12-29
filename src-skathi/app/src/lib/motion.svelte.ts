/**
 * Smooth motion: frames drawn between the film's own (docs/ROADMAP-v2.md, V2-35), by libmpv's
 * `fpmotion` filter. How many there are is the host's to work out.
 *
 * The filter is the last of the chain, so AnimeJaNai or a driver's upscaler runs for the film's own
 * frames only; the shader upscalers are mpv's drawing and run for all. `upscale.svelte.ts` puts the
 * others in and calls `applyMotion` after them.
 */

import { command, getProperty, setProperty } from '$host/mpv';
import { motionShow, motionState, motionSupported, onMotionState, type MotionState } from '$host/neural';

import { t } from './i18n.svelte';
import { player } from './player.svelte';

const KEY = 'frameplayer.motion';
export const MOTION_LABEL = 'fpmotion';
const MOTION_FILTER = `@${MOTION_LABEL}:fpmotion`;

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class Motion {
  supported = $state(false);
  on = $state(stored());
  /// What the filter in use is doing; null with none in.
  engine = $state<MotionState | null>(null);
}

export const motion = new Motion();

/// Whether the filter is in mpv's list. Undefined when unknown: a new mpv is given the options the
/// one before it had, `vf` among them.
let sent: boolean | undefined;
/// mpv would not take it: not asked again before the next file or choice.
let refused = false;
/// `interpolation` was on and is off while the filter is in.
let blended: string | null = null;
/// The film has played with the filter since mpv's queue was last emptied, so frames that are not
/// the film's own may be waiting in it.
let mixed = false;
let listening = false;
/// mpv drops the frames drawn: the graphics card has an upscaler to run beside them. The display is
/// given every other one from then on (120 becomes 60), until the load changes (`crowdedBy`).
let crowded = false;
let crowdedBy = '';
/// mpv's count of dropped frames at the last look, and how many looks in a row found too many more.
let dropped: number | null = null;
let bad = 0;

/// Once mpv is up.
export function initMotion() {
  sent = undefined;
  refused = false;
  blended = null;
  mixed = false;
  motion.engine = null;
  motion.supported = false;
  if (listening) return;
  listening = true;
  onMotionState((engine) => {
    motion.engine = engine;
  });
}

/// Asked when mpv is up, and again when AnimeJaNai's files came or went: a Windows without a
/// DirectML of its own has only theirs.
export async function findMotion() {
  motion.supported = await motionSupported().catch(() => false);
}

export function motionForgetRefusal() {
  if (!refused) return;
  refused = false;
  motion.engine = null;
}

/// Say how the film is played: on a change, and now and then for the battery, which the host looks
/// at then.
export function tellMotion() {
  if (!player.paused) mixed = true;
  else {
    dropped = null;
    bad = 0;
  }
  if (sent) motionShow(player.speed, player.paused, crowded);
}

/// Every few seconds: whether mpv keeps up with what is drawn. `load` names what the graphics card
/// has to do besides. One bad stretch is a resize or a start; two are the machine.
export async function watchMotion(load: string) {
  if (load !== crowdedBy) {
    crowdedBy = load;
    dropped = null;
    bad = 0;
    if (crowded) {
      crowded = false;
      tellMotion();
    }
  }
  const e = motion.engine;
  if (!sent || crowded || player.paused || e?.state !== 'running' || !e.rate) {
    dropped = null;
    bad = 0;
    return;
  }
  const now = await getProperty('frame-drop-count', 'int64').catch(() => null);
  if (typeof now !== 'number') return;
  const more = dropped === null ? 0 : now - dropped;
  dropped = now;
  // A fiftieth of three seconds of what is shown.
  bad = more > (e.fps * e.rate * 3) / 50 ? bad + 1 : 0;
  if (bad < 2) return;
  crowded = true;
  tellMotion();
}

/// mpv's own blending of neighboring frames would smear the frames drawn.
async function holdBlending(on: boolean) {
  if (on) {
    const now = await getProperty('interpolation', 'string').catch(() => null);
    if (typeof now !== 'string' || now === 'no') return;
    await setProperty('interpolation', 'no').catch(() => {});
    blended = now;
  } else if (blended) {
    await setProperty('interpolation', blended).then(() => (blended = null), () => {});
  }
}

export function motionBlendingChosen(on: boolean) {
  if (!sent) {
    // Set as chosen already: a restore still owed would bring an older choice back.
    blended = null;
    return;
  }
  blended = on ? 'yes' : null;
  if (on) void setProperty('interpolation', 'no').catch(() => {});
}

/// Another filter is about to be appended, or the files it runs on deleted: ours leaves, to come
/// back after it. Whether it is out.
export async function motionStepAside(): Promise<boolean> {
  if (sent === false || (sent === undefined && !motion.supported)) return true;
  try {
    await command('vf', ['remove', `@${MOTION_LABEL}`]);
    sent = false;
    return true;
  } catch {
    sent = undefined;
    return false;
  }
}

/// A second layer in a track of its own, which mpv adds by time after every filter: the drawn
/// frames would go without it.
function layeredHere(): boolean {
  return player.layeredVideo && player.tracksOf === player.filePath;
}

/// Put the filter in or take it out, after every other filter of ours.
export async function applyMotion(out: boolean) {
  // Not put in before the file's tracks are read: it could be a layered film. Not taken out while
  // the next file's list is on its way either: putting it in again during playback costs seconds of
  // dropped frames. A list that could not be read (null) keeps it out.
  const known = player.tracksOf === player.filePath || (sent === true && player.tracksOf !== null);
  const on = motion.on && motion.supported && player.hasFile && !out && !refused && known && !layeredHere();
  if (on === sent) {
    await holdBlending(on);
    return;
  }
  if (sent === undefined && !motion.supported) return;
  const before = sent;
  sent = on;
  try {
    if (on) {
      motion.engine = null;
      motionShow(player.speed, player.paused, crowded);
      await holdBlending(true);
    }
    await command('vf', on ? ['add', MOTION_FILTER] : ['remove', `@${MOTION_LABEL}`]);
    if (on) motion.engine = motionState();
  } catch (e) {
    sent = before;
    console.warn('smooth motion: mpv refused the filter:', e);
    if (on) {
      refused = true;
      motion.engine = { state: 'failed', fps: 0, rate: null, lines: null, ms: null, error: null };
      await holdBlending(false);
      return;
    }
  }
  if (!sent) {
    if (!refused) motion.engine = null;
    await holdBlending(false);
  }
}

/// Keep the viewer's choice; `upscale.svelte.ts` puts it in force.
export function keepMotion(on: boolean) {
  motion.on = on;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // not kept past this run
  }
}

/// A step forward has to seek: mpv may hold frames that are not the film's own. True once, since on
/// a pause the filter gives only the film's.
export function motionTakeMixed(): boolean {
  const was = !!sent && mixed;
  mixed = false;
  return was;
}

/// The line under the switch. `rtxHdr`: the driver is making the picture HDR, which the engine
/// cannot read.
export function motionStatus(rtxHdr = false): string {
  const e = motion.engine;
  if (!motion.on) return t('motion.about');
  if (layeredHere()) return t('motion.dolby_vision');
  if (e?.state === 'running' && e.rate) {
    return t('motion.active', { from: Math.round(e.fps), to: Math.round(e.fps * e.rate) });
  }
  if (e?.state === 'slow') return t(player.speed > 1 ? 'motion.slow_speed' : 'motion.slow');
  if (e?.state === 'enough') return t('motion.enough');
  if (e?.state === 'format') return t(rtxHdr ? 'motion.rtx_hdr' : 'motion.format');
  if (e?.state === 'dolbyvision') return t('motion.dolby_vision');
  if (e?.state === 'time') return t('motion.no_time');
  if (e?.state === 'failed') return t('motion.failed');
  return t('motion.starting');
}
