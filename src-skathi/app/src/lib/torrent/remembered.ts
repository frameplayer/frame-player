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
// Per info hash, the magnet that produced it: a stream URL's loopback port is dead after a restart,
// so a torrent can be reopened only from this. The size and the folder are not kept here but read
// from disk (`torrentList`), so what takes space stays visible and deletable with the history off.

const STORE_KEY = TORRENTS_KEY;
const STORE_LIMIT = 100;

/**
 * Enough about the catalog release a torrent came from to find its successor. Only for a torrent
 * opened through the catalog: a pasted magnet has no search to run again.
 *
 * `url` is the exact handle (a tracker page is one release), `quality` stops a 4K remux being
 * offered as an update to a 1080p season, and the rest is the query that produced the list.
 */
export interface CatalogOrigin {
  url: string;
  title: string;
  original: string;
  year: number | null;
  season: number | null;
  quality: number;
  /// The release's own title, which the name comparison runs against: `name` on the torrent is the
  /// folder's.
  release: string;
  /// False when the release came from the keyless search, whose `title` and `original` are the
  /// typed text (`playRelease`), not a film's name. Absent in an older origin (`filmOf` tells those
  /// apart by their shape).
  picked?: boolean;
  /// The title's pictures on TMDB (paths, `/abc.jpg`), for the torrent's card on the start screen
  /// (`card-art.svelte.ts`). Null: the title has none; absent: not known yet (`setOriginArt`).
  poster?: string | null;
  backdrop?: string | null;
  /// The picked title's identity on TMDB, which the start screen's cover takes without a search
  /// (`lib/covers/`). Null for the keyless search, absent from an older origin.
  tmdb?: { kind: 'movie' | 'tv'; id: number } | null;
}

export interface RememberedTorrent {
  infoHash: string;
  /// What to hand `torrentAdd` to get playable URLs back.
  magnet: string;
  name: string | null;
  /// Video file count, for the row's label without resolving anything.
  videos: number;
  at: number;
  origin?: CatalogOrigin;
  /// The RSS feed this was opened from, for noticing a re-upload.
  feed?: FeedOrigin;
  /**
   * Episodes watched to the end: `frameplayer.positions` deletes its entry past the finished
   * threshold, so a finished episode is recorded only here. By **file name** (the decoded basename,
   * which the stream URL carries too), never by index: an inserted episode renumbers everything
   * after it.
   */
  watched?: string[];
}

type Store = Record<string, RememberedTorrent>;

/**
 * Whether anything may be written about this torrent: the history on, and under a whitelist the
 * folder torrents go to inside it (privacy.ts), asked by the identity the store is purged by. Every
 * writer of the store asks it.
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
 * Record how to reopen a torrent. Behind the privacy gate (`kept`), like the watch positions: a
 * magnet names what is being watched too. This runs on *every* open.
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
      // Carried forward when this open did not come from the catalog, like `feed` and `watched`
      // below.
      origin: origin ?? store[info.info_hash]?.origin,
      feed: takeExpectedFeed(info.info_hash) ?? store[info.info_hash]?.feed,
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

/// Feed origins waiting for their torrent to be remembered, by info hash. A side channel, so that
/// `openTorrent` and the update dialog need not know that a feed exists.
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

/// Attach a feed to a torrent already remembered: one pasted into the update dialog.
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
/// nulls too, so the lookup is made once. An origin reopened from the catalog meanwhile keeps its
/// own. Returns the pictures the store holds afterwards (undefined: nothing remembered to hold
/// them).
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
/// store until the torrents' folder is known, and is not shown then.
function hidden(infoHash: string): boolean {
  return hiddenByRules(torrentFolderKey(infoHash));
}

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
 * Mark an episode as watched to the end. Without an entry it does nothing: a half-entry could not
 * be reopened.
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

export function watchedFiles(infoHash: string): Set<string> {
  return new Set(rememberedTorrent(infoHash)?.watched ?? []);
}

/**
 * The name of one file of a torrent: from the resolved list when it is loaded, else from the last
 * component of the stream URL, percent-encoded. `url` is the one playing unless the caller has an
 * older one (the history's finish, committed after the next file opened).
 */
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
 * Open a file of a torrent given only its source id, re-resolving the magnet. Null when the magnet
 * was never recorded (history off) or the swarm is gone. `claim` is the open this is a step of, as
 * for `addTorrent`.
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
  // The whole torrent comes back with it: the caller queues the other episodes.
  return url && info ? { url, info } : null;
}
