/**
 * Where a plugin's film begins: what the plugin asks, what its service remembers and what the
 * player remembers, weighed against one another.
 *
 * - `startAt` is an instruction ("from the beginning", a chapter): it is followed as it is.
 * - Otherwise the newer of two records stands: the player's own and the one the plugin's service
 *   keeps (`resume`), which another device may have moved on since.
 * - A service that gives a place without saying when is taken at its word: it has watched on every
 *   device, and the player on one.
 * - Equal times are the same viewing reported by this player: its own record is the finer one.
 *
 * The record that wins may say the film was watched to its end; then it begins at the beginning.
 *
 * Pure.
 */
import type { FilmStart } from './sources';

/** As `resume.svelte.ts` has them: barely started is not started, and playback begins a little before. */
const FLOOR = 15;
const OFFSET = 3;
const FINISHED = 0.97;

export interface OwnRecord {
  pos: number;
  dur: number;
  ts: number;
  /** Watched to its end: kept as a record, with no place to go back to. */
  done?: boolean;
}

export interface ServiceRecord {
  position: number;
  /** ms, as `Date.now()` counts; null when the service does not say. */
  updatedAt: number | null;
}

export const BEGINNING: FilmStart = { pos: 0, dur: 0, resumed: false };

export function decideStart(
  asked: { startAt: number | null; resume: ServiceRecord | null },
  own: OwnRecord | null,
  now: number,
): FilmStart {
  const dur = own && own.dur > 0 ? own.dur : 0;
  if (asked.startAt !== null) return { pos: asked.startAt, dur, resumed: false };
  const service = asked.resume;
  // A service's clock may run ahead: a time that has not come yet is now, not for ever the newest.
  const serviceWins = service !== null && (own === null || service.updatedAt === null || Math.min(service.updatedAt, now) > own.ts);
  const pos = serviceWins ? service.position : own === null || own.done ? 0 : own.pos;
  if (pos <= FLOOR || (dur > 0 && pos / dur > FINISHED)) return { ...BEGINNING, dur };
  return { pos: Math.max(0, pos - OFFSET), dur, resumed: true };
}
