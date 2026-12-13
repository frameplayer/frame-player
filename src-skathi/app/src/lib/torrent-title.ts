/**
 * What a torrent is called on the start screen.
 *
 * A torrent's own name is its release's (`Proxies.2026.1080p.NF-New-Team.mkv`): written for sorting
 * files, not for people. A torrent opened from the catalog remembers the title it was found under
 * (`origin`, `torrent/remembered.ts`), and that is the film's own name, in the language the catalog
 * spoke: the card is called that (a season's number goes in the line under it), and the release's
 * title (or its folder's name) stays on the card under it and in its tooltip. A torrent that came any other way (a pasted
 * magnet, a feed) has nothing better than its own name, which stays.
 *
 * Pure.
 */
import type { TorrentRow } from './torrent/disk';
import type { RememberedTorrent } from './torrent/remembered';

/** The film a torrent was opened for, when the catalog said: its title, and its season for a season. */
export function filmOf(row: Pick<TorrentRow, 'known'>): { title: string; season: number | null } | null {
  const origin = row.known?.origin;
  const title = origin?.title?.trim();
  if (!origin || !title || !namesFilm(origin)) return null;
  return { title, season: typeof origin.season === 'number' && origin.season > 0 ? origin.season : null };
}

/**
 * Whether an origin's title is a film's name rather than the viewer's typed text: the keyless search
 * (no metadata service) remembers the query as both titles with no year. An origin from before
 * `picked` was kept is told by that shape; a picked title with no year and one name for both is
 * rare, and its card keeps the release's name, as before this module.
 */
function namesFilm(origin: NonNullable<RememberedTorrent['origin']>): boolean {
  if (origin.picked !== undefined) return origin.picked;
  return !(origin.year === null && origin.title === origin.original);
}

/**
 * The words a search of the start screen finds a torrent by: the film's names (when it is a film's), the catalog's release
 * title (its group and quality, which the folder's name often lacks), the title the cover lookup accepted for it
 * (`cover`, covers.svelte.ts), and the torrent's own name.
 */
export function torrentWords(row: Pick<TorrentRow, 'known' | 'name'>, cover: string | null = null): string {
  const origin = row.known?.origin;
  // The film's names only where they are a film's (`namesFilm`): a keyless search's are the typed text.
  const film = origin && namesFilm(origin) ? [origin.title, origin.original] : [];
  return [...film, origin?.release, cover, row.name].filter(Boolean).join(' ');
}

const TORRENT_ID = /^torrent:([0-9a-f]{40})\//i;

/**
 * The film a card of "continue watching" or "recently watched" is called by, for a file of a
 * torrent opened from the catalog (`id` is the history's `torrent:<hash>/<index>`): the title it
 * was found under. A season's torrent is its series, whichever episode; a film's torrent only when
 * the film is the one video in it — a pack of several films, or a film with its extras, was found
 * under one title for all of them, and those files keep their own names. Null for anything else.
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
