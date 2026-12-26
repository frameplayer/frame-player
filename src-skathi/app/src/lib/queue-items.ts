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
  /** When it was saved. */
  ts: number;
}

/** Where a list was left: a record the player makes by itself, kept apart from the list (`PLACES_KEY`). */
export interface PlaylistPlace {
  /** The film that played, by its identity (`sourceId`). */
  film: string;
  /** Its item's place then. The list may have been changed since, so it is held against the film (`placeOf`). */
  at: number;
  ts: number;
}

export const PLAYLISTS_KEY = 'frameplayer.playlists';
/**
 * The places, a map of `<film>\n<list id>` to `{ at, ts }`. By the film first, so that the history's stores and rules
 * judge an entry as they judge a position: one of `IDENTIFIED_STORES`, for a window's changes too (`guest-save.ts`).
 */
export const PLACES_KEY = 'frameplayer.playlistPlaces';
/** The format of one entry of the store. An entry of a later one is kept as it is and not shown. */
export const PLAYLIST_FORMAT = 1;
/** A name is one line of a menu. */
export const MAX_NAME = 120;

/** The same film, however it is named: the title is no part of it, nor is the magnet two copies of a torrent came by. */
export function itemKey(item: QueueItem): string {
  return item.hash ? `torrent:${item.hash.toLowerCase()}/${item.file ?? 'all'}` : item.src;
}

/**
 * The item of `list` that the one at `at` of `queue` is; null when the queue does not hold the list's films in the
 * list's order. A torrent saved whole is its files once it has been opened: `filesOf` gives the files it became, as
 * keys, or null for an item that stands for itself.
 */
export function placeInList(queue: readonly QueueItem[], at: number, list: readonly QueueItem[], filesOf: (item: QueueItem) => readonly string[] | null): number | null {
  const spread = (items: readonly QueueItem[]) => items.flatMap((item, i) => (filesOf(item) ?? [itemKey(item)]).map((key) => ({ key, i })));
  const films = spread(queue);
  const saved = spread(list);
  if (films.length !== saved.length || films.some((f, i) => f.key !== saved[i].key)) return null;
  const here = films.findIndex((f) => f.i === at);
  return here < 0 ? null : saved[here].i;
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
  const { v, name, items, ts } = raw as Record<string, unknown>;
  if (v !== PLAYLIST_FORMAT || typeof name !== 'string' || !Array.isArray(items)) return null;
  // All of them, however many: what is not read here is gone from the storage at the next rename.
  const kept = items.map(readItem).filter((item): item is QueueItem => item !== null);
  if (!kept.length) return null;
  return {
    id,
    name: cleanName(name) || id,
    items: kept,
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

/** The lists in the store, the last saved first. */
export function readPlaylists(raw: string | null): SavedPlaylist[] {
  return Object.entries(storeOf(raw))
    .map(([id, entry]) => readList(id, entry))
    .filter((list): list is SavedPlaylist => list !== null)
    .sort((a, b) => b.ts - a.ts);
}

/** The store with `list` in it, every other entry as it stands, those of a later format too. */
export function withPlaylist(raw: string | null, list: SavedPlaylist): string {
  const { id, name, items, ts } = list;
  return JSON.stringify({ ...storeOf(raw), [id]: { v: PLAYLIST_FORMAT, name, ts, items } });
}

export function withoutPlaylist(raw: string | null, id: string): string {
  const { [id]: _, ...rest } = storeOf(raw);
  return JSON.stringify(rest);
}

/** The film an entry of the places is about: everything before the list's id, which has no line break in it. */
export function placeFilm(key: string): string {
  const cut = key.lastIndexOf('\n');
  return cut < 0 ? key : key.slice(0, cut);
}

const placeList = (key: string) => key.slice(key.lastIndexOf('\n') + 1);

/** The place each list was left at, the newest where two windows wrote one each. */
export function readPlaces(raw: string | null): Map<string, PlaylistPlace> {
  const places = new Map<string, PlaylistPlace>();
  for (const [key, entry] of Object.entries(storeOf(raw))) {
    const { at, ts } = (entry ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(at) || (at as number) < 0 || typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    const had = places.get(placeList(key));
    if (!had || had.ts < ts) places.set(placeList(key), { film: placeFilm(key), at: at as number, ts });
  }
  return places;
}

/** The places with the list `id` left at `place` (null: nowhere). Those of lists not in `lists`, the store of them, go. */
export function withPlace(raw: string | null, id: string, place: PlaylistPlace | null, lists: string | null): string {
  const known = storeOf(lists);
  const next = Object.fromEntries(Object.entries(storeOf(raw)).filter(([key]) => placeList(key) !== id && placeList(key) in known));
  if (place) next[`${place.film}\n${id}`] = { at: place.at, ts: place.ts };
  return JSON.stringify(next);
}

/** One line, without what draws nothing, no longer than a menu shows. */
export function cleanName(name: string): string {
  return name.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

/** `name`, or `name (2)`: a second list of the same name is told apart. A long name gives up its end to the number. */
export function freeName(name: string, taken: readonly string[]): string {
  let free = name;
  for (let n = 2; taken.includes(free); n++) free = `${name.slice(0, MAX_NAME - ` (${n})`.length).trimEnd()} (${n})`;
  return free;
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
