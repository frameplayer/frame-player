// What `@frameplayer/plugin` gives. The tags are in `elements.d.ts`.
/// <reference path="./elements.d.ts" />
import type { Component } from 'svelte';

/** What a section, the settings or the search is drawn with. */
export interface ViewProps {
  kind: 'section' | 'settings' | 'search';
  /** The section's id in the manifest. */
  section?: string;
  /** Where in the section the player asks to begin: the `route` of a `Refusal` of yours, up to 2000 characters. */
  route?: string;
  /** What the viewer searches for, in the player's own search. */
  query?: string;
}

/** A track: its place from 1, or words its language or title is found by; `false` for none. */
export type Track = number | { lang?: string; title?: string };

export interface Film {
  /** Your name for the film, up to 200 characters. With `source` it is what the history remembers, and what `open` is given later. */
  key: string;
  /** Tells apart what one plugin serves from several places. */
  source?: string;
  /** What it belongs to, a season: the tracks chosen in one of them are chosen in the rest. */
  group?: string;
  /** Where it plays from now. Never kept: `open` is asked for a fresh one. On a host the plugin may reach, or one of `mediaHosts`. */
  url: string;
  title: string;
  /**
   * Sent with the film's requests, to every server it is loaded from: the playlist's, the segments', one a redirect
   * leads to. A key for your service's API does not belong here: put a short-lived token in the address instead.
   */
  headers?: Record<string, string>;
  /** Seconds. Over everything the player remembers. */
  startAt?: number;
  /**
   * Where your service says the viewer stopped, in seconds. The newer of this and the player's own record is
   * taken; without `updatedAt` (milliseconds, as `Date.now()`) yours is.
   */
  resume?: { position: number; updatedAt?: number };
  audio?: Track;
  /** A number counts the film's own tracks first, then `subtitles` in their order. */
  subtitle?: Track | false;
  /**
   * Subtitle files your server keeps beside the film, up to 32, each on an address the plugin may reach or a host
   * of `mediaHosts`. They are fetched as the film is, with its `headers`.
   */
  subtitles?: { url: string; title?: string; lang?: string }[];
  /**
   * The film's chapters as your service knows them, up to 500, in seconds. Used only when the stream has none of its
   * own (a transcode usually has none); they are what the chapter list and the Skip button go by.
   */
  chapters?: { start: number; title?: string }[];
  /** Where the opening and the closing credits are, in seconds: the Skip button offers them over anything else. */
  skip?: { intro?: { start: number; end: number }; credits?: { start: number; end: number } };
  /**
   * Which title this is in the public catalogs, by the ids your service has. The player finds the
   * opening, the recap and the credits other viewers marked for it, where neither `skip` nor its own search has any, and
   * takes credits from there too when they begin over half a minute before the ones it found itself.
   * It looks in databases it keeps on the viewer's computer: the ids are sent nowhere.
   */
  ids?: FilmIds;
  /**
   * The season around the film, in its order, up to 5000, this film among them: the player's queue, its Next and
   * Previous, and the next episode when this one ends. Keys, never addresses: `open` is asked for each just before
   * it plays, as for a film from the history. An episode whose answer names none keeps this list.
   * A longer list, or one for a player that takes only 300, is cut to the part around this film.
   */
  episodes?: QueuedFilm[];
  /**
   * The film in other translations, subtitles or cuts that your service keeps as streams of their own, up to 64: the
   * player's audio menu, or its subtitle menu for those of `kind: 'subtitle'`, lists them over the tracks of the
   * stream that plays. When the viewer chooses one, `open` is called
   * with its id in `variant`, and the film it returns takes over from the one that plays, at the same place. Ids and
   * names only: an address is asked for when it is wanted. For the tracks inside one stream there is nothing to say.
   */
  variants?: FilmVariant[];
  /**
   * Which of `variants` this stream is, by its id: one id, whichever menu lists it. It says what plays, not what is
   * ticked. The audio menu ticks it when it is of that menu; the subtitle menu ticks it while its own subtitles are
   * on, and else the track that is on, or Off.
   */
  variant?: string;
  /**
   * `true` when `key` and `source` name this film for any viewer of your plugin and hold nothing private: no address
   * of their server, no token, no account. When somebody watches together and agreed to show the room your films, the
   * others are then offered to open it with their own copy of the plugin: their `open` is asked for this key and
   * source, with `room: true`. Without it the room is told the title alone. The film's address never goes to a room.
   */
  shareable?: boolean;
  /** The one before and the one after, when there is no list: used only when `episodes` does not hold this film. */
  previous?: QueuedFilm;
  next?: QueuedFilm;
}

/**
 * A film's place in the public catalogs. Without an `episode` it is a film.
 *
 * `mal` (MyAnimeList; Shikimori's numbers are the same), `anilist` and `anidb` name one season of an anime, or a part
 * of one, and `episode` is counted in it. `tmdb` and `imdb` name a whole series, so an episode needs its `season` too.
 * Given both kinds, the player goes by the first, and `episode` is counted as there.
 *
 * One is enough: any of the first three, or `imdb`. AniDB may give a season and its later part one number, which then
 * finds neither: give `mal` or `anilist` beside it where you have them. `tmdb` alone finds an episode of an anime and nothing else.
 */
export interface FilmIds {
  mal?: number;
  anilist?: number;
  anidb?: number;
  /** The film's or the series' number on TMDB, not the episode's. */
  tmdb?: number;
  /** `tt` and digits: the film's or the series', not the episode's. */
  imdb?: string;
  season?: number;
  episode?: number;
}

/** One of a film's streams: your id for it, up to 200 characters, and what the viewer reads in the menu. */
export interface FilmVariant {
  id: string;
  label: string;
  lang?: string;
  /**
   * The menu that lists it: `audio` when left out. A `subtitle` one is other subtitles, in the picture or beside it.
   * Another stream may have another sound: say so in the `label`, since the player does not. A player from before
   * `2.0.0-beta.126` lists every variant in the audio menu.
   */
  kind?: 'audio' | 'subtitle';
  /**
   * `true` on the one stream with no subtitles in its picture, of either kind: the subtitle menu's Off leads to it from
   * a subtitle variant whose subtitles are in the picture. One of `kind: 'subtitle'` has no row of its own there.
   */
  off?: true;
}

/** A film of the queue: the key `open` is given when it plays, and the name the queue shows meanwhile. */
export interface QueuedFilm {
  key: string;
  title?: string;
}

/**
 * One opening of a film. Its `session` is in every event of it (`PlaybackEvent.session`), so that the events of two
 * openings of one key are told apart. A later opening has a higher number for as long as the player runs; the numbers
 * begin again when the player does. An opening that was refused (a rejected promise) has no number and no events.
 *
 * Its first events may come **before** this answer does: an event of a session you do not know yet, higher than the
 * last one you were given, is of the opening you are waiting for, or of one made later.
 */
export interface Opening {
  session: number;
}

export interface PlaybackEvent {
  /**
   * `ended` when the film played to its end, and `stopped` after it whenever the viewer leaves it: every opening
   * ends with one `stopped`. `track` when the viewer picks a track in the player. `failed` when the stream did not
   * begin within 30 seconds (the viewer is told too).
   */
  type: 'started' | 'progress' | 'paused' | 'resumed' | 'track' | 'ended' | 'stopped' | 'failed';
  key: string;
  source?: string;
  group?: string;
  /** The same for every event of one opening, and what `player.open` answered for it (`Opening`). */
  session: number;
  /** Seconds. */
  position: number;
  duration: number;
  paused: boolean;
  /**
   * With `stopped`, when another stream of the same film took over (`Film.variants`, `player.replace`): the session
   * that goes on. The viewer did not leave the film: a service that is told when a film is put away need not be.
   */
  replacedBy?: number;
  /** With `started`, the other end of it: the session this one goes on from. */
  replaces?: number;
  /** With `track`: what was picked. `place` is the track's number, `null` for none. */
  track?: { kind: 'audio' | 'subtitle'; place: number | null; lang?: string; title?: string; external?: true };
}

export interface Plugin {
  /** One component for all sections, or one for each id of the manifest. */
  sections?: Component<any> | Record<string, Component<any>>;
  /** What stands in the player's settings. The manifest says `"settings": true`. */
  settings?: Component<any>;
  /** What the player's search shows of a section with `"search": true`. */
  search?: Component<any>;
  /**
   * A film chosen in the player, from the history or the queue: where it plays from now. What is returned is played.
   * When it cannot be, say why with a `Refusal`: the viewer is told in the player's words, and may be given the way out.
   */
  open?(request: {
    key: string;
    source?: string;
    /** The player's own record of it. */
    resume: { position: number; updatedAt: number; finished: boolean } | null;
    /**
     * `true` when nothing will play: the next episode of the queue, whose first and last minutes the player reads
     * while this one plays, to find its opening and credits by their music (only those minutes, through the same
     * addresses and headers). Answer as for playing, or nothing to have it left alone; a server that starts work
     * for a stream (a transcode) may prefer the file itself here.
     */
    prepare?: true;
    /**
     * The viewer chose this one of the film's `variants` in the audio or the subtitle menu: answer with the film in that stream. It
     * plays from where the film is, so `startAt` and `resume` of the answer are not read, and neither are its
     * `episodes`: the queue stays as the viewer has it. Until the answer comes, and if it is no film, the stream that
     * plays goes on.
     */
    variant?: string;
    /**
     * `true` when the key and the source came from another viewer, in a room where you watch together, and not from this
     * player's history: check them as you would any input. The film returned plays only if it is `shareable` too.
     */
    room?: true;
  }): Film | Refusal | void | Promise<Film | Refusal | void>;
  /**
   * A film of this plugin is being watched (the permission `playback`). What it returns is waited for as any call
   * is (30 seconds); `stopped` only up to 1.5 seconds when the player is quitting. A `stopped` answered late does
   * not count against the plugin.
   */
  playback?(event: PlaybackEvent): void | Promise<void>;
  /** Before anything is drawn. Short: the first screen waits for it. */
  start?(): void | Promise<void>;
}

/**
 * Why `open` gives no film, for the player to say in the viewer's language: `sign-in` (they have to sign in, again
 * perhaps), `no-access` (their account does not include it), `no-variant` (that translation or cut is gone),
 * `unavailable` (the service cannot play it now), `network` (your server was not reached). Your own words are not
 * shown: write them to the log. A reason this version of the player does not know is said as "could not open this".
 *
 * `action` puts one button under it: `settings` opens your plugin's settings, `retry` asks `open` the same again, and
 * a section of yours is opened with `route` in its `ViewProps`. Its press is the viewer's, as any in your plugin.
 */
export interface Refusal {
  refused: 'sign-in' | 'no-access' | 'no-variant' | 'unavailable' | 'network';
  action?: 'settings' | 'retry' | { section: string; route?: string };
}

/** The plugin, as `src/plugin.ts` exports it: `export default definePlugin({ … })`. Only types it. */
export function definePlugin(plugin: Plugin): Plugin;

/** The words of a key of `locales/`, in the viewer's language. In a component it follows a change of language. */
export function t(key: string, params?: Record<string, string | number>): string;

/** A permission of `plugin.json`, by its name there. */
export type Permission =
  | 'net' | 'storage' | 'storage.synced' | 'secrets' | 'player.open' | 'playback' | 'catalog.open' | 'toast' | 'image' | 'browser';

export const app: {
  /** `ru`, `en`, `zh`. */
  readonly locale: string;
  readonly version: string;
  /** The addresses the viewer has let the plugin reach. */
  readonly origins: readonly string[];
  /** The one they have just allowed, when that is why the plugin started. */
  readonly granted: string | undefined;
  /**
   * Whether the plugin has a permission of its `plugin.json` now: one it cannot do without, or an optional one the
   * viewer switched on. `false` for one it does not declare. Nothing is asked by it. The answer holds for as long as
   * the plugin runs: when the viewer changes a permission, the plugin starts again. Ask in `start` or in a component:
   * while the module itself is read nothing is known yet, and the call throws.
   */
  allowed(permission: Permission): boolean;
  /**
   * Opens an `https` page in the viewer's browser (`browser`): a sign-in, a code to enter. An `http` page only at an
   * address the viewer allowed the plugin (`origins`): their own server. Only in answer to a press of theirs, at most
   * 3 a minute; the player shows which server it opened.
   */
  openExternal(url: string): Promise<void>;
};

/**
 * What the player plays as it is, so that a media server can send the file itself rather than a transcode. The
 * same on every machine: what the player's own decoders take, not a survey of the computer. Names are FFmpeg's.
 */
export interface Capabilities {
  /** `h264`, `hevc`, `av1`, `vp9`… 8 and 10 bits. */
  video: readonly string[];
  /** `aac`, `opus`, `flac`, `ac3`, `eac3`, `dts`, `truehd`… */
  audio: readonly string[];
  /** By the usual extension: `mkv`, `mp4`, `webm`, `ts`… */
  containers: readonly string[];
  /** Segmented streams it follows besides a plain file: `hls`. */
  streams: readonly string[];
  /** `hdr10`, `hdr10+`, `hlg`, `dolbyvision` (profiles 5 and 8); tone-mapped where the screen is not HDR. */
  hdr: readonly string[];
  /** Inside the film, and as `Film.subtitles` files (the text ones): `srt`, `ass`, `vtt`, `pgs`… */
  subtitles: readonly string[];
  /** The largest picture it decodes. */
  maxResolution: { width: number; height: number };
}

export const player: {
  /**
   * Plays a film (`player.open`). Only in answer to a press of the viewer's, or as the plugin's last film ended.
   * Answers once the film is handed to the player, with the number of this opening: see `Opening`.
   */
  open(film: Film): Promise<Opening>;
  /**
   * Puts another stream in the place of the one that plays, of the same film (`player.open`): a server's address that
   * has expired, another mirror. `session` is the one `open` or an event gave and has to be the film that plays or is
   * being opened now; `film` keeps its `key` and `source`. It goes on from where the film is, with its pause, queue and
   * the viewer's tracks: `startAt`, `resume` and `episodes` are not read. In answer to a press of the viewer's, or once
   * without one after `failed` of that session. Not while casting or watching together.
   */
  replace(session: number, film: Film): Promise<Opening>;
  /** What it plays directly (`player.open`). Any time, no press needed. */
  capabilities(): Promise<Capabilities>;
};

export const catalog: {
  /** Opens the player's own catalog at a search (`catalog.open`). */
  open(query: unknown): Promise<void>;
};

/** A short notice (`toast`). Answers whether it was shown: only while the plugin is on screen or just after a press. */
export function toast(text: string): Promise<boolean>;

/**
 * Asks the viewer to let the plugin reach an address they gave (`net`, and `"userHosts": true`). `true`: it
 * already may. `false`: they refused. When they agree **the plugin starts again** and this never answers: keep
 * what must last before you ask, and read `app.granted` in the new start, where the follow-up belongs.
 *
 * A name that leads to an address of the viewer's network is asked about with that address, and allowed to lead
 * there alone. When it leads elsewhere later, its requests fail until this is called again from a press. An
 * `https` server whose certificate the system does not trust is asked about once a request to it fails: when the
 * viewer accepts it the plugin starts again, held to that certificate.
 */
export function requestOrigin(url: string): Promise<boolean>;

/** The plugin's log, in the player's settings. */
export const log: Record<'info' | 'warn' | 'error', (...parts: unknown[]) => void>;

export interface Store {
  get(key: string): Promise<any>;
  /** Anything JSON can hold. `undefined` removes it. */
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  all(): Promise<Record<string, any>>;
}

/** Kept on this computer, up to 1 MiB (`storage`); `synced` for what may follow the viewer, up to 64 KiB (`storage.synced`). */
export const storage: Store & { readonly synced: Store };

/** Kept in the system's keychain, up to 2 KiB each (`secrets`): a token. Never a thing to show or log. */
export const secrets: {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};

/** The place this component is drawn in. Call it while the component is set up. */
export function view(): {
  /** The name over the page. */
  title(text: string): void;
  /**
   * The whole page is loading: a section's window does not get lower till the next one is there, and while nothing
   * but a spinner or text is drawn it keeps its width and its title as well.
   */
  busy(on: boolean): void;
};
