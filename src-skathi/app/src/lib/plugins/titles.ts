/**
 * A title as a plugin names it for the player's own catalog (`host:player`'s `catalogOpen`), read field by
 * field: a plugin knows a film by its names and year, not by where the catalog files it. The catalog then
 * finds it by those facts (`matchNamed`, `lib/catalog-match.ts`).
 */
import type { NamedTitle } from '$lib/catalog-match';

import { cleanLine } from './film';

const MAX_NAME = 200;
/** The first films, and far enough ahead for one that is only announced. */
const FIRST_YEAR = 1870;
const LAST_YEAR = 2200;

const name = (v: unknown): string => cleanLine(v, MAX_NAME);

/** Throws when there is no name in it at all. */
export function readNamedTitle(args: unknown): NamedTitle {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const named: NamedTitle = {
    title: name(a.title),
    original: name(a.originalTitle),
    year: typeof a.year === 'number' && Number.isInteger(a.year) && a.year >= FIRST_YEAR && a.year <= LAST_YEAR ? a.year : null,
    kind: a.kind === 'movie' || a.kind === 'tv' ? a.kind : null,
  };
  if (!named.title && !named.original) throw new Error('a title to open has a name');
  return named;
}
