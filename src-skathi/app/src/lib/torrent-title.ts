/**
 * What a torrent is called on the start screen.
 *
 * A torrent's own name is its release's (`Proxies.2026.1080p.NF-New-Team.mkv`): written for sorting
 * files, not for people. A torrent opened from the catalog remembers the title it was found under
 * (`origin`, `torrent/remembered.ts`), and that is the film's own name, in the language the catalog
 * spoke: the card is called that (a season's number goes in the line under it), and the release's
 * name stays where a look at the card can still find it (its tooltip). A torrent that came any other way (a pasted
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
  if (!origin || !title) return null;
  return { title, season: typeof origin.season === 'number' && origin.season > 0 ? origin.season : null };
}

/** The words a search of the start screen finds a torrent by: the film's names and the torrent's own. */
export function torrentWords(row: Pick<TorrentRow, 'known' | 'name'>): string {
  const origin = row.known?.origin;
  return [origin?.title, origin?.original, row.name].filter(Boolean).join(' ');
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
