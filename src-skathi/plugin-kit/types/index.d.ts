// What `@frameplayer/plugin` gives. The tags are in `elements.d.ts`.
/// <reference path="./elements.d.ts" />
import type { Component } from 'svelte';

/** What a section, the settings or the search is drawn with. */
export interface ViewProps {
  kind: 'section' | 'settings' | 'search';
  /** The section's id in the manifest. */
  section?: string;
  /** Where in the section the player asks to begin. */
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
   * The season around the film, in its order, up to 300, this film among them: the player's queue, its Next and
   * Previous, and the next episode when this one ends. Keys, never addresses: `open` is asked for each just before
   * it plays, as for a film from the history. An episode whose answer names none keeps this list.
   */
  episodes?: QueuedFilm[];
  /** The one before and the one after, when there is no list: used only when `episodes` does not hold this film. */
  previous?: QueuedFilm;
  next?: QueuedFilm;
}

/** A film of the queue: the key `open` is given when it plays, and the name the queue shows meanwhile. */
export interface QueuedFilm {
  key: string;
  title?: string;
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
  /** The same for every event of one opening. */
  session: number;
  /** Seconds. */
  position: number;
  duration: number;
  paused: boolean;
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
  /** A film chosen in the player, from the history: where it plays from now. What is returned is played. */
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
  }): Film | void | Promise<Film | void>;
  /**
   * A film of this plugin is being watched (the permission `playback`). What it returns is waited for as any call
   * is (30 seconds); `stopped` only up to 1.5 seconds when the player is quitting. A `stopped` answered late does
   * not count against the plugin.
   */
  playback?(event: PlaybackEvent): void | Promise<void>;
  /** Before anything is drawn. Short: the first screen waits for it. */
  start?(): void | Promise<void>;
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
   * Opens an `https` page in the viewer's browser (`browser`): a sign-in, a code to enter. Only in answer to a press
   * of theirs, at most 3 a minute; the player shows which server it opened.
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
  /** Plays a film (`player.open`). Only in answer to a press of the viewer's, or as the plugin's last film ended. */
  open(film: Film): Promise<void>;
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
  /** The whole page is loading. */
  busy(on: boolean): void;
};
