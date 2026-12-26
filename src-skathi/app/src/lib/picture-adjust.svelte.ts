/**
 * Brightness, contrast, saturation, gamma and hue: mpv's equalizer. Hue rotates
 * the chroma planes (-100..100 is ±180°), so an RGB source does not respond.
 *
 * **Three scopes: this file, its playlist (the key the folder track memory uses),
 * every file; the narrowest that has something wins.** A change in the panel is
 * written back where the values came from, "this file" with nothing stored.
 * Moving to a scope that holds other values is a question (`conflict`).
 *
 * **These are options, so they leak into the next file**: every file gets an
 * explicit value for each, zero included, except a key set in the viewer's own
 * mpv.conf. `gamma` composes with the SDR mode's `gamma-factor`.
 */

import { setProperty } from '$host/mpv';

import { adjustScopes, loadAdjustAll, writeAdjust, type Adjust, type AdjustScope } from './history.svelte';
import { joinList, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { isUserConfKey, player } from './player.svelte';

export type { Adjust, AdjustScope };

export const ADJUST_PARAMS = ['brightness', 'contrast', 'saturation', 'gamma', 'hue'] as const;
export type AdjustParam = (typeof ADJUST_PARAMS)[number];

export const ADJUST_SCOPES: readonly AdjustScope[] = ['file', 'folder', 'all'];

/// One press of a hotkey: mpv's own step of 1 takes a held key seconds to show anything.
export const ADJUST_KEY_STEP = 2;

/// A slider fires on every pixel of a drag; only where it stops is written down.
const WRITE_MS = 400;

export const ZERO: Adjust = { brightness: 0, contrast: 0, saturation: 0, gamma: 0, hue: 0 };

export function isZero(a: Adjust | null): boolean {
  return !a || ADJUST_PARAMS.every((k) => !a[k]);
}

function same(a: Adjust | null, b: Adjust | null): boolean {
  return ADJUST_PARAMS.every((k) => (a?.[k] ?? 0) === (b?.[k] ?? 0));
}

class PictureAdjust {
  /// What is in force on the file playing now.
  values = $state<Adjust>({ ...ZERO });
  /// Where `values` came from, and where a change in the panel goes.
  scope = $state<AdjustScope>('file');
  /// Whether this file has a record in `scope`. When false it shows zeros from nowhere, and a change
  /// of the global values reaches it although the panel says "file".
  stored = $state(false);
  /// A link has no playlist scope to offer.
  hasFolder = $state(true);
  /// The values for every file, which the settings sheet edits with nothing playing too.
  global = $state<Adjust | null>(loadAdjustAll());
  /// A scope that already holds different values, waiting for the viewer to say which set survives.
  conflict = $state<{ scope: AdjustScope; theirs: Adjust } | null>(null);

  get changed(): boolean {
    return !isZero(this.values);
  }

  /// This file shows the global values, so editing them in the settings repaints it.
  get followsGlobal(): boolean {
    return this.scope === 'all' || !this.stored;
  }
}

export const adjust = new PictureAdjust();

/// Writes waiting for a drag to settle. A file change flushes them, so a late correction is neither
/// lost nor written against the wrong source.
let pending: { path: string; scope: AdjustScope; values: Adjust } | null = null;
let pendingGlobal: Adjust | null | undefined;
let writeTimer: ReturnType<typeof setTimeout> | undefined;

function send(values: Adjust) {
  for (const k of ADJUST_PARAMS) {
    if (isUserConfKey(k)) continue;
    void setProperty(k, values[k]).catch(() => {});
  }
}

/**
 * Store `values` in `scope`, or clear it when that changes nothing. All zeros is
 * a record only when a broader scope would otherwise show through.
 */
function write(path: string, scope: AdjustScope, values: Adjust) {
  if (scope === 'all') {
    writeGlobal(values);
    return;
  }
  const s = adjustScopes(path);
  const beneath = scope === 'file' ? (s.folder ?? s.all) : s.all;
  writeAdjust(path, scope, isZero(values) && isZero(beneath) ? null : { ...values });
}

function writeGlobal(values: Adjust) {
  const next = isZero(values) ? null : { ...values };
  adjust.global = next;
  writeAdjust('', 'all', next);
}

function flush() {
  clearTimeout(writeTimer);
  if (pending) write(pending.path, pending.scope, pending.values);
  if (pendingGlobal !== undefined) writeGlobal(pendingGlobal ?? ZERO);
  pending = null;
  pendingGlobal = undefined;
}

function writeSoon() {
  const path = player.filePath;
  if (!path) return;
  if (adjust.scope === 'all') {
    pendingGlobal = { ...adjust.values };
    adjust.global = isZero(adjust.values) ? null : { ...adjust.values };
  } else {
    pending = { path, scope: adjust.scope, values: { ...adjust.values } };
    adjust.stored = true;
  }
  clearTimeout(writeTimer);
  writeTimer = setTimeout(flush, WRITE_MS);
}

/// Put this file's values in force, on `file-loaded`.
export function restoreAdjust() {
  flush();
  adjust.conflict = null;
  const path = player.filePath;
  if (!path) return;
  const s = adjustScopes(path);
  adjust.hasFolder = s.hasFolder;
  adjust.global = s.all;
  const [scope, values, stored]: [AdjustScope, Adjust, boolean] = s.file
    ? ['file', s.file, true]
    : s.folder
      ? ['folder', s.folder, true]
      : s.all
        ? ['all', s.all, true]
        : ['file', ZERO, false];
  adjust.scope = scope;
  adjust.stored = stored;
  adjust.values = { ...ZERO, ...values };
  send(adjust.values);
}

function clamp(value: number): number {
  return Math.max(-100, Math.min(100, Math.round(value)));
}

export function setAdjust(k: AdjustParam, value: number) {
  if (!player.hasFile) return;
  const v = clamp(value);
  if (adjust.values[k] === v) return;
  adjust.conflict = null;
  adjust.values[k] = v;
  if (!isUserConfKey(k)) void setProperty(k, v).catch(() => {});
  writeSoon();
}

/**
 * Edit the values for every file, from the settings sheet. What plays is
 * repainted only if it follows them; a file showing nothing starts to from the
 * first change, as the next file opened would.
 */
export function setGlobalAdjust(k: AdjustParam, value: number) {
  const v = clamp(value);
  const next = { ...(adjust.global ?? ZERO), [k]: v };
  if (same(next, adjust.global)) return;
  adjust.global = isZero(next) ? null : next;
  pendingGlobal = adjust.global;
  if (player.hasFile && adjust.followsGlobal) {
    adjust.conflict = null;
    adjust.scope = 'all';
    adjust.stored = !isZero(next);
    adjust.values = { ...next };
    if (!isUserConfKey(k)) void setProperty(k, v).catch(() => {});
  }
  clearTimeout(writeTimer);
  writeTimer = setTimeout(flush, WRITE_MS);
}

export function resetGlobalAdjust() {
  for (const k of ADJUST_PARAMS) setGlobalAdjust(k, 0);
  flush();
}

export function adjustLabel(k: AdjustParam): string {
  return t(`adj.${k}`);
}

/// The inline style `input.bipolar` fills itself from.
export function bipolarFill(v: number): string {
  const pos = (v + 100) / 2;
  return `--lo: ${Math.min(50, pos)}%; --hi: ${Math.max(50, pos)}%`;
}

export function signed(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

/// "Яркость +10, Гамма −5": what a set of values changes.
export function describeAdjust(a: Adjust): string {
  return joinList(ADJUST_PARAMS.filter((k) => a[k]).map((k) => `${adjustLabel(k)} ${signed(a[k])}`));
}

export function nudgeAdjust(k: AdjustParam, delta: number) {
  if (!player.hasFile) return;
  setAdjust(k, adjust.values[k] + delta);
  const v = adjust.values[k];
  showOsd(adjustLabel(k), { sub: signed(v), progress: (v + 100) / 200 });
}

export function resetAdjust() {
  if (!player.hasFile) return;
  adjust.conflict = null;
  adjust.values = { ...ZERO };
  send(adjust.values);
  writeSoon();
  flush();
  showOsd(t('adj.reset_done'));
}

/**
 * Move the values in force to another scope. A target that holds different values
 * raises `conflict`, and `resolveAdjustConflict` finishes the move. Widening
 * clears this source's narrower records, or they would override what was just
 * made general.
 */
export function setAdjustScope(scope: AdjustScope) {
  const path = player.filePath;
  if (!path) return;
  if (scope === adjust.scope) {
    adjust.conflict = null;
    return;
  }
  if (scope === 'folder' && !adjust.hasFolder) return;
  flush();
  const s = adjustScopes(path);
  const theirs = s[scope];
  if (theirs && !same(theirs, adjust.values)) {
    adjust.conflict = { scope, theirs: { ...ZERO, ...theirs } };
    return;
  }
  moveTo(path, scope, adjust.values);
}

/// `mine`: the values on screen go to the target scope. `theirs`: this source
/// gives up its own and takes what the target holds.
export function resolveAdjustConflict(keep: 'mine' | 'theirs') {
  const path = player.filePath;
  const c = adjust.conflict;
  adjust.conflict = null;
  if (!path || !c) return;
  if (keep === 'theirs') {
    adjust.values = { ...c.theirs };
    send(adjust.values);
  }
  moveTo(path, c.scope, adjust.values);
}

function moveTo(path: string, scope: AdjustScope, values: Adjust) {
  adjust.conflict = null;
  adjust.scope = scope;
  if (scope !== 'file') writeAdjust(path, 'file', null);
  if (scope === 'all') writeAdjust(path, 'folder', null);
  write(path, scope, values);
  adjust.stored = !!adjustScopes(path)[scope];
}

/// A question not answered goes with the surface that asked it.
export function dismissAdjustConflict() {
  adjust.conflict = null;
}
