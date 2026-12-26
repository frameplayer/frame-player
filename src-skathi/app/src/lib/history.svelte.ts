/**
 * Watch history, the "continue watching" list, and the privacy rules around them.
 *
 * Inside an excluded folder, or outside the allowed ones when there are any, nothing is written: no
 * position, no snapshot for a restart, no storyboard on disk. The last is the host's to enforce,
 * hence `setPrivatePaths`: privacy has to hold in all three places or it leaks. The decision itself
 * is privacy.ts's (docs/rules/sources-and-privacy.md).
 */

import { isGuestWindow } from '$host/new-window';
import { isDemoSource } from './demo.svelte';
import { groupOf, isPluginRef, isPluginSource, noteGone, parsePluginRef, pluginIsOn, pluginsKnown, refIsGone, refOf, refPrefixOf } from './plugins/sources';
import { setRoomAnswer } from './plugins/room-share.svelte';
import type { OwnRecord } from './plugins/resume-decision';
import { isAnnouncementSource } from './announce/played';

/// Nobody's film: the demo, or an announcement's video.
const notKept = (path: string | null | undefined) => isDemoSource(path) || isAnnouncementSource(path);
import { pathsExist, setPrivatePaths } from '$host/files';
import { oembedTitle } from '$host/system';
import {
  clearThumbCache,
  forgetPoster,
  forgetThumbs,
  forgetPrivateThumbs,
  forgetThumbsUnder,
  posterFrame,
  posterFrameWide,
  posterSaved,
  prunePosters,
  purgeLinkPosters,
} from '$host/thumbs';
import { torrentDir, torrentOfflineFile } from '$host/torrents';
import { open } from '$host/dialogs';

import { baseName, displayName, pathUnder } from './format';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { type Attempt, latest } from './latest';
import { isAudioPath, isNetworkSource, isSong, player, skipKind, type TrackWish } from './player.svelte';
import { FORGOTTEN_KEY, noteCleared, noteForgotten, parseForgotten, unnoteForgotten } from './import-v1/forgotten';
import { forgetInPending } from './import-v1/pending';
import { home, setHomeFolders, shownOnHome } from './home.svelte';
import { neighbors, newestOfEach, shownFrom, type RecentItem } from './recents';
import { creditsOf } from './skip-detect.svelte';
import type { SeriesSkip } from './skip-rules';
import { closingCreditsStart } from './closing-credits';
import { isLocalFile, parseTorrentUrl, sourceId, torrentFolderKey } from './source';
import { PLACES_KEY, placeFilm } from './queue-items';
import { isShareSource } from './sync/share-source';
import { storedMode, type UpscaleMode, type UpscaleRecords, type UpscaleScope } from './upscale-plan';
import {
  type PrivacyRules,
  doomedNow,
  hasWhitelist,
  isPrivateUnder,
  knownTorrentRoot,
  setKnownTorrentRoot,
  waitsForTorrentRoot,
} from './privacy';

/// Seconds to rewind when resuming.
export const RESUME_OFFSET = 3;

/// How many entries are looked for on disk before the list is published: more than the home screen
/// shows.
const CHECK_FIRST = 36;

const HISTORY_KEY = 'frameplayer.history';
const POSITIONS_KEY = 'frameplayer.positions';
const RESUME_KEY = 'frameplayer.resume';
const TRACKS_KEY = 'frameplayer.tracks';
/// The picture's shape per source, and per folder (`rememberShape`).
const SHAPES_KEY = 'frameplayer.shapes';
const FOLDER_SHAPES_KEY = 'frameplayer.shapes.folder';

/// `linkPosters`: whether a link's card gets a frame taken while it played (frame-poster.ts): the
/// one picture kept that is not from a file on this disk. Absent means on. `allowed`: folders
/// outside which nothing is kept; absent or empty means none. `allowLinks`: with those, links are
/// kept too. Absent means off.
type HistoryPrefs = {
  enabled: boolean;
  excluded: string[];
  allowed?: string[];
  allowLinks?: boolean;
  linkPosters?: boolean;
  seenLimit?: number;
};

/// What "Recently watched" may keep.
export const SEEN_LIMITS = [10, 30, 50, 100] as const;
const SEEN_DEFAULT = 30;

export type { RecentItem };

class History {
  prefs = $state<HistoryPrefs>({ enabled: true, excluded: [] });
  recent = $state<RecentItem[]>([]);
  removedName = $state<string | null>(null);
  /// Moved whenever the stores of what was watched change, so what is read from them on screen is
  /// read again: localStorage says nothing.
  stores = $state(0);
}

export const history = new History();

// ---- Chosen tracks, per file ---------------------------------------------
// A store apart from the watch positions, which are deleted once a file is finished: which dub a
// show is watched in outlives that. Only explicit choices: mirroring back what mpv selected would
// freeze it against later alang/slang changes.

/// An older shape, plain mpv ids. Still read: an id is meaningless in another file but exact in the
/// one it came from.
type TrackChoice = { aid?: string; sid?: string; ts: number };

type TrackEntry = {
  audio?: TrackWish;
  sub?: TrackWish;
  /// The second subtitle (`secondary-sid`), remembered like the first.
  sub2?: TrackWish;
  /// Subtitle and audio delay, in seconds. Here because it lives as long as the track choice: a
  /// badly muxed rip needs it every time.
  subDelay?: number;
  audioDelay?: number;
  /// `secondary-sub-delay`: usually another release's file, off by its own amount.
  sub2Delay?: number;
  /// mpv's `sub-speed`: subtitle fps / video fps.
  subSpeed?: number;
  /// The black bars removed from this file's picture (crop.svelte.ts). Never shared: one file's
  /// bars would cut another's picture off. What the viewer chose is `cropMode`.
  crop?: SavedCrop;
  /// In the folder store only: the crop mode chosen in this playlist, 'none' included.
  cropMode?: string;
  /// In the folder store only: openings skipped by hand, and whether to always skip them, by the
  /// series' title: a folder may hold more than one.
  openings?: Record<string, SeriesSkip>;
  /// Of one file in the file store, of the playlist in the folder store.
  adjust?: Adjust;
  /// In the same two stores as `adjust`; 'off' is kept only where a wider scope would otherwise
  /// show through (`upscaleWrites`).
  upscale?: UpscaleMode;
  ts: number;
};

export type Adjust = { brightness: number; contrast: number; saturation: number; gamma: number; hue: number };

/// A record written before hue existed has four fields.
function fullAdjust(a: Partial<Adjust> | null | undefined): Adjust | null {
  return a ? { brightness: 0, contrast: 0, saturation: 0, gamma: 0, hue: 0, ...a } : null;
}

/// The rectangle is stored so that reopening a file does not decode it again; the frame size beside
/// it places the hover preview on the kept part.
export type SavedCrop = { mode: string; rect: string; fw: number; fh: number };

function tracksLoad(): Record<string, TrackChoice> {
  try {
    return JSON.parse(localStorage.getItem(TRACKS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberTrackChoice(path: string, kind: 'audio' | 'sub', value: string) {
  if (isPrivatePath(path)) return;
  try {
    const map = tracksLoad();
    const entry: TrackChoice = { ...map[path], ts: Date.now() };
    if (kind === 'audio') entry.aid = value;
    else entry.sid = value;
    map[path] = entry;
    const keys = Object.keys(map);
    if (keys.length > 300) {
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - 300)) delete map[k];
    }
    localStorage.setItem(TRACKS_KEY, JSON.stringify(map));
  } catch {
    // not critical
  }
}

export function trackChoiceFor(path: string): TrackChoice | null {
  if (isPrivatePath(path)) return null;
  const entry = tracksLoad()[sourceId(path)];
  // Only the older shape has these.
  return entry && (entry.aid || entry.sid) ? entry : null;
}

// ---- Titles of network sources --------------------------------------------
// One cache by source id, filled from two places: mpv's title once a video plays, and the site's
// oEmbed endpoint for a link that never did.

const TITLES_KEY = 'frameplayer.titles';
const TITLES_LIMIT = 200;

function titlesLoad(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TITLES_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function titleFor(src: string): string | null {
  return titlesLoad()[sourceId(src)] ?? null;
}

export function rememberTitle(src: string, title: string) {
  if (!title.trim() || isPrivatePath(src) || notKept(src)) return;
  try {
    const map = titlesLoad();
    const id = sourceId(src);
    if (map[id] === title) return;
    map[id] = title;
    const keys = Object.keys(map);
    // No timestamps: a title never goes stale, and Object.keys is in insertion order.
    if (keys.length > TITLES_LIMIT) {
      for (const k of keys.slice(0, keys.length - TITLES_LIMIT)) delete map[k];
    }
    localStorage.setItem(TITLES_KEY, JSON.stringify(map));
  } catch {
    // not critical
  }
}

/**
 * Ask the site what the video is called, and remember the answer. The request tells someone what is
 * being watched, so it goes only to the site already serving the video, and only when nothing is
 * known. `standIn` says which names are not titles (the file name mpv puts in a title's place).
 */
export async function resolveTitle(
  src: string,
  standIn: (title: string) => boolean = () => false,
): Promise<string | null> {
  if (!isNetworkSource(src) || isPrivatePath(src)) return null;
  const known = titleFor(src);
  if (known && !standIn(known)) return known;
  // A clear or a forgotten video while the site answers drops the answer from the store, not from
  // the caller. Any removal counts: a title lost that way is asked for again, one written back
  // would be kept against the viewer's wish.
  const before = historyRemovals();
  const title = await oembedTitle({ url: src }).catch(() => null);
  if (!title || standIn(title)) return null;
  // Not kept by an additional window: a title has no time on it, so one asked for before a clear in
  // the first player would come back after it.
  if (historyRemovals() === before && !isGuestWindow) rememberTitle(src, title);
  return title;
}

// ---- Subtitles we downloaded ----------------------------------------------
// A record of the subtitle files this player put on disk, which tells them from the viewer's own.
// Detaching one has to delete the file too, or `sub-auto=fuzzy` picks it up at the next opening; a
// file that is not recorded is only detached. Private like the positions: the path is named after
// the video.

const DOWNLOADED_SUBS_KEY = 'frameplayer.subs';
const DOWNLOADED_SUBS_LIMIT = 200;

/**
 * Path → the file's SHA-256 as downloaded, newest first: by the hash the host tells it from a file
 * the viewer put there since. A bare list of paths (version 1's shape) reads as paths with no hash.
 */
function downloadedSubs(): Record<string, string | null> {
  try {
    const stored = JSON.parse(localStorage.getItem(DOWNLOADED_SUBS_KEY) ?? '{}');
    if (Array.isArray(stored)) {
      return Object.fromEntries(stored.filter((x) => typeof x === 'string').map((x: string) => [x, null]));
    }
    if (!stored || typeof stored !== 'object') return {};
    return Object.fromEntries(
      Object.entries(stored as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v : null]),
    );
  } catch {
    return {};
  }
}

export function rememberDownloadedSub(path: string, sha256: string) {
  if (!history.prefs.enabled || isPrivatePath(path)) return;
  try {
    const rest = Object.entries(downloadedSubs()).filter(([k]) => k !== path);
    const next = Object.fromEntries([[path, sha256], ...rest].slice(0, DOWNLOADED_SUBS_LIMIT));
    localStorage.setItem(DOWNLOADED_SUBS_KEY, JSON.stringify(next));
  } catch {
    // The subtitle still works, and is only detached later.
  }
}

/** Null: not ours, or recorded without one. */
export function downloadedSubIdentity(path: string): string | null {
  return downloadedSubs()[path] ?? null;
}

export function forgetDownloadedSub(path: string) {
  try {
    const next = downloadedSubs();
    delete next[path];
    localStorage.setItem(DOWNLOADED_SUBS_KEY, JSON.stringify(next));
  } catch {
    // nothing to do
  }
}

// ---- Recent links ---------------------------------------------------------

const LINKS_KEY = 'frameplayer.links';
/// Here because `IDENTIFIED_STORES` has to name it, and torrent depends on history, never back.
export const TORRENTS_KEY = 'frameplayer.torrents';
/// The covers the start screen found (`covers/store.ts`), keyed by what each was looked up for: a
/// file's id, a torrent's `torrent:<hash>/`, a series' folder (`<folder>\n<title>`).
export const COVERS_KEY = 'frameplayer.covers';
const LINKS_LIMIT = 8;

/// Links, most recent first. Apart from the positions: a link is worth offering again even when it
/// was closed after ten seconds.
export function recentLinks(): string[] {
  if (!history.prefs.enabled) return [];
  try {
    const list = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '[]');
    // One by one: under a whitelist a link is kept only with links allowed, a magnet only with the
    // torrents' folder allowed (privacy.ts).
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string' && !isPrivatePath(x)) : [];
  } catch {
    return [];
  }
}

export function rememberLink(url: string) {
  if (!history.prefs.enabled || isPrivatePath(url)) return;
  try {
    // By identity: a share button and the address bar give one video two addresses.
    const id = sourceId(url);
    const next = [url, ...recentLinks().filter((x) => sourceId(x) !== id)].slice(0, LINKS_LIMIT);
    localStorage.setItem(LINKS_KEY, JSON.stringify(next));
  } catch {
    // not critical
  }
}

export function forgetLinks() {
  try {
    localStorage.removeItem(LINKS_KEY);
  } catch {
    // nothing to do
  }
}

// ---- Chosen tracks, per file and per folder -------------------------------
// Per folder too: the dub picked in episode 1 should open with episode 2, a path the file store has
// never seen. The folder and not everywhere, because a folder is what a season is. A torrent has
// one as well: its info hash.

const FOLDER_TRACKS_KEY = 'frameplayer.tracks.folder';

/**
 * The folder scope a source belongs to, or null: a site is not a folder. A local path gives its
 * directory, case-insensitively, for one folder comes back spelled differently; a torrent gives
 * `torrent:<hash>/`. The trailing slash makes the key its own prefix, which is what
 * `purgeTorrentHistory` looks for.
 */
function folderScopeKey(path: string): string | null {
  // A plugin's film belongs to what its plugin says it does (a season), or to nothing.
  if (isPluginSource(path)) return groupOf(path);
  const torrent = parseTorrentUrl(path);
  if (torrent) return torrentFolderKey(torrent.infoHash);
  if (isNetworkSource(path)) return null;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return (cut > 0 ? path.slice(0, cut) : path).toLowerCase();
}

function entriesLoad(key: string): Record<string, TrackEntry> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    return {};
  }
}

function entriesSave(key: string, map: Record<string, { ts: number }>, limit: number): boolean {
  try {
    const keys = Object.keys(map);
    if (keys.length > limit) {
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - limit)) delete map[k];
    }
    localStorage.setItem(key, JSON.stringify(map));
    return true;
  } catch {
    // not critical
    return false;
  }
}

/** Record an explicit pick, for this file and for its folder. */
export function rememberTrack(path: string, kind: 'audio' | 'sub' | 'sub2', wish: TrackWish) {
  if (refuses(path)) return;
  const scopes: [string, string, number][] = [[TRACKS_KEY, sourceId(path), 300]];
  const folder = folderScopeKey(path);
  if (folder) scopes.push([FOLDER_TRACKS_KEY, folder, 200]);
  for (const [key, id, limit] of scopes) {
    const map = entriesLoad(key);
    map[id] = { ...map[id], [kind]: wish, ts: Date.now() };
    entriesSave(key, map, limit);
  }
}

/** Record a delay the viewer dialed in. Never per folder: a mux error belongs to one file. */
export function rememberDelay(path: string, kind: 'sub' | 'audio' | 'sub2', seconds: number) {
  if (refuses(path)) return;
  const map = entriesLoad(TRACKS_KEY);
  const id = sourceId(path);
  const field = kind === 'sub' ? 'subDelay' : kind === 'sub2' ? 'sub2Delay' : 'audioDelay';
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  // Zero is the default, and leaves no record behind.
  if (seconds === 0) delete entry[field];
  else entry[field] = seconds;
  map[id] = entry;
  entriesSave(TRACKS_KEY, map, 300);
}

/// Delays recorded for this source, zero meaning none. Zero has to be applied too: mpv keeps
/// `sub-delay` across a file change.
export function delaysFor(path: string): { sub: number; audio: number; sub2: number } {
  if (refuses(path)) return { sub: 0, audio: 0, sub2: 0 };
  const entry = entriesLoad(TRACKS_KEY)[sourceId(path)];
  return { sub: entry?.subDelay ?? 0, audio: entry?.audioDelay ?? 0, sub2: entry?.sub2Delay ?? 0 };
}

/// Record the subtitle stretch chosen for this source; 1 deletes the record.
export function rememberSubSpeed(path: string, factor: number) {
  if (refuses(path)) return;
  const map = entriesLoad(TRACKS_KEY);
  const id = sourceId(path);
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (factor === 1) delete entry.subSpeed;
  else entry.subSpeed = factor;
  map[id] = entry;
  entriesSave(TRACKS_KEY, map, 300);
}

/// 1 means none, and has to be applied too: mpv keeps `sub-speed` across a `loadfile`.
export function subSpeedFor(path: string): number {
  if (refuses(path)) return 1;
  return entriesLoad(TRACKS_KEY)[sourceId(path)]?.subSpeed ?? 1;
}

/// Null deletes it.
export function rememberCrop(path: string, crop: SavedCrop | null) {
  if (refuses(path)) return;
  const map = entriesLoad(TRACKS_KEY);
  const id = sourceId(path);
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (crop) entry.crop = crop;
  else delete entry.crop;
  map[id] = entry;
  entriesSave(TRACKS_KEY, map, 300);
}

export function cropFor(path: string): SavedCrop | null {
  if (refuses(path)) return null;
  return entriesLoad(TRACKS_KEY)[sourceId(path)]?.crop ?? null;
}

// ---- The picture's shape, per source and per folder -------------------------
// mpv knows the picture's shape only once its decoder has the file, seconds late for a torrent or a
// link. The shape it had last time, or the last one seen in its folder, is what the window opens at
// (`openAtShape`, window-prefs.svelte.ts); a wrong guess is corrected by the ordinary fit.
//
// Stores of their own: every film opened leaves one, and in the track store they would push out the
// dubs and delays.

export type PictureShape = { w: number; h: number };
type ShapeEntry = PictureShape & { ts: number };

const SHAPE_LIMIT = 500;
const FOLDER_SHAPE_LIMIT = 200;

function shapesLoad(key: string): Record<string, unknown> {
  const map = jsonAt(key, '{}');
  return map && typeof map === 'object' && !Array.isArray(map) ? (map as Record<string, unknown>) : {};
}

function shapeOk(v: unknown): v is PictureShape {
  const s = v as Partial<PictureShape> | null;
  return !!s && Number.isFinite(s.w) && Number.isFinite(s.h) && (s.w as number) > 0 && (s.h as number) > 0;
}

/// Under the same rules as a chosen track.
export function rememberShape(path: string, shape: PictureShape) {
  if (!shapeOk(shape) || notKept(path) || refuses(path)) return;
  const w = Math.round(shape.w);
  const h = Math.round(shape.h);
  const scopes: [string, string, number][] = [[SHAPES_KEY, sourceId(path), SHAPE_LIMIT]];
  const folder = folderScopeKey(path);
  if (folder) scopes.push([FOLDER_SHAPES_KEY, folder, FOLDER_SHAPE_LIMIT]);
  for (const [key, id, limit] of scopes) {
    const map = shapesLoad(key) as Record<string, ShapeEntry>;
    const was = map[id];
    if (was && was.w === w && was.h === h) continue;
    map[id] = { w, h, ts: Date.now() };
    entriesSave(key, map, limit);
  }
}

/// The shape `path`'s picture had when it was last shown, or (`folder`) the last one seen in its
/// folder.
export function rememberedShape(path: string, folder = true): PictureShape | null {
  // A sound file's window has no picture to take the shape of.
  if (notKept(path) || isAudioPath(path) || refuses(path)) return null;
  const own = shapesLoad(SHAPES_KEY)[sourceId(path)];
  if (shapeOk(own)) return { w: own.w, h: own.h };
  const scope = folder ? folderScopeKey(path) : null;
  if (!scope) return null;
  const near = shapesLoad(FOLDER_SHAPES_KEY)[scope];
  return shapeOk(near) ? { w: near.w, h: near.h } : null;
}

export function hasPlaylistScope(path: string): boolean {
  return !!folderScopeKey(path);
}

/// For this source's playlist; a link has none.
export function rememberCropMode(path: string, mode: string) {
  if (refuses(path)) return;
  const key = folderScopeKey(path);
  if (!key) return;
  const map = entriesLoad(FOLDER_TRACKS_KEY);
  map[key] = { ...map[key], cropMode: mode, ts: Date.now() };
  entriesSave(FOLDER_TRACKS_KEY, map, 200);
}

export function cropModeFor(path: string): string | null {
  if (refuses(path)) return null;
  const key = folderScopeKey(path);
  return key ? (entriesLoad(FOLDER_TRACKS_KEY)[key]?.cropMode ?? null) : null;
}

/// In this source's folder, torrent or plugin's group.
export function seriesSkip(path: string, title: string): SeriesSkip | null {
  if (refuses(path)) return null;
  const key = folderScopeKey(path);
  const kept = key && entriesLoad(FOLDER_TRACKS_KEY)[key]?.openings;
  return (kept && Object.hasOwn(kept, title) && kept[title]) || null;
}

/// True when it was written.
export function rememberSeriesSkip(path: string, title: string, value: SeriesSkip): boolean {
  if (refuses(path)) return false;
  const key = folderScopeKey(path);
  if (!key) return false;
  const map = entriesLoad(FOLDER_TRACKS_KEY);
  map[key] = { ...map[key], openings: { ...map[key]?.openings, [title]: value }, ts: Date.now() };
  return entriesSave(FOLDER_TRACKS_KEY, map, 200);
}

// ---- Picture adjustments ---------------------------------------------------
// Three scopes, narrowest first: this file, its playlist (the folder, or the torrent), every file.
// The last has a key of its own: it belongs to no source.

const ADJUST_KEY = 'frameplayer.picture';

export type AdjustScope = 'file' | 'folder' | 'all';

/// What each scope holds for this source, and whether it has a folder scope at all (a link does
/// not).
export function adjustScopes(path: string): {
  file: Adjust | null;
  folder: Adjust | null;
  all: Adjust | null;
  hasFolder: boolean;
} {
  const folderKey = folderScopeKey(path);
  const priv = refuses(path);
  return {
    file: priv ? null : fullAdjust(entriesLoad(TRACKS_KEY)[sourceId(path)]?.adjust),
    folder: priv || !folderKey ? null : fullAdjust(entriesLoad(FOLDER_TRACKS_KEY)[folderKey]?.adjust),
    all: loadAdjustAll(),
    hasFolder: !!folderKey,
  };
}

export function loadAdjustAll(): Adjust | null {
  try {
    const raw = localStorage.getItem(ADJUST_KEY);
    return raw ? fullAdjust(JSON.parse(raw) as Partial<Adjust>) : null;
  } catch {
    return null;
  }
}

/// Write one scope for this source; null deletes it. `path` is not read for `all`.
export function writeAdjust(path: string, scope: AdjustScope, value: Adjust | null) {
  if (scope === 'all') {
    try {
      if (value) localStorage.setItem(ADJUST_KEY, JSON.stringify(value));
      else localStorage.removeItem(ADJUST_KEY);
    } catch {
      // not kept past this run
    }
    return;
  }
  if (refuses(path)) return;
  const [key, id, limit] =
    scope === 'file'
      ? [TRACKS_KEY, sourceId(path), 300]
      : [FOLDER_TRACKS_KEY, folderScopeKey(path), 200];
  if (!id) return;
  const map = entriesLoad(key);
  if (!value && !map[id]?.adjust) return;
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (value) entry.adjust = value;
  else delete entry.adjust;
  map[id] = entry;
  entriesSave(key, map, limit as number);
}

// ---- The upscaler -----------------------------------------------------------
// This file and its playlist, in the stores the picture adjustments use, and, for a plugin's film,
// everything from that plugin. No global scope: whether a picture is worth enlarging is a property
// of a source.

/// The mode chosen for everything from a plugin, filed under what all its films' references begin
/// with (`refPrefixOf`), so removing the plugin takes it too. A store of its own, without a limit:
/// the folder store drops its oldest of 200, and a choice made once for a catalog would be that
/// one.
const PLUGIN_UPSCALE_KEY = 'frameplayer.upscale.plugin';

/// Null for any other source, and for a film of a plugin removed while it played.
function pluginOf(path: string): string | null {
  const ref = refOf(path);
  return ref && !refIsGone(ref) ? (parsePluginRef(ref)?.plugin ?? null) : null;
}

/// What each scope holds for this source, whether it has a folder scope at all (a link does not,
/// nor does a plugin's film without a `group`), and which plugin it is of.
export function upscaleScopes(path: string): { held: UpscaleRecords; hasFolder: boolean; plugin: string | null } {
  const folderKey = folderScopeKey(path);
  const plugin = pluginOf(path);
  const priv = refuses(path);
  const at = (key: string, id: string | null) => (priv || !id ? null : storedMode(entriesLoad(key)[id]?.upscale));
  return {
    held: {
      file: at(TRACKS_KEY, sourceId(path)),
      folder: at(FOLDER_TRACKS_KEY, folderKey),
      plugin: at(PLUGIN_UPSCALE_KEY, plugin && refPrefixOf(plugin)),
    },
    hasFolder: !!folderKey,
    plugin,
  };
}

/// Write one scope for this source; null deletes it. False when the store refused it.
export function writeUpscale(path: string, scope: UpscaleScope, value: UpscaleMode | null): boolean {
  if (refuses(path)) return true;
  if (scope === 'plugin') {
    const plugin = pluginOf(path);
    if (!plugin) return true;
    const map = entriesLoad(PLUGIN_UPSCALE_KEY);
    const id = refPrefixOf(plugin);
    if (value) map[id] = { upscale: value, ts: Date.now() };
    else if (map[id]) delete map[id];
    else return true;
    return entriesSave(PLUGIN_UPSCALE_KEY, map, Infinity);
  }
  const [key, id, limit] =
    scope === 'file'
      ? [TRACKS_KEY, sourceId(path), 300]
      : [FOLDER_TRACKS_KEY, folderScopeKey(path), 200];
  if (!id) return true;
  const map = entriesLoad(key);
  if (!value && !map[id]?.upscale) return true;
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (value) entry.upscale = value;
  else delete entry.upscale;
  map[id] = entry;
  return entriesSave(key, map, limit as number);
}

/// What was picked here before, or failing that in this folder.
export function trackWishFor(path: string, kind: 'audio' | 'sub' | 'sub2'): TrackWish | null {
  if (refuses(path)) return null;
  const own = entriesLoad(TRACKS_KEY)[sourceId(path)]?.[kind];
  if (own) return own;
  const folder = folderScopeKey(path);
  if (!folder) return null;
  return entriesLoad(FOLDER_TRACKS_KEY)[folder]?.[kind] ?? null;
}

/// Keyed by `sourceId`, not by path. `title` is what the player showed: mpv's `media-title`, or the
/// name yt-dlp resolved for a link. `src` is what to hand `loadfile` to open it again; older
/// records have none, and their key is the path.
export function positionsLoad(): Record<
  string,
  { pos: number; dur: number; ts: number; title?: string; src?: string }
> {
  try {
    return JSON.parse(localStorage.getItem(POSITIONS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

// ---- Pinned ---------------------------------------------------------------
// A record of its own rather than a mark on a position: a finished video's position is deleted, and
// what was pinned stays. It names what was watched, so it is one of `IDENTIFIED_STORES`.

const PINS_KEY = 'frameplayer.pins';
const PINS_LIMIT = 60;

type Pin = { ts: number; dur: number; title?: string; src: string };

function pinsLoad(): Record<string, Pin> {
  try {
    const map: unknown = JSON.parse(localStorage.getItem(PINS_KEY) ?? '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? (map as Record<string, Pin>) : {};
  } catch {
    return {};
  }
}

export function setPinned(items: readonly RecentItem[], on: boolean) {
  try {
    const map = pinsLoad();
    for (const item of items) {
      if (!on) delete map[item.id];
      else if (!isPrivatePath(item.path) && !notKept(item.path)) {
        map[item.id] = { ts: item.ts, dur: item.dur, title: item.title ?? undefined, src: item.path };
      }
    }
    entriesSave(PINS_KEY, map, PINS_LIMIT);
  } catch {
    // not critical
  }
  const pins = pinsLoad();
  const positions = positionsLoad();
  const next = upNextLoad();
  for (const item of history.recent) {
    item.pinned = item.id in pins;
    item.seenOnly = !item.pinned && !(item.id in positions) && !(item.id in next);
  }
  // An entry that was there for its pin alone leaves, and its saved poster with it (`dropPoster`).
  // The file playing keeps its own, and one "Recently watched" holds stays there.
  const alone = (item: RecentItem) => item.seenOnly === true && item.seen === undefined;
  const playing = player.filePath ? sourceId(player.filePath) : null;
  const gone = history.recent.filter(alone).map((item) => item.id).filter((id) => id !== playing);
  dropRecent(alone);
  for (const id of gone) dropPoster(id);
}

// ---- Recently watched -----------------------------------------------------
// Every file played past the start, finished ones included: one record per source id, the newest
// `seenLimit` of them. The positions cannot be that list, for a finished film's is deleted. It
// names what was watched, so it is one of `IDENTIFIED_STORES`.

const SEEN_KEY = 'frameplayer.seen';

type Seen = { ts: number; pos: number; dur: number; title?: string; src: string; done?: boolean };

function seenLoad(): Record<string, Seen> {
  return mapAt(SEEN_KEY) as Record<string, Seen>;
}

export function seenLimit(): number {
  const n = history.prefs.seenLimit;
  return SEEN_LIMITS.includes(n as (typeof SEEN_LIMITS)[number]) ? (n as number) : SEEN_DEFAULT;
}

/** What is over it goes now, not at the next write. */
export function setSeenLimit(n: number) {
  history.prefs.seenLimit = n;
  saveHistoryPrefs();
  seenSave(seenLoad());
  void loadRecent();
}

/// What the limit leaves of the list: counted apart for what the start screen shows and for what
/// its folders hide, so a run of hidden clips does not push the films out (`newestOfEach`).
function seenKept(map: Record<string, Seen>): Record<string, Seen> {
  const pins = home.folders.length ? Object.entries(pinsLoad()).map(([id, pin]) => ({ id, path: pin.src ?? id })) : [];
  const shown = shownFrom(home.folders, pins);
  return newestOfEach(map, seenLimit(), (id, v) => shown({ id, path: v.src ?? id }));
}

function seenSave(map: Record<string, Seen>) {
  entriesSave(SEEN_KEY, seenKept(map), Infinity);
}

// ---- The folders the start screen shows ------------------------------------
// A filter on what is shown, not a privacy rule: nothing here purges, tells the host or changes
// what is recorded. The decision is `shownFrom`'s (recents.ts).

export async function addHomeFolder() {
  const dir = await open({ directory: true, multiple: false }).catch(() => null);
  if (typeof dir !== 'string' || dir.trim() === '' || home.folders.includes(dir)) return;
  setHomeFolders([...home.folders, dir]);
  void loadRecent();
}

export function removeHomeFolder(dir: string) {
  setHomeFolders(home.folders.filter((d) => d !== dir));
  void loadRecent();
}

// ---- Plugins' films watched to their end -----------------------------------
// A plugin's service may hold an older place for a film, half-way through: without a record that it
// was finished here since, that place would win (`plugins/resume-decision.ts`). Gone again when the
// film is being watched again.

const FINISHED_KEY = 'frameplayer.finished';
const FINISHED_LIMIT = 500;

type Finished = { ts: number; dur: number; title?: string };

function noteFinished(id: string, entry: Finished | null) {
  const map = mapAt(FINISHED_KEY) as Record<string, Finished>;
  if (entry) map[id] = entry;
  else if (id in map) delete map[id];
  else return;
  entriesSave(FINISHED_KEY, map, FINISHED_LIMIT);
}

/** What is kept here of where a plugin's film was left, by its reference. */
export function ownRecordOf(ref: string): OwnRecord | null {
  if (hiddenByRules(ref)) return null;
  const at = positionsLoad()[ref];
  if (at) return { pos: at.pos, dur: at.dur, ts: at.ts };
  const end = (mapAt(FINISHED_KEY) as Record<string, Finished>)[ref];
  return end ? { pos: end.dur, dur: end.dur, ts: end.ts, done: true } : null;
}

// ---- The next file of a queue ---------------------------------------------
// A file of a queue watched to its end leaves "continue watching", and with it the way back to the
// series. This store is that card: the file after the finished one, from its beginning, until it is
// watched past its start, finished or removed. `up-next.ts` decides which file is the next one.

const UP_NEXT_KEY = 'frameplayer.upnext';
const UP_NEXT_LIMIT = 30;

type UpNext = { ts: number; title?: string; src: string };

function upNextLoad(): Record<string, UpNext> {
  return mapAt(UP_NEXT_KEY) as Record<string, UpNext>;
}

/** Offer `next` in "continue watching", from its beginning: `finished`, before it in the queue, was
 *  watched to its end. True when the card was written. */
export function rememberUpNext(finished: string, next: string, title?: string): boolean {
  if (isPrivatePath(finished) || isPrivatePath(next) || isDemoSource(next)) return false;
  const id = sourceId(next);
  // Already started: its own position is the card. Already finished: nothing to come back to.
  if (id in positionsLoad() || seenLoad()[id]?.done) return false;
  const map = upNextLoad();
  // The finished one may have been an offered next file itself.
  delete map[sourceId(finished)];
  map[id] = { ts: Date.now(), title: title || map[id]?.title, src: next };
  // Written, and not the one the limit took (a clock set back makes it the oldest).
  return entriesSave(UP_NEXT_KEY, map, UP_NEXT_LIMIT) && id in map;
}

/// An empty one for anything unreadable.
function mapAt(key: string): Record<string, unknown> {
  try {
    const map: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? (map as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadHistoryPrefs() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) history.prefs = { enabled: true, excluded: [], ...JSON.parse(raw) };
  } catch {
    // corrupt entry: the defaults stay
  }
  pushPrivatePaths();
  void refreshTorrentRoot().then(purgeIfMarked);
}

/// Where an additional window that wrote into this player's storage while it was closed marks that
/// the rules narrowed (guest_save.rs): the frames the host cached for what became private go once
/// the torrents' folder is known.
const PURGE_KEY = 'frameplayer.privacyPurge';

async function purgeIfMarked() {
  try {
    if (localStorage.getItem(PURGE_KEY) === null || !history.prefs.enabled) return;
    // Under a whitelist torrents are judged by their folder: until the host has confirmed it in
    // this run, the purge would take every torrent for private. The mark waits for that answer
    // (`refreshTorrentRoot`).
    if (whitelistOn() && trustedTorrentRoot() === null) return;
    localStorage.removeItem(PURGE_KEY);
  } catch {
    return;
  }
  await purgePrivate();
}

function saveHistoryPrefs() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.prefs));
  } catch {
    // not critical
  }
  pushPrivatePaths();
}

/// As stored: absent is none.
export function allowedFolders(): string[] {
  return Array.isArray(history.prefs.allowed) ? history.prefs.allowed : [];
}

function privacyRules(): PrivacyRules {
  return {
    all: !history.prefs.enabled,
    excluded: history.prefs.excluded,
    allowed: allowedFolders(),
    links: history.prefs.allowLinks === true,
    // A folder only written down may be stale, and would show and record what the real one keeps
    // out.
    torrentRoot: trustedTorrentRoot(),
  };
}

/// The host decides by these whether to create a thumbnail cache file at all. History switched off
/// is private wholesale.
function pushPrivatePaths() {
  const rules = privacyRules();
  void setPrivatePaths({
    paths: [...rules.excluded],
    all: rules.all,
    allowed: [...rules.allowed],
    links: rules.links,
    // Until the folder is confirmed, under a whitelist, the host refuses new torrent frames and
    // keeps the old ones (`doomed_now`).
    torrentRoot: rules.torrentRoot,
  }).catch(() => {});
}

let confirmedRoot: string | null = null;

/// The torrents' folder every decision judges by: the written-down one once the host has confirmed
/// it in this run. Unknown, a torrent under a whitelist is private and waits: hidden, refused, kept
/// (`doomedNow`).
function trustedTorrentRoot(): string | null {
  return confirmedRoot !== null && confirmedRoot === knownTorrentRoot() ? confirmedRoot : null;
}

/**
 * Whether the torrents' folder is inside an excluded folder, or not confirmed while any is
 * excluded: the cover lookup's stricter rule (`covers.svelte.ts`, mirrored by
 * `torrent_root_excluded` in thumbs.rs). The lookup promises that nothing in an excluded folder is
 * named to the metadata service, whitelist or not.
 */
export function torrentRootExcluded(): boolean {
  const roots = history.prefs.excluded.filter((root) => root.trim() !== '');
  if (!roots.length) return false;
  const root = trustedTorrentRoot();
  return root === null || roots.some((excluded) => pathUnder(root, excluded));
}

/// Mirror of the host's `is_private` (privacy.ts): excluded folders, then the whitelist; on a path
/// component boundary, case-insensitive.
///
/// The address of a plugin's film is private whatever the folders say: it is a server of the
/// viewer's own, often with a key in it. That keeps it out of every store, room and television's
/// title; its card is filed under its reference (`persistPosition`). So is the address of a film
/// sent in a room (`sync/share-source.ts`): it is somebody else's file.
export function isPrivatePath(path: string): boolean {
  if (isPluginSource(path) || isShareSource(path)) return true;
  return isPrivateUnder(path, privacyRules());
}

/**
 * Whether nothing may be kept about what is at `path`, for the stores keyed by `sourceId`. A
 * plugin's film is asked about by its reference, which the rules read as a link; one of a plugin
 * removed while it played is refused.
 */
function refuses(path: string): boolean {
  const ref = refOf(path);
  if (!ref) return isPrivatePath(path);
  return isPrivatePath(ref) || refIsGone(ref);
}

/**
 * Whether what is already stored about `id` is hidden from the readers that show it: the folder
 * rules alone, for switching the history off hides nothing already kept. What it hides is what a
 * purge would delete, except a record waiting for the torrents' folder to be known.
 */
export function hiddenByRules(id: string): boolean {
  return isPrivateUnder(id, { ...privacyRules(), all: false });
}

export function whitelistOn(): boolean {
  return hasWhitelist(privacyRules());
}

/**
 * Learn where torrents are downloaded to, at start and after the folder is changed in the settings.
 * Until the host has answered a torrent counts as private under a whitelist, which so fails closed.
 *
 * A folder that changed may have moved out of the whitelist, and what is kept about torrents is
 * purged. An answer that matches the written-down folder, or the first one ever, purges nothing.
 */
let torrentRootAsked = 0;

export async function refreshTorrentRoot() {
  // Two overlapping questions may be answered in either order: only the newest one counts.
  const asked = ++torrentRootAsked;
  const answer = await torrentDir<[string, boolean]>().catch(() => null);
  if (asked !== torrentRootAsked) return;
  // No answer is not "no folder": the last one known stands.
  const root = Array.isArray(answer) && typeof answer[0] === 'string' && answer[0] !== '' ? answer[0] : null;
  if (root === null) return;
  const was = knownTorrentRoot();
  const newlyConfirmed = confirmedRoot !== root;
  confirmedRoot = root;
  // Under a whitelist the torrents' record reads as empty until the folder is confirmed: what shows
  // it reads it again.
  if (newlyConfirmed) history.stores++;
  if (root === was) {
    if (newlyConfirmed) {
      pushPrivatePaths();
      await purgeIfMarked();
    }
    return;
  }
  setKnownTorrentRoot(root);
  pushPrivatePaths();
  if (was !== null && whitelistOn() && history.prefs.enabled) {
    try {
      localStorage.removeItem(PURGE_KEY);
    } catch {
      // the mark runs the same purge again later
    }
    await purgePrivate();
  } else {
    // A purge marked while the folder was unknown runs now, not at the next start.
    await purgeIfMarked();
    void loadRecent();
  }
}

/// Whether an excluded folder lies inside this one, for a folder standing in for a file not on disk
/// yet (a torrent's): the file may be under that exclusion, which `isPrivatePath(folder)` cannot
/// see.
export function hasPrivateInside(folder: string): boolean {
  return history.prefs.enabled && history.prefs.excluded.some((root) => pathUnder(root, folder));
}

/**
 * Past this share a video counts as finished: its position is deleted, so it leaves "continue
 * watching". The closing credits can end a film earlier (`finishedAt`).
 */
export const FINISHED_FRACTION = 0.97;

/// Null for another file, or one whose credits are not known (closing-credits.ts).
function creditsFrom(path: string): number | null {
  if (path !== player.filePath) return null;
  // Right after a file opens the list is still the previous one's.
  const own = player.chaptersOf === path ? player.chapters : [];
  const chapters = own.map((c) => ({ time: c.time, credits: skipKind(c) === 'credits' }));
  return closingCreditsStart(chapters, player.duration, creditsOf(path)?.start ?? null);
}

/// Whether this place counts as having watched the file: past `FINISHED_FRACTION`, or in the
/// closing credits, where a card would open on the cast list. The torrent store's "watched" mark
/// asks the same (torrent/poll.svelte.ts).
export function finishedAt(
  path: string,
  pos: number,
  dur: number,
  credits: number | null = creditsFrom(path),
): boolean {
  return (dur > 0 && pos / dur > FINISHED_FRACTION) || (credits !== null && pos >= credits);
}

/// Past 15 seconds, or 5 % of a short file.
function startedAt(pos: number, dur: number): boolean {
  return pos >= (dur > 0 ? Math.min(15, dur * 0.05) : 15);
}

/// Whether `persistPosition` keeps an entry for this place: the one test, so a poster
/// (frame-poster.ts) is not taken for an entry about to be dropped. `credits` is looked up for the
/// file playing unless the caller kept it.
export function positionKept(
  path: string,
  pos: number,
  dur: number,
  credits: number | null = creditsFrom(path),
): boolean {
  const watched = startedAt(pos, dur);
  const finished = finishedAt(path, pos, dur, credits);
  // An album would fill the start screen with half-heard tracks, and each would open mid-verse.
  // Older records are dropped as the song plays.
  return watched && !finished && !isSong(path, dur);
}

/// The torrent store's "watched" mark: its once-a-second poll alone would miss a pause in the
/// credits followed by closing the window. A hook, because torrent/poll.svelte.ts imports this
/// module.
const finishedHooks: ((path: string) => void)[] = [];

export function onFinished(hook: (path: string) => void) {
  finishedHooks.push(hook);
}

/// The start screen's covers, looked up when an entry arrives and never because of a launch. A
/// hook, because covers.svelte.ts imports this module.
const enteredHooks: ((path: string, dur: number) => void)[] = [];

const enteredThisRun = new Set<string>();

export function onEntered(hook: (path: string, dur: number) => void) {
  enteredHooks.push(hook);
}

/// Played past its start: on top of "Recently watched", and no longer an offered next file. `src`
/// is how it is opened again: a plugin's film's is a reference, which says nothing of the kind of
/// file.
function noteSeen(id: string, path: string, src: string, pos: number, dur: number, title: string | undefined, done: boolean) {
  const next = upNextLoad();
  if (id in next) {
    delete next[id];
    entriesSave(UP_NEXT_KEY, next, UP_NEXT_LIMIT);
  }
  if (isSong(path, dur)) return;
  const map = seenLoad();
  // New to the history, or first played in this run: a cover that failed or expired is asked again
  // then (the hook's own checks skip a decided one).
  if (!(id in map) || !enteredThisRun.has(id)) for (const hook of enteredHooks) hook(src, dur);
  enteredThisRun.add(id);
  map[id] = { ts: Date.now(), pos, dur, title: title || map[id]?.title, src, done };
  seenSave(map);
}

export function persistPosition(
  path: string,
  pos: number,
  dur: number,
  title?: string,
  credits: number | null = creditsFrom(path),
) {
  if (notKept(path)) return;
  // A plugin's film is filed under its reference, never its address, and the rules are asked about
  // the reference (`refuses`).
  if (refuses(path)) return;
  const ref = refOf(path);
  try {
    const map = positionsLoad();
    const id = sourceId(path);
    const src = ref ?? path;
    const before = Object.keys(map);
    const finished = finishedAt(path, pos, dur, credits);
    if (finished) for (const hook of finishedHooks) hook(path);
    if (startedAt(pos, dur)) noteSeen(id, path, src, pos, dur, title, finished);
    if (ref && startedAt(pos, dur)) noteFinished(id, finished ? { ts: Date.now(), dur, title } : null);
    if (!positionKept(path, pos, dur, credits)) delete map[id];
    // Only overwritten by a real title: mpv reports `media-title` a beat after the file opens.
    else map[id] = { pos, dur, ts: Date.now(), title: title || map[id]?.title, src };
    const keys = Object.keys(map);
    if (keys.length > 300) {
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - 300)) delete map[k];
    }
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(map));
    // An entry that leaves takes its saved poster with it, unless another list keeps the card.
    const pins = pinsLoad();
    const seen = seenLoad();
    for (const gone of before) {
      if (!(gone in map) && !(gone in pins) && !(gone in seen)) dropPoster(gone);
    }
  } catch {
    // not critical
  }
}

/// The capture from the picture on screen then takes the next frame as if none had been kept. A
/// hook, because frame-poster.ts imports this module.
const posterForgottenHooks: ((id: string) => void)[] = [];

export function onPosterForgotten(hook: (id: string) => void) {
  posterForgottenHooks.push(hook);
}

function dropPoster(id: string) {
  posterInvalidated(id);
  // Its card may stay until the list is next read.
  posterDeleting.add(id);
  void forgetPoster({ id })
    .catch(() => {})
    .finally(() => {
      posterDeleting.delete(id);
      retryPosters();
    });
  for (const hook of posterForgottenHooks) hook(id);
}

/// Delete every saved poster no card can show any more: the backstop for an entry removed by a path
/// that does not know about posters. Kept besides the lists: the file playing (its poster may be
/// being taken) and a removal that can still be undone.
function prunePostersNow() {
  const keep = [...Object.keys(positionsLoad()), ...Object.keys(pinsLoad()), ...Object.keys(seenLoad()), ...Object.keys(upNextLoad())];
  if (player.filePath) keep.push(sourceId(player.filePath));
  if (removed) keep.push(...removed.paths.map(sourceId));
  void prunePosters({ keep }).catch(() => {});
}

/// Last position seen, so it can be committed once the file is gone from mpv: a playlist switch
/// blanks the mirrors first. The credits' start goes with it, for the same reason.
let lastKnownPos: { path: string; pos: number; dur: number; title: string | null; credits: number | null } | null =
  null;
let lastPosSaveTs = 0;

/** Writes to the store at most every 5 s. */
export function maybeRecordPosition(force = false) {
  if (!player.filePath || player.duration <= 0 || notKept(player.filePath)) return;
  lastKnownPos = {
    path: player.filePath,
    pos: player.timePos,
    dur: player.duration,
    title: player.mediaTitle,
    credits: creditsFrom(player.filePath),
  };
  const now = performance.now();
  if (!force && now - lastPosSaveTs < 5000) return;
  lastPosSaveTs = now;
  persistPosition(
    player.filePath,
    player.timePos,
    player.duration,
    player.mediaTitle ?? undefined,
    lastKnownPos.credits,
  );
}

/** On file change and on window close. */
export function flushPosition() {
  if (!lastKnownPos) return;
  persistPosition(
    lastKnownPos.path,
    lastKnownPos.pos,
    lastKnownPos.dur,
    lastKnownPos.title ?? undefined,
    lastKnownPos.credits,
  );
  lastKnownPos = null;
}

/**
 * Snapshot of what to open after the restart. Written before an update is installed: on Windows the
 * installer kills the process, and code after it never runs. It keeps a path, not a source id: it
 * is handed to `loadfile`. `at` is the caller's to say (`restart-place.ts`): this module does not
 * know which machine plays.
 */
export function saveResumeSnapshot(at: { pos: number; paused: boolean }) {
  // The snapshot is in localStorage in plain text, and restores itself unasked.
  if (player.filePath && !isPrivatePath(player.filePath) && !notKept(player.filePath)) {
    localStorage.setItem(
      RESUME_KEY,
      JSON.stringify({ path: player.filePath, pos: at.pos, paused: at.paused }),
    );
  } else {
    localStorage.removeItem(RESUME_KEY);
  }
}

export function dropResumeSnapshot() {
  localStorage.removeItem(RESUME_KEY);
}

/// The list reloads on every return to the start screen.
const recentReads = latest();

/// Where to decode this entry's poster from, or null. A torrent's file is found by
/// `torrentOfflineFile`, which neither adds the torrent nor connects to a peer, and answers only
/// for a complete file: the holes in an incomplete one read back as zeros.
async function posterSource(item: RecentItem): Promise<string | null> {
  const torrent = parseTorrentUrl(item.path);
  if (torrent) {
    const local = await torrentOfflineFile<{ path: string; complete: boolean } | null>({ infoHash: torrent.infoHash, index: torrent.index },
    ).catch(() => null);
    return local?.path ?? null;
  }
  // A link and a plugin's film have only the frame kept while they played (`posterSaved`).
  return isNetworkSource(item.path) || isPluginRef(item.path) || item.missing ? null : item.path;
}

function dropRecent(gone: (item: RecentItem) => boolean) {
  const dropped = history.recent.filter(gone);
  if (!dropped.length) return;
  for (const item of dropped) {
    posterInvalidated(item.id);
    posterDone.delete(item.id);
    if (item.poster) URL.revokeObjectURL(item.poster);
  }
  history.recent = history.recent.filter((item) => !gone(item));
}

/// How long the start screen's list waits to learn which plugins are on, ms: a ceiling for a host
/// that does not answer. Shorter than the start screen's own wait (start-screen.svelte.ts
/// `LISTS_WAIT_MS`).
export const PLUGINS_WAIT_MS = 800;

/// The newest read of the list. One overtaken ends when the newer one does, so whoever waited finds
/// the list published.
let recentRead: Promise<void> = Promise.resolve();

/**
 * Builds the "continue watching" list: everything the history holds, everything pinned, the next
 * file of a queue finished, and, marked `seenOnly`, what only "Recently watched" holds. Newest
 * first. A file that is not there keeps its place, marked as missing: it can be found by hand
 * (`relocateRecent`), and an unplugged drive comes back.
 */
export async function loadRecent(): Promise<void> {
  recentRead = readRecent();
  let ended: Promise<void>;
  do {
    ended = recentRead;
    await ended;
  } while (ended !== recentRead);
}

async function readRecent(): Promise<void> {
  const run = recentReads.begin();
  if (!history.prefs.enabled) {
    dropRecent(() => true);
    return;
  }
  const positions = positionsLoad();
  const pins = pinsLoad();
  const upNext = upNextLoad();
  const seen = Object.entries(seenKept(seenLoad())).sort(([, a], [, b]) => b.ts - a.ts);
  // A plugin's films are shown only while it is on, which is known a moment after the start: waited
  // for, so the screen's first list is its last one.
  if ([...Object.keys(positions), ...Object.keys(pins), ...seen.map(([id]) => id)].some(isPluginRef)) {
    await pluginsKnown(PLUGINS_WAIT_MS);
    if (run.stale) return;
  }
  const seenOf = new Map(seen);
  prunePostersNow();
  const was = new Map(history.recent.map((r) => [r.id, r]));
  const entry = (id: string, v: { pos: number; dur: number; ts: number; title?: string; src?: string }): RecentItem => ({
    id,
    // Older records have no `src`: their key is the path.
    path: v.src ?? id,
    name: v.title || displayName(v.src ?? id),
    title: v.title ?? null,
    pos: v.pos,
    dur: v.dur,
    ts: v.ts ?? 0,
    poster: null,
    pinned: id in pins,
    missing: was.get(id)?.missing ?? false,
    ...(seenOf.has(id) ? { seen: seenOf.get(id)!.ts, done: seenOf.get(id)!.done === true } : {}),
  });
  const next: RecentItem[] = [
    ...Object.entries(positions).map(([id, v]) => entry(id, v)),
    ...Object.entries(pins)
      .filter(([id]) => !(id in positions))
      .map(([id, v]) => entry(id, { ...v, pos: 0 })),
    // The next file of a queue; its length is not known until it plays. One finished since it was
    // offered is in "Recently watched" alone.
    ...Object.entries(upNext)
      .filter(([id]) => !(id in positions) && !(id in pins) && !seenOf.get(id)?.done)
      .map(([id, v]) => ({ ...entry(id, { ...v, pos: 0, dur: 0 }), next: true })),
    // In "Recently watched" alone.
    ...seen
      .filter(([id]) => !(id in positions) && !(id in pins) && !(id in upNext && !seenOf.get(id)?.done))
      .map(([id, v]) => ({ ...entry(id, v), seenOnly: true })),
  ]
    // Either may lie in an excluded folder.
    .filter((r) => !isPrivatePath(r.path) && !isPrivatePath(r.id))
    // Nothing could open it. The record stays, and the card comes back with the plugin.
    .filter((r) => !isPluginRef(r.id) || pluginIsOn(parsePluginRef(r.id)?.plugin ?? ''))
    .sort((a, b) => b.ts - a.ts);
  // Verified before it is published, as far as the screen can show: a card that turns gray a moment
  // later is a screen that moves. "Continue watching" first, and last what the folders chosen for
  // the screen hide.
  const shown = new Set(shownOnHome(next));
  const turn = (r: RecentItem) => (shown.has(r) ? 0 : 2) + (r.seenOnly ? 1 : 0);
  const locals = next.filter((r) => isLocalFile(r.path)).sort((a, b) => turn(a) - turn(b));
  await markMissing(locals.slice(0, CHECK_FIRST));
  if (run.stale) return;
  // Pictures already decoded stay on screen. Read after the wait: one may have arrived during it.
  const onScreen = new Map(history.recent.map((r) => [r.id, r]));
  for (const r of next) {
    const old = onScreen.get(r.id);
    if (!old) continue;
    r.poster = old.poster;
    onScreen.delete(r.id);
    // Another moment of it: the picture stays until the new one is decoded.
    if (Math.abs(posterAt(old) - posterAt(r)) >= 1) posterDone.delete(r.id);
  }
  for (const [id, gone] of onScreen) {
    posterInvalidated(id);
    posterDone.delete(id);
    if (gone.poster) URL.revokeObjectURL(gone.poster);
  }
  history.recent = next;
  // The returned promise ends with the list published and no picture yet, so a launch can await it
  // before showing the window. The pictures are asked for by `wantPosters`.
  const rest = locals.slice(CHECK_FIRST).map((r) => r.id);
  if (rest.length) {
    void markMissing(history.recent.filter((r) => rest.includes(r.id)));
  }
}

async function markMissing(items: RecentItem[]) {
  if (!items.length) return;
  const ok = await pathsExist({ paths: items.map((r) => r.path) }).catch(() => items.map(() => true));
  items.forEach((item, i) => (item.missing = !ok[i]));
}

/**
 * What a card asks of its picture: its width in device pixels (`posterWidth`, home-layout.ts), and
 * whether a frame decoded for it may be wider than a storyboard cell (`wide`: the large cards). The
 * others take the storyboard's frame, which needs no decode once the file has one.
 */
export interface PosterAsk {
  id: string;
  width: number;
  wide: boolean;
}

/// What has been decoded or tried, and how; an entry asked differently is asked for again.
const posterDone = new Map<string, { width: number; wide: boolean }>();
const posterReads = latest();
/// The last width a card asked, for `posterRenewed`.
const posterAsked = new Map<string, { width: number; wide: boolean }>();
/// Moves on when a card's poster is filed anew, or goes: a read begun before then must not land.
const posterRevision = new Map<string, number>();

/// Moves on each time link posters are switched.
let linkSwitches = 0;

/// Saved posters being deleted (`dropPoster`), and whether a Clear History is under way: meanwhile
/// the cards may still be on screen and their files on disk, so no read is started or shown
/// (`posterAllowed`).
const posterDeleting = new Set<string>();
let clearing = false;
/// How many folders were excluded, and how many purges are under way. A torrent's poster is filed
/// under the file it was downloaded to, which its card does not carry, so an exclusion drops every
/// read begun before it and shows none while it runs.
let exclusions = 0;
let excluding = 0;

function posterInvalidated(id: string) {
  posterRevision.set(id, (posterRevision.get(id) ?? 0) + 1);
}

/** What a poster read is checked against when it lands, taken when it begins. */
interface PosterToken {
  revision: number;
  switches: number;
  clears: number;
  exclusions: number;
}

function posterToken(id: string): PosterToken {
  return { revision: posterRevision.get(id) ?? 0, switches: linkSwitches, clears, exclusions };
}

/**
 * Whether a picture read for `item` may go on its card now. A read can be held while what it was
 * for goes, so every way a poster stops being showable is asked here, at publication:
 *
 * - the entry went, or its poster was deleted or filed anew: its revision moved;
 * - the history was cleared (`clears`), or is being cleared (`clearing`); its poster is being
 *   deleted (`posterDeleting`);
 * - its source became private; any exclusion drops the reads begun before it (`exclusions`,
 *   `excluding`);
 * - link posters are off, or were switched since the read began: a frame filed as the switch went
 *   off is on disk until its capture deletes it.
 */
function posterAllowed(item: RecentItem, token: PosterToken): boolean {
  if (clearing || excluding || posterDeleting.has(item.id)) return false;
  if ((posterRevision.get(item.id) ?? 0) !== token.revision || token.clears !== clears) return false;
  if (token.exclusions !== exclusions) return false;
  if (isPrivatePath(item.path) || isPrivatePath(item.id)) return false;
  return !framedOverNetwork(item.path) || (linkPostersOn() && token.switches === linkSwitches);
}

/// Whether a card's picture is a frame of something that came over the network, which the switch
/// for links' posters governs. A torrent's file is on this disk, whatever its address.
function framedOverNetwork(path: string): boolean {
  return (isNetworkSource(path) && !parseTorrentUrl(path)) || isPluginRef(path);
}

function posterCovers(done: { width: number; wide: boolean } | undefined, ask: { width: number; wide: boolean }): boolean {
  return !!done && done.width === ask.width && (done.wide || !ask.wide);
}

/**
 * The pictures of what is on screen, one at a time: each decodes a frame in the worst case. A call
 * replaces the one before it. A missing poster does not remove the entry: a link never has one to
 * decode.
 */
export async function wantPosters(asks: readonly PosterAsk[]) {
  const run = posterReads.begin();
  for (const ask of asks) {
    posterAsked.set(ask.id, { width: ask.width, wide: ask.wide });
    if (!(await readPoster(ask))) continue;
    if (run.stale) return;
  }
}

/// False when nothing was read.
async function readPoster(ask: PosterAsk): Promise<boolean> {
  const { id } = ask;
  if (posterCovers(posterDone.get(id), ask)) return false;
  const item = history.recent.find((r) => r.id === id);
  // Asked again when it lands.
  if (!item || item.missing || !posterAllowed(item, posterToken(id))) return false;
  const mark = { width: ask.width, wide: ask.wide };
  posterDone.set(id, mark);
  const token = posterToken(id);
  // Asked again before each decode starts: one started after a clear or a deletion would file a
  // poster for an entry that is gone.
  const stillAllowed = () => {
    const now = history.recent.find((r) => r.id === id);
    return !!now && posterAllowed(now, token);
  };
  const buf = await posterOf({ ...item }, ask, stillAllowed);
  // Asked again at another width meanwhile: that read's picture is the one to keep, whichever
  // finishes last.
  const superseded = posterDone.get(id) !== mark;
  const live = history.recent.find((r) => r.id === id);
  const allowed = !!live && posterAllowed(live, token);
  if (buf && buf.byteLength > 8 && live && !superseded && allowed) {
    if (live.poster) URL.revokeObjectURL(live.poster);
    live.poster = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
  }
  // Whatever is asked under its id next starts over. A card still listed is asked again now: the
  // screen may have asked while this read held its place.
  if (!allowed && !superseded) {
    posterDone.delete(id);
    if (live) retryPoster(id);
  }
  return true;
}

/// Cards whose read was dropped while a clear, a purge or a deletion was under way.
const posterRetries = new Set<string>();

/**
 * Ask again for the picture of a card whose read was dropped, at the width it last asked. While a
 * clear, a purge or its poster's deletion runs, it waits for that to end: a read started then would
 * be dropped again.
 */
function retryPoster(id: string) {
  const ask = posterAsked.get(id);
  if (!ask) return;
  if (clearing || excluding || posterDeleting.has(id)) {
    posterRetries.add(id);
    return;
  }
  void readPoster({ id, ...ask });
}

function retryPosters() {
  const ids = [...posterRetries];
  posterRetries.clear();
  for (const id of ids) retryPoster(id);
}

/// A new poster was filed for `id` from the picture on screen (frame-poster.ts): a card already
/// showing gets it now. The close that took it raised the start screen first.
export async function posterRenewed(id: string) {
  posterInvalidated(id);
  posterDone.delete(id);
  // A card not drawn yet asks when it is.
  const ask = posterAsked.get(id);
  if (!ask) return;
  const card = history.recent.find((r) => r.id === id);
  if (!card) return;
  if (!posterAllowed(card, posterToken(id))) {
    retryPoster(id);
    return;
  }
  const token = posterToken(id);
  const buf = await posterSaved({ id, width: ask.width }).catch(() => null);
  // Asked for by a card since: the later read stands.
  if (posterDone.has(id)) return;
  const live = history.recent.find((r) => r.id === id);
  if (!buf || buf.byteLength <= 8 || !live) return;
  if (!posterAllowed(live, token)) {
    retryPoster(id);
    return;
  }
  if (live.poster) URL.revokeObjectURL(live.poster);
  live.poster = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
  // As good as a wide decode: it was filed at the widest size.
  posterDone.set(id, { width: ask.width, wide: true });
}

/// Where a card's frame is decoded from when no picture was saved: where it was left, but not the
/// closing credits of a finished one, nor the black first frame of a file nobody has played.
function posterAt(item: RecentItem): number {
  if (item.next) return item.dur > 0 ? Math.min(POSTER_UNSEEN, item.dur / 4) : POSTER_UNSEEN;
  if (item.done && item.dur > 0) return item.dur * 0.3;
  return item.pos;
}

/// In seconds, as the end screen's card of a file not seen yet (playlist.svelte.ts).
const POSTER_UNSEEN = 60;

async function posterOf(
  item: RecentItem,
  ask: { width: number; wide: boolean },
  allowed: () => boolean,
): Promise<ArrayBuffer | null> {
  // A poster captured while the file played exists for entries whose file is incomplete, gone or
  // unreadable.
  const saved = await posterSaved({ id: item.id, width: ask.width }).catch(() => null);
  if (saved) return saved;
  const source = await posterSource(item);
  // The folder may have been excluded since the list was read.
  if (!source || isPrivatePath(source) || !allowed()) return null;
  // With the entry's id the host files what it decodes as this entry's saved poster, and remembers
  // a file that gives none until it changes.
  const pos = posterAt(item);
  const small = () =>
    allowed() ? posterFrame({ path: source, pos, id: item.id }).catch(() => null) : Promise.resolve(null);
  if (!ask.wide) return small();
  return posterFrameWide({ path: source, pos, width: ask.width, id: item.id }).catch(small);
}

/**
 * Remove one video from the history, along with its thumbnails on disk. The argument is how to open
 * it; what gets deleted is what it is (`sourceId`), which is the path only for a local file.
 * Through `purgeStores`, so a store added later is covered. Returns the way back.
 *
 * `reload`: read the list again after. Off for `forgetRecents`, which reads it once its way back is
 * registered, so the read's poster prune keeps the pictures an undo brings back.
 */
export function forgetRecent(path: string, reload = true) {
  const id = sourceId(path);
  forgets++;
  // Or the next `flushPosition` writes the entry straight back.
  if (lastKnownPos && sourceId(lastKnownPos.path) === id) lastKnownPos = null;
  const restore = purgeStores((other) => other === id);
  // The host addresses thumbnails by a hash of the file path.
  void forgetThumbs({ path }).catch(() => {});
  // A torrent episode's storyboard and its opening's fingerprint are filed under the file on disk.
  const torrent = parseTorrentUrl(path);
  if (torrent) {
    void torrentOfflineFile<{ path: string } | null>({ infoHash: torrent.infoHash, index: torrent.index })
      .then((local) => (local?.path ? forgetThumbs({ path: local.path }) : undefined))
      .catch(() => {});
  }
  dropRecent((r) => r.id === id);
  // A read of the list begun before this must not publish the card again.
  if (reload) void loadRecent();
  else recentReads.begin();
  // So a later import from version 1 does not bring it back.
  noteForgotten(id);
  forgetInPending((other) => other === id);
  return () => {
    restore();
    unnoteForgotten(id);
  };
}

/// In ms.
const UNDO_MS = 8000;

let removed: { restore: () => void; paths: string[] } | null = null;
let removedTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Remove cards from the history, and keep the way back, in memory, for a few seconds. The removal
 * is done at once: a player closed in between must have forgotten what it was told to forget.
 */
export function forgetRecents(items: readonly RecentItem[], name: string) {
  const undo = items.map((item) => forgetRecent(item.path, false));
  for (const hook of forgottenHooks) {
    const put = hook(items);
    if (put) undo.push(put);
  }
  forgetUndo();
  removed = { restore: () => undo.forEach((put) => put()), paths: items.map((i) => i.path) };
  history.removedName = name;
  removedTimer = setTimeout(() => forgetUndo(), UNDO_MS);
  void loadRecent();
}

/**
 * Nothing to put back any more: the saved posters go now, and not at the removal, or an undo would
 * bring a card back without its picture (a link's cannot be decoded again).
 */
export function forgetUndo(restoring = false) {
  clearTimeout(removedTimer);
  if (removed && !restoring) {
    for (const path of removed.paths) dropPoster(sourceId(path));
  }
  removed = null;
  history.removedName = null;
}

export function undoForget() {
  const was = removed;
  // Excluded in the meantime, or the history switched off: then it stays gone.
  const restoring = !!was && !was.paths.some(isPrivatePath);
  forgetUndo(restoring);
  if (!was || !restoring) return;
  was.restore();
  void loadRecent();
}

/**
 * "Locate": everything filed under the old path is filed under the new one, and so are its
 * neighbors' records when the folder moved whole. False, with nothing changed, when nothing may be
 * recorded about the new place.
 */
export async function relocateRecent(item: RecentItem, to: string): Promise<boolean> {
  if (!isLocalFile(to) || isPrivatePath(to)) return false;
  const moves: [string, string][] = [[item.id, to]];
  const others = neighbors(
    history.recent.filter((r) => r.missing).map((r) => r.id),
    item.id,
    to,
  ).filter(([, next]) => !isPrivatePath(next));
  if (others.length) {
    const there = await pathsExist({ paths: others.map(([, next]) => next) }).catch(() => others.map(() => false));
    moves.push(...others.filter((_, i) => there[i]));
  }
  for (const [from, next] of moves) {
    for (const key of [POSITIONS_KEY, PINS_KEY, SEEN_KEY, UP_NEXT_KEY, TRACKS_KEY, TITLES_KEY, SHAPES_KEY]) moveEntry(key, from, next);
  }
  await loadRecent();
  return true;
}

function moveEntry(key: string, from: string, to: string) {
  const map = jsonAt(key, '{}') as Record<string, unknown>;
  if (!(from in map) || from === to) return;
  const entry = map[from];
  if (!(to in map)) {
    map[to] = entry && typeof entry === 'object' && 'src' in entry ? { ...entry, src: to } : entry;
  }
  delete map[from];
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // not critical
  }
}

/**
 * Only what the "Continue watching" list is made of: positions, pins, the next files offered.
 * "Recently watched", track choices, delays, picture settings and previews stay.
 */
export function clearRecent() {
  for (const hook of recentClearedHooks) hook();
  recentClearedAt = Date.now();
  try {
    // Written down: an additional window's entry from before this is refused by a player started
    // later too (guest_save.rs).
    localStorage.setItem(RECENT_CLEARED_KEY, String(recentClearedAt));
  } catch {
    // storage unavailable: this window remembers
  }
  // The position being played goes too, or the next flush writes it back.
  lastKnownPos = null;
  // A read of the list begun before this must not publish what is erased.
  recentReads.begin();
  forgetUndo();
  for (const key of RECENT_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.warn(`clearing ${key} failed:`, e);
    }
  }
  // Each saved poster is forgotten as a removed entry's is (`dropPoster`). The file playing keeps
  // its own, and those "Recently watched" holds stay with it.
  const playing = player.filePath ? sourceId(player.filePath) : null;
  // Read from the store, not the cards: a file may have been recorded since the list was read.
  const seen = seenLoad();
  const gone = history.recent.map((item) => item.id).filter((id) => id !== playing && !(id in seen));
  dropRecent(() => true);
  for (const id of gone) dropPoster(id);
  prunePostersNow();
  void loadRecent();
  showOsd(t('osd.recent_cleared'));
}

/// Who hears that entries are about to leave the stores, by the identity each is filed under: the
/// cover lookup, whose answers on their way must not write an erased entry back. A hook, because
/// `covers.svelte.ts` imports this module.
const droppedHooks: ((matches: (id: string) => boolean) => void)[] = [];

export function onStoresDropped(hook: (matches: (id: string) => boolean) => void) {
  droppedHooks.push(hook);
}

/// Who keeps something about a card under a key the card's own files do not match: a local series'
/// cover, filed under its folder (`covers.svelte.ts`). What the hook returns puts it back on an
/// undo.
const forgottenHooks: ((items: readonly RecentItem[]) => (() => void) | void)[] = [];

export function onCardsForgotten(hook: (items: readonly RecentItem[]) => (() => void) | void) {
  forgottenHooks.push(hook);
}

/// Who keeps places in films too, and lets them go with "Continue watching" (`undo.ts`, which
/// imports this module).
const recentClearedHooks: (() => void)[] = [];

export function onRecentCleared(hook: () => void) {
  recentClearedHooks.push(hook);
}

/** A poster save started before a clear is not kept after it. */
let clears = 0;
export function historyClears(): number {
  return clears;
}

/** Removals of any size: a title asked for before one is not kept after it. */
let forgets = 0;
export function historyRemovals(): number {
  return clears + forgets;
}

export async function clearHistory() {
  clearing = true;
  clears++;
  try {
    await clearEverything();
  } finally {
    clearing = false;
    retryPosters();
  }
  showOsd(t('osd.history_cleared'));
}

async function clearEverything() {
  clearedAt = Date.now();
  for (const hook of droppedHooks) hook(() => true);
  // A read of the list begun before this must not publish what is erased.
  recentReads.begin();
  forgetUndo();
  lastKnownPos = null;
  forgetLinks();
  for (const store of IDENTIFIED_STORES) {
    try {
      localStorage.removeItem(store.key);
    } catch (e) {
      console.warn(`clearing ${store.key} failed:`, e);
    }
  }
  history.stores++;
  noteCleared();
  forgetInPending();
  await clearThumbCache().catch(() => {});
  dropRecent(() => true);
}

// ---- The stores, as one list ---------------------

/**
 * Every localStorage store that holds something about a particular video, and where in it that
 * video's identity sits. Excluding a folder, forgetting a torrent or a card and clearing the
 * history all walk this list: a store left out of it survives them.
 *
 * Every identity is `sourceId`-shaped ("which video"), never an entry's `src` ("how to open it"):
 * they coincide only for a local file. `frameplayer.links` is absent, for a URL has no folder;
 * `clearHistory` clears it by name.
 */
interface IdentifiedStore {
  key: string;
  /**
   * Drop every entry whose identity matches. Returns what puts them back where nothing has been
   * written since, or null when nothing matched.
   */
  purge(matches: (id: string) => boolean): (() => void) | null;
}

function jsonAt(key: string, fallback: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? fallback);
  } catch {
    return JSON.parse(fallback);
  }
}

/// A `Record<identity, entry>`; `identityOf` is for a store whose key is not the whole identity.
function mapStore(
  key: string,
  identityOf: (id: string, entry: unknown) => string = (id) => id,
): IdentifiedStore {
  return {
    key,
    purge(matches) {
      const map = jsonAt(key, '{}') as Record<string, unknown>;
      const taken: Record<string, unknown> = {};
      for (const [id, entry] of Object.entries(map)) {
        if (!matches(identityOf(id, entry))) continue;
        taken[id] = entry;
        delete map[id];
      }
      if (!Object.keys(taken).length) return null;
      localStorage.setItem(key, JSON.stringify(map));
      return () => {
        const now = jsonAt(key, '{}') as Record<string, unknown>;
        localStorage.setItem(key, JSON.stringify({ ...taken, ...now }));
      };
    },
  };
}

/// A bare list of paths (version 1's shape) is written back as the map first: read as a map, a list
/// is keyed by its indices, and no folder holds "0".
function downloadedSubsStore(): IdentifiedStore {
  const map = mapStore(DOWNLOADED_SUBS_KEY);
  return {
    key: DOWNLOADED_SUBS_KEY,
    purge(matches) {
      try {
        if (Array.isArray(jsonAt(DOWNLOADED_SUBS_KEY, '{}'))) {
          localStorage.setItem(DOWNLOADED_SUBS_KEY, JSON.stringify(downloadedSubs()));
        }
      } catch {
        // localStorage unavailable: nothing stored to purge either
      }
      return map.purge(matches);
    },
  };
}

function singleStore(key: string, field: string): IdentifiedStore {
  return {
    key,
    purge(matches) {
      const raw = localStorage.getItem(key);
      if (raw === null) return null;
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        // Unreadable: it cannot be shown to be safe, so it goes.
        localStorage.removeItem(key);
        return null;
      }
      const id = (value as Record<string, unknown> | null)?.[field];
      if (typeof id !== 'string' || !matches(id)) return null;
      localStorage.removeItem(key);
      return () => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
      };
    },
  };
}

const IDENTIFIED_STORES: IdentifiedStore[] = [
  // By the key, not the `src` beside it: a torrent's `src` is a loopback URL, which no
  // `torrent:<hash>/` question matches.
  mapStore(POSITIONS_KEY),
  mapStore(PINS_KEY),
  mapStore(SEEN_KEY),
  mapStore(UP_NEXT_KEY),
  mapStore(FINISHED_KEY),
  // Keyed by the bare info hash; each entry holds a magnet, which names what was watched.
  mapStore(TORRENTS_KEY, (id) => `torrent:${id}/`),
  mapStore(TRACKS_KEY),
  // Keyed by the folder, which is under itself; a torrent's folder key is its `torrent:<hash>/`
  // prefix.
  mapStore(FOLDER_TRACKS_KEY),
  // Under the prefix a plugin's removal asks about.
  mapStore(PLUGIN_UPSCALE_KEY),
  mapStore(SHAPES_KEY),
  mapStore(FOLDER_SHAPES_KEY),
  mapStore(TITLES_KEY),
  // A series' entry is filed under its folder (a torrent's under `torrent:<hash>/`), a line before
  // its title.
  mapStore(COVERS_KEY, (id) => id.split('\n')[0]),
  // By the film each saved playlist was left at. The lists themselves are no history
  // (saved-playlists.svelte.ts).
  mapStore(PLACES_KEY, placeFilm),
  downloadedSubsStore(),
  // The snapshot restores itself after an update, unasked.
  singleStore(RESUME_KEY, 'path'),
];

/**
 * Whether what an additional window recorded under `key` for the video `id` is kept here
 * (guest-save.ts), by this player's rules as they are now, not the copy that window started with. A
 * store about videos handed over whole (`id` empty) is refused: nothing in it can be judged.
 */
export function keepsGuestEntry(key: string, id: string, entry?: unknown): boolean {
  // The links opened have no folder to be excluded by, and are history all the same. The list is
  // judged whole, so under a whitelist a magnet in it waits for the links switch.
  if (key === LINKS_KEY) return history.prefs.enabled && (!whitelistOn() || history.prefs.allowLinks === true);
  if (!IDENTIFIED_STORES.some((store) => store.key === key)) return true;
  // Judged by the identity the store's purge uses: a remembered torrent's key is its bare hash, a
  // series' cover is `<folder>\n<title>`.
  const identity = key === TORRENTS_KEY ? torrentFolderKey(id) : key === COVERS_KEY ? id.split('\n')[0] : key === PLACES_KEY ? placeFilm(id) : id;
  if (!history.prefs.enabled || id === '' || isPrivatePath(identity)) return false;
  // Recorded before the history was cleared here and still on its way: part of what was cleared.
  const ts = (entry as { ts?: unknown } | null | undefined)?.ts;
  if (typeof ts !== 'number') return true;
  // In this window's memory, and as written down, for a player started since the clear.
  const recent = RECENT_KEYS.includes(key);
  let cleared = Math.max(clearedAt, recent ? recentClearedAt : 0);
  try {
    cleared = Math.max(cleared, parseForgotten(localStorage.getItem(FORGOTTEN_KEY)).cleared);
    if (recent) cleared = Math.max(cleared, Number(localStorage.getItem(RECENT_CLEARED_KEY)) || 0);
  } catch {
    // storage unavailable: what this window remembers
  }
  return ts >= cleared;
}

/**
 * What is kept here of a list an additional window handed over whole: the items these rules keep
 * (guest-save.ts). A store that is not a list of sources is kept as it came.
 */
export function screenGuestValue(key: string, value: string): string {
  if (key !== LINKS_KEY) return value;
  try {
    const list: unknown = JSON.parse(value);
    if (!Array.isArray(list)) return '[]';
    return JSON.stringify(list.filter((x) => typeof x === 'string' && !isPrivatePath(x)));
  } catch {
    return '[]';
  }
}

/** What was watched, kept as a list and not as entries about videos (guest-save.ts). */
export function historyListKeys(): string[] {
  return [LINKS_KEY];
}

/** For an additional window to say which of its changes are about videos (guest-save.ts). */
export function identifiedStoreKeys(): string[] {
  return IDENTIFIED_STORES.map((store) => store.key);
}

/** In this window. */
let clearedAt = 0;
/** In this window, and where it is written down. */
let recentClearedAt = 0;
const RECENT_CLEARED_KEY = 'frameplayer.recentCleared';
/** What clearing "Continue watching" empties. */
const RECENT_KEYS = [POSITIONS_KEY, PINS_KEY, UP_NEXT_KEY, PLACES_KEY];

/** For the file write (guest-save.ts). */
export function recentStores(): { keys: string[]; cleared: string } {
  return { keys: [...RECENT_KEYS], cleared: RECENT_CLEARED_KEY };
}

/** A change to the history's rules made in an additional window (guest-save.ts). */
export type GuestHistoryRules = {
  add: string[];
  del: string[];
  /// Absent from a window that changed none.
  allowAdd?: string[];
  allowDel?: string[];
  set: { enabled?: boolean; linkPosters?: boolean; seenLimit?: number; allowLinks?: boolean };
};

/**
 * Taken through this window's own transitions, not as a stored value: a folder excluded there is
 * purged here too, and one this window excluded meanwhile stays excluded.
 */
export async function adoptGuestHistoryRules(rules: GuestHistoryRules) {
  for (const dir of rules.del ?? []) {
    if (typeof dir === 'string' && history.prefs.excluded.includes(dir)) removeExcludedFolder(dir);
  }
  for (const dir of rules.add ?? []) {
    if (typeof dir === 'string') await excludeFolder(dir);
  }
  const set = rules.set ?? {};
  await adoptWhitelist(rules.allowAdd ?? [], rules.allowDel ?? [], set.allowLinks);
  if (typeof set.enabled === 'boolean' && set.enabled !== history.prefs.enabled) toggleHistory();
  if (typeof set.linkPosters === 'boolean' && set.linkPosters !== linkPostersOn()) await toggleLinkPosters();
  if (typeof set.seenLimit === 'number' && SEEN_LIMITS.includes(set.seenLimit as (typeof SEEN_LIMITS)[number]) && set.seenLimit !== seenLimit()) {
    setSeenLimit(set.seenLimit);
  }
}

/**
 * Drop everything the stores hold about videos whose identity `matches`. The predicate is all that
 * differs between excluding a folder and forgetting a torrent. Returns the way back.
 */
function purgeStores(matches: (id: string) => boolean): () => void {
  for (const hook of droppedHooks) hook(matches);
  const undo: (() => void)[] = [];
  for (const store of IDENTIFIED_STORES) {
    try {
      const put = store.purge(matches);
      if (put) undo.push(put);
    } catch (e) {
      // One unreadable store must not stop the others.
      console.warn(`purging ${store.key} failed:`, e);
    }
  }
  history.stores++;
  return () => {
    undo.forEach((put) => put());
    history.stores++;
  };
}

/**
 * Delete everything recorded about the videos inside a folder: hiding it would leave it on disk.
 * The thumbnails are the host's to delete, their cache being addressed by a hash of the path.
 */
async function purgeFolder(dir: string) {
  forgetUndo();
  purgeStores((id) => pathUnder(id, dir));
  forgetInPending((id) => pathUnder(id, dir));
  await forgetThumbsUnder({ folder: dir }).catch((e) => {
    console.warn('purging cached thumbnails failed:', e);
  });
}

/**
 * Forget everything recorded about one torrent; its data is deleted by `forgetTorrent` in
 * torrent/disk.ts. The stores file it under `torrent:<hash>/<index>`, and the folder track scope
 * under that prefix itself (`torrentFolderKey`). The path-keyed ones match nothing, rightly.
 */
export function purgeTorrentHistory(infoHash: string) {
  const prefix = torrentFolderKey(infoHash);
  const mine = (id: string) => id.toLowerCase().startsWith(prefix);
  purgeStores(mine);
  dropRecent((item) => mine(item.id));
  // A read begun before this would publish the torrent's cards again: a new one replaces it.
  void loadRecent();
}

/**
 * Forget everything recorded about the films of a plugin that was removed: they are filed under
 * `plugin://<its id>/`. No "forgotten" marks are left, for the viewer did not ask that the films
 * were never seen. A poster the host could not delete goes with the next prune.
 *
 * False when a store, read back, still has something of it.
 */
export function purgePluginHistory(plugin: string): boolean {
  const prefix = refPrefixOf(plugin);
  const mine = (id: string) => id.startsWith(prefix);
  // One may be playing: its next position would write the record straight back.
  noteGone(plugin);
  // Asked again should it be installed again.
  setRoomAnswer(plugin, null);
  if (lastKnownPos && mine(refOf(lastKnownPos.path) ?? '')) lastKnownPos = null;
  // A removal of one's card that could still be undone, which would put it back.
  if (removed?.paths.some((path) => mine(sourceId(path)))) forgetUndo();
  // The saved posters by name: the prune that follows a purge keeps the playing film's.
  const kept = [positionsLoad(), pinsLoad(), seenLoad(), upNextLoad()].flatMap((store) => Object.keys(store));
  for (const id of new Set([...kept, refOf(player.filePath) ?? ''])) if (mine(id)) dropPoster(id);
  purgeStores(mine);
  dropRecent((item) => mine(item.id));
  void loadRecent();
  try {
    // By identity: somebody's title may have the same words in it. Nothing is purged here.
    let left = false;
    for (const store of IDENTIFIED_STORES) {
      const raw = localStorage.getItem(store.key);
      if (!raw?.includes(prefix)) continue;
      try {
        JSON.parse(raw);
      } catch {
        // Unreadable, which the purge takes for empty, and it names the plugin.
        localStorage.removeItem(store.key);
        continue;
      }
      store.purge((id) => ((left ||= mine(id)), false));
    }
    return !left;
  } catch {
    return false;
  }
}

/** Part of forgetting a torrent. */
export function forgetLink(url: string) {
  try {
    localStorage.setItem(LINKS_KEY, JSON.stringify(recentLinks().filter((u) => u !== url)));
  } catch {
    // not critical
  }
  // And from an import that waits for the next start, which would bring it back.
  forgetInPending((other) => other === url, 'links');
}

export async function addExcludedFolder() {
  const dir = await open({ directory: true, multiple: false }).catch(() => null);
  if (typeof dir === 'string') await excludeFolder(dir);
}

/** And what is held about its videos goes. */
async function excludeFolder(dir: string) {
  if (!history.prefs.excluded.includes(dir)) {
    history.prefs.excluded = [...history.prefs.excluded, dir];
    exclusions++;
    saveHistoryPrefs();
    // A read of the list that passed its filter before this must not show the folder's cards.
    recentReads.begin();
    // The folder is in the list before anything is deleted, so a write racing this purge (the
    // position timer) is refused by `isPrivatePath`.
    excluding++;
    try {
      await purgeFolder(dir);
    } finally {
      excluding--;
      retryPosters();
    }
    void loadRecent();
  }
}

export function removeExcludedFolder(dir: string) {
  history.prefs.excluded = history.prefs.excluded.filter((d) => d !== dir);
  saveHistoryPrefs();
  void loadRecent();
}

// ---- The whitelist ----------------------------------------------------------
// As with the exclusions, a change that makes something private deletes what is held about it,
// never only hides it. What narrows: the first allowed folder, one taken off while others stay,
// links switched off. The rest only widens and deletes nothing.

export async function addAllowedFolder() {
  const dir = await open({ directory: true, multiple: false }).catch(() => null);
  if (typeof dir === 'string') await allowFolder(dir);
}

/** A folder joins the allowed ones. The first one narrows: what lies outside it goes. */
async function allowFolder(dir: string) {
  if (dir.trim() === '' || allowedFolders().includes(dir)) return;
  const narrows = !whitelistOn();
  history.prefs.allowed = [...allowedFolders(), dir];
  saveHistoryPrefs();
  if (narrows && history.prefs.enabled) await purgePrivate();
  else void loadRecent();
}

/** An allowed folder taken off. While others stay, what was inside it is outside them all now. */
export async function removeAllowedFolder(dir: string) {
  history.prefs.allowed = allowedFolders().filter((d) => d !== dir);
  saveHistoryPrefs();
  if (whitelistOn() && history.prefs.enabled) await purgePrivate();
  else void loadRecent();
}

/**
 * An additional window's changes to the whitelist, applied as one, then one purge against where
 * they end: a step at a time, taking off two folders would purge the first one's records against
 * the second alone, a state that window never had.
 */
async function adoptWhitelist(add: unknown[], del: unknown[], links: unknown) {
  const was = { on: whitelistOn(), links: history.prefs.allowLinks === true };
  let next = allowedFolders();
  const added = add.filter((dir): dir is string => typeof dir === 'string' && dir.trim() !== '' && !next.includes(dir));
  next = [...next, ...added];
  const removed = del.filter((dir): dir is string => typeof dir === 'string' && next.includes(dir));
  next = next.filter((dir) => !removed.includes(dir));
  const linksChanged = typeof links === 'boolean' && links !== was.links;
  if (!added.length && !removed.length && !linksChanged) return;
  history.prefs.allowed = next;
  if (linksChanged) history.prefs.allowLinks = links as boolean;
  saveHistoryPrefs();
  const narrows = whitelistOn() && (!was.on || removed.length > 0 || (was.links && history.prefs.allowLinks !== true));
  if (narrows && history.prefs.enabled) await purgePrivate();
  else void loadRecent();
}

/** Links under a whitelist: off deletes what is kept about them. */
export async function toggleAllowLinks() {
  history.prefs.allowLinks = history.prefs.allowLinks !== true;
  saveHistoryPrefs();
  if (!history.prefs.allowLinks && whitelistOn() && history.prefs.enabled) await purgePrivate();
  else void loadRecent();
}

/** Any torrent: whether one would wait for the torrents' folder under these rules. */
const TORRENT_PROBE = 'torrent:0000000000000000000000000000000000000000/0';

/**
 * Delete everything held about what the rules as they are now make private: the stores, the import
 * waiting for the next start, the recent links and the host's caches. A whitelist names what stays,
 * so each entry's own identity is asked. The history switch is left out of the rules: switching the
 * history off deletes nothing. The rules are saved and handed to the host before this runs, so a
 * write racing it is refused.
 */
async function purgePrivate() {
  const rules = { ...privacyRules(), all: false };
  // A torrent under a whitelist waits for the torrents' folder, as the host confirms it in this
  // run. The mark is written first, whatever is stored: the host's caches may hold a torrent's
  // frames that no store here names, and a first answer during the host's sweep must find it.
  const doomed = (id: string) => doomedNow(id, rules);
  if (waitsForTorrentRoot(TORRENT_PROBE, rules)) {
    try {
      localStorage.setItem(PURGE_KEY, '1');
    } catch {
      // the next narrowing purges again
    }
  }
  forgetUndo();
  exclusions++;
  recentReads.begin();
  excluding++;
  try {
    purgeStores(doomed);
    forgetInPending(doomed);
    try {
      const list = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '[]');
      if (Array.isArray(list)) localStorage.setItem(LINKS_KEY, JSON.stringify(list.filter((x) => typeof x === 'string' && !doomed(x))));
    } catch {
      // the list is filtered on read as well
    }
    if (history.prefs.enabled) {
      await forgetPrivateThumbs().catch((e) => {
        console.warn('purging cached thumbnails failed:', e);
      });
    }
  } finally {
    excluding--;
    retryPosters();
  }
  void loadRecent();
}

export function linkPostersOn(): boolean {
  return history.prefs.linkPosters !== false;
}

/// Off stops new frames being taken and deletes the ones kept: hidden, each file would stay on disk
/// with a frame of the film and its address in it. A torrent's saved poster stays.
export async function toggleLinkPosters() {
  history.prefs.linkPosters = !linkPostersOn();
  linkSwitches++;
  saveHistoryPrefs();
  if (!linkPostersOn()) {
    await purgeLinkPosters().catch(() => {});
    // The pictures on screen came from those files, and a read under way may have read one before
    // it went: moving its revision on keeps that read from installing it (`wantPosters`,
    // `posterRenewed`).
    for (const item of history.recent) {
      if (framedOverNetwork(item.path)) {
        posterInvalidated(item.id);
        posterDone.delete(item.id);
        if (item.poster) URL.revokeObjectURL(item.poster);
        item.poster = null;
      }
    }
  }
  void loadRecent();
}

export function toggleHistory() {
  history.prefs.enabled = !history.prefs.enabled;
  forgetUndo();
  saveHistoryPrefs();
  // The whitelist cannot purge while the history is off, and an additional window can change it
  // then.
  if (history.prefs.enabled && whitelistOn()) void purgePrivate();
  else void loadRecent();
}
