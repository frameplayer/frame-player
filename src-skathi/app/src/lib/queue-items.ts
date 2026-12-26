/**
 * What the entries of a queue are once the session that played them is over, and the saved playlists made of
 * them: the storage format of `frameplayer.playlists`, what may go into it, and which entry to try next.
 *
 * Pure.
 */
import { placeFrom } from './queue-window';

/** One film, by what survives a restart. */
export interface QueueItem {
  /** A path, a link, a magnet, or the path or link of a `.torrent` nobody has opened yet. Never a loopback address. */
  src: string;
  /** A torrent's info hash, once known, and the file in it (absent: the whole torrent). */
  hash?: string;
  file?: number;
  title?: string;
}

export interface SavedPlaylist {
  id: string;
  name: string;
  items: QueueItem[];
  /** The item that was playing, as the list was last played. */
  at: number;
  /** When it was saved or last played. */
  ts: number;
}

export const PLAYLISTS_KEY = 'frameplayer.playlists';
/** The format of one entry of the store. An entry of a later one is kept as it is and not shown. */
export const PLAYLIST_FORMAT = 1;
/** A name is one line of a menu. */
export const MAX_NAME = 120;
/** More than any list made by hand, and what one read of the storage may cost. */
export const MAX_ITEMS = 5000;

/** The same film, however it is named: the title is no part of it, nor is the magnet two copies of a torrent came by. */
export function itemKey(item: QueueItem): string {
  return item.hash ? `torrent:${item.hash.toLowerCase()}/${item.file ?? 'all'}` : item.src;
}

/** The two lists hold the same films in the same order. */
export function sameItems(a: readonly QueueItem[], b: readonly QueueItem[]): boolean {
  return a.length === b.length && a.every((item, i) => itemKey(item) === itemKey(b[i]));
}

function readItem(raw: unknown): QueueItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const { src, hash, file, title } = raw as Record<string, unknown>;
  if (typeof src !== 'string' || !src.trim() || /^(?:queued|plugin):/i.test(src)) return null;
  const item: QueueItem = { src };
  if (typeof hash === 'string' && /^[0-9a-f]{40}$/i.test(hash)) {
    item.hash = hash.toLowerCase();
    if (Number.isInteger(file) && (file as number) >= 0) item.file = file as number;
  }
  if (typeof title === 'string' && title.trim()) item.title = title;
  return item;
}

function readList(id: string, raw: unknown): SavedPlaylist | null {
  if (!raw || typeof raw !== 'object') return null;
  const { v, name, items, at, ts } = raw as Record<string, unknown>;
  if (v !== PLAYLIST_FORMAT || typeof name !== 'string' || !Array.isArray(items)) return null;
  const read = items.slice(0, MAX_ITEMS).map(readItem);
  const kept = read.filter((item): item is QueueItem => item !== null);
  if (!kept.length) return null;
  // An item that could not be read is gone from before the one that was playing: its place moves with it.
  const was = Number.isInteger(at) ? Math.max(0, at as number) : 0;
  const place = read.slice(0, was).filter(Boolean).length;
  return {
    id,
    name: cleanName(name) || id,
    items: kept,
    at: Math.min(place, kept.length - 1),
    ts: typeof ts === 'number' && Number.isFinite(ts) ? ts : 0,
  };
}

function storeOf(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The lists in the store, the last used first. */
export function readPlaylists(raw: string | null): SavedPlaylist[] {
  return Object.entries(storeOf(raw))
    .map(([id, entry]) => readList(id, entry))
    .filter((list): list is SavedPlaylist => list !== null)
    .sort((a, b) => b.ts - a.ts);
}

/** The store with `list` in it, every other entry as it stands, those of a later format too. */
export function withPlaylist(raw: string | null, list: SavedPlaylist): string {
  const { id, name, items, at, ts } = list;
  return JSON.stringify({ ...storeOf(raw), [id]: { v: PLAYLIST_FORMAT, name, ts, at, items } });
}

export function withoutPlaylist(raw: string | null, id: string): string {
  const { [id]: _, ...rest } = storeOf(raw);
  return JSON.stringify(rest);
}

/**
 * The store with the place each list was left at forgotten where `matches` says so of the film there: the
 * history was cleared, or that film was taken out of it. The lists stay. Null when nothing changes.
 */
export function withoutPlaces(raw: string | null, matches: (item: QueueItem) => boolean): string | null {
  let next: string | null = null;
  for (const list of readPlaylists(raw)) {
    if (list.at > 0 && matches(list.items[list.at])) next = withPlaylist(next ?? raw, { ...list, at: 0 });
  }
  return next;
}

/** One line, without what draws nothing, no longer than a menu shows. */
export function cleanName(name: string): string {
  return name.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

/** `name`, or `name (2)`: a second list of the same name is told apart. */
export function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  for (let n = 2; ; n++) if (!taken.includes(`${name} (${n})`)) return `${name} (${n})`;
}

/**
 * The place to try after the one at `at` did not open, going `step`; null when the queue has no other. `tried`
 * holds the places that failed in this run, so that a repeating queue of dead entries ends.
 */
export function nextTry(count: number, at: number, step: 1 | -1, wraps: boolean, tried: ReadonlySet<number>): number | null {
  for (let i = at, left = count; left > 0; left--) {
    const to = placeFrom(count, i, step, wraps);
    if (to === null) return null;
    if (!tried.has(to)) return to;
    i = to;
  }
  return null;
}

/** `list` with the entry at `at` replaced by `by`. */
export function expandAt<T>(list: readonly T[], at: number, by: readonly T[]): T[] {
  return [...list.slice(0, at), ...by, ...list.slice(at + 1)];
}
