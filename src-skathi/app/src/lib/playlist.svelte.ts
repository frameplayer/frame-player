/**
 * The play queue: mpv's playlist, the folder that fills it, and the posters the
 * end-of-file screen shows for the neighboring entries.
 *
 * Two things here are not obvious and both are load-bearing.
 *
 * **The end of a file is a moment we own.** `keep-open=always` in the player's
 * initial options stops mpv at the end of *every* entry, not just the last one
 * (which is all `yes` does), so advancing is ours to do — with a countdown the
 * viewer can cancel, and with the wrap that `loop-playlist` would otherwise
 * perform invisibly.
 *
 * **A queue is only ever built from a single opened file.** Dropping five files
 * is an explicit selection and stays exactly that; opening one episode is the
 * case where the rest of the folder is wanted.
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
  /// What to show. A real name when there is one — mpv's, or the container's
  /// read ahead — otherwise the file name tidied by `displayName`.
  title: string;
  /// True when the title came from the file rather than from its name. Only
  /// the others are worth opening, and only once.
  named: boolean;
}

/// Upper bound on the queue built from a folder, counting the opened file.
/// A season is tens of files; a downloads folder can hold thousands, and every
/// entry is a `loadfile` command plus a row in the panel.
const QUEUE_LIMIT = 300;

/// Where in an unseen file to grab the poster for the end-of-file card. Far
/// enough in to be past a black frame or a distributor logo, and short enough
/// that any real episode reaches it.
const POSTER_AT = 60;

/// Posters are blobs; keeping every one ever decoded would leak a URL per file
/// visited. Only the neighbors of the current entry are ever shown.
const POSTER_CACHE = 6;

const PREFS_KEY = 'frameplayer.playlist';

class PlaylistState {
  entries = $state<PlaylistEntry[]>([]);
  /// What stands before and after the stretch mpv holds, which is always around the film that plays: of a season or
  /// a list longer than mpv is given, and past an entry mpv cannot open (a torrent waiting its turn, queue-ref.ts).
  /// Empty for every other queue.
  before = $state.raw<PlaylistEntry[]>([]);
  after = $state.raw<PlaylistEntry[]>([]);
  /// The entry being taken out while it plays, for the one after it: not in the season that one is queued in.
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
  /// How long until the "Skip intro" (and recap) offer and the credits' are taken by themselves, null for the
  /// button alone (`skip-rules.ts`). The credits' holds only while `autoAdvance` is on.
  skipIntro = $state<SkipWait>(SKIP_DEFAULTS.skipIntro);
  skipCredits = $state<SkipWait>(SKIP_DEFAULTS.skipCredits);
  /// The first episode of a season keeps its opening, whatever the wait.
  keepFirstIntro = $state(SKIP_DEFAULTS.keepFirstIntro);
  /// Read a few minutes of a plugin's episodes over the network to find their openings and credits
  /// (`skip-detect.svelte.ts`): this one's start and end, and the next one's. Never on a metered connection.
  skipOverNetwork = $state(true);
  /// Offer the openings, recaps and credits marked in two open databases, where nothing was found in the
  /// file itself (`skip-databases.svelte.ts`).
  skipDatabases = $state(true);

  get hasQueue(): boolean {
    return player.playlistCount + this.before.length + this.after.length > 1;
  }

  /// Something to go back to and on to, as the two buttons and the system's controls ask. Round the ends of a queue
  /// that repeats they do not go.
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
  // Off: a look already reading the folder must not add to the queue after it.
  // The queue already built stays the folder's (`queueFromFolder`).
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

/// Same guard as the track and chapter lists: a read is dozens of sequential
/// round-trips, and several things ask for one.
const queueReads = latest();

/// The read started last: the one whose list is published.
let lastRead: Promise<void> = Promise.resolve();

/// mpv's playlist is being written again around its film (`rebuildAround`): a part of it is nobody's to see.
let rebuilding = false;
/// A long season is on its way into mpv (`queuePluginFilms`, `rebuildAround`): what the viewer takes out meanwhile
/// waits for it, or the list it was begun with would bring it back.
let writing: Promise<unknown> | null = null;
/// What the viewer adds, takes out and moves within what mpv holds, one after another: until the list has been read
/// again, `playlist.all` is not the queue they made.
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

/// Read mpv's playlist into `playlist.entries`. Resolves once a list at least
/// as new as this call is published: a read overtaken by a later one waits
/// for that one (`latest` drops the older list).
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
    // mpv fills `playlist/N/title` from `media-title`, and only for entries it
    // has actually opened — so everything ahead of the playhead is unnamed
    // until it plays. `containerTitles` is the same answer fetched early.
    const title = await getStr(`${base}/title`);
    const known = title || containerTitles.get(path) || queuedTitleOf(path) || queuedNameOf(path) || null;
    // `displayName`, not a bare basename: a path is written for sorting, not
    // for reading. Not `fileStem` either, which sanitizes for use as a FILE
    // name and would turn "Show: Part 1" into "Show_ Part 1" on screen.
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

/// Container titles found so far, by path. Session-only: the read is cheap
/// enough not to be worth a store, and a store would be one more place the
/// privacy rules have to be enforced.
const containerTitles = new Map<string, string>();

/// Paths already looked at, so a file with no title tag is not reopened every
/// time the playlist changes.
const titlesTried = new Set<string>();

let titleTimer: ReturnType<typeof setTimeout> | undefined;

/// Delay before naming the queue. The read is fast (measured 0.10 ms per file
/// against a warm cache) but it is still I/O, and the seconds right after a
/// file opens belong to the file that is opening.
const TITLE_READ_DELAY = 1200;

function scheduleTitleRead() {
  clearTimeout(titleTimer);
  // A queue of one is the ordinary case and has nothing to list, so it does not
  // pay for this at all.
  if (playlist.entries.length < 2) return;
  titleTimer = setTimeout(() => void readQueueTitles(), TITLE_READ_DELAY);
}

/// Read now rather than on the timer — the panel is open and the names are
/// being looked at. Anything already tried is skipped, so this is free once
/// the delayed pass has run.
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
  // Rewritten in place rather than re-read: mpv has nothing new to say, and a
  // full `loadPlaylist` is dozens of round-trips for a change we already have.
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
 * The entry `offset` steps away, wrapping when the queue repeats: in all of the queue, what mpv does not hold too.
 *
 * The wrap is computed here rather than left to mpv: with `keep-open=always`
 * mpv never advances on its own, so `loop-playlist` never fires and "repeat
 * all" would otherwise do nothing at all.
 */
/**
 * How long the end screen counts down before starting the next entry.
 *
 * Here rather than in either place that reads it, because both must agree: the
 * page arms a timer with it and the card draws a progress sweep of exactly that
 * duration. Two copies would drift and the bar would finish early or late.
 */
export const ADVANCE_MS = 5000;

export function neighbor(offset: number): PlaylistEntry | null {
  const { all, before } = playlist;
  const target = placeFrom(all.length, before.length + player.playlistPos, offset, player.loopMode === 'all');
  return target === null ? null : (all[target] ?? null);
}

/**
 * Whether mpv cannot be told to go to this entry: it is opened by the player, and the queue put around it again. A
 * torrent's file waiting by reference (queue-ref.ts), and one queued by its address whose torrent is not the one
 * playing: the session may have let go of that torrent, and the address then answers nothing.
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
 * What an entry is, whatever it is played from at the moment: a torrent's file by its reference and never by its
 * address, which is another one the next time the torrent is opened. It is also what stands for the entry in the
 * queue once its torrent is not the one playing. Two entries of the queue are the same film when this is the same.
 */
export function waitingPath(path: string): string {
  const torrent = parseTorrentUrl(path);
  return torrent ? queuedRef(torrent.infoHash, torrent.index) : path;
}

/// The entry of a chosen queue last asked for, by its path: which one failed, when mpv is too quick to say.
export const queueAim = { path: null as string | null };

/**
 * Going to an entry mpv holds is an open like any other: claimed at once, so that a torrent still being looked for,
 * or a file on its way, does not come up over the newer choice.
 */
function claimQueue(): Attempt {
  const run = beginOpen();
  preparationOvertaken();
  return run;
}

/// The last step to a neighbor. Steps are relative, so a second press quick on the first adds to it and does not
/// replace it: what stands is that nothing but steps has been asked for since.
let steps: Attempt | null = null;
/// The entry the steps so far lead to, and where mpv stood when it was worked out: until mpv is heard to have moved,
/// the next step is counted from there.
let stepAim: { index: number; from: number; at: number } | null = null;
/// A step mpv never answered is not counted from for longer.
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

/** Claims a step to the entry `index` (`stepTarget`). The answer says whether it is still wanted. */
export function claimStep(index: number): () => boolean {
  steps = claimQueue();
  stepAim = { index, from: player.playlistPos, at: performance.now() };
  return () => !!steps && !steps.stale;
}

/**
 * Whether going back onto this entry is opened by the player: a link in a queue of the viewer's. mpv goes on from a
 * dead one forward only, to the film the viewer has just left; opened here, mpv has nothing after it until it is up.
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

/** Switch to a queue entry and play it. False: mpv refused to (the queue changed under the entry),
 * and the file it has is left as it was — not unpaused on the next one's account. `step`: the way the
 * queue was going, where the next one after a dead entry is; none for an entry that was picked. */
export async function playEntry(entry: PlaylistEntry, step: QueueStep = null): Promise<boolean> {
  // A plugin's episode is queued by its reference, never by an address that may have expired: its plugin is asked
  // for the film now (`openPluginRef`), and the queue is built again around what it answers (`queuePluginFilms`).
  if (isPluginRef(entry.path)) {
    // Not a press: the end-of-file countdown plays the next one too, and a press is what lets a plugin open a page.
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
  // The previous picture goes dark before mpv is told, not while it is
  // already opening the next one — see curtain.svelte.ts.
  // A queue built from one folder shares one answer, but a selection dropped
  // from several does not — so the entry's own folder is asked for alongside.
  // The poster of the file being left is taken meanwhile (before-close.ts).
  await Promise.all([raiseCurtain(), pointAtExternalTracks(entry.path), beforeClose()]);
  if (run.stale) return false;
  if (step === null) entryPicked(there.path);
  const opened = await command('playlist-play-index', [String(there.index)]).then(
    () => true,
    () => false,
  );
  if (!opened) return false;
  // `keep-open` paused us at the end of the previous file, and pause survives a
  // file change — without this the next episode opens on a still frame.
  if (!run.stale) await setProperty('pause', false).catch(() => {});
  return true;
}

/**
 * Whether the file is not there any more, asked for a queue that was chosen: its files come from many places and
 * a saved list outlives them. mpv would say nothing and go on forward, whichever way the queue was going. A
 * folder's queue was read from the folder and is not asked about.
 */
export async function goneFromChosen(path: string): Promise<boolean> {
  if (queueOrigin !== 'chosen' || !isLocalFile(path)) return false;
  return pathsExist({ paths: [path] }).then((there) => there?.[0] === false, () => false);
}

// ---- Posters --------------------------------------------------------------

/**
 * Decode one frame of a file that is not open, for the end-of-file card.
 *
 * One decode at a time and only for a card about to be shown: this is the same
 * budget the start screen keeps, for the same reason — a keyframe decode
 * competes with playback (see the storyboard notes in .claude/rules/thumbnails.md).
 */
let posterInFlight = false;

export async function ensurePoster(path: string) {
  // A poster is decoded out of the file; a stream has none to decode, and
  // asking would mean pulling the video down a second time.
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
 * Put `entries` around the one at `at`, which is already loading.
 *
 * The opened entry keeps its natural position rather than becoming entry zero:
 * the ones that sort before it are inserted ahead of it, so "previous episode"
 * means what it says. `insert-at` is mpv 0.38+; on anything older the insert
 * fails and the queue is simply forward-only, which is worth having anyway.
 *
 * The list is truncated *around* `at` rather than from the end: in a folder of
 * thousands — or a torrent holding an entire series — the episodes that matter
 * are its neighbors.
 */
async function queueAround(entries: string[], at: number, what: string, limit = QUEUE_LIMIT, run?: Attempt, alone = false) {
  if (at < 0 || entries.length < 2) return;

  const [from, to] = heldAround(entries.length, at, limit, (i) => isQueuedRef(entries[i]) || (alone && i > at));
  const chosen = entries.slice(from, to);
  if (chosen.length < entries.length) {
    console.info(`[playlist] ${what} has ${entries.length} videos, queued ${chosen.length}`);
  }

  await putAround(chosen, at - from, () => !!run && !hasTheList(run));
  // Awaited: the end of a short file asks for the queue once this returns
  // (`growFolderQueue`), and must see the entries it added.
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

/// Read the opened file's folder: the files of its kind (a song's songs, an
/// episode's videos — a folder holding a film and its soundtrack is two
/// queues, not one). Empty when the folder could not be read.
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

/// The folder the queue was built from, kept so that files appearing in it
/// later join the queue: a season still downloading in another program, with
/// the first episodes already being watched. `known` is every file of the
/// kind seen in the folder since the watch began, normalized (`normalizePath`):
/// one that left the folder and came back is not new.
interface FolderWatch {
  opened: string;
  audio: boolean;
  known: Set<string>;
}
let watched: FolderWatch | null = null;
let watchTimer: ReturnType<typeof setInterval> | undefined;
/// Each `queueFolder`, so one that finishes after a later open does nothing.
let folderGen = 0;
/// The look in progress and the watch it is for, so a second asker (the end
/// of a file) waits for its answer — only while that watch is still the one.
let growing: { w: FolderWatch; answer: Promise<boolean> } | null = null;
/// Told whenever a look added files (the end screen, which may be waiting on
/// the last file of the folder for a next one). Set by `onFolderGrew`.
let grew: (() => void) | null = null;

export function onFolderGrew(f: () => void) {
  grew = f;
}
/// The first build of the queue, while it runs: a short file can end before it.
let building: Promise<void> | null = null;

/// How often the queued folder is read again. A directory listing, filtered
/// in memory; the tags of an album are read only when something new is there.
const FOLDER_LOOK_MS = 10_000;

/// How the queue came about: built from the folder of the one file opened, chosen (several files, a
/// torrent's, a playlist), or not known yet — another open has begun and `playlist.entries` may still
/// be the queue it replaces. Kept apart from the watch: "Queue the folder" switched off stops the
/// watch, and the queue it built stays as it is.
export type QueueOrigin = 'folder' | 'chosen' | 'pending';
let queueOrigin: QueueOrigin = 'chosen';

export function queueFrom(): QueueOrigin {
  return queueOrigin;
}

/// The open that has mpv's playlist, and how many times it has been another's.
let listOwner: Attempt | null = null;
let listGen = 0;

/**
 * Whether the open `run` may still write its queue. Not only while it is the newest: going to another entry of that
 * very queue claims the player too, and the queue it goes through must be whole. Over once another open's film is
 * handed to mpv (`forgetFolder`, from `beforeLoad`).
 */
const hasTheList = (run: Attempt): boolean => !run.stale || (listOwner !== null && widest(listOwner) === widest(run));

/// The queue's own reset, by the open that has the list.
const startQueue = () => forgetFolder(false, listOwner);

/// The queue is no longer the folder's (another file or a selection opened). `keepQueue`: only the
/// look stops, the queue it built stays (the setting switched off). `run`: the open that has mpv's list from here.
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
  // A stream has no folder to look in. (`folder_entries` would take the URL for
  // a path, read a directory that does not exist and fail — harmlessly, but
  // there is no reason to ask.)
  if (isNetworkSource(openedPath)) return;
  const audio = isAudioPath(openedPath);
  const found = await folderOfKind(openedPath, audio);
  if (!found.length || gen !== folderGen) return;
  const videos = await inQueueOrder(found, audio);
  if (gen !== folderGen) return;
  // `samePath`, never `===`: the two sides come from different places — a
  // stored record or mpv's `path` against a directory read in Rust — and on
  // Windows one mixed `E:/Videos\ep1.mkv` costs the whole queue in silence.
  // `findIndex` answers −1, the caller returns without a word, and the player
  // looks like it decided this folder holds no other episodes.
  const at = videos.findIndex((p) => samePath(p, openedPath));
  if (at < 0) {
    // The folder was read and the file we just opened is not in it — a path
    // shape neither side expected, and previously the queue simply never
    // appeared. Say so: this is the only way the next report arrives with the
    // two strings that disagree.
    console.warn('[playlist] opened file not found in its own folder', {
      openedPath,
      example: videos[0],
    });
    return;
  }
  // Watched even when it holds this file alone: the rest may be on its way.
  watched = { opened: openedPath, audio, known: new Set(found.map(normalizePath)) };
  queueOrigin = 'folder';
  // Not while paused mid-file: a listing every 10 s of a paused film is what
  // keeps an external or network disk from sleeping (7.5 operations a second
  // measured on a folder of 3000 files), and the first tick after play resumes
  // catches up. It keeps looking at the end — mpv pauses there too, and the end
  // screen of the last file waits on these looks for the next one to arrive —
  // and during a cast, which holds mpv paused on the file it handed over while
  // the television plays: the cast advances along this same queue.
  watchTimer = setInterval(() => {
    if (!player.paused || player.eofReached || cast.active) void growFolderQueue();
  }, FOLDER_LOOK_MS);
  await queueAround(videos, at, 'folder');
}

/**
 * Put the files that appeared in the queued folder since it was last read
 * into the queue, each where it sorts. True when any was added.
 *
 * Only while a file of that folder is playing: a demo or anything opened
 * without `queueFolder` has a queue of its own. A file that was there before
 * and is not queued stays out — the viewer removed it, or the queue's limit
 * left it out.
 */
export function growFolderQueue(): Promise<boolean> {
  // The queue is still being built from the folder: its answer is whether
  // that build gave this file a next one, or else whether a look after it
  // (a file that came after the build read the folder) did.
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
  // Places are worked out against this list, so it has to be the whole of
  // mpv's: a read that failed (empty) or missed entries is left to the next look.
  const playing = player.filePath;
  if (
    playlist.entries.length !== player.playlistCount ||
    !playing ||
    !playlist.entries.some((e) => samePath(e.path, playing))
  ) {
    return false;
  }
  // Known from here: placed now, or left out on purpose (no room).
  for (const p of fresh) w.known.add(p);
  const inserts = queueInserts(
    ordered,
    playlist.entries.map((e) => e.path),
    (p) => fresh.has(normalizePath(p)),
    QUEUE_LIMIT - playlist.entries.length,
  );
  let added = 0;
  for (const { path, at } of inserts) {
    // Something else opened meanwhile (`beforeLoad`): mpv's playlist is no
    // longer the one these places were worked out for.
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
 * Queue the rest of a torrent behind the file being opened.
 *
 * A torrent holding a season *is* a playlist — the roadmap's observation, and it
 * costs nothing here because a URL is only a string: nothing is downloaded until
 * mpv actually reads one, at which point the server selects that file (see the
 * module header in torrent/mod.rs). So a twelve-episode torrent produces a
 * twelve-entry queue that still only fetches the episode being watched.
 *
 * Ordered by the *path inside the torrent*, not the torrent's own file order,
 * which is whatever the person who packed it happened to use.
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
 * The queue undo brings a film back with, when it was chosen file by file: that list again around
 * the film already loading, in place of the folder a single opened file would queue. The whole of
 * it, as it was opened: the limit is for a queue nobody chose.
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
 * A plugin's season around its film, already loading: the film at `at` by its address, the others by their
 * references (`plugin://…`), which mpv never opens itself; `playEntry` asks the plugin for each when it is played.
 * Chosen by the plugin, so it is queued whatever "Queue the folder" says, and never grows.
 *
 * mpv is given the part of a long season around the film, and the rest is kept here (`playlist.before`, `after`):
 * every episode opened is put in the middle of a part of its own, so the part follows the viewer by itself.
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
  // A film that reached its end while its season was being queued is handled again, now with a next one,
  // as when a folder grows (`onFolderGrew`).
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
 * The viewer's own queue around its film at `at`, already loading, which stands in it by the address it plays from:
 * a saved playlist, or the queue as it was with one of its torrents opened (`queue-mix.svelte.ts`). mpv holds the part
 * around the film, as of a long season. `list`: the saved playlist it is. `alone`: mpv is given nothing after the film
 * until it is up (`opensBack`, `fillQueue`). `load` hands the film to mpv first, as a part of the same work: what the
 * viewer changes in the queue meanwhile waits for the new one. False: it did not, or another open has the list.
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

/**
 * Adds to the end of the queue; what plays is not touched. The queue is the viewer's own from here: it no longer
 * grows with the folder it was built from, and undo brings it back as it is.
 */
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
  // Past what mpv is given of a long queue, or an entry it cannot open: kept beside it, and in mpv's part once the
  // queue gets there.
  const apart = films.findIndex((f) => isQueuedRef(f.path));
  const room = playlist.after.length ? 0 : Math.min(apart < 0 ? films.length : apart, Math.max(0, QUEUE_LIMIT - player.playlistCount));
  let given = 0;
  // One mpv refused is kept with those after it: past it they would stand before it.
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

/// What mpv's playlist does not hold of the queue `season`, whose film at `at` plays, each with a number of its own
/// for its place in it. By what mpv took, not by what it was given: an entry it refused is kept here, not lost.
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

/// Drop an entry. mpv renumbers what follows, so the list is re-read rather
/// than patched — and removing the entry that is playing is allowed, because
/// mpv handles it by moving on, which is what the viewer asked for.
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
  // mpv cannot move on by itself to a plugin's episode or a torrent waiting its turn, and may hold none after this
  // one though the queue goes on: the next is opened first, and the queue it brings is without this one.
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
 * Takes the film that plays out of the queue, which goes on with the next one: opened first, and waited for, where mpv
 * cannot go on to it by itself. Where nothing after it opened, mpv lets go of it all the same: its file is to be
 * closed when this returns, or about to be (`trash.ts`).
 */
export async function removePlaying(): Promise<void> {
  const path = player.filePath;
  await queueWritten();
  // Another film came up meanwhile: it is not the one to leave.
  if (player.filePath !== path) return;
  if (nextApart()) await leaveCurrent();
  if (player.filePath !== path) return;
  // Of the two the path is the later to hear of: a film handed to mpv has the list to itself.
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
  // The places it was dragged between are of a list that is being written.
  if (queueBusy() || from === to || !all[from] || !all[to]) return;
  const held = (at: number) => at >= before.length && at < before.length + entries.length;
  if (!held(from) || !held(to)) return writeSeason(() => rebuildAround(movedTo(all, from, to)));
  // mpv moves the entry so that it *takes the place of* index2, computed on
  // the list as it stands. Moving down therefore needs one more: in
  // [A,B,C,D], putting A at index 2 means `playlist-move 0 3` — with 2 it
  // would land before C, at index 1.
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
