/**
 * The saved playlists, in `frameplayer.playlists` (`queue-items.ts` has the format).
 *
 * A list is kept because the viewer saved it, so it is written with the history off and for films under an excluded
 * folder alike. The place it was left at is a record the player makes by itself, in a store of its own
 * (`frameplayer.playlistPlaces`) that is one of the history's (`IDENTIFIED_STORES`): none for a private film or with
 * the history off, and what the history forgets goes from it too (docs/rules/sources-and-privacy.md). Apart, too, so
 * that playing a list in one window never writes the list itself over what was done to it in another.
 *
 * The storage is read at every question and never held: a window another player opened hands its own changes to this
 * one's storage (`guest-save.ts`), and a copy kept here would write over them.
 */
import { history, isPrivatePath, onRecentCleared } from './history.svelte';
import { PLACES_KEY, PLAYLISTS_KEY, type PlaylistPlace, type QueueItem, type SavedPlaylist, cleanName, freeName, readPlaces, readPlaylists, withPlace, withPlaylist, withoutPlaylist } from './queue-items';
import { isTorrentLink, sourceId, torrentId } from './source';

/** A saved list and where it was left. */
export interface LeftPlaylist extends SavedPlaylist {
  /** The item that was playing, as the list was last played; the first when nothing is known. */
  at: number;
  /** The file of it that was, of a torrent saved whole. */
  file: number | null;
}

class Store {
  changes = $state(0);
}
const store = new Store();

const raw = () => localStorage.getItem(PLAYLISTS_KEY);

/** False: the storage did not take it (it is full). */
function write(key: string, next: string): boolean {
  try {
    localStorage.setItem(key, next);
  } catch (e) {
    console.warn('the playlists were not saved:', e);
    return false;
  }
  store.changes++;
  return true;
}

/** The torrent's file `film` names (`torrentId`). */
const torrentFile = (film: string) => /^torrent:([0-9a-f]{40})\/(\d+)$/i.exec(film);

/** Whether `film` played from this item. */
function playedFrom(item: QueueItem, film: string): boolean {
  if (itemId(item) === film) return true;
  const file = torrentFile(film);
  if (!file || item.file !== undefined) return false;
  // A torrent saved whole. Of a `.torrent` nobody had read, its hash is not known to say more.
  return item.hash ? item.hash === file[1].toLowerCase() : isTorrentLink(item.src);
}

/** The list with its place: where the film is now, since the list may have been changed in another window. */
function left(list: SavedPlaylist, place: PlaylistPlace | undefined): LeftPlaylist {
  const none = { ...list, at: 0, file: null };
  if (!place) return none;
  const there = list.items[place.at];
  const at = there && playedFrom(there, place.film) ? place.at : list.items.findIndex((item) => playedFrom(item, place.film));
  if (at < 0) return none;
  const file = list.items[at].file === undefined ? torrentFile(place.film) : null;
  return { ...list, at, file: file ? Number(file[2]) : null };
}

/** The lists, the last used first. Reactive to what this window changes, and to what the history takes out. */
export function savedPlaylists(): LeftPlaylist[] {
  void store.changes;
  void history.stores;
  const places = readPlaces(localStorage.getItem(PLACES_KEY));
  const used = (list: SavedPlaylist) => Math.max(list.ts, places.get(list.id)?.ts ?? 0);
  return readPlaylists(raw())
    .sort((a, b) => used(b) - used(a))
    .map((list) => left(list, places.get(list.id)));
}

export function savedPlaylist(id: string | null): LeftPlaylist | null {
  return id === null ? null : (savedPlaylists().find((list) => list.id === id) ?? null);
}

/** Another window changed the storage, or may have. */
export function refreshPlaylists() {
  store.changes++;
}

/** The list `id` is left at its item `at`, playing `playing`; a film nothing may be written down about leaves no place. False: it was not written. */
function leave(id: string, at: number, playing: string | null): boolean {
  const may = !!playing && history.prefs.enabled && !isPrivatePath(playing);
  return write(PLACES_KEY, withPlace(localStorage.getItem(PLACES_KEY), id, may ? { film: sourceId(playing), at, ts: Date.now() } : null, raw()));
}

/** A new list. Its id, or null when it was not written. `playing`: the film at `at`, by its path. */
export function createPlaylist(name: string, items: QueueItem[], at: number, playing: string | null): string | null {
  const id = crypto.randomUUID();
  const said = freeName(cleanName(name), savedPlaylists().map((list) => list.name));
  if (!said || !items.length) return null;
  if (!write(PLAYLISTS_KEY, withPlaylist(raw(), { id, name: said, items, ts: Date.now() }))) return null;
  leave(id, at, playing);
  return id;
}

/** The list `id` holds the queue as it is now. Both or neither: the place it had may be another film's in the new order. */
export function updatePlaylist(id: string, items: QueueItem[], at: number, playing: string | null): boolean {
  const list = savedPlaylist(id);
  const was = raw();
  if (!list || !items.length || was === null) return false;
  if (!write(PLAYLISTS_KEY, withPlaylist(raw(), { ...list, items, ts: Date.now() }))) return false;
  if (leave(id, at, playing)) return true;
  write(PLAYLISTS_KEY, was);
  return false;
}

/** False: it was not written. A name left as it was, or empty, is nothing to write. */
export function renamePlaylist(id: string, name: string): boolean {
  const lists = savedPlaylists();
  const list = lists.find((l) => l.id === id);
  const said = cleanName(name);
  if (!list) return false;
  if (!said || said === list.name) return true;
  return write(PLAYLISTS_KEY, withPlaylist(raw(), { ...list, name: freeName(said, lists.filter((l) => l.id !== id).map((l) => l.name)) }));
}

export function deletePlaylist(id: string): boolean {
  if (!write(PLAYLISTS_KEY, withoutPlaylist(raw(), id))) return false;
  leave(id, 0, null);
  return true;
}

/** The list `id` plays its item `at` now, whose path is `playing`. A private film leaves the place as it was. */
export function notePlace(id: string, at: number, playing: string) {
  const list = savedPlaylist(id);
  if (!list || at < 0 || at >= list.items.length || !history.prefs.enabled || isPrivatePath(playing)) return;
  const film = sourceId(playing);
  const was = readPlaces(localStorage.getItem(PLACES_KEY)).get(id);
  if (was ? was.at === at && was.film === film : at === 0 && (list.items[0].file !== undefined || !torrentFile(film))) return;
  leave(id, at, playing);
}

/** What the history calls the film of an item. */
function itemId(item: QueueItem): string {
  return item.hash && item.file !== undefined ? torrentId(item.hash, item.file) : sourceId(item.src);
}

onRecentCleared(refreshPlaylists);
