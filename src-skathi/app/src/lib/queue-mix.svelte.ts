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
import { getProperty, setProperty } from '$host/mpv';

import { isAnnouncementSource } from './announce/played';
import { withFileDialog } from './chrome.svelte';
import { cast } from './cast/state.svelte';
import { isDemoSource } from './demo.svelte';
import { sayOnceShown } from './endscreen.svelte';
import { baseName, displayName, extensionOf } from './format';
import { t } from './i18n.svelte';
import type { Attempt } from './latest';
import { recentLinks, rememberLink } from './history.svelte';
import { cancelLoadFailure, closeLinkBox, opening, overtaken } from './open.svelte';
import { showOsd } from './osd.svelte';
import { beginOpen, isNetworkSource, loadFiles, player, positionNow, SUBTITLE_EXTENSIONS, watchOpens } from './player.svelte';
import { type PlaylistEntry, type QueuedFilm, appendToQueue, fillQueue, opensBack, placeAmong, playlist, queueAim, queueBusy, queueFilms, queueFrom, queueSettled, waitingPath } from './playlist.svelte';
import { isPluginRef, isPluginSource } from './plugins/sources';
import { setPendingResume } from './resume.svelte';
import { type QueueItem, expandAt, itemKey, nextTry, placeInList } from './queue-items';
import {
  type QueuePlace,
  type QueueStep,
  isInfoHash,
  isQueuedRef,
  keyOfTorrent,
  nameOfMagnet,
  noteTorrentSource,
  noteWhole,
  parseQueuedRef,
  queuedNameOf,
  queuedRef,
  setQueueOpener,
  torrentSourceOf,
  wholeOf,
} from './queue-ref';
import { createPlaylist, notePlace, savedPlaylist, updatePlaylist } from './saved-playlists.svelte';
import { isLocalFile, isMagnet, isTorrentLink, magnetFor, parseTorrentUrl, sourceId } from './source';
import { isShareSource } from './sync/share-source';
import { wire } from './sync/wire.svelte';
import { addTorrent, rememberedTorrent, rememberTorrent, torrent, torrentFailureText, torrentVideos } from './torrent.svelte';
import { comesBack, whereNow } from './undo-log';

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

/// A queue on its way to the screen with its first film: a playlist opened, or films added with nothing open.
let coming: { films: QueuedFilm[]; run: Attempt } | null = null;

/** Adds to the end of the queue, the one on its way included; with nothing open the first one starts. */
export async function addToQueue(items: readonly QueueItem[]) {
  // A subtitle file dropped among the films is no film.
  const films = items.filter((item) => item.hash || !isLocalFile(item.src) || !SUBTITLE_EXTENSIONS.includes(extensionOf(item.src))).map(filmOf);
  if (!films.length) {
    showOsd(t('queue.nothing_to_add'));
    return;
  }
  const said = () => showOsd(films.length === 1 ? t('queue.added_one', { title: nameOf(films[0]) }) : t('queue.added', { n: films.length }));
  if (coming && !coming.run.stale) {
    coming.films.push(...films);
    said();
    return;
  }
  // Its first film is being handed to mpv. Asked and not simply awaited: two additions at once would both find nothing open.
  if (queueBusy()) await queueSettled();
  // A link may take ten seconds to come up, and the queue around it is there already.
  const onItsWay = opening.busy && queueFrom() === 'chosen' && player.playlistCount > 0;
  if ((!player.hasFile && !onItsWay) || isDemoSource(player.filePath ?? '')) {
    failedFilms.clear();
    await playFilms(films, 0, 1, null);
    return;
  }
  if (pluginsQueue()) {
    showOsd(t('queue.plugin_full'), { sub: t('queue.plugin_full_why') });
    return;
  }
  await appendToQueue(films);
  said();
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
/** What the film plays from, and what of a queue it is put into: nothing here is of the queue as it was when it was asked for. */
interface Ready {
  url: string;
  /** The torrent the film is of: the entries it goes for, and its files' addresses. */
  torrent?: { keys: readonly string[]; urls: ReadonlyMap<number, string> };
  /** The films that take the place of a torrent queued whole, and which of them plays. */
  whole?: { films: QueuedFilm[]; at: number };
}

/** Makes the film one mpv can open; null when a newer open has begun. `want`: the file to start with, of a torrent queued whole. */
async function prepare(film: QueuedFilm, run: Attempt, want: number | null): Promise<Ready | Dead | null> {
  const { path } = film;
  const ref = parseQueuedRef(waitingPath(path));
  if (!ref) {
    if (isPluginRef(path)) return { dead: t('plugin.film_failed') };
    if (isLocalFile(path)) {
      const [there] = await pathsExist({ paths: [path] }).catch(() => [true]);
      if (run.stale) return null;
      if (!there) return { dead: t('start.gone') };
    }
    return { url: path };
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
  if (ref.file === null && !videos.length) return { dead: t('torrent.no_video') };
  const first = Math.max(0, videos.findIndex((v) => v.index === want));
  const urls = new Map(info.files.map((f) => [f.index, f.url]));
  const url = urls.get(ref.file ?? videos[first].index);
  if (!url) return { dead: t('start.torrent_lost') };
  // How its files are reopened from the start screen, as for a torrent opened by hand; the history's rules are asked there.
  rememberTorrent(info, isMagnet(source) ? source : magnetFor(info.info_hash, info.name));
  if (torrent.info?.info_hash !== info.info_hash) torrent.info = info;
  const ready: Ready = { url, torrent: { keys: [ref.key, hash], urls } };
  if (ref.file === null) {
    noteWhole(ref.key, hash, videos.map((v) => v.index));
    const name = nameOf({ ...film, path: waitingPath(path) });
    ready.whole = { films: videos.map((v) => ({ path: queuedRef(hash, v.index), title: videos.length > 1 ? baseName(v.path) : name })), at: first };
  }
  return ready;
}

/**
 * The queue as it stands now, with what was prepared for its film at `at` in it. One whole torrent becomes its files,
 * and this torrent's files their addresses: mpv goes through them by itself. The other torrents' wait again.
 */
function withReady(films: readonly QueuedFilm[], at: number, ready: Ready): { films: QueuedFilm[]; at: number } {
  const waiting = films.map((film) => ({ ...film, path: waitingPath(film.path) }));
  const { torrent: own, whole } = ready;
  const all = whole ? expandAt(waiting, at, whole.films) : waiting;
  if (!own) return { films: all, at };
  const opened = all.map((film) => {
    const ref = parseQueuedRef(film.path);
    const url = ref && ref.file !== null && own.keys.includes(ref.key) ? own.urls.get(ref.file) : undefined;
    return url ? { ...film, path: url } : film;
  });
  return { films: opened, at: at + (whole?.at ?? 0) };
}

/// How long a skipped entry's popup may be taken for seen before the next film covers it.
const SAID_MS = 1200;
/// The last entry that did not open on the way to the film being opened, what to say of it, and when it was said (0: not yet).
let passed: { path: string; text: string; at: number } | null = null;

function sayPassed(path: string, text: string, why?: string) {
  passed = { path, text, at: Date.now() };
  showOsd(text, why ? { sub: why } : {});
}

const skipped = (name: string) => t('queue.skipped', { title: name });

/// The films tried and dead since one last came up, by what they are (`waitingPath`): a queue that repeats ends all the
/// same. Not by their addresses: a torrent's file that failed waits by its reference again once another one is opened.
const failedFilms = new Set<string>();
/// The way the queue was going when it was last asked for an entry.
let going: 1 | -1 = 1;
/// The film being opened has nothing after it in mpv's list until it is up (`opensBack`, or one picked over a film).
let alone = false;

/**
 * Opens the film at `at` with the queue around it. One that cannot be opened is said, and the next one `step`'s way is
 * tried; a picked one (`step` null) is only said while a film is on screen, which plays on: one mpv finds dead after
 * the film has gone brings it back (`comeBack`).
 *
 * `queue`: the films of a queue that is not on screen yet, or a look at the one that is. **It is read again when the
 * film is ready**: a torrent takes up to a minute and a half to be found, and what was added, taken out and moved
 * meanwhile is the queue the film goes into. The film itself is found in it by what it is.
 */
async function playFilms(queue: QueuedFilm[] | (() => QueuedFilm[]), at: number, step: QueueStep, list: string | null, want: number | null = null, run = beginOpen()): Promise<boolean> {
  const mine = typeof queue === 'function' ? null : { films: queue, run };
  coming = mine;
  try {
    return await playFrom(typeof queue === 'function' ? queue : () => queue, at, step, list, want, run);
  } finally {
    if (coming === mine) coming = null;
  }
}

async function playFrom(queue: () => QueuedFilm[], at: number, step: QueueStep, list: string | null, want: number | null, run: Attempt): Promise<boolean> {
  going = step ?? 1;
  const goOn = step ?? (player.hasFile && !player.eofReached ? null : 1);
  const tried = new Set<string>();
  let film = queue()[at];
  for (;;) {
    queueAim.path = film.path;
    opening.busy = isQueuedRef(waitingPath(film.path));
    /// Undefined: it could be opened, and was taken out of the queue meanwhile.
    let why: string | undefined;
    try {
      const ready = await prepare(film, run, want);
      if (!ready || run.stale) return false;
      // What the viewer is changing in the queue at this moment is in it before it is read.
      await queueSettled();
      if (run.stale) return false;
      const place = placeAmong(queue(), film.path, at);
      if ('dead' in ready) why = ready.dead;
      else if (place >= 0) {
        const now = withReady(queue(), place, ready);
        // Should mpv refuse the film, the queue it would have stood in is what goes on: the one on screen is let go of.
        queue = () => now.films;
        at = now.at;
        film = now.films[at];
        coming = null;
        queueAim.path = ready.url;
        const back = goOn === null || opensBack(ready.url, step);
        const loads = player.fileLoads;
        const load = () => {
          if (goOn === null) picking = ready.url;
          return loadFiles([ready.url], run, true).finally(() => (picking = null));
        };
        if (!(await queueFilms(now.films, at, list, run, load, back))) return false;
        // Up already, or `queueFileLoaded` sees to it.
        if (back && player.fileLoads === loads) alone = true;
        else if (back) await fillQueue();
        if (!run.stale) placeNoted();
        return !run.stale;
      }
    } catch (e) {
      // Refused by mpv.
      if (run.stale) return false;
      console.warn('an entry of the queue was refused:', e);
      why = t('osd.open_failed');
    }
    want = null;
    opening.busy = false;
    if (why !== undefined) {
      tried.add(waitingPath(film.path));
      failedFilms.add(waitingPath(film.path));
      if (goOn === null) {
        showOsd(t('osd.open_failed_file', { name: nameOf(film) }), { sub: why });
        return false;
      }
      sayPassed(film.path, skipped(nameOf(film)), why);
    }
    // Picked, and taken out before it was found: nothing is wanted any more.
    if (goOn === null) return false;
    const films = queue();
    const place = placeAmong(films, film.path, at);
    // Where it stood, the one after it stands now.
    const next = nextAlive(films, place >= 0 ? place : goOn === 1 ? at - 1 : at, goOn, tried);
    if (next === null) {
      if (why !== undefined) sayEnd(nameOf(film), why);
      return false;
    }
    at = next;
    film = films[at];
  }
}

/** The next place to try: not one tried in this run, nor a film that has failed since one last came up. */
function nextAlive(films: readonly { path: string }[], at: number, step: 1 | -1, tried: ReadonlySet<string>): number | null {
  const dead = new Set<number>();
  films.forEach(({ path }, i) => {
    const film = waitingPath(path);
    if (failedFilms.has(film) || tried.has(film)) dead.add(i);
  });
  return nextTry(films.length, at, step, player.loopMode === 'all', dead);
}

/// The way ran out of entries: the last one's failure is what is left to say.
function sayEnd(name: string, why?: string) {
  passed = null;
  showOsd(t('queue.none_left'), { sub: why ? `${name}: ${why}` : name });
}

/** An entry the queue could not hand to mpv (`playEntry`). */
async function open(entry: QueuePlace, step: QueueStep): Promise<boolean> {
  // Picked: worth another try, whatever became of it before.
  if (step === null) failedFilms.clear();
  const all = playlist.all;
  let at = all.findIndex((e) => e.index === entry.index && e.path === entry.path);
  if (at < 0) at = all.findIndex((e) => e.path === entry.path);
  if (at < 0) return false;
  const films = filmsNow();
  const place = placeAmong(films(), all[at].path, at);
  return place < 0 ? false : playFilms(films, place, step, playlist.list);
}

/** The queue as it stands whenever it is asked, without the one being taken out while it plays (`removePlaying`). */
function filmsNow(): () => QueuedFilm[] {
  const { dropped } = playlist;
  return () => {
    const now = playlist.all;
    const out = dropped === null ? -1 : now.findIndex((e) => e.index === player.playlistPos && e.path === dropped);
    return now.filter((_, i) => i !== out).map(({ path, title, named }) => ({ path, title: named ? title : undefined }));
  };
}

// ---- The film an entry was picked over ----

/** The film on screen when another was picked, as it was left, and the picked one, by what it is. */
interface Home {
  picked: string;
  film: string;
  at: number;
  pos: number;
  dur: number;
  paused: boolean;
  /** The picked one failed, and this film is on its way back. */
  failed: boolean;
}
let home: Home | null = null;
/// The picked film being handed to the loader: what plays is noted once it is about to go (`queueOpening`).
let picking: string | null = null;

function homeOf(picked: string): Home | null {
  const path = player.filePath;
  if (!path || !player.hasFile || player.eofReached || cast.active || wire.on || queueFrom() !== 'chosen' || pluginsQueue()) return null;
  const film = waitingPath(path);
  const at = placeAmong(playlist.all, path, playlist.before.length + player.playlistPos);
  if (at < 0 || film === waitingPath(picked)) return null;
  return { picked: waitingPath(picked), film, at, pos: whereNow()?.pos ?? positionNow(), dur: player.duration, paused: player.paused, failed: false };
}

/// How often mpv is asked whether it is still at a picked entry it said an error of, and for how long: its yt-dlp hook
/// may be getting the same link another way.
const LEFT_POLL_MS = 100;
const LEFT_WAIT_MS = 60_000;

/** The picked entry did not open: the film it was picked over again, where it was. mpv may have gone on to another. */
async function comeBack(from: Home, path: string, name: string, loads: number, opens: { readonly stale: boolean }) {
  await queueSettled();
  for (const until = Date.now() + LEFT_WAIT_MS; ; await new Promise((r) => setTimeout(r, LEFT_POLL_MS))) {
    const held = await getProperty('path', 'string').catch(() => null);
    const idle = !held && (await getProperty('idle-active', 'flag').catch(() => false));
    if (opens.stale || wire.on) return;
    if (held ? waitingPath(held) !== from.picked : idle) break;
    // It came up after all.
    if ((held && player.fileLoads !== loads) || Date.now() > until) return;
  }
  const films = filmsNow();
  const at = placeAmong(films(), from.film, from.at);
  // Taken out meanwhile: there is nothing to come back to.
  if (at < 0) return goOnIfIdle(opens, loads, path);
  cancelLoadFailure();
  sayPassed(path, t('osd.open_failed_file', { name }), isLocalFile(path) ? t('osd.open_failed_file_why') : undefined);
  const run = beginOpen();
  comesBack(run, sourceId(path));
  const letGo = setPendingResume(from.pos, from.paused, { id: sourceId(from.film), dur: from.dur, run });
  if (!(await playFilms(films, at, 1, playlist.list, null, run))) return letGo();
  // The loader starts playback, and the film may have been up, and paused, before that.
  const now = player.filePath;
  if (from.paused && !run.stale && now && waitingPath(now) === from.film) void setProperty('pause', true).catch(() => {});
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
  const film = waitingPath(path);
  failedFilms.add(film);
  const name = playlist.all.find((e) => e.path === path)?.title ?? displayName(path, isLocalFile(path));
  const opens = watchOpens();
  const loads = player.fileLoads;
  if (home?.picked === film) {
    if (!home.failed) void comeBack(home, path, name, loads, opens);
    home.failed = true;
    return;
  }
  passed = { path, text: skipped(name), at: 0 };
  setTimeout(() => void goOnIfIdle(opens, loads, path), IDLE_LOOK_MS);
}

async function goOnIfIdle(opens: { readonly stale: boolean }, loads: number, path: string) {
  // A first film may fail before the rest of its queue has been written.
  await queueSettled();
  const idle = await getProperty('idle-active', 'flag').catch(() => false);
  // Something opened, or is being opened: mpv went on, or the viewer did.
  if (!idle || opens.stale || player.fileLoads !== loads || queueFrom() !== 'chosen') return;
  const all = playlist.all;
  const at = placeAmong(all, path, 0);
  if (at < 0) return;
  let way = going;
  let next = nextAlive(all, at, way, new Set());
  // Nothing opens the way back: the queue goes on to where the viewer came from.
  if (next === null && way === -1) next = nextAlive(all, at, (way = 1), new Set());
  if (next === null) {
    // What the viewer opened has its own word for it (`reportLoadFailure`): the link box, for a link. One mpv went on to
    // by itself has none.
    if (!opening.attempting) {
      cancelLoadFailure();
      sayEnd(all[at].title);
    }
    // Nothing is on its way any more, whatever the grace that verdict waits for.
    opening.busy = false;
    return;
  }
  cancelLoadFailure();
  sayPassed(path, skipped(all[at].title));
  await open(all[next], way);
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
  alone = false;
  home = picking ? homeOf(picking) : null;
}

/** A film is up. What was passed over on the way to it is said, if a popup had no time to. From the bridge. */
export function queueFileLoaded() {
  failedFilms.clear();
  going = 1;
  home = null;
  if (alone) {
    alone = false;
    void queueSettled().then(fillQueue);
  }
  const said = passed;
  passed = null;
  if (said && (said.at === 0 || Date.now() - said.at < SAID_MS)) {
    // Not when it is that very film that came up: mpv says an error on the way to a link yt-dlp opens. Its path may
    // not have been heard of yet.
    const loads = player.fileLoads;
    const failed = waitingPath(said.path);
    void sayOnceShown(said.path, (now) => waitingPath(now) !== failed, () => player.fileLoads === loads && showOsd(said.text));
  }
  placeNoted();
}

// ---- Saved playlists ----

/** The files a torrent saved or queued whole has become, as keys of items; null for an item that is one film. */
function filesOf(item: QueueItem): string[] | null {
  if (item.file !== undefined || (!item.hash && !isTorrentLink(item.src))) return null;
  const whole = wholeOf(item.hash ?? keyOfTorrent(item.src));
  return whole && whole.files.map((file) => itemKey({ src: '', hash: whole.hash, file }));
}

/** The film that plays, as the place its list is at: only while the queue is the list as it was saved. */
function placeNoted() {
  const id = playlist.list;
  const path = player.filePath;
  if (id === null || !path) return;
  const list = savedPlaylist(id);
  if (!list) return;
  const { items, at } = queueAsItems();
  const place = placeInList(items, at, list.items, filesOf);
  if (place !== null) notePlace(id, place, path);
}

/** Plays the saved list from where it was left, or from `at`. */
export async function playPlaylist(id: string, at?: number): Promise<boolean> {
  const list = savedPlaylist(id);
  if (!list) return false;
  failedFilms.clear();
  return playFilms(list.items.map(filmOf), at ?? list.at, 1, id, at === undefined ? list.file : null);
}

/** The saved list the queue came from, when the queue is no longer what was saved. */
export function changedList(): { id: string; name: string } | null {
  const list = savedPlaylist(playlist.list);
  return list && placeInList(queueAsItems().items, 0, list.items, filesOf) === null ? { id: list.id, name: list.name } : null;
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
  setQueueOpener(open, () => {
    // The plate of what was being looked for: mpv's own way to its next entry has none.
    opening.busy = false;
    cancelLoadFailure();
  }, (path) => (home = homeOf(path)));
}
