/**
 * The films plugins opened, by the address mpv was handed: how the rest of the player tells that what is
 * playing is a plugin's.
 *
 * - **Its address is never remembered.** It is often a server of the viewer's own, with a key in the address.
 * `isPrivatePath` answers yes for it, so nothing keyed by it or derived from it is written, no room is told
 * what it is and a television is given no name for it. What the player keeps is filed under its **reference**
 * (`plugin://<plugin>/<source or _>/<key>`), and opened again by asking the plugin for that key
 * (`openPluginRef`).
 * - **Only its own plugin hears what it does** (`playback.svelte.ts`).
 * - A film stays its plugin's for the whole run: one switched off mid-film must not turn the film into a link
 * the history records. Over a reload of the page, which leaves mpv playing, only a hash of the address and
 * the reference are carried (`sessionStorage`).
 *
 * A leaf but for the hash: the history and the player's session both ask it.
 */
import { markOf } from '../import-v1/forgotten';
import type { Attempt } from '../latest';

export interface FilmStart {
  /** Seconds. */
  pos: number;
  /** The length the place was noted with, 0 when unknown: the seekbar borrows it until mpv has its own. */
  dur: number;
  /** The place came from a record, which is said on screen; not for a place the plugin asked for. */
  resumed: boolean;
}

/** A track as a plugin names it: its place from 1, or words its language or title is found by; `false` for none. */
export type TrackChoice = number | { lang?: string; title?: string } | false;

/** Which film of which plugin. `source` tells apart what one plugin serves from several places. */
export interface FilmId {
  plugin: string;
  source: string;
  key: string;
}

/** A film's ids in the public catalogs, as the kit's `FilmIds` describes them. */
export interface FilmIds {
  mal?: number;
  anilist?: number;
  anidb?: number;
  tmdb?: number;
  imdb?: string;
  season?: number;
  episode?: number;
}

/** One of a film's streams by its plugin's own name for it: a translation, a cut. Never an address. */
export interface FilmVariant {
  id: string;
  label: string;
  lang?: string;
  /** The subtitle menu lists it; left out, the audio menu does. */
  kind?: 'subtitle';
  /** The stream with no subtitles in its picture, which the subtitle menu's Off leads to: one of a list at most. */
  off?: true;
}

/** A track by description, or none: the player's `TrackWish`, which this leaf cannot import. */
export type TrackWords = { lang: string | null; title: string | null; codec: string | null; forced: boolean | null; index: number } | 'no';

/** The viewer's tracks as they stand when one stream takes over from another (`tracks.svelte.ts`). */
export interface CarriedTracks {
  audio?: TrackWords;
  sub?: TrackWords;
  sub2?: TrackWords;
  /** Files of the viewer's own attached to the film: mpv lets go of them with the stream. */
  files: { kind: 'audio' | 'sub'; path: string }[];
}

export interface PluginSource extends FilmId {
  /** What it belongs to (a season): its tracks are remembered for the rest of it. */
  group: string;
  url: string;
  title: string;
  /** Counted across the run: an event names it, so a late one is not taken for the next film's. */
  session: number;
  /** mpv's options for this one file, in `loadfile`'s form. */
  options: string;
  start: FilmStart;
  audio: TrackChoice | null;
  subtitle: TrackChoice | null;
  /** Subtitle files beside it, at the addresses mpv is given (`mpvAddress`), added once it is loaded. */
  subtitles?: { url: string; title: string; lang: string }[];
  /** Taken when the stream has none of its own (`player/chapters.ts`). */
  chapters?: { start: number; title: string }[];
  /** The service's opening and closing credits, for the Skip button (`skip-detect.svelte.ts`). */
  skip?: { intro?: { start: number; end: number }; credits?: { start: number; end: number } };
  /** For the marks other viewers made (`skip-databases.svelte.ts`). */
  ids?: FilmIds;
  /** What the audio and subtitle menus offer beside the file's own tracks, and which of them this stream is. */
  variants?: FilmVariant[];
  variant?: string | null;
  /** For a room the film is shown to: the plugin's name, and its word that the key may be given to others there. */
  by?: string;
  shareable?: boolean;
  /** This opening took over from another of the same film (`handover.ts`): the session it replaced, and the viewer's tracks. */
  replaces?: number;
  carried?: CarriedTracks;
  /** What the viewer picked while it was on its way: newer than what is carried, and than what its plugin names. */
  picked?: { audio?: TrackWords; sub?: TrackWords };
  /** It was opened for the subtitle menu's Off: the variant left for it, which the on/off key goes back to. */
  left?: string;
  /** The plugin that opened it was removed: another one under its id hears nothing of it. */
  orphan?: boolean;
  /** Where the player itself reads it from, outside mpv (`skip-detect.svelte.ts`): the plugin's own address
   *  and headers, through the gate. In memory only. */
  fetch?: { address: string; headers: [string, string][] };
}

const REF = 'plugin://';
/** The reference's word for "no source named". */
const NO_SOURCE = '_';

const part = (text: string): string => encodeURIComponent(text);

/** Whether a text can be a part of a reference: `encodeURIComponent` throws for half a surrogate pair. */
export function referable(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

export function pluginRef(film: FilmId): string {
  const source = film.source === '' ? NO_SOURCE : film.source === NO_SOURCE ? '%5F' : part(film.source);
  return `${REF}${film.plugin}/${source}/${part(film.key)}`;
}

/** The scope a film's group is remembered under: four parts, so it is no film's reference. */
export function pluginGroupKey(film: FilmId, group: string): string | null {
  if (!group) return null;
  const source = film.source === '' ? NO_SOURCE : film.source === NO_SOURCE ? '%5F' : part(film.source);
  return `${REF}${film.plugin}/${source}/group/${part(group)}`;
}

export function isPluginRef(text: string | null | undefined): boolean {
  return !!text && text.startsWith(REF);
}

export function parsePluginRef(ref: string): FilmId | null {
  if (!isPluginRef(ref)) return null;
  const parts = ref.slice(REF.length).split('/');
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  try {
    return { plugin: parts[0], source: parts[1] === NO_SOURCE ? '' : decodeURIComponent(parts[1]), key: decodeURIComponent(parts[2]) };
  } catch {
    return null;
  }
}

/** What every reference of one plugin begins with, its groups' included. */
export function refPrefixOf(plugin: string): string {
  return `${REF}${plugin}/`;
}

// ---- What is open ----

/** The queue's entries may be played again. */
const KEPT = 64;
const sources = new Map<string, PluginSource>();

/** What the openings of this run carried that nobody may read: mpv writes its options to its log (`report.svelte.ts`). */
const carried = new Set<string>();

export function noteCarried(values: readonly string[]): void {
  for (const value of values) if (value.length >= 4) carried.add(value);
}

export function carriedSecrets(): string[] {
  return [...carried];
}

/** What is known of an address after a reload of the page: whose it is, not what it is. */
interface Mark {
  ref: string;
  group: string | null;
}

const MARKS_KEY = 'frameplayer.pluginFilms';

function readMarks(): Map<string, Mark> {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(MARKS_KEY) ?? '[]');
    if (!Array.isArray(stored)) return new Map();
    return new Map(
      stored
        .filter((e): e is [string, string, string | null] => Array.isArray(e) && typeof e[0] === 'string' && isPluginRef(e[1]))
        .map(([mark, ref, group]) => [mark, { ref, group: typeof group === 'string' ? group : null }]),
    );
  } catch {
    return new Map();
  }
}

/** From the page before a reload. */
const marks = readMarks();

function saveMarks(): void {
  try {
    sessionStorage.setItem(MARKS_KEY, JSON.stringify([...marks].map(([mark, m]) => [mark, m.ref, m.group])));
  } catch {
    // A reload forgets whose film is playing, though not that it is a plugin's (`OPENING`).
  }
}

/**
 * The plugin's address with a fragment nobody is sent. One address may stand for two films in a row, and what
 * is asked of the first as it closes (its place, its poster) would be filed under the second. Random, not a
 * count: the marks outlive the page.
 */
export function addressOfOpening(address: string): string {
  const url = new URL(address);
  url.hash = OPENING + Math.random().toString(36).slice(2, 12).padEnd(10, '0');
  return url.href;
}

/** Says by itself that a plugin opened the address: it is private even where the mark could not be kept. */
const OPENING = 'fp-film-';

export function addPluginSource(source: PluginSource): void {
  sources.delete(source.url);
  sources.set(source.url, source);
  while (sources.size > KEPT) sources.delete(sources.keys().next().value as string);
  const mark = markOf(source.url);
  marks.delete(mark);
  marks.set(mark, { ref: pluginRef(source), group: pluginGroupKey(source, source.group) });
  while (marks.size > KEPT) marks.delete(marks.keys().next().value as string);
  saveMarks();
}

export function pluginSourceOf(path: string | null | undefined): PluginSource | null {
  return (path && sources.get(path)) || null;
}

function known(path: string | null | undefined): Mark | null {
  // Every question about every local file comes through here: only an address can be a plugin's.
  if (!path || !marks.size || !/^https?:/i.test(path)) return null;
  return marks.get(markOf(path)) ?? null;
}

/** In this page or in the one before a reload. */
export function isPluginSource(path: string | null | undefined): boolean {
  return known(path) !== null || (!!path && /^https?:/i.test(path) && path.includes(`#${OPENING}`));
}

export interface PickedTrack {
  kind: 'audio' | 'subtitle';
  place: number | null;
  lang?: string;
  title?: string;
  external?: boolean;
}

let trackHeard: ((track: PickedTrack, words: TrackWords) => void) | null = null;
let attachedHeard: (() => void) | null = null;

/** Who hears of a track the viewer picked, and of a subtitle file they attach. Once, at start. */
export function onPluginTrackPicked(hear: (track: PickedTrack, words: TrackWords) => void, attached: () => void): void {
  trackHeard = hear;
  attachedHeard = attached;
}

/** From `tracks.svelte.ts`. Nothing when no plugin's film plays. */
export function pluginTrackPicked(track: PickedTrack, words: TrackWords): void {
  trackHeard?.(track, words);
}

/** From `tracks.svelte.ts`: a subtitle file of the viewer's own. */
export function subtitleAttached(): void {
  attachedHeard?.();
}

/** Whether its options are still kept or not. */
export const isPluginOpening = (path: string): boolean => {
  const at = path.indexOf('#');
  return at >= 0 && path.slice(at + 1).startsWith(OPENING);
};

export function optionsFor(path: string): string | null {
  return sources.get(path)?.options ?? null;
}

export function refOf(path: string | null | undefined): string | null {
  return known(path)?.ref ?? null;
}

export function groupOf(path: string | null | undefined): string | null {
  return known(path)?.group ?? null;
}

// ---- Its season in the queue ----

/**
 * The names of the films queued by reference: mpv has no title for an entry it has not opened, and a
 * reference's own words are an encoded key. As many as three seasons hold (`MAX_EPISODES`).
 */
const QUEUED_TITLES = 15_000;
const queuedTitles = new Map<string, string>();

export function noteQueuedTitle(ref: string, title: string): void {
  queuedTitles.delete(ref);
  queuedTitles.set(ref, title);
  while (queuedTitles.size > QUEUED_TITLES) queuedTitles.delete(queuedTitles.keys().next().value as string);
}

/** The last season a plugin put in the queue (`queueSeason`); dropped with the plugin (`noteGone`). */
interface KeptSeason {
  plugin: string;
  source: string;
  films: { key: string; title: string }[];
}
let lastSeason: KeptSeason | null = null;

export function rememberSeason(season: KeptSeason): void {
  lastSeason = season;
}

export function lastSeasonOf(film: { plugin: string; source: string }): KeptSeason | null {
  return lastSeason && lastSeason.plugin === film.plugin && lastSeason.source === film.source ? lastSeason : null;
}

/** Null for an entry that is no reference. */
export function queuedTitleOf(path: string): string | null {
  return isPluginRef(path) ? (queuedTitles.get(path) ?? parsePluginRef(path)?.key ?? null) : null;
}

// ---- Reading one for its sound ----

export interface FilmToRead {
  plugin: string;
  reference: string;
  address: string;
  headers: [string, string][];
}

/** The film playing at `path`; null for anything but a plugin's film that says where it is. */
export function filmPlaying(path: string | null | undefined): FilmToRead | null {
  const source = pluginSourceOf(path);
  if (!source?.fetch || source.orphan) return null;
  return { plugin: source.plugin, reference: pluginRef(source), address: source.fetch.address, headers: source.fetch.headers };
}

let reader: ((ref: string) => Promise<FilmToRead | null>) | null = null;

/** `playback.svelte.ts`, which this leaf cannot import. */
export function setFilmReader(read: (ref: string) => Promise<FilmToRead | null>): void {
  reader = read;
}

/**
 * Where a queued film is now, asked of its plugin for reading: nothing is opened. Null when the plugin is not
 * running or does not say.
 */
export function filmToRead(ref: string): Promise<FilmToRead | null> {
  return reader ? reader(ref) : Promise.resolve(null);
}

// ---- Opening one from its card ----

/** `overtaken`: gave way to a newer open; `failed`: said on screen. */
export type RefOpened = 'opened' | 'overtaken' | 'failed';
type Opener = (ref: string, run?: Attempt, press?: boolean, room?: boolean) => Promise<RefOpened>;

let opener: Opener | null = null;

/** `playback.svelte.ts`, which this leaf cannot import. */
export function setPluginOpener(open: Opener): void {
  opener = open;
}

/**
 * Plays the film a reference names, by asking its plugin, which must be on and may refuse. `run`: an open
 * already begun for it (undo's). `press`: the viewer pressed for it; the queue's openings, which its
 * countdown makes too, are not a press and give the plugin none. `room`: the key came from another member of
 * a room, which the plugin is told, and the film must be marked for it.
 */
export function openPluginRef(ref: string, run?: Attempt, press = true, room = false): Promise<RefOpened> {
  return opener ? opener(ref, run, press, room) : Promise.resolve('failed');
}

// ---- Which plugins are on: asked by the history, which cannot import the list itself ----

let on = new Set<string>();
/** Removed in this run: a film of one may still be playing, and nothing is recorded of it any more. */
const gone = new Set<string>();
let told: () => void = () => {};
const listed = new Promise<void>((resolve) => {
  told = resolve;
});

/** Whether the plugins are listed, and whether somebody stopped waiting for that (`pluginsKnown`). */
let answered = false;
let late = false;

/** The plugins whose code may run now, told at every change of the list. */
export function setActivePlugins(ids: readonly string[]): void {
  on = new Set(ids);
  for (const id of ids) gone.delete(id);
  answered = true;
  told();
}

export const pluginsCameLate = (): boolean => late;

export function noteGone(id: string): void {
  gone.add(id);
  for (const source of sources.values()) if (source.plugin === id) source.orphan = true;
  // A reinstall starts from what it says itself.
  if (lastSeason?.plugin === id) lastSeason = null;
  for (const ref of [...queuedTitles.keys()]) if (parsePluginRef(ref)?.plugin === id) queuedTitles.delete(ref);
}

export function refIsGone(ref: string): boolean {
  return gone.has(parsePluginRef(ref)?.plugin ?? '');
}

export function pluginIsOn(id: string): boolean {
  return on.has(id);
}

/**
 * Resolves once the plugins have been listed for the first time, or after `ms`: the start screen waits so
 * long rather than showing a plugin's cards and taking them away.
 */
export function pluginsKnown(ms: number): Promise<void> {
  const enough = new Promise<void>((resolve) => setTimeout(resolve, ms)).then(() => void (late ||= !answered));
  return Promise.race([listed, enough]);
}
