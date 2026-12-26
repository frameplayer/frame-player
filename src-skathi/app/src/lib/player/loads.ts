/**
 * Which recorded load a `file-loaded` belongs to. mpv reports only the path, and carries out
 * replacing loads one at a time in the order sent, so the newest load of that path is the one that
 * completed; every record up to it is retired with it. No match: a playlist step.
 */
import type { Attempt } from '../latest';

export type Load<T> = { path: string; run: Attempt; attach: T[] };

export function matchLoad<T>(loads: Load<T>[], path: string): [Load<T> | null, Load<T>[]] {
  const at = loads.findLastIndex((l) => l.path === path);
  return at < 0 ? [null, loads] : [loads[at], loads.slice(at + 1)];
}
