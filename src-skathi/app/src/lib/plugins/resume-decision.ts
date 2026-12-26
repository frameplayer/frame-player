/**
 * Where a plugin's film begins. `startAt` is an instruction and is followed as it is. Otherwise the newer of
 * two records stands: the player's own and the one the plugin's service keeps (`resume`), which another
 * device may have moved on. A service that gives a place without a time wins: it has watched on every device.
 * At equal times the player's record wins, as the finer one. Pure.
 */
import type { FilmStart } from './sources';

/** The values of `resume.svelte.ts`. */
const FLOOR = 15;
const OFFSET = 3;
const FINISHED = 0.97;

export interface OwnRecord {
  pos: number;
  dur: number;
  ts: number;
  /** Watched to its end: no place to go back to. */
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
  // A service's clock may run ahead: a future time counts as now, or it would be the newest for ever.
  const serviceWins = service !== null && (own === null || service.updatedAt === null || Math.min(service.updatedAt, now) > own.ts);
  const pos = serviceWins ? service.position : own === null || own.done ? 0 : own.pos;
  if (pos <= FLOOR || (dur > 0 && pos / dur > FINISHED)) return { ...BEGINNING, dur };
  return { pos: Math.max(0, pos - OFFSET), dur, resumed: true };
}
