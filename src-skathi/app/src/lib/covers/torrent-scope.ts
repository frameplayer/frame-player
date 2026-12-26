/**
 * Whether a file of a torrent is looked up as the whole torrent or as itself, and whether the catalog release
 * the torrent came from speaks for it. Pure.
 *
 * - From the catalog: found under one title, which is every file's only where `recentFilm` says so (a
 * season's torrent, or a film's with the film its one video), or where a series was picked. A pack of films,
 * or a film with extras, is looked up file by file and none is given the catalog's id; nor does a keyless
 * search's typed text (`picked: false`) speak for any.
 * - Come another way: one title when it holds one video or its files are episodes, one per series where an
 * episode's series is not the one the torrent is named after; file by file otherwise.
 */
import { filmOf, recentFilm } from '../torrent-title';
import type { RememberedTorrent } from '../torrent/remembered';
import { foldName, parseName, type ParsedName } from './parse';

export type TorrentKnown = Pick<RememberedTorrent, 'origin' | 'videos'> & { name?: string | null };

/** Case, accents and separators aside. */
function sameTitle(a: string, b: string): boolean {
  const norm = (s: string) => foldName(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return norm(a) === norm(b);
}

/**
 * `id` is `torrent:<hash>/<index>`. `series` (a folded title): the file is an episode of a series other than
 * the one the torrent is named after, with its own scope inside the torrent.
 */
export function torrentFileScope(
  id: string,
  known: TorrentKnown | null | undefined,
  parsed: ParsedName | null,
  /// As `parsed` was read (`parseName`).
  formerYears = false,
): { whole: boolean; origin: RememberedTorrent['origin']; series: string | null } {
  if (recentFilm(id, () => known) !== null) return { whole: true, origin: known?.origin, series: null };
  if (known && filmOf({ known: known as RememberedTorrent })) {
    // Its season may not have been read (its details failed): still that series, whichever file.
    const origin = known.origin;
    if (origin?.tmdb?.kind === 'tv' && origin.picked !== false) return { whole: true, origin, series: null };
    // The catalog named a film, and this torrent holds more than it.
    return { whole: false, origin: undefined, series: null };
  }
  if (parsed?.tv) {
    const own = known?.name ? parseName(known.name, [], { bare: true, formerYears }) : null;
    return { whole: true, origin: undefined, series: own && sameTitle(own.title, parsed.title) ? null : foldName(parsed.title) };
  }
  return { whole: known?.videos === 1, origin: undefined, series: null };
}

/** Never a keyless search's text. */
export function torrentOrigin(known: TorrentKnown | null | undefined): RememberedTorrent['origin'] {
  return known && filmOf({ known: known as RememberedTorrent }) ? known.origin : undefined;
}
