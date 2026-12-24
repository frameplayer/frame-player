import { baseName, displayName } from '../format';
import { TORRENTS_KEY, hiddenByRules, history, isPrivatePath } from '../history.svelte';
import { player } from '../player.svelte';
import { parseTorrentUrl, torrentFolderKey } from '../source';
import type { FeedOrigin } from '../feed';
import type { Attempt } from '../latest';
import { torrentVideos } from './files';
import { addTorrent } from './session';
import { type TorrentInfo, torrent } from './state.svelte';

// ---- Remembering torrents --------------------------------------------------
//
// Three separate problems turned out to be one. A torrent entry in the watch
// history could not be reopened after a restart, because what it stores is a
// loopback URL and **the port is dead by then** — the very thing `sourceId`
// exists to work around, showing up one layer higher. The episodes of a torrent
// that were never started had no representation anywhere at all, so getting back
// into a season meant finding the magnet again. And the disk filled up silently.
//
// All three are answered by remembering, per info hash, the magnet that produced
// it. Note what is *not* kept here: the size and the folder, which are read from
// disk instead (`torrent_list`). Disk is the source of truth for storage, so
// what is taking space stays visible and deletable even with history switched
// off and nothing remembered — this store only adds the ability to *reopen*.

const STORE_KEY = TORRENTS_KEY;
/// Torrents whose data is gone are dropped on read, so this only bounds a list
/// of strings that never grows on its own.
const STORE_LIMIT = 100;

/**
 * Enough about the catalog release a torrent came from to find its successor.
 *
 * Only ever set for a torrent opened through the catalog — a pasted magnet has
 * no search to re-run, and that is the honest difference between the two ways
 * in rather than a gap to fill later.
 *
 * `url` is the exact handle (a tracker page is one release), `quality` is what
 * stops a 4K remux being offered as an update to a 1080p season, and the rest
 * is the query that produced the list.
 */
export interface CatalogOrigin {
  url: string;
  title: string;
  original: string;
  year: number | null;
  season: number | null;
  quality: number;
  /// The release's own title, which is what the name comparison runs against —
  /// `name` on the torrent is the folder's and says far less.
  release: string;
  /// Whether the viewer picked a title: false when the release came from the keyless search, whose
  /// `title` and `original` are the typed text (`playRelease`), not a film's name. Absent in an
  /// origin written before this was kept (`filmOf` tells those apart by their shape).
  picked?: boolean;
  /// The title's pictures on TMDB (paths, `/abc.jpg`), for the torrent's card on the start screen
  /// until a frame of the film is kept (`card-art.svelte.ts`): written when the release is opened
  /// from a title's page, looked up once for a torrent opened before that (`setOriginArt`). Null:
  /// the title has none; absent: not known yet.
  poster?: string | null;
  backdrop?: string | null;
  /// The picked title's identity on TMDB, which the start screen's cover takes without a search
  /// (`lib/covers/`). Null for the keyless search, absent from an origin written before it was kept.
  tmdb?: { kind: 'movie' | 'tv'; id: number } | null;
}

export interface RememberedTorrent {
  infoHash: string;
  /// What to hand `torrent_add` to get playable URLs back.
  magnet: string;
  name: string | null;
  /// Video file count, for the row's "9 файлов" without resolving anything.
  videos: number;
  at: number;
  /// Where this came from, when it came from the catalog. Absent otherwise.
  origin?: CatalogOrigin;
  /// The RSS feed this was opened from, which is what lets the start screen
  /// notice a re-upload by itself. Absent for anything else.
  feed?: FeedOrigin;
  /**
   * Episodes watched to the end, by file name.
   *
   * **A finished episode leaves no trace anywhere else.** `frameplayer.positions`
   * *deletes* its entry past the finished threshold — which is right for a
   * "continue watching" list and leaves a watched file indistinguishable from
   * one never opened. That is the fact both halves of this feature need: it is
   * what "delete the ones I have seen" reads, and what marks an episode in the
   * file picker so a season of nine near-identical names can be navigated.
   *
   * By **file name**, never by index: an uploader who inserts an episode
   * renumbers everything after it, which is exactly why positions are re-keyed
   * by name when a torrent is superseded. The name is the basename, decoded —
   * which is also all the stream URL carries, so it can be recovered even when
   * the file list is not loaded.
   */
  watched?: string[];
}

type Store = Record<string, RememberedTorrent>;

/**
 * Whether anything may be written about this torrent: the history on, and under a whitelist the
 * folder torrents go to inside it (privacy.ts) — asked by the identity the store is purged by,
 * so what is written here is what a narrowing deletes. Every writer of the store asks it.
 */
function kept(infoHash: string): boolean {
  return history.prefs.enabled && !isPrivatePath(torrentFolderKey(infoHash));
}

export function readStore(): Store {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Store) : {};
  } catch {
    return {};
  }
}

/**
 * Record how to reopen a torrent.
 *
 * Privacy-gated exactly like the watch positions, and for the same reason: a
 * magnet names what is being watched as surely as a stored position does. With
 * history off nothing is written, and the storage list falls back to what disk
 * alone can say. Under a whitelist a torrent is judged by the folder torrents go
 * to (privacy.ts), asked by the identity its store is purged by.
 */
export function rememberTorrent(info: TorrentInfo, magnet: string, origin?: CatalogOrigin) {
  if (!kept(info.info_hash)) return;
  try {
    const store = readStore();
    store[info.info_hash] = {
      infoHash: info.info_hash,
      magnet,
      name: info.name,
      videos: torrentVideos(info).length,
      at: Date.now(),
      // Carried forward when this open did not come from the catalog, for the
      // same reason `watched` is: this runs on *every* open, and reopening a
      // season from the start screen would otherwise erase the one thing that
      // makes it updatable.
      origin: origin ?? store[info.info_hash]?.origin,
      // Handed over by whoever resolved the feed item, since the magnet that
      // reaches here says nothing about a feed — and carried forward otherwise,
      // for the reason `origin` is.
      feed: takeExpectedFeed(info.info_hash) ?? store[info.info_hash]?.feed,
      // Reopening a torrent must not forget which episodes were finished — this
      // runs on every open, including the one that follows a magnet being
      // pasted again.
      watched: store[info.info_hash]?.watched,
    };
    const trimmed = Object.values(store)
      .sort((a, b) => b.at - a.at)
      .slice(0, STORE_LIMIT);
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify(Object.fromEntries(trimmed.map((t) => [t.infoHash, t]))),
    );
    history.stores++;
  } catch {
    // not critical
  }
}

/// Feed origins waiting for the torrent they describe to be remembered, by
/// info hash. A side channel rather than a parameter, because the open goes
/// through `openTorrent` and the update dialog, neither of which should have to
/// know that a feed exists.
export const expectedFeeds = new Map<string, FeedOrigin>();

export function expectFeed(infoHash: string, feed: FeedOrigin) {
  expectedFeeds.set(infoHash.toLowerCase(), feed);
}

function takeExpectedFeed(infoHash: string): FeedOrigin | undefined {
  const hash = infoHash.toLowerCase();
  const feed = expectedFeeds.get(hash);
  expectedFeeds.delete(hash);
  return feed;
}

/// Attach a feed to a torrent already remembered — a feed pasted into the
/// update dialog for a season that arrived by magnet.
export function setTorrentFeed(infoHash: string, feed: FeedOrigin) {
  if (!kept(infoHash)) return;
  try {
    const store = readStore();
    const entry = store[infoHash.toLowerCase()];
    if (!entry) return;
    entry.feed = feed;
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    history.stores++;
  } catch {
    // not critical
  }
}

type OriginArt = { poster: string | null; backdrop: string | null };

/// Keep the catalog pictures looked up for a torrent whose origin had none (`lookUpCatalogArt`),
/// so the lookup is made once: nulls too, for a title the catalog has no pictures of. Only into an
/// origin that still has none — one reopened from the catalog meanwhile keeps its own — and the
/// pictures the store holds afterwards are returned (undefined: nothing remembered to hold them).
export function setOriginArt(infoHash: string, art: OriginArt): OriginArt | undefined {
  if (!kept(infoHash)) return undefined;
  try {
    const store = readStore();
    const entry = store[infoHash.toLowerCase()];
    if (!entry?.origin) return undefined;
    // `originArt` in catalog-art.ts, written out here: that module reads this one's types.
    const { poster, backdrop } = entry.origin;
    if (poster !== undefined || backdrop !== undefined) return { poster: poster ?? null, backdrop: backdrop ?? null };
    entry.origin = { ...entry.origin, poster: art.poster, backdrop: art.backdrop };
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    history.stores++;
    return art;
  } catch {
    // not critical: the lookup is made again next time
    return undefined;
  }
}

/// Whether the folder rules hide what is remembered about this torrent. An entry may wait in the
/// store for the torrents' folder (a whitelist chosen before it was known) and is not shown then.
function hidden(infoHash: string): boolean {
  return hiddenByRules(torrentFolderKey(infoHash));
}

/// Every remembered torrent the rules show — what the start screen's feed check walks.
export function rememberedTorrents(): RememberedTorrent[] {
  return Object.entries(readStore())
    .filter(([hash]) => !hidden(hash))
    .map(([, entry]) => entry);
}

export function rememberedTorrent(infoHash: string): RememberedTorrent | null {
  if (hidden(infoHash)) return null;
  return readStore()[infoHash.toLowerCase()] ?? null;
}

/**
 * Mark an episode as watched to the end.
 *
 * Privacy-gated like everything else in this store: with history off the player
 * records nothing about what is being watched, and this is exactly that.
 *
 * It writes into an entry that may not exist — a torrent opened before this
 * store did, or one whose magnet was never remembered — and does nothing in
 * that case rather than inventing a half-entry with no way to reopen it.
 */
export function markWatched(infoHash: string, name: string) {
  if (!kept(infoHash) || !name) return;
  try {
    const store = readStore();
    const entry = store[infoHash.toLowerCase()];
    if (!entry) return;
    const watched = entry.watched ?? [];
    if (watched.includes(name)) return;
    entry.watched = [...watched, name];
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    history.stores++;
  } catch {
    // not critical
  }
}

/// Episode names this torrent has been watched to the end of.
export function watchedFiles(infoHash: string): Set<string> {
  return new Set(rememberedTorrent(infoHash)?.watched ?? []);
}

/**
 * The name of one file of a torrent, from the resolved list when it is loaded
 * and from the playing URL when it is not.
 *
 * The fallback is what makes this work for a torrent opened straight out of the
 * watch history: `torrent.info` is only filled by a resolve, while the stream
 * URL always carries the file's name as its last component — percent-encoded,
 * hence `displayName`'s decoding rather than a raw `baseName`.
 */
///
/// `url` is the stream URL to fall back on: the one playing unless the caller
/// has an older one (the history's finish, committed after the next file
/// opened).
export function torrentFileName(infoHash: string, index: number, url: string | null = player.filePath): string {
  const info = torrent.info;
  if (info?.info_hash?.toLowerCase() === infoHash.toLowerCase()) {
    const file = info.files.find((f) => f.index === index);
    if (file) return baseName(file.path);
  }
  const ref = url ? parseTorrentUrl(url) : null;
  if (url && ref && ref.infoHash.toLowerCase() === infoHash.toLowerCase() && ref.index === index) {
    return decodeURIComponent(baseName(url.split('?')[0]));
  }
  return '';
}

export function forgetRememberedTorrent(infoHash: string) {
  try {
    const store = readStore();
    delete store[infoHash.toLowerCase()];
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    history.stores++;
  } catch {
    // not critical
  }
}

/**
 * Open a file of a torrent given only its source id, re-resolving the magnet.
 *
 * This is what makes a torrent entry in the watch history work at all: the URL
 * recorded next to it points at a port that no longer exists, so the entry has
 * to be re-derived rather than reused. Returns the fresh URL, or null when the
 * magnet was never recorded (history off) or the swarm is gone. `claim` is the
 * open this is a step of, as for `addTorrent`.
 */
export async function resolveTorrentFile(
  id: string,
  claim: Attempt,
): Promise<{ url: string; info: TorrentInfo } | null> {
  const match = /^torrent:([0-9a-f]{40})\/(\d+)$/i.exec(id);
  if (!match) return null;
  const [, infoHash, indexText] = match;
  const known = rememberedTorrent(infoHash);
  if (!known) return null;
  const info = await addTorrent(known.magnet, { claim }).catch(() => null);
  const url = info?.files.find((f) => f.index === Number(indexText))?.url;
  // The whole torrent comes back with it, not just the one file: a season
  // opened from the history is still a season, and the caller needs the list to
  // put the other episodes in the queue.
  return url && info ? { url, info } : null;
}
