/**
 * The commands that drive playback. Toggles go through `cycle` and delays through `add`: the
 * mirrors go stale.
 */

import { command, getProperty, setProperty } from '$host/mpv';

import { formatTime } from '../format';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { SPEED_MAX, SPEED_MIN, clampSpeed } from '../speed';
import { resyncState, volumeSetpoint } from './mirrors';
import { player, type LoopMode } from './state.svelte';

/// Amplification ceiling, in percent: above 100 the player can clip, so it stays well short of
/// mpv's 1000.
export const VOLUME_MAX = 200;

/// Where the volume stops with amplification off: the file's own level.
export const VOLUME_UNITY = 100;

const AMPLIFY_KEY = 'frameplayer.amplify';

/** Whether the volume may go past 100. On unless the viewer turned it off. */
export function loadAmplify(): boolean {
  return localStorage.getItem(AMPLIFY_KEY) !== 'off';
}

/** The ceiling the keys, the wheel and mpv itself are held to right now. */
export function volumeCeiling(): number {
  return player.amplify ? VOLUME_MAX : VOLUME_UNITY;
}

/**
 * Allow or forbid amplification. The slider stops at 100 either way; this holds the keys and the
 * wheel, and `volume-max` any other `add volume`. The volume comes down first: lowering
 * `volume-max` does not lower a volume above it.
 */
export function applyAmplify(on: boolean) {
  player.amplify = on;
  if (!on && player.volume > VOLUME_UNITY) setVolume(VOLUME_UNITY);
  void setProperty('volume-max', volumeCeiling()).catch(() => {});
  try {
    localStorage.setItem(AMPLIFY_KEY, on ? 'on' : 'off');
  } catch {
    // the choice will not survive a restart
  }
}

/// Step for the subtitle/audio delay nudges, in seconds. mpv's own is the same.
export const DELAY_STEP = 0.1;

// ---- Playback -------------------------------------------------------------

/** Play/pause. Restarts from the beginning when the file has already ended. */
export async function togglePause() {
  if (!player.hasFile) return;
  // A fresh read rather than the mirror: it decides between "resume" and "start over".
  const eof = (await getProperty('eof-reached', 'flag').catch(() => false)) ?? false;
  if (eof) {
    await command('seek', [0, 'absolute']);
    await setProperty('pause', false);
  } else {
    await command('cycle', ['pause']);
  }
  void resyncState();
}

export function setVolume(v: number): number {
  const clamped = Math.max(0, Math.min(volumeCeiling(), Math.round(v)));
  // At once in the mirror: the slider and the next key step read it (`volumeSetpoint`).
  player.volume = clamped;
  volumeSetpoint.sent(clamped, performance.now());
  void setProperty('volume', clamped);
  localStorage.setItem('frameplayer.volume', String(clamped));
  return clamped;
}

/**
 * Mute, as a `cycle` and never the mirror's opposite, which may be stale. Not while the sound is a
 * bitstream to a receiver: mpv's mute and volume act on decoded audio only.
 */
export async function toggleMute() {
  const out = await getProperty('audio-out-params/format', 'string').catch(() => null);
  if (out?.startsWith('spdif')) {
    showOsd(t('osd.volume_spdif'));
    return;
  }
  const was = await getProperty('mute', 'flag').catch(() => player.muted);
  await command('cycle', ['mute']).catch(() => {});
  showOsd(t(was ? 'osd.sound_on' : 'osd.sound_off'));
}

/**
 * Sound back on, because the volume was just raised: a muted player shows its bar at zero, and the
 * bar would snap back. An absolute write, so a stale mirror costs nothing.
 */
export function unmute() {
  if (!player.muted) return;
  // At once in the mirror too, or the first moves of a drag up draw the bar at zero.
  player.muted = false;
  void setProperty('mute', false);
}

// ---- Repeat ---------------------------------------------------------------

const LOOP_KEY = 'frameplayer.loop';

/**
 * The stored mode. `inf` is the old two-state key's choice to repeat the file; no key means never
 * touched, and is off, or a file would never reach its end.
 */
export function loadLoopMode(): LoopMode {
  const saved = localStorage.getItem(LOOP_KEY);
  if (saved === 'off' || saved === 'all' || saved === 'one') return saved;
  if (saved === 'inf') return 'one';
  return 'off';
}

/// mpv options for a mode. `loop-playlist` restarts a one-entry playlist, so a single file is no
/// special case.
export function loopOptions(mode: LoopMode): { 'loop-file': string; 'loop-playlist': string } {
  return {
    'loop-file': mode === 'one' ? 'inf' : 'no',
    'loop-playlist': mode === 'all' ? 'inf' : 'no',
  };
}

export function applyLoopMode(mode: LoopMode) {
  player.loopMode = mode;
  const opts = loopOptions(mode);
  void setProperty('loop-file', opts['loop-file']).catch(() => {});
  void setProperty('loop-playlist', opts['loop-playlist']).catch(() => {});
  try {
    localStorage.setItem(LOOP_KEY, mode);
  } catch {
    // the choice will not survive a restart
  }
}

/// off → all → one → off, the order every music service uses.
export function cycleLoop() {
  const next: LoopMode =
    player.loopMode === 'off' ? 'all' : player.loopMode === 'all' ? 'one' : 'off';
  applyLoopMode(next);
  showOsd(t(next === 'off' ? 'osd.loop_off' : next === 'all' ? 'osd.loop_all' : 'osd.loop_one'));
}

/// The speed without the popup, for a caller that raises one of its own.
export function applySpeed(value: number): number {
  const next = clampSpeed(value);
  void setProperty('speed', next);
  return next;
}

/// Returns what it settled on, for a caller that reports the change (`playback.setSpeed` tells a
/// room).
export function setSpeed(value: number): number {
  const next = applySpeed(value);
  showOsd(t('osd.speed', { value: next }), { progress: (next - SPEED_MIN) / (SPEED_MAX - SPEED_MIN) });
  return next;
}

// ---- Subtitle / audio delay ----------------------------------------------
// `add` rather than `set`: mpv owns the value, and the mirror can be stale.

/**
 * Half of the last digit shown: what the readout rounds to zero is zero. mpv's `add` is floating
 * point, and ten steps forward and ten back leave 2.8e-17, which would keep the reset button on and
 * be stored as a delay.
 */
const DELAY_EPSILON = 0.005;

export function delayIsZero(seconds: number): boolean {
  return Math.abs(seconds) < DELAY_EPSILON;
}

/// mpv's value as the player shows and stores it.
export function roundDelay(seconds: number): number {
  return delayIsZero(seconds) ? 0 : Math.round(seconds * 100) / 100;
}

export function formatDelay(seconds: number): string {
  const rounded = roundDelay(seconds);
  return t('osc.delay_value', { value: (rounded > 0 ? '+' : '') + rounded.toFixed(2) });
}

function delayOsd(kind: 'sub' | 'audio', value: number) {
  showOsd(
    t(kind === 'sub' ? 'osd.sub_delay' : 'osd.audio_delay', {
      value: (value > 0 ? '+' : '') + (Math.round(value * 100) / 100).toFixed(2),
    }),
  );
}

/// `base` is the part of mpv's value that is not this delay's: the output device's offset inside
/// `audio-delay` (tracks.svelte.ts). The popup leaves it out and a reset goes back to it.
export function nudgeDelay(kind: 'sub' | 'audio', delta: number, base = 0) {
  if (!player.hasFile) return;
  void command('add', [kind === 'sub' ? 'sub-delay' : 'audio-delay', delta]).catch(() => {});
  // Ahead of mpv's report, so the popup does not lag a step behind.
  delayOsd(kind, (kind === 'sub' ? player.subDelay : player.audioDelay) - base + delta);
}

export function resetDelay(kind: 'sub' | 'audio', base = 0) {
  void setProperty(kind === 'sub' ? 'sub-delay' : 'audio-delay', base);
  delayOsd(kind, 0);
}

// ---- A–B loop -------------------------------------------------------------

/**
 * One key: mark the start, mark the end, clear. mpv loops the segment by itself; B is refused
 * before A, because mpv would accept the pair and never loop.
 *
 * Both marks are placed by mpv's own `ab-loop`, never from `player.timePos`: mpv arms the loop only
 * if the position is not past B, and the mirror is a little behind. What the mirrors are given here
 * is a placeholder until mpv reports the marks.
 */
export function cycleAbLoop() {
  if (!player.hasFile) return;
  if (player.loopA === null) {
    const at = player.timePos;
    void command('ab-loop', []).catch(() => {});
    player.loopA = at;
    showOsd(t('osd.ab_a', { time: formatTime(at) }));
    return;
  }
  if (player.loopB === null) {
    const at = player.timePos;
    // A is mpv's exact position and this a mirror of it: paused on A they may differ by a rounding.
    if (at - player.loopA < 0.001) {
      showOsd(t('osd.ab_after_a'));
      return;
    }
    void command('ab-loop', []).catch(() => {});
    player.loopB = at;
    showOsd(t('osd.ab_on', { time: formatTime(at - player.loopA) }));
    return;
  }
  clearAbLoop();
}

export function clearAbLoop() {
  if (player.loopA === null && player.loopB === null) return;
  void command('set', ['ab-loop-a', 'no']).catch(() => {});
  void command('set', ['ab-loop-b', 'no']).catch(() => {});
  player.loopA = null;
  player.loopB = null;
  showOsd(t('osd.ab_off'));
}

// ---- Picture geometry -----------------------------------------------------

/// Whether the viewer has touched any of it. These are global mpv options and outlive the file, so
/// they are reset at the next, but only if we changed them: the reset would overwrite a line of the
/// viewer's mpv.conf.
let pictureTouched = false;

/// mpv reports an override as a decimal (`4:3` reads back as 1.333333), so it is compared as a
/// number.
export const ASPECT_AUTO = '-2';

/// Repeat state, named for the context menu and the control bar's tooltip.
export const LOOP_LABEL = { off: 'loop.off', all: 'loop.all', one: 'loop.one' } as const;

export type PictureProp = 'video-rotate' | 'video-aspect-override' | 'panscan' | 'video-crop';

export function setPicture(prop: PictureProp, value: string) {
  pictureTouched = true;
  void command('set', [prop, value]).catch(() => {});
}

/// Drop the loop when the file changes: mpv keeps the points across a load.
export function resetAbLoop() {
  if (player.loopA === null && player.loopB === null) return;
  void command('set', ['ab-loop-a', 'no']).catch(() => {});
  void command('set', ['ab-loop-b', 'no']).catch(() => {});
  player.loopA = null;
  player.loopB = null;
}

export function resetPicture() {
  if (!pictureTouched) return;
  pictureTouched = false;
  void command('set', ['video-rotate', '0']).catch(() => {});
  void command('set', ['video-aspect-override', ASPECT_AUTO]).catch(() => {});
  void command('set', ['panscan', '0']).catch(() => {});
  void command('set', ['video-crop', '']).catch(() => {});
}
