/**
 * A queue the viewer puts together of files, links and torrents (ROADMAP-v2 V2-49): adding to it, opening the entries
 * mpv cannot open by itself, passing over the ones that do not open, and the saved playlists played as one.
 *
 * mpv's playlist stays the queue. A torrent's file stands in it by a reference (`queue-ref.ts`), which mpv is never
 * given: it holds the stretch around the film up to the nearest one, and `playlist.before` and `after` hold the rest,
 * as they do of a long season. When such an entry's turn comes it is opened here, as a new film, and the queue is put
 * around it again (`queueFilms`).
 */
import { pathsExist } from '$host/files';
import { open as pickPath } from '$host/dialogs';
import { getProperty } from '$host/mpv';

import { isAnnouncementSource } from './announce/played';
import { withFileDialog } from './chrome.svelte';
import { isDemoSource } from './demo.svelte';
import { sayOnceShown } from './endscreen.svelte';
import { baseName, displayName, extensionOf } from './format';
import { t } from './i18n.svelte';
import type { Attempt } from './latest';
import { recentLinks, rememberLink } from './history.svelte';
import { cancelLoadFailure, closeLinkBox, opening, overtaken } from './open.svelte';
import { showOsd } from './osd.svelte';
import { beginOpen, isNetworkSource, loadFiles, player, SUBTITLE_EXTENSIONS, watchOpens } from './player.svelte';
import { type PlaylistEntry, type QueuedFilm, appendToQueue, playlist, queueAim, queueFilms, queueFrom, queueSettled, waitingPath } from './playlist.svelte';
import { isPluginRef, isPluginSource } from './plugins/sources';
import { type QueueItem, expandAt, nextTry, sameItems } from './queue-items';
import {
  type QueuePlace,
  type QueueStep,
  isInfoHash,
  isQueuedRef,
  keyOfTorrent,
  nameOfMagnet,
  noteTorrentSource,
  parseQueuedRef,
  queuedNameOf,
  queuedRef,
  setQueueOpener,
  torrentSourceOf,
} from './queue-ref';
import { createPlaylist, notePlace, savedPlaylist, updatePlaylist } from './saved-playlists.svelte';
import { isLocalFile, isMagnet, isTorrentLink, magnetFor, parseTorrentUrl } from './source';
import { isShareSource } from './sync/share-source';
import { wire } from './sync/wire.svelte';
import { addTorrent, rememberedTorrent, rememberTorrent, torrent, torrentFailureText, torrentVideos } from './torrent.svelte';

// ---- What an entry is, now and in a saved list ----

/** Where the torrent `hash` is opened from: what this session heard, the start screen's record, or the hash alone. */
function sourceOfTorrent(hash: string): string {
  return torrentSourceOf(hash) ?? rememberedTorrent(hash)?.magnet ?? magnetFor(hash);
}

/** The entry as a saved list keeps it. Null for one that cannot be opened again by what it is: a plugin's film, a room's. */
export function itemOf(entry: Pick<PlaylistEntry, 'path' | 'title' | 'named'>): QueueItem | null {
  const { path } = entry;
  if (isPluginRef(path) || isPluginSource(path) || isShareSource(path) || isDemoSource(path) || isAnnouncementSource(path)) return null;
  const title = entry.named ? { title: entry.title } : {};
  const ref = parseQueuedRef(waitingPath(path));
  if (!ref) return { src: path, ...title };
  const file = ref.file === null ? {} : { file: ref.file };
  if (isInfoHash(ref.key)) return { src: sourceOfTorrent(ref.key), hash: ref.key, ...file, ...title };
  const src = torrentSourceOf(ref.key);
  return src ? { src, ...title } : null;
}

export function filmOf(item: QueueItem): QueuedFilm {
  if (item.hash) {
    noteTorrentSource(item.hash, item.src);
    return { path: queuedRef(item.hash, item.file ?? null), title: item.title };
  }
  if (!isTorrentLink(item.src)) return { path: item.src, title: item.title };
  return { path: queuedRef(keyOfTorrent(item.src), null), title: item.title ?? nameOfMagnet(item.src) ?? displayName(item.src, isLocalFile(item.src)) };
}

/** The queue as a list to save: its items, the place of the film that plays among them, and how many were left out. */
export function queueAsItems(): { items: QueueItem[]; at: number; left: number } {
  const all = playlist.all;
  const read = all.map(itemOf);
  // By the path first: mpv may say a file is up before it says where in the list it stands.
  const here = all.findIndex((e) => e.index === player.playlistPos);
  const playing = all[here]?.path === player.filePath ? here : all.findIndex((e) => e.path === player.filePath);
  const items = read.filter((item): item is QueueItem => item !== null);
  return { items, at: read.slice(0, Math.max(0, playing)).filter(Boolean).length, left: all.length - items.length };
}

// ---- Adding ----

/** Whether anything may be added to the queue: a plugin's is put together anew at each of its films, by the plugin. */
const pluginsQueue = () => playlist.all.some((e) => isPluginRef(e.path) || isPluginSource(e.path)) || isPluginSource(player.filePath ?? '');

/** Adds to the end of the queue; with nothing open the first one starts. */
export async function addToQueue(items: readonly QueueItem[]) {
  // A subtitle file dropped among the films is no film.
  const films = items.filter((item) => item.hash || !isLocalFile(item.src) || !SUBTITLE_EXTENSIONS.includes(extensionOf(item.src))).map(filmOf);
  if (!films.length) {
    showOsd(t('queue.nothing_to_add'));
    return;
  }
  if (!player.hasFile || isDemoSource(player.filePath ?? '')) {
    failedPaths.clear();
    await playFilms(films, 0, 1, null);
    return;
  }
  if (pluginsQueue()) {
    showOsd(t('queue.plugin_full'), { sub: t('queue.plugin_full_why') });
    return;
  }
  await appendToQueue(films);
  if (films.length === 1) showOsd(t('queue.added_one', { title: nameOf(films[0]) }));
  else showOsd(t('queue.added', { n: films.length }));
}

/** "Add files…": the queue's own way in, and the context menu's. */
export async function pickForQueue() {
  const picked = await withFileDialog(() => pickPath({ multiple: true })).catch(() => null);
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (paths.length) await addToQueue(paths.map((src) => ({ src })));
}

/** "Add to queue" of the link box: a link, a magnet or a link to a `.torrent`, kept among the recent ones as an opened one is. */
export function addLink(url: string) {
  const src = url.trim();
  if (!src) return;
  closeLinkBox();
  rememberLink(src);
  opening.box.recent = recentLinks();
  void addToQueue([{ src }]);
}

// ---- Opening ----

const nameOf = (film: QueuedFilm) => film.title || queuedNameOf(film.path) || displayName(film.path, isLocalFile(film.path));

/** One that did not open, and why. */
interface Dead {
  dead: string;
}
interface Ready {
  url: string;
  films: QueuedFilm[];
  at: number;
}

/** Makes the film at `at` one mpv can open; null when a newer open has begun. */
async function prepare(films: QueuedFilm[], at: number, run: Attempt): Promise<Ready | Dead | null> {
  const { path } = films[at];
  // The others' torrents wait again: this film may be of another one.
  const waiting = films.map((film) => ({ ...film, path: waitingPath(film.path) }));
  const ref = parseQueuedRef(waiting[at].path);
  if (!ref) {
    if (isPluginRef(path)) return { dead: t('plugin.film_failed') };
    if (isLocalFile(path)) {
      const [there] = await pathsExist({ paths: [path] }).catch(() => [true]);
      if (run.stale) return null;
      if (!there) return { dead: t('start.gone') };
    }
    return { url: path, films: waiting, at };
  }
  const source = isInfoHash(ref.key) ? sourceOfTorrent(ref.key) : torrentSourceOf(ref.key);
  if (!source) return { dead: t('start.torrent_lost') };
  let info;
  try {
    info = await addTorrent(source, { claim: run });
  } catch (e) {
    return run.stale ? null : { dead: torrentFailureText(e, source) };
  }
  if (overtaken(run, info)) return null;
  const hash = info.info_hash.toLowerCase();
  const videos = torrentVideos(info);
  const mine = (film: QueuedFilm) => {
    const r = parseQueuedRef(film.path);
    return r && (r.key === ref.key || r.key === hash) ? r : null;
  };
  // One whole torrent becomes its files, and this torrent's files their addresses: mpv goes through them by itself.
  const whole = ref.file === null ? expandAt(waiting, at, videos.map((v) => ({ path: queuedRef(hash, v.index), title: videos.length > 1 ? baseName(v.path) : nameOf(waiting[at]) }))) : waiting;
  const opened = whole.map((film) => {
    const file = mine(film)?.file ?? null;
    const url = file === null ? null : info.files.find((f) => f.index === file)?.url;
    return url ? { ...film, path: url } : film;
  });
  if (ref.file === null && !videos.length) return { dead: t('torrent.no_video') };
  if (isQueuedRef(opened[at].path)) return { dead: t('start.torrent_lost') };
  // How its files are reopened from the start screen, as for a torrent opened by hand; the history's rules are asked there.
  rememberTorrent(info, isMagnet(source) ? source : magnetFor(info.info_hash, info.name));
  if (torrent.info?.info_hash !== info.info_hash) torrent.info = info;
  return { url: opened[at].path, films: opened, at };
}

/// How long a skipped entry's popup may be taken for seen before the next film covers it.
const SAID_MS = 1200;
/// The last entry passed over on the way to the film being opened, and when it was said (0: not yet).
let passed: { name: string; at: number } | null = null;

function sayPassed(name: string, why?: string) {
  passed = { name, at: Date.now() };
  showOsd(t('queue.skipped', { title: name }), why ? { sub: why } : {});
}

/// The films tried and dead since one last came up, by their paths: a queue that repeats ends all the same.
const failedPaths = new Set<string>();
/// The way the queue was going when it was last asked for an entry.
let going: 1 | -1 = 1;

/**
 * Opens the film at `at` with the queue around it. One that cannot be opened is said, and the next one `step`'s way is
 * tried; a picked one (`step` null) is only said while a film is on screen, which plays on.
 */
async function playFilms(films: QueuedFilm[], at: number, step: QueueStep, list: string | null): Promise<boolean> {
  const run = beginOpen();
  going = step ?? 1;
  const goOn = step ?? (player.hasFile && !player.eofReached ? null : 1);
  const tried = new Set<number>();
  for (;;) {
    const film = films[at];
    queueAim.path = film.path;
    opening.busy = isQueuedRef(waitingPath(film.path));
    let why: string;
    try {
      const ready = await prepare(films, at, run);
      if (!ready || run.stale) return false;
      if ('dead' in ready) why = ready.dead;
      else {
        queueAim.path = ready.url;
        if (!(await loadFiles([ready.url], run, true))) return false;
        await queueFilms(ready.films, ready.at, list, run);
        if (!run.stale) placeNoted();
        return !run.stale;
      }
    } catch (e) {
      // Refused by mpv.
      if (run.stale) return false;
      console.warn('an entry of the queue was refused:', e);
      why = t('osd.open_failed');
    }
    opening.busy = false;
    tried.add(at);
    failedPaths.add(film.path);
    if (goOn === null) {
      showOsd(t('osd.open_failed_file', { name: nameOf(film) }), { sub: why });
      return false;
    }
    sayPassed(nameOf(film), why);
    const next = nextAlive(films, at, goOn, tried);
    if (next === null) {
      sayEnd(nameOf(film), why);
      return false;
    }
    at = next;
  }
}

/** The next place to try: not one tried in this run, nor a film that has failed since one last came up. */
function nextAlive(films: readonly { path: string }[], at: number, step: 1 | -1, tried: ReadonlySet<number>): number | null {
  const dead = new Set(tried);
  films.forEach((film, i) => failedPaths.has(film.path) && dead.add(i));
  return nextTry(films.length, at, step, player.loopMode === 'all', dead);
}

/// The way ran out of entries: the last one's failure is what is left to say.
function sayEnd(name: string, why?: string) {
  passed = null;
  showOsd(t('queue.none_left', { title: name }), why ? { sub: why } : {});
}

/** An entry the queue could not hand to mpv (`playEntry`). */
async function open(entry: QueuePlace, step: QueueStep): Promise<boolean> {
  // Picked: worth another try, whatever became of it before.
  if (step === null) failedPaths.clear();
  const all = playlist.all;
  let at = all.findIndex((e) => e.index === entry.index && e.path === entry.path);
  if (at < 0) at = all.findIndex((e) => e.path === entry.path);
  if (at < 0) return false;
  // One being taken out while it plays is not in the queue the next brings (`removeFromQueue`).
  const dropped = playlist.dropped === null ? -1 : all.findIndex((e) => e.index === player.playlistPos && e.path === playlist.dropped);
  const films = all.map(({ path, title, named }) => ({ path, title: named ? title : undefined }));
  if (dropped >= 0 && dropped !== at) {
    films.splice(dropped, 1);
    if (dropped < at) at--;
  }
  return playFilms(films, at, step, playlist.list);
}

// ---- What mpv says of the entries it holds ----

/// How long mpv is given to go on to the entry after one that failed; before the start screen is raised (300 ms).
const IDLE_LOOK_MS = 150;

/**
 * An entry did not open. mpv goes on by itself to the next one it holds; where it holds no more, the queue goes on
 * from here. Not in a room, which has its own word for it (`syncNoteLoadFailed`). From the bridge.
 */
export function queueLoadFailed() {
  if (queueFrom() === 'folder' || wire.on || pluginsQueue()) return;
  // Named now: by the time mpv has stood still, the path is nobody's.
  const path = playlist.all.some((e) => e.path === player.filePath) ? player.filePath : queueAim.path;
  if (!path) return;
  failedPaths.add(path);
  passed = { name: playlist.all.find((e) => e.path === path)?.title ?? displayName(path, isLocalFile(path)), at: 0 };
  const opens = watchOpens();
  const loads = player.fileLoads;
  setTimeout(() => void goOnIfIdle(opens, loads, path), IDLE_LOOK_MS);
}

async function goOnIfIdle(opens: { readonly stale: boolean }, loads: number, path: string) {
  // A first film may fail before the rest of its queue has been written.
  await queueSettled();
  const idle = await getProperty('idle-active', 'flag').catch(() => false);
  // Something opened, or is being opened: mpv went on, or the viewer did.
  if (!idle || opens.stale || player.fileLoads !== loads || queueFrom() !== 'chosen') return;
  const all = playlist.all;
  const at = all.findIndex((e) => e.path === path);
  if (at < 0) return;
  const next = nextAlive(all, at, going, new Set([at]));
  // The failure of a list that has run out is said as any other is (`reportLoadFailure`).
  if (next === null) {
    // Nothing is on its way any more, whatever the grace that verdict waits for.
    opening.busy = false;
    return;
  }
  cancelLoadFailure();
  sayPassed(all[at].title);
  await open(all[next], going);
}

/// How long a link may take to open before the wait is shown: a direct one is usually up by then.
const LINK_WAIT_MS = 400;

/**
 * mpv has gone on to another entry of the queue. One it opens by itself has no open of ours around it, and a link may
 * be ten seconds with yt-dlp over the last film's frame: the loading plate stands for it as for any link. It goes when
 * a film is up or the failure is said. From the bridge.
 */
export function queuePathMoved() {
  const path = player.filePath;
  if (!path || queueFrom() !== 'chosen' || wire.on || opening.busy) return;
  if (!isNetworkSource(path) || parseTorrentUrl(path) || isPluginSource(path)) return;
  setTimeout(() => {
    if (player.filePath !== path) return;
    // Refused while mpv has no file open. By mpv and not by `file-loaded`, which may come before the path does.
    void getProperty('seekable', 'flag').catch(() => {
      if (player.filePath === path && !opening.busy) opening.busy = true;
    });
  }, LINK_WAIT_MS);
}

/** Another film is about to be opened: what failed before it is no step on the way to it. From the bridge. */
export function queueOpening() {
  if (passed?.at === 0) passed = null;
}

/** A film is up. What was passed over on the way to it is said, if a popup had no time to. From the bridge. */
export function queueFileLoaded() {
  failedPaths.clear();
  going = 1;
  const said = passed;
  passed = null;
  if (said && (said.at === 0 || Date.now() - said.at < SAID_MS)) {
    const path = player.filePath;
    void sayOnceShown(null, (now) => now === path, () => showOsd(t('queue.skipped', { title: said.name })));
  }
  placeNoted();
}

// ---- Saved playlists ----

/** The film that plays, as the place its list is at: only while the queue is the list as it was saved. */
function placeNoted() {
  const id = playlist.list;
  const path = player.filePath;
  if (id === null || !path) return;
  const list = savedPlaylist(id);
  if (!list) return;
  const { items, at } = queueAsItems();
  if (sameItems(items, list.items)) notePlace(id, at, path);
}

/** Plays the saved list from where it was left, or from `at`. */
export async function playPlaylist(id: string, at?: number): Promise<boolean> {
  const list = savedPlaylist(id);
  if (!list) return false;
  failedPaths.clear();
  return playFilms(list.items.map(filmOf), at ?? list.at, 1, id);
}

/** The saved list the queue came from, when the queue is no longer what was saved. */
export function changedList(): { id: string; name: string } | null {
  const list = savedPlaylist(playlist.list);
  return list && !sameItems(queueAsItems().items, list.items) ? { id: list.id, name: list.name } : null;
}

/** Saves the queue under a name; the queue is that list from here. */
export function saveQueueAs(name: string): boolean {
  const { items, at, left } = queueAsItems();
  const id = createPlaylist(name, items, at, player.filePath);
  return said(id, left);
}

/** Saves the queue over the list it came from. */
export function saveQueueChanges(): boolean {
  const id = playlist.list;
  if (id === null) return false;
  const { items, at, left } = queueAsItems();
  return said(updatePlaylist(id, items, at, player.filePath) ? id : null, left);
}

function said(id: string | null, left: number): boolean {
  if (id === null) {
    showOsd(t('playlists.not_saved'));
    return false;
  }
  playlist.list = id;
  showOsd(t('playlists.saved', { name: savedPlaylist(id)?.name ?? '' }), left ? { sub: t('playlists.left_out', { n: left }) } : {});
  return true;
}

export function initQueueMix() {
  setQueueOpener(open);
}
