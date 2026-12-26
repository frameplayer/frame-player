/**
 * The play queue: mpv's playlist, the folder that fills it, and the posters the
 * end-of-file screen shows for the neighboring entries.
 *
 * `keep-open=always` stops mpv at the end of *every* entry, so advancing is
 * ours, with a countdown the viewer can cancel, and so is the wrap of
 * `loop-playlist`. A folder queue is built from a single opened file only:
 * several dropped together are an explicit selection.
 */

import { audioTrackNumbers, containerTitles as containerTitlesHost, folderEntries, pathsExist } from '$host/files';
import { posterFrame } from '$host/thumbs';
import { command, getProperty, setProperty } from '$host/mpv';

import { beforeClose } from './before-close';
import { cast } from './cast/state.svelte';
import { raiseCurtain } from './curtain.svelte';
import { baseName, displayName, extensionOf, normalizePath, samePath } from './format';
import { type Attempt, latest, widest } from './latest';
import { heldAround, movedTo, placeFrom } from './queue-window';
import { queueInserts } from './queue-growth';
import { SKIP_DEFAULTS, skipWaitsFrom, type SkipWait } from './skip-rules';
import { isPluginRef, openPluginRef, queuedTitleOf } from './plugins/sources';
import { entryPicked, isQueuedRef, noteQueuedName, openQueued, preparationOvertaken, queuedRef, queuedNameOf, type QueueStep } from './queue-ref';
import { type TrackNumber, albumOrder, naturalOrder } from './music';
import {
  AUDIO_EXTENSIONS,
  VIDEO_EXTENSIONS,
  beginOpen,
  isAudioPath,
  isNetworkSource,
  player,
  pointAtExternalTracks,
  readList,
} from './player.svelte';
import { isLocalFile, parseTorrentUrl, sourceId } from './source';

export interface PlaylistEntry {
  /// Its place in mpv's playlist; of an entry mpv does not hold (`before`, `after`), a number under -1 of its own.
  index: number;
  /// The path as mpv holds it, which is what we handed to `loadfile`.
  path: string;
  /// mpv's name or the container's read ahead, otherwise the file name tidied by `displayName`.
  title: string;
  /// The title came from the file rather than from its name; the others are worth opening, once.
  named: boolean;
}

/// Upper bound on the queue built from a folder, counting the opened file: a downloads folder can hold
/// thousands, and every entry is a `loadfile` command plus a row in the panel.
const QUEUE_LIMIT = 300;

/// Where in an unseen file to grab the poster, in seconds: past a black frame or a distributor's logo.
const POSTER_AT = 60;

/// Posters are blobs, and only the neighbors of the current entry are ever shown.
const POSTER_CACHE = 6;

const PREFS_KEY = 'frameplayer.playlist';

class PlaylistState {
  entries = $state<PlaylistEntry[]>([]);
  /// What stands before and after the stretch mpv holds around the film that plays: of a queue longer
  /// than mpv is given, and past an entry mpv cannot open (a torrent waiting its turn, queue-ref.ts).
  before = $state.raw<PlaylistEntry[]>([]);
  after = $state.raw<PlaylistEntry[]>([]);
  /// The entry being taken out while it plays: left out of the queue the one after it is put in.
  dropped: string | null = null;
  /// The queue as the viewer knows it, all of it.
  all = $derived<readonly PlaylistEntry[]>(this.before.length || this.after.length ? [...this.before, ...this.entries, ...this.after] : this.entries);
  /// The saved playlist the queue was opened from or saved as (`queue-mix.svelte.ts`); null for any other queue.
  list = $state<string | null>(null);
  /// Blob URLs by path, for the end-of-file cards.
  posters = $state<Record<string, string>>({});
  /// Queue the rest of the folder when a single file is opened.
  queueFolder = $state(true);
  /// Roll on to the next entry by itself when a file ends.
  autoAdvance = $state(true);
  /// How long until the "Skip intro" (and recap) offer and the credits' are taken by themselves, null
  /// for the button alone (`skip-rules.ts`). The credits' only while `autoAdvance` is on.
  skipIntro = $state<SkipWait>(SKIP_DEFAULTS.skipIntro);
  skipCredits = $state<SkipWait>(SKIP_DEFAULTS.skipCredits);
  /// The first episode of a season keeps its opening, whatever the wait.
  keepFirstIntro = $state(SKIP_DEFAULTS.keepFirstIntro);
  /// Read the start and end of a plugin's episodes over the network to find their openings and credits
  /// (`skip-detect.svelte.ts`). Never on a metered connection.
  skipOverNetwork = $state(true);
  /// Offer the openings, recaps and credits of two open databases, where the file itself gave nothing
  /// (`skip-databases.svelte.ts`).
  skipDatabases = $state(true);

  get hasQueue(): boolean {
    return player.playlistCount + this.before.length + this.after.length > 1;
  }

  /// Something to go back to and on to; round the ends of a queue that repeats the buttons do not go.
  get hasPrevious(): boolean {
    return player.playlistPos > 0 || this.before.length > 0;
  }

  get hasNext(): boolean {
    return player.playlistPos < player.playlistCount - 1 || this.after.length > 0;
  }
}

export const playlist = new PlaylistState();

export function loadPlaylistPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, unknown>;
    if (typeof saved.queueFolder === 'boolean') playlist.queueFolder = saved.queueFolder;
    if (typeof saved.autoAdvance === 'boolean') playlist.autoAdvance = saved.autoAdvance;
    Object.assign(playlist, skipWaitsFrom(saved));
    if (typeof saved.skipOverNetwork === 'boolean') playlist.skipOverNetwork = saved.skipOverNetwork;
    if (typeof saved.skipDatabases === 'boolean') playlist.skipDatabases = saved.skipDatabases;
  } catch {
    // corrupt entry — the defaults stay
  }
}

type PlaylistPrefs = Pick<PlaylistState, 'queueFolder' | 'autoAdvance' | 'skipIntro' | 'skipCredits' | 'keepFirstIntro' | 'skipOverNetwork' | 'skipDatabases'>;

export function setPlaylistPref<K extends keyof PlaylistPrefs>(key: K, value: PlaylistPrefs[K]) {
  (playlist as PlaylistPrefs)[key] = value;
  // Off: a look already reading the folder must not add to the queue after it. The queue already built stays.
  if (key === 'queueFolder' && !value) forgetFolder(true);
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        queueFolder: playlist.queueFolder,
        autoAdvance: playlist.autoAdvance,
        skipIntro: playlist.skipIntro,
        skipCredits: playlist.skipCredits,
        keepFirstIntro: playlist.keepFirstIntro,
        skipOverNetwork: playlist.skipOverNetwork,
        skipDatabases: playlist.skipDatabases,
      }),
    );
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

// ---- Reading the queue ----------------------------------------------------

const queueReads = latest();

/// The read started last: the one whose list is published.
let lastRead: Promise<void> = Promise.resolve();

/// mpv's playlist is being written again (`rebuildAround`): a part of it is nobody's to see.
let rebuilding = false;
/// A long season is on its way into mpv: what the viewer takes out meanwhile waits for it, or the list
/// it was begun with would bring it back.
let writing: Promise<unknown> | null = null;
/// The viewer's changes within what mpv holds, one after another: until the list has been read again,
/// `playlist.all` is not the queue they made.
let editing: Promise<unknown> | null = null;

async function writeSeason<T>(work: () => Promise<T>): Promise<T> {
  const mine = work().finally(() => writing === mine && (writing = null));
  writing = mine;
  return mine;
}

async function edit(work: () => Promise<void>): Promise<void> {
  const mine = (editing ?? Promise.resolve()).then(work, work).finally(() => editing === mine && (editing = null));
  editing = mine;
  return mine;
}

/** The queue is being written or changed at this moment. */
export const queueBusy = (): boolean => writing !== null || editing !== null;

async function queueWritten(): Promise<void> {
  await writing?.catch(() => {});
  await editing?.catch(() => {});
}

/** Once nothing is being written into mpv's playlist: the queue is whole. */
export async function queueSettled(): Promise<void> {
  await building?.catch(() => {});
  await queueWritten();
}

/// Read mpv's playlist into `playlist.entries`. A read overtaken by a later one waits for that one.
export async function loadPlaylist(): Promise<void> {
  let read = readPlaylist();
  lastRead = read;
  await read;
  while (lastRead !== read) {
    read = lastRead;
    await read;
  }
}

async function readPlaylist() {
  const run = queueReads.begin();
  const list = await readList('playlist', async (base, index) => {
    const path = await getStr(`${base}/filename`);
    if (!path) return null;
    // mpv fills `playlist/N/title` only for entries it has opened; `containerTitles` is the same
    // answer fetched early.
    const title = await getStr(`${base}/title`);
    const known = title || containerTitles.get(path) || queuedTitleOf(path) || queuedNameOf(path) || null;
    // Not `fileStem`, which sanitizes for a FILE name: "Show: Part 1" would become "Show_ Part 1".
    return {
      index,
      path,
      title: known || displayName(path),
      named: !!known,
    } satisfies PlaylistEntry;
  }).catch(() => [] as PlaylistEntry[]);
  if (run.stale || rebuilding) return;
  playlist.entries = list;
  // The queue that replaced the old one is read: unless its folder is being queued, it is chosen.
  if (queueOrigin === 'pending' && !building) queueOrigin = 'chosen';
  scheduleTitleRead();
}

// ---- Reading titles out of the files --------------------------------------

/// Container titles found so far, by path. Not stored: a store would be one more place for the privacy
/// rules.
const containerTitles = new Map<string, string>();

/// Paths already looked at, titled or not.
const titlesTried = new Set<string>();

let titleTimer: ReturnType<typeof setTimeout> | undefined;

/// Naming the queue is I/O, if fast (0.10 ms a file, warm cache), and the seconds right after a file
/// opens belong to that file.
const TITLE_READ_DELAY = 1200;

function scheduleTitleRead() {
  clearTimeout(titleTimer);
  if (playlist.entries.length < 2) return;
  titleTimer = setTimeout(() => void readQueueTitles(), TITLE_READ_DELAY);
}

/// The panel is open: read now rather than on the timer.
export function ensureQueueTitles() {
  clearTimeout(titleTimer);
  void readQueueTitles();
}

async function readQueueTitles() {
  const paths = playlist.entries
    .filter((e) => !e.named && !titlesTried.has(e.path) && !isNetworkSource(e.path))
    .map((e) => e.path);
  if (!paths.length) return;
  for (const path of paths) titlesTried.add(path);
  const titles = await containerTitlesHost({ paths }).catch(
    () => [] as (string | null)[],
  );
  let found = false;
  titles.forEach((title, i) => {
    if (!title) return;
    containerTitles.set(paths[i], title);
    found = true;
  });
  if (!found) return;
  // Rewritten in place: a full `loadPlaylist` is dozens of round-trips.
  playlist.entries = playlist.entries.map((e) => {
    const title = e.named ? null : containerTitles.get(e.path);
    return title ? { ...e, title, named: true } : e;
  });
}

async function getStr(prop: string): Promise<string | null> {
  const value = await getProperty(prop, 'string').catch(() => null);
  return value?.trim() || null;
}

// ---- Neighbors -----------------------------------------------------------

/**
 * How long the end screen counts down before starting the next entry, in ms. The
 * page arms a timer with it and the card draws a sweep of the same length.
 */
export const ADVANCE_MS = 5000;

/**
 * The entry `offset` steps away in all of the queue. The wrap is computed here:
 * under `keep-open=always` mpv never advances on its own, so `loop-playlist`
 * never fires.
 */
export function neighbor(offset: number): PlaylistEntry | null {
  const { all, before } = playlist;
  const target = placeFrom(all.length, before.length + player.playlistPos, offset, player.loopMode === 'all');
  return target === null ? null : (all[target] ?? null);
}

/**
 * Whether the player opens this entry instead of mpv, and puts the queue around it again: a torrent's
 * file waiting by reference (queue-ref.ts), and one of a torrent that is not the one playing, whose
 * address may answer nothing by now.
 */
export function opensApart(path: string): boolean {
  if (isQueuedRef(path)) return true;
  const torrent = parseTorrentUrl(path);
  return !!torrent && torrent.infoHash !== parseTorrentUrl(player.filePath ?? '')?.infoHash;
}

/** The same of an entry of the queue: one mpv does not hold is not in its playlist to go to. */
export function entryApart(entry: PlaylistEntry): boolean {
  return entry.index < -1 || opensApart(entry.path);
}

/**
 * What an entry is, whatever it is played from: a torrent's file by its reference, since its address is
 * another one the next time the torrent is opened. Two entries are the same film when this is the same.
 */
export function waitingPath(path: string): string {
  const torrent = parseTorrentUrl(path);
  return torrent ? queuedRef(torrent.infoHash, torrent.index) : path;
}

/// The entry of a chosen queue last asked for: which one failed, when mpv is too quick to say.
export const queueAim = { path: null as string | null };

/**
 * Going to an entry is an open like any other: claimed at once, so that an older one on its way does not come up
 * over it.
 */
function claimQueue(): Attempt {
  const run = beginOpen();
  preparationOvertaken();
  return run;
}

/// The last step to a neighbor. A second press quick on the first adds to it, so what counts is that
/// nothing but steps has been asked for since.
let steps: Attempt | null = null;
/// The entry the steps so far lead to, and where mpv stood then: until mpv is heard to have moved, the
/// next step is counted from there.
let stepAim: { index: number; from: number; at: number } | null = null;
/// How long a step mpv never answered is counted from.
const STEP_AIM_MS = 1500;

/** The entry a step leads to, those still on their way to mpv counted in. */
export function stepTarget(dir: 1 | -1): PlaylistEntry | null {
  const { all } = playlist;
  const pending = stepAim && steps && !steps.stale && stepAim.from === player.playlistPos && performance.now() - stepAim.at < STEP_AIM_MS;
  const from = pending ? all.findIndex((e) => e.index === stepAim?.index) : -1;
  if (from < 0) return neighbor(dir);
  const target = placeFrom(all.length, from, dir, player.loopMode === 'all');
  return target === null ? null : (all[target] ?? null);
}

/** Claims a step to the entry `index`. The answer says whether it is still wanted. */
export function claimStep(index: number): () => boolean {
  steps = claimQueue();
  stepAim = { index, from: player.playlistPos, at: performance.now() };
  return () => !!steps && !steps.stale;
}

/**
 * Whether going back onto this entry is opened by the player: a link in a queue of the viewer's. mpv
 * goes on from a dead one forward only, to the film the viewer has just left.
 */
export function opensBack(path: string, step: QueueStep): boolean {
  return step === -1 && queueOrigin === 'chosen' && isNetworkSource(path) && !parseTorrentUrl(path) && !isPluginRef(path);
}

/** The entry `path` that stood at `near` in a list changed since: its place now, the nearest where it is in it twice, or -1. */
export function placeAmong(list: readonly { path: string }[], path: string, near: number): number {
  const key = waitingPath(path);
  let best = -1;
  list.forEach((e, i) => {
    if (waitingPath(e.path) === key && (best < 0 || Math.abs(i - near) < Math.abs(best - near))) best = i;
  });
  return best;
}

/** Switch to a queue entry and play it. False: mpv refused to, and the file it has is left as it was,
 * not unpaused. `step`: the way the queue was going, where the next one after a dead entry is; none for
 * an entry that was picked. */
export async function playEntry(entry: PlaylistEntry, step: QueueStep = null): Promise<boolean> {
  // A plugin's episode is queued by its reference: its plugin is asked for a fresh address, and the
  // queue is built again around it (`queuePluginFilms`).
  if (isPluginRef(entry.path)) {
    // Not a press, which is what lets a plugin open a page: the countdown plays the next one too.
    if ((await openPluginRef(entry.path, undefined, false)) !== 'opened') return false;
    await setProperty('pause', false).catch(() => {});
    return true;
  }
  if (entryApart(entry) || opensBack(entry.path, step)) return openQueued(entry, step);
  const run = claimQueue();
  const gone = await goneFromChosen(entry.path);
  await queueWritten();
  if (run.stale) return false;
  if (gone) return openQueued(entry, step);
  // The numbers are another list's if it was written or changed meanwhile.
  const { all } = playlist;
  const there = all[all.findIndex((e) => e.index === entry.index && e.path === entry.path)] ?? all[placeAmong(all, entry.path, playlist.before.length + entry.index)];
  if (!there) return false;
  if (entryApart(there)) return openQueued(there, step);
  queueAim.path = entry.path;
  // The previous picture goes dark before mpv is told (curtain.svelte.ts). A selection may come from
  // several folders, so the entry's own is asked for its external tracks. The poster of the file
  // being left is taken meanwhile (before-close.ts).
  await Promise.all([raiseCurtain(), pointAtExternalTracks(entry.path), beforeClose()]);
  if (run.stale) return false;
  if (step === null) entryPicked(there.path);
  const opened = await command('playlist-play-index', [String(there.index)]).then(
    () => true,
    () => false,
  );
  if (!opened) return false;
  // `keep-open` paused us at the end of the previous file, and pause survives a file change.
  if (!run.stale) await setProperty('pause', false).catch(() => {});
  return true;
}

/**
 * Whether the file of a chosen queue is gone: a saved list outlives its files, and mpv would go on
 * forward without a word, whichever way the queue was going. A folder's queue is not asked about.
 */
export async function goneFromChosen(path: string): Promise<boolean> {
  if (queueOrigin !== 'chosen' || !isLocalFile(path)) return false;
  return pathsExist({ paths: [path] }).then((there) => there?.[0] === false, () => false);
}

// ---- Posters --------------------------------------------------------------

/**
 * Decode one frame of a file that is not open, for the end-of-file card: one at
 * a time, since a decode competes with playback (.claude/rules/thumbnails.md).
 */
let posterInFlight = false;

export async function ensurePoster(path: string) {
  // For a stream it would mean pulling the video down a second time.
  if (isNetworkSource(path) || isPluginRef(path)) return;
  if (playlist.posters[path] || posterInFlight) return;
  posterInFlight = true;
  try {
    const buf = await posterFrame({ path, pos: POSTER_AT });
    if (buf.byteLength <= 8) return;
    // The first 8 bytes are the PTS header the thumb service prefixes.
    const url = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
    playlist.posters = { ...playlist.posters, [path]: url };
    prunePosters();
  } catch {
    // no poster — the card shows its name and nothing else
  } finally {
    posterInFlight = false;
  }
}

function prunePosters() {
  const paths = Object.keys(playlist.posters);
  if (paths.length <= POSTER_CACHE) return;
  const next = { ...playlist.posters };
  for (const path of paths.slice(0, paths.length - POSTER_CACHE)) {
    URL.revokeObjectURL(next[path]);
    delete next[path];
  }
  playlist.posters = next;
}

export function dropPosters() {
  for (const url of Object.values(playlist.posters)) URL.revokeObjectURL(url);
  playlist.posters = {};
}

// ---- Building a queue from the folder -------------------------------------

/**
 * Put `entries` around the one at `at`, which is already loading and keeps its
 * natural position. `insert-at` is mpv 0.38+; without it the queue is forward-only.
 * The list is truncated *around* `at`: in a folder of thousands the episodes that
 * matter are its neighbors.
 */
async function queueAround(entries: string[], at: number, what: string, limit = QUEUE_LIMIT, run?: Attempt, alone = false) {
  if (at < 0 || entries.length < 2) return;

  const [from, to] = heldAround(entries.length, at, limit, (i) => isQueuedRef(entries[i]) || (alone && i > at));
  const chosen = entries.slice(from, to);
  if (chosen.length < entries.length) {
    console.info(`[playlist] ${what} has ${entries.length} videos, queued ${chosen.length}`);
  }

  await putAround(chosen, at - from, () => !!run && !hasTheList(run));
  // Awaited: `growFolderQueue` must see the entries added here.
  await loadPlaylist();
}

/// `chosen` into mpv's playlist around its entry at `here`, which is the only one there.
async function putAround(chosen: string[], here: number, over: () => boolean) {
  for (const path of chosen.slice(here + 1)) {
    // Another open has mpv's list now.
    if (over()) return;
    await command('loadfile', [path, 'append']).catch(() => {});
  }
  for (const [i, path] of chosen.slice(0, here).entries()) {
    if (over()) return;
    try {
      await command('loadfile', [path, 'insert-at', String(i)]);
    } catch {
      // mpv older than 0.38: keep what was appended and stop trying.
      break;
    }
  }
}

/// The files of the opened one's kind in its folder: a folder holding a film and its soundtrack is two
/// queues. Empty when the folder could not be read.
async function folderOfKind(openedPath: string, audio: boolean): Promise<string[]> {
  const siblings = await folderEntries({ path: openedPath }).catch(() => [] as string[]);
  const kind = audio ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  return siblings.filter((p) => kind.includes(extensionOf(p)));
}

/// Those files in the queue's order: an album's by its tags, a season's by name.
async function inQueueOrder(found: string[], audio: boolean): Promise<string[]> {
  if (found.length < 2) return found;
  return audio
    ? albumOrder(found, await audioTrackNumbers({ paths: found }).catch(() => []), baseName)
    : [...found].sort((a, b) => naturalOrder.compare(baseName(a), baseName(b)));
}

/// The folder the queue was built from, so that files appearing in it later join the queue. `known`:
/// every file of the kind seen since the watch began, normalized (`normalizePath`); one that left and
/// came back is not new.
interface FolderWatch {
  opened: string;
  audio: boolean;
  known: Set<string>;
}
let watched: FolderWatch | null = null;
let watchTimer: ReturnType<typeof setInterval> | undefined;
/// Each `queueFolder`, so one that finishes after a later open does nothing.
let folderGen = 0;
/// The look in progress and the watch it is for: a second asker waits for its answer.
let growing: { w: FolderWatch; answer: Promise<boolean> } | null = null;
/// Told whenever a look added files: the end screen may be waiting for a next one.
let grew: (() => void) | null = null;

export function onFolderGrew(f: () => void) {
  grew = f;
}
/// The first build of the queue, while it runs.
let building: Promise<void> | null = null;

/// How often the queued folder is read again: a directory listing, filtered in memory.
const FOLDER_LOOK_MS = 10_000;

/// How the queue came about: from the folder of the one file opened, chosen (several files, a
/// torrent's, a playlist), or not known yet, while `playlist.entries` may be the queue being replaced.
/// Apart from the watch: "Queue the folder" switched off stops the watch, not the queue.
export type QueueOrigin = 'folder' | 'chosen' | 'pending';
let queueOrigin: QueueOrigin = 'chosen';

export function queueFrom(): QueueOrigin {
  return queueOrigin;
}

/// The open that has mpv's playlist, and how many times it has been another's.
let listOwner: Attempt | null = null;
let listGen = 0;

/**
 * Whether the open `run` may still write its queue. Not only while it is the newest: going to another
 * entry of that queue claims the player too. Over once another open's film is handed to mpv
 * (`forgetFolder`, from `beforeLoad`).
 */
const hasTheList = (run: Attempt): boolean => !run.stale || (listOwner !== null && widest(listOwner) === widest(run));

/// The queue's own reset, by the open that has the list.
const startQueue = () => forgetFolder(false, listOwner);

/// Another file or a selection opened. `keepQueue`: only the look stops (the setting switched off).
/// `run`: the open that has mpv's list from here.
export function forgetFolder(keepQueue = false, run: Attempt | null = null) {
  if (!keepQueue) {
    listGen++;
    listOwner = run;
    queueOrigin = 'pending';
    ownQueue = false;
    playlist.list = null;
    playlist.before = [];
    playlist.after = [];
  }
  folderGen++;
  watched = null;
  clearInterval(watchTimer);
  watchTimer = undefined;
}

/** Queue the rest of the folder behind a file that is already loading. */
export function queueFolder(openedPath: string): Promise<void> {
  const b = buildFolderQueue(openedPath).finally(() => {
    if (building !== b) return;
    building = null;
    // No folder to queue (a link, the setting off, a folder that does not hold the file).
    if (queueOrigin === 'pending') queueOrigin = 'chosen';
  });
  building = b;
  return b;
}

async function buildFolderQueue(openedPath: string) {
  startQueue();
  const gen = folderGen;
  if (!playlist.queueFolder) return;
  if (isNetworkSource(openedPath)) return;
  const audio = isAudioPath(openedPath);
  const found = await folderOfKind(openedPath, audio);
  if (!found.length || gen !== folderGen) return;
  const videos = await inQueueOrder(found, audio);
  if (gen !== folderGen) return;
  // `samePath`, never `===`: the two sides come from different places, and on Windows one mixed
  // `E:/Videos\ep1.mkv` would cost the whole queue in silence.
  const at = videos.findIndex((p) => samePath(p, openedPath));
  if (at < 0) {
    // A path shape neither side expected: a report needs the two strings that disagree.
    console.warn('[playlist] opened file not found in its own folder', {
      openedPath,
      example: videos[0],
    });
    return;
  }
  // Watched even when it holds this file alone: the rest may be on its way.
  watched = { opened: openedPath, audio, known: new Set(found.map(normalizePath)) };
  queueOrigin = 'folder';
  // Not while paused mid-file: the listing keeps an external or network disk from sleeping. It goes on
  // at the end of a file (mpv pauses there too, and the end screen waits for a next one) and during a
  // cast, which holds mpv paused and advances along this queue.
  watchTimer = setInterval(() => {
    if (!player.paused || player.eofReached || cast.active) void growFolderQueue();
  }, FOLDER_LOOK_MS);
  await queueAround(videos, at, 'folder');
}

/**
 * Put the files that appeared in the queued folder into the queue, each where it
 * sorts. True when any was added. Only while a file of that folder is playing. A
 * file seen before and not queued stays out: the viewer removed it, or the limit
 * left it out.
 */
export function growFolderQueue(): Promise<boolean> {
  // The answer is whether that build gave this file a next one, or else whether a look after it did.
  if (building) return building.then(() => neighbor(1) !== null || growFolderQueue());
  const w = watched;
  if (growing && growing.w === w) return growing.answer;
  const now = player.filePath;
  if (!w || !playlist.queueFolder || !now || !w.known.has(normalizePath(now))) return Promise.resolve(false);
  const look = { w, answer: growFolder(w) };
  growing = look;
  void look.answer.finally(() => {
    if (growing === look) growing = null;
  });
  return look.answer;
}

async function growFolder(w: FolderWatch): Promise<boolean> {
  const found = await folderOfKind(w.opened, w.audio);
  if (watched !== w || !found.length) return false;
  const fresh = new Set(found.map(normalizePath).filter((p) => !w.known.has(p)));
  if (!fresh.size) return false;
  const ordered = await inQueueOrder(found, w.audio);
  await loadPlaylist();
  if (watched !== w) return false;
  // Places are worked out against this list, so it must be the whole of mpv's: otherwise the next look.
  const playing = player.filePath;
  if (
    playlist.entries.length !== player.playlistCount ||
    !playing ||
    !playlist.entries.some((e) => samePath(e.path, playing))
  ) {
    return false;
  }
  // Known from here, placed or left out for want of room.
  for (const p of fresh) w.known.add(p);
  const inserts = queueInserts(
    ordered,
    playlist.entries.map((e) => e.path),
    (p) => fresh.has(normalizePath(p)),
    QUEUE_LIMIT - playlist.entries.length,
  );
  let added = 0;
  for (const { path, at } of inserts) {
    // Something else opened meanwhile: the places are for another list.
    if (watched !== w) break;
    try {
      await command('loadfile', at === null ? [path, 'append'] : [path, 'insert-at', String(at)]);
      added++;
    } catch {
      // The ones after it counted on this one being in.
      break;
    }
  }
  if (added) {
    console.info(`[playlist] the folder grew: queued ${added} more`);
    await loadPlaylist();
    grew?.();
  }
  return added > 0;
}

/**
 * Queue the rest of a torrent behind the file being opened. It costs nothing: the
 * server selects a file only when mpv reads its URL (torrent/mod.rs). Ordered by
 * the *path inside the torrent*, not by the torrent's own file order.
 */
export async function queueTorrent(files: { path: string; url: string }[], openedUrl: string, run?: Attempt) {
  if ((run && !hasTheList(run)) || !playlist.queueFolder || files.length < 2) return;
  const sorted = [...files].sort((a, b) => naturalOrder.compare(a.path, b.path));
  await queueAround(
    sorted.map((f) => f.url),
    sorted.findIndex((f) => f.url === openedUrl),
    'torrent',
    QUEUE_LIMIT,
    run,
  );
}

/**
 * The queue undo brings a film back with, when it was chosen file by file: that list again around the
 * film already loading. The whole of it: the limit is for a queue nobody chose.
 */
export async function queueChosen(paths: string[], openedPath: string, run: Attempt) {
  // One with torrents in it stands around the film as it did.
  if (paths.some(isQueuedRef)) {
    const at = paths.findIndex((p) => sourceId(p) === sourceId(openedPath));
    if (at >= 0) await queueFilms(paths.map((path, i) => ({ path: i === at ? openedPath : path, title: queuedNameOf(path) ?? undefined })), at, null, run);
    return;
  }
  if (!hasTheList(run)) return;
  startQueue();
  queueOrigin = 'chosen';
  await queueAround(paths, paths.indexOf(openedPath), 'the chosen list', paths.length, run);
}

/**
 * A plugin's season around its film, already loading: the film at `at` by its address, the others by
 * their references (`plugin://…`), which mpv never opens itself (`playEntry`). Queued whatever "Queue
 * the folder" says, and never grows. mpv is given the part of a long season around the film; every
 * episode opened gets a part of its own around it.
 */
export async function queuePluginFilms(season: { path: string; title: string }[], at: number, run: Attempt) {
  if (!hasTheList(run)) return;
  startQueue();
  queueOrigin = 'chosen';
  await writeSeason(async () => {
    await queueAround(season.map((f) => f.path), at, 'the plugin’s season', QUEUE_LIMIT, run);
    if (hasTheList(run)) keepOutside(season, at);
  });
  if (!hasTheList(run)) return;
  // A film that reached its end meanwhile is handled again, now with a next one.
  grew?.();
}

/// A film of a queue put together by the viewer: its path or its reference, with a name when one is known.
export interface QueuedFilm {
  path: string;
  title?: string;
}

function noteNames(films: readonly QueuedFilm[]) {
  for (const { path, title } of films) {
    if (!title) continue;
    if (isQueuedRef(path) || parseTorrentUrl(path)) noteQueuedName(path, title);
    containerTitles.set(path, title);
  }
}

/**
 * The viewer's own queue around its film at `at`, already loading: a saved playlist, or the queue as
 * it was with one of its torrents opened (`queue-mix.svelte.ts`). `list`: the saved playlist it is.
 * `alone`: mpv is given nothing after the film until it is up (`opensBack`, `fillQueue`). `load` hands
 * the film to mpv first, as a part of the same work, so the viewer's changes meanwhile wait for the new
 * queue. False: it did not, or another open has the list.
 */
export async function queueFilms(films: QueuedFilm[], at: number, list: string | null, run: Attempt, load?: () => Promise<boolean>, alone = false): Promise<boolean> {
  const written = await writeSeason(async () => {
    if (load && !(await load())) return false;
    if (!hasTheList(run)) return false;
    startQueue();
    queueOrigin = 'chosen';
    ownQueue = true;
    playlist.list = list;
    noteNames(films);
    await queueAround(films.map((f) => f.path), at, 'the queue', QUEUE_LIMIT, run, alone);
    if (!hasTheList(run)) return false;
    keepOutside(films.map(({ path, title }) => ({ path, title: title ?? displayName(path) })), at, alone);
    return true;
  });
  if (written) grew?.();
  return written;
}

/** Gives mpv what stands after the film that came up by itself (`alone`). */
export function fillQueue(): Promise<void> {
  return writeSeason(() => rebuildAround([...playlist.all]));
}

/// The queue was put together by the viewer, of whatever it is made of.
let ownQueue = false;

/** The queue is the viewer's own work (`queue-mix.svelte.ts`), not a torrent's or a plugin's files, nor a selection. */
export const queueIsOwn = (): boolean => ownQueue && queueOrigin === 'chosen';

/** Adds to the end of the queue, which is the viewer's own from here: it no longer grows with its folder. */
export async function appendToQueue(films: QueuedFilm[]) {
  await queueSettled();
  await edit(() => append(films));
  // A film standing at its end gets the next one it did not have, as when a folder grows.
  grew?.();
}

async function append(films: QueuedFilm[]) {
  forgetFolder(true);
  queueOrigin = 'chosen';
  ownQueue = true;
  noteNames(films);
  // Past what mpv is given of a long queue, or an entry it cannot open: kept beside it until the queue
  // gets there.
  const apart = films.findIndex((f) => isQueuedRef(f.path));
  const room = playlist.after.length ? 0 : Math.min(apart < 0 ? films.length : apart, Math.max(0, QUEUE_LIMIT - player.playlistCount));
  let given = 0;
  // One mpv refused is kept with those after it, or it would stand behind them.
  for (; given < room; given++) {
    const taken = await command('loadfile', [films[given].path, 'append']).then(
      () => true,
      (e: unknown) => (console.warn('an entry was not queued:', e), false),
    );
    if (!taken) break;
  }
  const rest = films.slice(given);
  if (rest.length) {
    const lowest = Math.min(-1, ...[...playlist.before, ...playlist.after].map((e) => e.index));
    playlist.after = [
      ...playlist.after,
      ...rest.map(({ path, title }, i) => ({ index: lowest - 1 - i, path, title: title ?? displayName(path), named: !!title })),
    ];
  }
  await loadPlaylist();
}

/// What mpv's playlist does not hold of the queue `season`, whose film at `at` plays. By what mpv took:
/// an entry it refused is kept here, not lost.
function keepOutside(season: readonly { path: string; title: string }[], at: number, alone = false) {
  const held = new Set(playlist.entries.map((e) => e.path));
  // And by where it stands: a film may be in a list twice.
  const [from, to] = heldAround(season.length, at, QUEUE_LIMIT, (i) => isQueuedRef(season[i].path) || (alone && i > at));
  const before = season.slice(0, at).filter((e, i) => i < from || !held.has(e.path));
  const after = season.slice(at + 1).filter((e, i) => at + 1 + i >= to || !held.has(e.path));
  const apart = (entries: readonly { path: string; title: string }[], first: number): PlaylistEntry[] =>
    entries.map(({ path, title }, i) => ({ index: first - i, path, title, named: true }));
  playlist.before = apart(before, -2);
  playlist.after = apart(after, -2 - before.length);
}

/// Drop an entry. mpv renumbers what follows, so the list is re-read; the entry that is playing may go
/// too, and mpv moves on.
export async function removeFromQueue(index: number): Promise<void> {
  if (queueBusy()) {
    const at = playlist.all.findIndex((e) => e.index === index);
    const path = playlist.all[at]?.path;
    await queueWritten();
    // Its number is another by now.
    const there = path === undefined ? undefined : playlist.all[placeAmong(playlist.all, path, at)];
    return there ? removeFromQueue(there.index) : undefined;
  }
  if (index < -1) {
    playlist.before = playlist.before.filter((e) => e.index !== index);
    playlist.after = playlist.after.filter((e) => e.index !== index);
    return;
  }
  // mpv cannot move on by itself to an entry it does not hold or cannot open: the next is opened first,
  // and the queue it brings is without this one.
  if (index === player.playlistPos && nextApart()) return leaveCurrent();
  await edit(async () => {
    await command('playlist-remove', [String(index)]).catch(() => {});
    await loadPlaylist();
  });
}

function nextApart(): PlaylistEntry | null {
  const next = neighbor(1);
  return next && (isPluginRef(next.path) || entryApart(next)) ? next : null;
}

async function leaveCurrent(): Promise<void> {
  const next = nextApart();
  if (!next) return;
  const path = playlist.entries[player.playlistPos]?.path ?? null;
  playlist.dropped = path;
  await playEntry(next, 1).finally(() => playlist.dropped === path && (playlist.dropped = null));
}

/**
 * Takes the film that plays out of the queue, which goes on with the next one. Where nothing after it
 * opened, mpv lets go of it all the same: its file is closed when this returns, or about to be
 * (`trash.ts`).
 */
export async function removePlaying(): Promise<void> {
  const path = player.filePath;
  await queueWritten();
  // Another film came up meanwhile: it is not the one to leave.
  if (player.filePath !== path) return;
  if (nextApart()) await leaveCurrent();
  if (player.filePath !== path) return;
  // The path is the later of the two to change: a film handed to mpv has the list to itself.
  const held = await getProperty('path', 'string').catch(() => path);
  if (held !== path) return;
  await edit(async () => {
    await command('playlist-remove', ['current']);
    await loadPlaylist();
  });
}

/** Puts the entry at `from` in the queue (`playlist.all`) at `to`. */
export async function moveInQueue(from: number, to: number) {
  const { all, before, entries } = playlist;
  if (queueBusy() || from === to || !all[from] || !all[to]) return;
  const held = (at: number) => at >= before.length && at < before.length + entries.length;
  if (!held(from) || !held(to)) return writeSeason(() => rebuildAround(movedTo(all, from, to)));
  // mpv puts the entry in the place of index2, counted on the list as it stands: moving down needs one
  // more. In [A,B,C,D], A to index 2 is `playlist-move 0 3`.
  const at = from - before.length;
  const target = to - before.length;
  await edit(async () => {
    await command('playlist-move', [String(at), String(target > at ? target + 1 : target)]).catch((e: unknown) => {
      console.warn('playlist-move failed:', e);
    });
    await loadPlaylist();
  });
}

/// The queue in another order, with a move over an edge of what mpv holds: mpv keeps the film it plays, and is
/// given the part around it again.
async function rebuildAround(order: PlaylistEntry[]) {
  const at = order.findIndex((e) => e.index === player.playlistPos);
  if (at < 0) return;
  const gen = listGen;
  const [from, to] = heldAround(order.length, at, QUEUE_LIMIT, (i) => isQueuedRef(order[i].path));
  rebuilding = true;
  try {
    await command('playlist-clear', []);
    await putAround(order.slice(from, to).map((e) => e.path), at - from, () => gen !== listGen);
  } catch (e) {
    console.warn('the queue was not put in its new order:', e);
  } finally {
    rebuilding = false;
  }
  await loadPlaylist();
  if (gen === listGen) keepOutside(order, at);
}
