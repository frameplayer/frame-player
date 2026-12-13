/**
 * A title as a plugin names it for the player's own catalog (`fp.catalog.open`).
 *
 * A plugin that keeps a list of what there is to watch knows a film by its names and its year, not
 * by where the catalog files it. What it sends is read here field by field, as everything of a
 * plugin's is: a name is a line of text of a bounded length, a year is a year of the cinema's, a
 * kind is one of the catalog's two. The catalog then finds the title by those facts
 * (`matchNamed`, `lib/catalog-match.ts`).
 *
 * Pure.
 */
import type { NamedTitle } from '$lib/catalog-match';

const MAX_NAME = 200;
/** The first films, and far enough ahead for one that is only announced. */
const FIRST_YEAR = 1870;
const LAST_YEAR = 2200;

const name = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, MAX_NAME) : '');

/** What the plugin sent, as a named title; throws when there is no name in it at all. */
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
