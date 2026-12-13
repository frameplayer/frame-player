/**
 * Whether a file of a torrent is looked up as the whole torrent or as itself, and whether the catalog
 * release the torrent came from speaks for it.
 *
 * A torrent opened from the catalog was found under one title. That title is every file's only
 * where `recentFilm` (torrent-title.ts) says so: a season's torrent, or a film's torrent with the
 * film its one video. A pack of films, or a film with its extras, was found under one title for all
 * of them, so its files are looked up each by its own name and the catalog's id is not given to any
 * of them; nor is a keyless search's typed text (`picked: false`), which is no film. A torrent that
 * came another way is one title when it holds one video or its files are episodes (one lookup for
 * the series), and its files are looked up one by one otherwise.
 *
 * Pure.
 */
import { filmOf, recentFilm } from '../torrent-title';
import type { RememberedTorrent } from '../torrent/remembered';
import type { ParsedName } from './parse';

export type TorrentKnown = Pick<RememberedTorrent, 'origin' | 'videos'>;

/** How a torrent's file `id` (`torrent:<hash>/<index>`) is looked up. */
export function torrentFileScope(
  id: string,
  known: TorrentKnown | null | undefined,
  parsed: ParsedName | null,
): { whole: boolean; origin: RememberedTorrent['origin'] } {
  if (recentFilm(id, () => known) !== null) return { whole: true, origin: known?.origin };
  // The catalog named a film, and this torrent holds more than it: each file is its own.
  if (known && filmOf({ known: known as RememberedTorrent })) return { whole: false, origin: undefined };
  return { whole: !!parsed?.tv || known?.videos === 1, origin: undefined };
}

/** The catalog origin that speaks for a torrent's own card: its film's, never a keyless search's text. */
export function torrentOrigin(known: TorrentKnown | null | undefined): RememberedTorrent['origin'] {
  return known && filmOf({ known: known as RememberedTorrent }) ? known.origin : undefined;
}
