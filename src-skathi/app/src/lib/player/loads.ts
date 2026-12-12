/**
 * Which recorded load a `file-loaded` belongs to (`session.ts`). mpv reports the path it opened and
 * nothing else — no entry id reaches the page — and it carries out replacing loads one at a time, in
 * the order sent. So the newest load of that path is the one that completed; every record up to it
 * failed or was replaced and is retired with the match. No match: a playlist step, nobody's open.
 */
import type { Attempt } from '../latest';

export type Load<T> = { path: string; run: Attempt; attach: T[] };

export function matchLoad<T>(loads: Load<T>[], path: string): [Load<T> | null, Load<T>[]] {
  const at = loads.findLastIndex((l) => l.path === path);
  return at < 0 ? [null, loads] : [loads[at], loads.slice(at + 1)];
}
