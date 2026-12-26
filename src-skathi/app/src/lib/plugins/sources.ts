/**
 * The films plugins opened, by the address mpv was handed: how the rest of the player tells that
 * what is playing is a plugin's.
 *
 * It matters in three ways. **Its address is never remembered.** The history's own question
 * (`isPrivatePath`) answers yes for the address, so nothing keyed by it or derived from it is
 * written, no room is told what it is and a television is given no name for it: it is often a
 * server of the viewer's own, with a key in the address. What the player keeps of such a film is
 * filed under its **reference** (`plugin://<plugin>/<source or _>/<key>`): its place, its title,
 * its tracks. A card made from one is opened by asking the plugin to play that key again
 * (`openPluginRef`), which gets a fresh address. **It is opened with what the plugin gave**: the
 * headers and the title are mpv's options for that one file (`film.ts`). And **only its own plugin
 * hears what it does** (`playback.svelte.ts`).
 *
 * A film stays its plugin's for the whole run, whatever becomes of the plugin: one switched off
 * mid-film must not turn the film into a link the history starts to record. Over a reload of the
 * page, which leaves mpv playing, only a hash of the address and the reference are carried
 * (`sessionStorage`), which is enough to know the address for what it is.
 *
 * A leaf but for the hash: the history and the player's session both ask it.
 */
import { markOf } from '../import-v1/forgotten';
import type { Attempt } from '../latest';

/** Where a film begins, decided before it is opened (`resume-decision.ts`). */
export interface FilmStart {
  /** Seconds; 0 is the beginning. */
  pos: number;
  /** The length the place was noted with, 0 when nobody knows: the seekbar borrows it until mpv has its own. */
  dur: number;
  /** The place came from a record and is said so on screen; not for a place the plugin asked for. */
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

/** One of a film's streams by its plugin's own name for it: a translation, a cut. Never an address. */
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

export interface FilmVariant {
  id: string;
  label: string;
  lang?: string;
  /** The subtitle menu lists it; left out, the audio menu does. */
  kind?: 'subtitle';
  /** The stream with no subtitles in its picture, which the subtitle menu's Off leads to: one of a list at most. */
  off?: true;
}

/** A track by description, or none: `TrackWish` of the player's, which this leaf cannot import. */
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
  /** Which opening this is, counted across the run: an event names it, so a late one is not taken for the next film's. */
  session: number;
  /** mpv's options for this one file, in `loadfile`'s form. */
  options: string;
  start: FilmStart;
  audio: TrackChoice | null;
  subtitle: TrackChoice | null;
  /** Subtitle files beside it, at the addresses mpv is given (`mpvAddress`), added once it is loaded (`tracks.svelte.ts`). */
  subtitles?: { url: string; title: string; lang: string }[];
  /** The service's chapters, taken when the stream has none of its own (`player/chapters.ts`). */
  chapters?: { start: number; title: string }[];
  /** The service's opening and closing credits, for the Skip button (`skip-detect.svelte.ts`). */
  skip?: { intro?: { start: number; end: number }; credits?: { start: number; end: number } };
  /** Which title it is in the public catalogs, for the marks other viewers made (`skip-databases.svelte.ts`). */
  ids?: FilmIds;
  /** What the audio and subtitle menus offer of it beside the file's own tracks, and which of them this stream is. */
  variants?: FilmVariant[];
  variant?: string | null;
  /** The plugin's name, for a room the film is shown to, and its word that the key may be given to others there. */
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
  /**
   * Where the player itself reads it from, outside mpv, for its opening and credits (`skip-detect.svelte.ts`):
   * the plugin's own address and headers, through the gate. In memory only, as the rest of this record.
   */
  fetch?: { address: string; headers: [string, string][] };
}

const REF = 'plugin://';
/** The reference's word for "no source named". */
const NO_SOURCE = '_';

/** A part of a reference; a source that is really called `_` is written so that it is not "none". */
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

/** Which film of which plugin, and nothing about where it is. */
export function pluginRef(film: FilmId): string {
  const source = film.source === '' ? NO_SOURCE : film.source === NO_SOURCE ? '%5F' : part(film.source);
  return `${REF}${film.plugin}/${source}/${part(film.key)}`;
}

/** The scope a film's group is remembered under: no film's reference, which has three parts. */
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

/** What every reference of one plugin begins with, its groups' included: for forgetting a removed plugin's films. */
export function refPrefixOf(plugin: string): string {
  return `${REF}${plugin}/`;
}

// ---- What is open ----

/** As many openings as are kept: the queue's entries may be played again. */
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

/** What is known of an address after the page was reloaded under it: whose it is, not what it is. */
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
    // Nowhere to keep it: a reload forgets whose film is playing, though not that it is a plugin's (`OPENING`).
  }
}

/**
 * The address mpv is given for one opening: the plugin's, with a fragment nobody is sent. An address
 * alone may stand for two films of a plugin's one after the other, and what is asked of the first as it
 * closes (its place, its poster) would be filed under the second. Not a count: the marks outlive the page.
 */
export function addressOfOpening(address: string): string {
  const url = new URL(address);
  url.hash = OPENING + Math.random().toString(36).slice(2, 12).padEnd(10, '0');
  return url.href;
}

/** Says by itself that a plugin opened the address: where the mark could not be kept over a reload, it is still private. */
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

/** Whether a plugin opened this address, in this page or in the one before a reload. */
export function isPluginSource(path: string | null | undefined): boolean {
  return known(path) !== null || (!!path && /^https?:/i.test(path) && path.includes(`#${OPENING}`));
}

/** A track the viewer picked of a plugin's film, as its plugin hears of it (`playback.svelte.ts`). */
export interface PickedTrack {
  kind: 'audio' | 'subtitle';
  place: number | null;
  lang?: string;
  title?: string;
  external?: boolean;
}

let trackHeard: ((track: PickedTrack, words: TrackWords) => void) | null = null;
let attachedHeard: (() => void) | null = null;

/** Who passes a track the viewer picked on to the film's plugin, and hears of a subtitle file they attach. Once, at start. */
export function onPluginTrackPicked(hear: (track: PickedTrack, words: TrackWords) => void, attached: () => void): void {
  trackHeard = hear;
  attachedHeard = attached;
}

/** The viewer picked a track in the player (`tracks.svelte.ts`). Nothing when no plugin's film plays. */
export function pluginTrackPicked(track: PickedTrack, words: TrackWords): void {
  trackHeard?.(track, words);
}

/** The viewer attached a subtitle file of their own (`tracks.svelte.ts`). */
export function subtitleAttached(): void {
  attachedHeard?.();
}

/** mpv's options for a file a plugin opened; null for any other file. */
/** An address a plugin's opening was given (`addressOfOpening`), whether its options are still kept or not. */
export const isPluginOpening = (path: string): boolean => {
  const at = path.indexOf('#');
  return at >= 0 && path.slice(at + 1).startsWith(OPENING);
};

export function optionsFor(path: string): string | null {
  return sources.get(path)?.options ?? null;
}

/** The reference of the film at this address, when a plugin opened it; else null. */
export function refOf(path: string | null | undefined): string | null {
  return known(path)?.ref ?? null;
}

/** The scope of its group, when it has one. */
export function groupOf(path: string | null | undefined): string | null {
  return known(path)?.group ?? null;
}

// ---- Its season in the queue ----

/**
 * The names of the films queued by reference (`plugin://…` in mpv's playlist, never an address): mpv has no title
 * for an entry it has not opened, and a reference's own words are an encoded key. As many as a few seasons hold (`MAX_EPISODES`).
 */
const QUEUED_TITLES = 15_000;
const queuedTitles = new Map<string, string>();

export function noteQueuedTitle(ref: string, title: string): void {
  queuedTitles.delete(ref);
  queuedTitles.set(ref, title);
  while (queuedTitles.size > QUEUED_TITLES) queuedTitles.delete(queuedTitles.keys().next().value as string);
}

/** The last season a plugin put in the queue (`queueSeason`), in memory; dropped with the plugin (`noteGone`). */
interface KeptSeason {
  plugin: string;
  source: string;
  films: { key: string; title: string }[];
}
let lastSeason: KeptSeason | null = null;

export function rememberSeason(season: KeptSeason): void {
  lastSeason = season;
}

/** The season kept for this plugin and source, if the last one is theirs. */
export function lastSeasonOf(film: { plugin: string; source: string }): KeptSeason | null {
  return lastSeason && lastSeason.plugin === film.plugin && lastSeason.source === film.source ? lastSeason : null;
}

/** What a queued reference is called; null for any other entry. */
export function queuedTitleOf(path: string): string | null {
  return isPluginRef(path) ? (queuedTitles.get(path) ?? parsePluginRef(path)?.key ?? null) : null;
}

// ---- Reading one for its sound ----

/** A plugin's film as the host reads it for its opening and credits: whose, under which reference, from where now. */
export interface FilmToRead {
  plugin: string;
  reference: string;
  address: string;
  headers: [string, string][];
}

/** The film playing at `path`, as the host reads it; null for anything but a plugin's film that says where it is. */
export function filmPlaying(path: string | null | undefined): FilmToRead | null {
  const source = pluginSourceOf(path);
  if (!source?.fetch || source.orphan) return null;
  return { plugin: source.plugin, reference: pluginRef(source), address: source.fetch.address, headers: source.fetch.headers };
}

let reader: ((ref: string) => Promise<FilmToRead | null>) | null = null;

/** Who asks a plugin where a queued film is now, to read it: `playback.svelte.ts`, which this leaf cannot import. */
export function setFilmReader(read: (ref: string) => Promise<FilmToRead | null>): void {
  reader = read;
}

/**
 * Where a queued film (by its reference) is now, asked of its plugin for reading, not for playing: nothing is
 * opened, and a plugin may answer nothing. Null when it is not running or does not say.
 */
export function filmToRead(ref: string): Promise<FilmToRead | null> {
  return reader ? reader(ref) : Promise.resolve(null);
}

// ---- Opening one from its card ----

/** How an opening by reference ended: handed to mpv, given way to a newer open, or refused and said on screen. */
export type RefOpened = 'opened' | 'overtaken' | 'failed';
type Opener = (ref: string, run?: Attempt, press?: boolean, room?: boolean) => Promise<RefOpened>;

let opener: Opener | null = null;

/** Who plays a reference again: `playback.svelte.ts`, which this leaf cannot import. */
export function setPluginOpener(open: Opener): void {
  opener = open;
}

/**
 * Plays the film a card's reference names, by asking its plugin, which must be on and may refuse. `run`: an
 * open already begun for it (undo's), which the plugin's film then belongs to. `press`: the viewer pressed for
 * it (a card); the queue's openings, which its countdown makes too, are not a press and give the plugin none.
 * `room`: the key came from another member of a room, which the plugin is told, and the film must be marked for it.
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

/** The plugins whose code may run now (`runtime.svelte.ts` says so whenever its list changes). */
export function setActivePlugins(ids: readonly string[]): void {
  on = new Set(ids);
  for (const id of ids) gone.delete(id);
  answered = true;
  told();
}

/** Whether the first list came after `pluginsKnown` had given up on it. */
export const pluginsCameLate = (): boolean => late;

export function noteGone(id: string): void {
  gone.add(id);
  for (const source of sources.values()) if (source.plugin === id) source.orphan = true;
  // Its season and the names of its queued films go with it: a reinstall starts from what it says itself.
  if (lastSeason?.plugin === id) lastSeason = null;
  for (const ref of [...queuedTitles.keys()]) if (parsePluginRef(ref)?.plugin === id) queuedTitles.delete(ref);
}

/** Whether the plugin of this film was removed in this run. */
export function refIsGone(ref: string): boolean {
  return gone.has(parsePluginRef(ref)?.plugin ?? '');
}

/** Whether this plugin is on: the cards of one that is not are not shown. */
export function pluginIsOn(id: string): boolean {
  return on.has(id);
}

/**
 * Resolves once the plugins have been listed for the first time, and after `ms` whatever happened:
 * the start screen waits this long for the answer rather than showing a plugin's cards and taking
 * them away, or the other way round.
 */
export function pluginsKnown(ms: number): Promise<void> {
  const enough = new Promise<void>((resolve) => setTimeout(resolve, ms)).then(() => void (late ||= !answered));
  return Promise.race([listed, enough]);
}
