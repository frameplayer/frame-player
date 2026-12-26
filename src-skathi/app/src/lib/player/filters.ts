/**
 * The two labeled filters the player owns, volume leveling (`@fpnorm`) and the macOS SDR color mode
 * (`@fpsdr`), and which options the viewer's own mpv.conf set: anything the player would set steps
 * aside for those.
 */

import { command } from '$host/mpv';

import { IS_MAC } from '../platform';
import { player, type SdrColor } from './state.svelte';

// ---- Volume normalization -------------------------------------------------

// The stored key keeps its British spelling: renamed, it would reset the setting of every existing
// installation.
const NORMALIZE_KEY = 'frameplayer.normalise';

/**
 * Night mode: even out quiet dialogue against loud effects. Labeled, so it can be removed without
 * touching an `af` line of the viewer's mpv.conf; kept in localStorage, because writing `af` to
 * mpv.conf would replace their filter chain. The state is ours: `af` reads back in mpv's own
 * escaping.
 *
 * The parameters are dynaudnorm's frame length, gaussian window and target peak: gentle enough that
 * music does not pump.
 */
const NORMALIZE_FILTER = '@fpnorm:lavfi=[dynaudnorm=f=250:g=15:p=0.9]';

export function loadNormalize(): boolean {
  return localStorage.getItem(NORMALIZE_KEY) === 'on';
}

export function applyNormalize(on: boolean) {
  player.normalize = on;
  // `af remove` on a filter that is not there is harmless.
  void command('af', [on ? 'add' : 'remove', on ? NORMALIZE_FILTER : '@fpnorm']).catch(() => {});
  try {
    localStorage.setItem(NORMALIZE_KEY, on ? 'on' : 'off');
  } catch {
    // the choice will not survive a restart
  }
}

// ---- SDR color (macOS) ----------------------------------------------------

const SDR_COLOR_KEY = 'frameplayer.sdrcolor';

/**
 * "As in the system": draw BT.709 the way QuickTime does, whose mid-gray is 140 of 255 where mpv's
 * is 129. AVFoundation decodes with a pure power of ~1.961 and encodes with the sRGB curve
 * (docs/sdr-color.md). The four values matched it to about one level:
 *
 * - `format=gamma=gamma2.2` re-labels the source as a pure power, so that
 * - `gamma-factor` 2.2/1.961 turns it into 1.961;
 * - `target-trc=srgb` encodes the result with the curve the display expects,
 * - which mpv 0.41 treats as a pure 2.2 unless `treat-srgb-as-power22=no`.
 *
 * **No ICC profile**: the layer already goes through ColorSync as sRGB, and `icc-profile-auto`
 * would color-manage the picture twice and desaturate the primaries.
 */
const SDR_COLOR_FILTER = '@fpsdr:format=gamma=gamma2.2';
const SDR_COLOR_OPTIONS: Record<string, [on: string, off: string]> = {
  'gamma-factor': ['1.1218765935747068', '1'],
  'target-trc': ['srgb', 'auto'],
  'treat-srgb-as-power22': ['no', 'auto'],
};

/// Keys of the viewer's mpv.conf that mpv accepted; empty when it refused the file.
let userConfKeys = new Set<string>();

/// Anything the player would set on its own initiative steps aside for such an option.
export function isUserConfKey(name: string): boolean {
  return userConfKeys.has(name);
}

/// For the issue report. Names only: a value may be a path.
export function userConfOptionNames(): string[] {
  return [...userConfKeys].sort();
}

/// Set once mpv has accepted the viewer's mpv.conf.
export function setUserConfKeys(keys: Set<string>) {
  userConfKeys = keys;
}

/// What is in force in mpv. Ours: `vf` answers in its own form, and the three options may be the
/// viewer's. `null`: mpv was made again since it was on, so the next decision is sent whole.
let sdrColorActive: boolean | null = false;
/// The last (mode, transfer) pair decided on: the 1 s sweep re-reports the transfer.
let sdrColorDecided = '';

/// mpv goes (`unloadPlayer`): the next one may have other mpv.conf lines in force.
export function forgetSdrColor() {
  sdrColorDecided = '';
  if (sdrColorActive) sdrColorActive = null;
}

export function loadSdrColor(): SdrColor {
  try {
    return localStorage.getItem(SDR_COLOR_KEY) === 'system' ? 'system' : 'mpv';
  } catch {
    return 'mpv';
  }
}

/**
 * Switch the SDR color mode, at once: every part of it is a runtime property, on a paused frame
 * too.
 */
export function applySdrColor(mode: SdrColor) {
  player.sdrColor = mode;
  try {
    localStorage.setItem(SDR_COLOR_KEY, mode);
  } catch {
    // the choice will not survive a restart
  }
  syncSdrColor();
}

/**
 * Put mpv in the state the mode and the current file call for. Only what mpv reads as `bt.1886` is
 * touched: every SDR video transfer, and its guess for a video that declares none. An RGB image
 * (`srgb`) is left alone, and so are PQ and HLG, which the filter would re-label as SDR.
 *
 * With no video whatever is in force stays, so going to the next episode does not flash the other
 * curve.
 */
export function syncSdrColor() {
  if (!IS_MAC || !player.ready) return;
  const mode = player.sdrColor;
  const trc = player.sourceTransfer;
  if (mode === 'system' && trc === null) return;
  const key = `${mode}|${trc}`;
  if (key === sdrColorDecided) return;
  sdrColorDecided = key;
  const want = mode === 'system' && trc === 'bt.1886';
  if (want === sdrColorActive) return;
  sdrColorActive = want;
  for (const [name, [on, off]] of Object.entries(SDR_COLOR_OPTIONS)) {
    if (userConfKeys.has(name)) continue;
    void command('set', [name, want ? on : off]).catch(() => {});
  }
  // `vf remove` on a filter that is not there is harmless.
  void command('vf', [want ? 'add' : 'remove', want ? SDR_COLOR_FILTER : '@fpsdr']).catch(() => {});
}
