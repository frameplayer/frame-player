/**
 * Whether a file of a torrent is looked up as the whole torrent or as itself, and whether the catalog
 * release the torrent came from speaks for it.
 *
 * A torrent opened from the catalog was found under one title. That title is every file's only
 * where `recentFilm` (torrent-title.ts) says so: a season's torrent, or a film's torrent with the
 * film its one video. A pack of films, or a film with its extras, was found under one title for all
 * of them, so its files are looked up each by its own name and the catalog's id is not given to any
 * of them; nor is a keyless search's typed text (`picked: false`), which is no film. A series picked there speaks for every file even when its
 * season was not read. A torrent that
 * came another way is one title when it holds one video or its files are episodes (one lookup for
 * the series) — one per series when an episode's series is not the one the torrent is named after,
 * since a torrent can carry two — and its files are looked up one by one otherwise.
 *
 * Pure.
 */
import { filmOf, recentFilm } from '../torrent-title';
import type { RememberedTorrent } from '../torrent/remembered';
import { foldName, parseName, type ParsedName } from './parse';

export type TorrentKnown = Pick<RememberedTorrent, 'origin' | 'videos'> & { name?: string | null };

/** Two titles as one: case, accents and separators aside. */
function sameTitle(a: string, b: string): boolean {
  const norm = (s: string) => foldName(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return norm(a) === norm(b);
}

/**
 * How a torrent's file `id` (`torrent:<hash>/<index>`) is looked up: as the whole torrent, with the
 * catalog's origin when it speaks for the file, and `series` (a folded title) when the file is an
 * episode of a series other than the one the torrent is named after — its own scope inside the torrent.
 */
export function torrentFileScope(
  id: string,
  known: TorrentKnown | null | undefined,
  parsed: ParsedName | null,
  /// The torrent's own name read as `parsed` was (`formerYears`, `parseName`).
  formerYears = false,
): { whole: boolean; origin: RememberedTorrent['origin']; series: string | null } {
  if (recentFilm(id, () => known) !== null) return { whole: true, origin: known?.origin, series: null };
  if (known && filmOf({ known: known as RememberedTorrent })) {
    // A series picked in the catalog whose season was not read (its details failed): still that
    // series, whichever file.
    const origin = known.origin;
    if (origin?.tmdb?.kind === 'tv' && origin.picked !== false) return { whole: true, origin, series: null };
    // The catalog named a film, and this torrent holds more than it: each file is its own.
    return { whole: false, origin: undefined, series: null };
  }
  if (parsed?.tv) {
    const own = known?.name ? parseName(known.name, [], { bare: true, formerYears }) : null;
    return { whole: true, origin: undefined, series: own && sameTitle(own.title, parsed.title) ? null : foldName(parsed.title) };
  }
  return { whole: known?.videos === 1, origin: undefined, series: null };
}

/** The catalog origin that speaks for a torrent's own card: its film's, never a keyless search's text. */
export function torrentOrigin(known: TorrentKnown | null | undefined): RememberedTorrent['origin'] {
  return known && filmOf({ known: known as RememberedTorrent }) ? known.origin : undefined;
}
