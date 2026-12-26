/**
 * Torrent RSS feeds, the pure half: is this item a newer upload of the release being watched, or a
 * different release beside it? The host (feed.rs) reads the feed into items.
 *
 * A feed holds `… | AVC | 1-11` and `… | HEVC | 1-11` side by side, which a token overlap
 * (`looksLikeSameRelease`) takes for one release. So stems are compared: the title without its
 * episode range, everything else equal. Only a range is taken out, never a lone number: `Show - 11`
 * and `Show - 12` are separate torrents, not re-uploads.
 */

export interface FeedItem {
  title: string;
  info_hash: string | null;
  magnet: string | null;
  torrent_url: string | null;
  size: number | null;
  published: number | null;
}

export interface Feed {
  title: string | null;
  items: FeedItem[];
}

/// Where a remembered torrent came from, when that was a feed.
export interface FeedOrigin {
  url: string;
  /// The title of the item this torrent was opened from: the next check compares stems against it.
  item: string;
}

/**
 * Does this look like a feed rather than a page or a stream? Only a routing hint: the host answers
 * `not_feed` for anything that is not RSS or Atom, and the link then goes on to mpv.
 */
export function isFeedLink(src: string): boolean {
  const s = src.trim();
  if (!/^https?:\/\//i.test(s)) return false;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return false;
  }
  const rest = `${url.pathname}${url.search}`.toLowerCase();
  return /(^|[/._?=&-])(rss|atom|feeds?)([/._?=&-]|$)/.test(rest) || /\.xml$/.test(url.pathname);
}

/**
 * The release a title names, without the part a re-upload changes: `1-11`, `01–12`, `1-9 из 12`,
 * `[05 of 12]` collapse to one marker. Case, punctuation and spacing are folded.
 */
export function releaseStem(title: string): string {
  return title
    .toLowerCase()
    .replace(/\d+\s*[-–—~]\s*\d+(\s*(из|of|\/)\s*\d+)?/g, ' # ')
    .replace(/\d+\s*(из|of)\s*\d+/g, ' # ')
    .split(/[^\p{L}\p{N}#]+/u)
    .filter(Boolean)
    .join(' ');
}

/// A feed that only announces a changed page carries none of the three.
export function isOpenable(item: FeedItem): boolean {
  return !!(item.info_hash || item.magnet || item.torrent_url);
}

/**
 * The item that replaces the torrent the viewer has, or null. `knownHash` is what is on disk,
 * `knownItem` the title of the item it came from. A candidate has the same stem, can be opened, and
 * is not the torrent already held: judged by hash, or by title for an item without one. The newest
 * wins; without dates, the last in the document, since that is how a feed appends.
 */
export function findFeedUpdate(
  items: readonly FeedItem[],
  knownHash: string,
  knownItem: string,
): FeedItem | null {
  const stem = releaseStem(knownItem);
  const hash = knownHash.toLowerCase();
  const candidates = items
    .map((item, order) => ({ item, order }))
    .filter(({ item }) => {
      if (!isOpenable(item) || releaseStem(item.title) !== stem) return false;
      if (item.info_hash) return item.info_hash.toLowerCase() !== hash;
      return item.title !== knownItem;
    });
  candidates.sort(
    (a, b) => (b.item.published ?? 0) - (a.item.published ?? 0) || b.order - a.order,
  );
  return candidates[0]?.item ?? null;
}

/// The item a torrent on disk was opened from, by its hash: how a feed is attached to a torrent
/// that came by magnet.
export function itemForHash(items: readonly FeedItem[], hash: string): FeedItem | null {
  const h = hash.toLowerCase();
  return items.find((i) => i.info_hash?.toLowerCase() === h) ?? null;
}

/// Newest first; a feed's own order varies by site.
export function sortFeedItems(items: readonly FeedItem[]): FeedItem[] {
  return items
    .map((item, order) => ({ item, order }))
    .sort((a, b) => (b.item.published ?? 0) - (a.item.published ?? 0) || a.order - b.order)
    .map(({ item }) => item);
}
