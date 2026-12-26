/**
 * Starting a file where the viewer left off, and keeping the seekbar honest while
 * that happens: until mpv has opened the file it has no `duration` and `time-pos`
 * is zero, so the bar borrows both numbers from the history record.
 *
 * mpv's `start` is set before `loadfile`, so that it decodes from the resume point
 * instead of showing frame 0 first. `startPrimed` records it: `applyResume` must
 * then only release the knob.
 */

import { command, setProperty } from '$host/mpv';

import { formatTime } from './format';
import { RESUME_OFFSET, hiddenByRules, positionsLoad } from './history.svelte';
import { t } from './i18n.svelte';
import { isOrNarrows, type Attempt } from './latest';
import { showOsd } from './osd.svelte';
import { player } from './player.svelte';
import { seek } from './seek.svelte';
import { sourceId } from './source';
import { pluginSourceOf } from './plugins/sources';

/// Below this the file was barely started and there is nothing to resume.
const RESUME_FLOOR = 15;

/// How long the knob may be held, for a load that never completes; normally `applyResume` releases it.
const HOLD_CEILING_MS = 8000;

class Resume {
  /// From history, for the file opening now. Null once mpv has its own numbers.
  hint = $state<{ pos: number; dur: number } | null>(null);

  /// What the seekbar divides by, **display only**: mpv's duration, or the remembered one before that.
  /// Seek arithmetic must use `player.duration`.
  barDuration = $derived(player.duration > 0 ? player.duration : (this.hint?.dur ?? 0));
}

export const resume = new Resume();

let holdTimer: ReturnType<typeof setTimeout> | undefined;
/// A place handed over for the next load, by an update's snapshot or by undo (`undo.ts`), for the source
/// `id` alone, and with a `run` for that open alone. `used`: the load it is for went out with it.
type Pending = { pos: number; paused: boolean; id: string; dur?: number; run?: Attempt; used?: boolean };
let pending: Pending | null = null;
/// The load went out with mpv's `start` at the resume position.
let startPrimed = false;

/// Hand over the position to resume `source` from. It outranks the store, whose last write may be five
/// seconds older. `exact` is undo's: that very place, in that open only. Returns what takes it back if
/// nothing was opened after all.
export function setPendingResume(source: string, pos: number, paused: boolean, exact?: { dur: number; run: Attempt }): () => void {
  const mine: Pending = exact
    ? { pos, paused, id: sourceId(source), dur: exact.dur, run: exact.run }
    : { pos: Math.max(0, pos - RESUME_OFFSET), paused, id: sourceId(source) };
  pending = mine;
  return () => {
    if (pending !== mine) return;
    pending = null;
    if (!mine.used) return;
    // `prepareResume` has told mpv already, and the load may not have gone out yet.
    startPrimed = false;
    clearTimeout(holdTimer);
    resume.hint = null;
    seek.value = 0;
    seek.settling = false;
    void setProperty('start', 'none').catch(() => {});
  };
}

/** mpv gave up on the file that was being brought back: opened again by hand, it starts as any other. */
export function resumeLoadFailed() {
  if (pending?.used) pending = null;
}

/** Awaited by the `beforeLoad` hook: `start` is a load-time option and has to land before `loadfile`. */
export async function prepareResume(path: string, run: Attempt) {
  if (pending && (pending.id !== sourceId(path) || (pending.run && !isOrNarrows(run, pending.run)))) pending = null;
  primeResumeKnob(path);
  if (pending) pending.used = true;
  if (pending?.dur) holdKnob(pending.pos, pending.dur);
  const target = pending?.pos ?? resume.hint?.pos;
  startPrimed = target !== undefined;
  await setProperty('start', startPrimed ? String(target) : 'none').catch(() => {});
}

/// The saved position to resume `path` at; none for what the privacy rules do not keep, although one may
/// wait in the store for a decision (a torrent before the torrents' folder is known, history.svelte.ts).
function savedPosition(path: string) {
  const id = sourceId(path);
  return hiddenByRules(id) ? undefined : positionsLoad()[id];
}

/// Where the player's own record starts `path`, or undefined for the beginning.
function savedStart(path: string): { pos: number; dur: number } | undefined {
  const saved = savedPosition(path);
  return saved && saved.pos > RESUME_FLOOR ? { pos: Math.max(0, saved.pos - RESUME_OFFSET), dur: saved.dur } : undefined;
}

/** The knob alone, with no mpv call: at a launch with a file the bar is on screen before mpv is up. */
export function primeResumeKnob(path: string) {
  resume.hint = null;
  clearTimeout(holdTimer);
  // A plugin's film begins where it was decided when it was opened (`plugins/resume-decision.ts`).
  const film = pluginSourceOf(path);
  const at = film ? (film.start.pos > 0 ? film.start : undefined) : savedStart(path);
  if (!at) {
    // Or the previous file's position would be drawn against the new file's duration.
    seek.value = 0;
    // A hold an earlier open left: nothing else will release it.
    seek.settling = false;
    return;
  }
  holdKnob(at.pos, at.dur);
}

/**
 * The place a film goes on from when another stream of it takes over (`plugins/playback.svelte.ts`), said
 * right before `loadfile`. The caller has just seen that its open is the newest.
 */
export async function carryPlace(pos: number, dur: number): Promise<void> {
  holdKnob(pos, dur);
  startPrimed = true;
  // Not taken by mpv: `applyResume` seeks there instead.
  await setProperty('start', String(pos)).catch(() => void (startPrimed = false));
}

function holdKnob(pos: number, dur: number) {
  clearTimeout(holdTimer);
  resume.hint = { pos, dur };
  seek.value = pos;
  // Until the file is open `time-pos` reports zero, and the observer would write that back.
  seek.settling = true;
  holdTimer = setTimeout(() => (seek.settling = false), HOLD_CEILING_MS);
}

/**
 * Seek to where the viewer left off when `start` could not be used, with the knob
 * taken along: `seek.settling` keeps the still-zero `time-pos` from it.
 */
function seekTo(target: number) {
  seek.value = target;
  seek.settling = true;
  void command('seek', [target, 'absolute+exact'])
    .catch(() => {})
    .finally(() => {
      clearTimeout(holdTimer);
      seek.settling = false;
    });
}

/**
 * The file is open. `start` is sticky, so it is cleared here: the next playlist
 * entry loads without `beforeLoad` and would begin at this file's resume point.
 */
export function applyResume() {
  const primed = startPrimed;
  startPrimed = false;
  void setProperty('start', 'none').catch(() => {});
  if (primed) {
    // mpv is already decoding at the resume point.
    clearTimeout(holdTimer);
    seek.settling = false;
  }
  // Not one that waits for another source: a queue can move on by itself while a torrent resolves.
  if (pending && player.filePath && pending.id === sourceId(player.filePath)) {
    const p = pending;
    pending = null;
    if (!primed) seekTo(p.pos);
    if (p.paused) void setProperty('pause', true);
    return;
  }
  if (!player.filePath) return;
  const film = pluginSourceOf(player.filePath);
  const at = film ? (film.start.pos > 0 ? film.start : undefined) : savedStart(player.filePath);
  if (!at) return;
  if (!primed) seekTo(at.pos);
  // The place a plugin asked for is not one the viewer left: nothing is said.
  if (film && !film.start.resumed) return;
  // The remembered length: mpv's may not have arrived yet.
  const pos = at.pos + RESUME_OFFSET;
  const total = at.dur > 0 ? at.dur : player.duration;
  showOsd(t('osd.resume'), {
    sub: total > 0 ? `${formatTime(pos)} / ${formatTime(total)}` : formatTime(pos),
  });
}
