/**
 * The saved playlists, in `frameplayer.playlists` (`queue-items.ts` has the format).
 *
 * A list is kept because the viewer saved it, so it is written with the history off and for films under an excluded
 * folder alike. The place it was left at is a record the player makes by itself, and follows the history's rules:
 * none for a private film or with the history off, and what the history forgets it forgets too
 * (docs/rules/sources-and-privacy.md).
 *
 * The storage is read at every question and never held: a window another player opened hands its own changes to this
 * one's storage (`guest-save.ts`), and a copy kept here would write over them.
 */
import { history, isPrivatePath, onRecentCleared, onStoresDropped } from './history.svelte';
import { PLAYLISTS_KEY, type QueueItem, type SavedPlaylist, cleanName, freeName, readPlaylists, withPlaylist, withoutPlaces, withoutPlaylist } from './queue-items';
import { sourceId, torrentId } from './source';

class Store {
  changes = $state(0);
}
const store = new Store();

const raw = () => localStorage.getItem(PLAYLISTS_KEY);

/** False: the storage did not take it (it is full). */
function write(next: string): boolean {
  try {
    localStorage.setItem(PLAYLISTS_KEY, next);
  } catch (e) {
    console.warn('the playlists were not saved:', e);
    return false;
  }
  store.changes++;
  return true;
}

/** The lists, the last used first. Reactive to what this window changes. */
export function savedPlaylists(): SavedPlaylist[] {
  void store.changes;
  return readPlaylists(raw());
}

export function savedPlaylist(id: string | null): SavedPlaylist | null {
  return id === null ? null : (savedPlaylists().find((list) => list.id === id) ?? null);
}

/** Another window changed the storage, or may have. */
export function refreshPlaylists() {
  store.changes++;
}

/** Whether the film at `path` may be written down as the place a list was left at. */
const mayKeepPlace = (path: string | null) => !!path && history.prefs.enabled && !isPrivatePath(path);

/** A new list. Its id, or null when it was not written. `playing`: the film at `at`, by its path. */
export function createPlaylist(name: string, items: QueueItem[], at: number, playing: string | null): string | null {
  const id = crypto.randomUUID();
  const said = freeName(cleanName(name), savedPlaylists().map((list) => list.name));
  if (!said || !items.length) return null;
  return write(withPlaylist(raw(), { id, name: said, items, at: mayKeepPlace(playing) ? at : 0, ts: Date.now() })) ? id : null;
}

/** The list `id` holds the queue as it is now. */
export function updatePlaylist(id: string, items: QueueItem[], at: number, playing: string | null): boolean {
  const list = savedPlaylist(id);
  if (!list || !items.length) return false;
  return write(withPlaylist(raw(), { ...list, items, at: mayKeepPlace(playing) ? at : 0, ts: Date.now() }));
}

export function renamePlaylist(id: string, name: string): boolean {
  const lists = savedPlaylists();
  const list = lists.find((l) => l.id === id);
  const said = cleanName(name);
  if (!list || !said || said === list.name) return false;
  return write(withPlaylist(raw(), { ...list, name: freeName(said, lists.filter((l) => l.id !== id).map((l) => l.name)) }));
}

export function deletePlaylist(id: string): boolean {
  return write(withoutPlaylist(raw(), id));
}

/** The list `id` plays its item `at` now, whose path is `playing`. */
export function notePlace(id: string, at: number, playing: string) {
  const list = savedPlaylist(id);
  if (!list || at < 0 || at >= list.items.length || at === list.at || !mayKeepPlace(playing)) return;
  write(withPlaylist(raw(), { ...list, at, ts: Date.now() }));
}

/** What the history calls the film of an item. */
export function itemId(item: QueueItem): string {
  return item.hash && item.file !== undefined ? torrentId(item.hash, item.file) : sourceId(item.src);
}

function forget(matches: (item: QueueItem) => boolean) {
  const next = withoutPlaces(raw(), matches);
  if (next !== null) write(next);
}
onStoresDropped((matches) => forget((item) => matches(itemId(item))));
onRecentCleared(() => forget(() => true));
