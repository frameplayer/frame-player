/**
 * What a torrent is called on the start screen. Its own name is its release's; one opened from the catalog
 * remembers the title it was found under (`origin`, `torrent/remembered.ts`), which is the film's. Any other keeps
 * its own name. Pure.
 */
import type { TorrentRow } from './torrent/disk';
import type { RememberedTorrent } from './torrent/remembered';

/** The film a torrent was opened for, when the catalog said: its title, and the season when it is one. */
export function filmOf(row: Pick<TorrentRow, 'known'>): { title: string; season: number | null } | null {
  const origin = row.known?.origin;
  const title = origin?.title?.trim();
  if (!origin || !title || !namesFilm(origin)) return null;
  return { title, season: typeof origin.season === 'number' && origin.season > 0 ? origin.season : null };
}

/**
 * Whether an origin's title is a film's name rather than the viewer's typed text: a search with no metadata service
 * remembers the query as both titles with no year. An origin without `picked` is told by that shape.
 */
function namesFilm(origin: NonNullable<RememberedTorrent['origin']>): boolean {
  if (origin.picked !== undefined) return origin.picked;
  return !(origin.year === null && origin.title === origin.original);
}

/**
 * The words a search of the start screen finds a torrent by: the film's names, the catalog's release title (its
 * group and quality, which the folder's name often lacks), the title the cover lookup accepted (`cover`), and the
 * torrent's own name.
 */
export function torrentWords(row: Pick<TorrentRow, 'known' | 'name'>, cover: string | null = null): string {
  const origin = row.known?.origin;
  const film = origin && namesFilm(origin) ? [origin.title, origin.original] : [];
  return [...film, origin?.release, cover, row.name].filter(Boolean).join(' ');
}

const TORRENT_ID = /^torrent:([0-9a-f]{40})\//i;

/**
 * The film a history card is called by, for a file of a torrent opened from the catalog (`id` is
 * `torrent:<hash>/<index>`). A season's torrent is its series; a film's only when the film is the one video in it:
 * a pack was found under one title for all of its files.
 */
export function recentFilm(
  id: string,
  known: (infoHash: string) => Pick<RememberedTorrent, 'origin' | 'videos'> | null | undefined,
): string | null {
  const hash = TORRENT_ID.exec(id)?.[1];
  if (!hash) return null;
  const entry = known(hash.toLowerCase());
  const film = entry ? filmOf({ known: entry as RememberedTorrent }) : null;
  if (!film || !entry) return null;
  return film.season !== null || entry.videos === 1 ? film.title : null;
}
