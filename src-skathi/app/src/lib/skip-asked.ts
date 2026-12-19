/**
 * Which episode a file is, as the open databases of openings are asked about it (`skip-databases.svelte.ts`),
 * and when their answer is taken over the player's own. Pure, and tested: a wrong episode's opening offered over a scene is worse than no button.
 */

import type { ParsedName } from './covers/parse';
import type { FilmIds } from './plugins/sources';

/// A part of a series named in a title: "Part 2", "2nd Season", "III".
const PART = /(?:^|\s)(?:season|part|cour|сезон|часть|\d+(?:st|nd|rd|th)|ii|iii|iv|vi{0,3}|[2-9])(?=\s|$)/i;

/// The name is of a later part of the series it was found as.
function laterPart(name: string, series: string): boolean {
  return PART.test(name) && !PART.test(series);
}

/** What the host is asked about a file, or null when its name does not say which episode it is. */
export function askedOf(title: { kind: 'movie' | 'tv'; title: string; parsed: ParsedName | null; season: number | null }): { season: number | null; episode: number | null } | null {
  if (title.kind === 'movie') return { season: null, episode: null };
  const { parsed } = title;
  if (!parsed) return null;
  // A season the name does not give is the release's, and only without one the first.
  const season = parsed.guessed ? (title.season ?? parsed.season) : (parsed.season ?? title.season);
  if (parsed.guessed && title.season === null && laterPart(parsed.title, title.title)) return null;
  if (parsed.episode !== null && season !== null) return { season, episode: parsed.episode };
  const n = parsed.absolute ?? parsed.episode;
  // Numbered without a season: the series' own numbers, unless the name is of a later part of it, whose
  // numbers begin again ("Show Part 2 - 01" is found as the series "Show").
  if (n === null || laterPart(parsed.title, title.title)) return null;
  return { season: null, episode: n };
}

/**
 * The same for a film a plugin gave ids of: an anime's own entry where there is one, since the series' season and
 * episode are found from it, else the series or the film. Null for an episode of a series without its season.
 */
export function askedOfIds(ids: FilmIds) {
  const { mal, anilist, anidb, tmdb, imdb, season = null, episode = null } = ids;
  const kind: 'movie' | 'tv' = episode === null ? 'movie' : 'tv';
  if (mal || anilist || anidb) return { kind, mal, anilist, anidb, imdb: null, season: null, episode };
  if (kind === 'tv' && season === null) return null;
  return { kind, tmdb, imdb: imdb ?? null, season, episode };
}

/// How much earlier than the player's own find an ending others marked has to begin to be taken over it.
const WELL_BEFORE_SECONDS = 30;

/**
 * Whether credits others marked begin so much before the ones found in the file that the find is of
 * something after them: black frames or a logo at the very end, after an ending played over a picture
 * that no neighbour shares. Less than this is two answers about one ending, and the file's own is kept.
 */
export function startsWellBefore(marked: { start: number }, found: { start: number }): boolean {
  return found.start - marked.start > WELL_BEFORE_SECONDS;
}
