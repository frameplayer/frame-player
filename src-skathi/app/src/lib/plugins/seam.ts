/**
 * What the plugin system stands on and does not own: the host's side (`$host/plugins`,
 * `$host/isolator`) and the drawing of a plugin's interface (`ui/`).
 *
 * Each is an interface here and is handed over once, at start (`connect.ts`). A build without one
 * says so ("this build cannot run plugins") and everything else of the player works; the tests hand
 * over their own.
 */
import type { Choice } from './grants';
import type { PageSeen } from './ui/surface.svelte';
import type { Locales, Level, Permission, PluginCode, PluginInspection, PluginRecord } from './types';

// ---- native:plugins ----

export interface FilmCookies {
  /** What mpv reads as its `cookies-file`: each cookie with its own host, path and scheme. */
  file: string;
  /** Each as `name=value`, for the log to be blanked of. */
  values: string[];
}

export interface PluginHost {
  list(): Promise<unknown[]>;
  inspect(path: string): Promise<unknown>;
  /** `choice`: the consent sheet's switches of optional permissions, saved with the approval; `incumbent`:
   *  the inspection's value for what it replaces, which the host holds the installation to; `on`: a new plugin is installed switched on, in the same change. */
  install(path: string, hash: string, choice: Choice, incumbent: string, on: boolean): Promise<unknown>;
  /** On approves the files `hash` names with the sheet's switches (`choice`) in the same change; off ignores them. */
  setEnabled(id: string, on: boolean, hash: string, choice: Choice): Promise<unknown>;
  remove(id: string): Promise<void>;
  /** The code of a plugin that is on, of the files the viewer agreed to. */
  source(id: string): Promise<PluginCode>;
  /** `addresses`: for a name, those of the viewer's network it was shown to lead to (`privateAddresses`). */
  grantOrigin(id: string, origin: string, addresses: string[]): Promise<string[]>;
  /** What a name resolves to on this network that is a private address, in digits; nothing for digits. */
  privateAddresses(origin: string): Promise<string[]>;
  /** The certificate the viewer accepted for a granted `https` origin (its SHA-256). */
  pinOrigin(id: string, origin: string, fingerprint: string): Promise<void>;
  revokeOrigin(id: string, origin: string): Promise<string[]>;
  /** For the next isolate. */
  setLevel(id: string, level: Level): Promise<void>;
  /** The viewer's answer about an optional permission. */
  setPermission(id: string, permission: Permission, on: boolean): Promise<void>;
  /** The plugin's own session for a film at `url`, and for `others` it may go on to; null for none. */
  filmCookies(id: string, url: string, others: string[]): Promise<FilmCookies | null>;
  /** Where its pictures are asked for: the address of one follows, percent-encoded. */
  pictures(id: string): Promise<string>;
  /** mpv's `http-proxy` for one film of its. */
  filmProxy(id: string): Promise<string>;
  /** Why pictures and films were refused since this was last asked, in words for its author. */
  refusals(id: string): Promise<string[]>;
  /** Blanks these words, and every address of the server of `url`, in mpv's log. */
  blankLog(values: string[], url: string): Promise<void>;
  /** What `fp-plugin dev` registered: `[{id, path, build, known}]`, read as `dev-mode.svelte.ts` reads it. */
  devLinks(): Promise<unknown>;
  /** `devFolder` for a registration of `id`: refused when the folder holds another plugin, and with `reload` unless its record runs from it, on. */
  devLink(id: string, path: string, reload: boolean): Promise<unknown>;
  /** Installs a folder in place, for whoever is writing the plugin in it. */
  devFolder(path: string): Promise<unknown>;
  /** A link's package, downloaded after the viewer's press and checked against its hash. */
  fetchLink(url: string, hash: string): Promise<FetchedPackage>;
  /** The same for the plugin in the latest release of a GitHub repository, `<owner>/<repository>`. */
  fetchGithub(repository: string): Promise<FetchedPackage>;
  /** An entry of the signed catalog index, downloaded and checked against the index; refused before any
   *  download (`catalogChanged`) when the index lists another release than the one `shown`. */
  fetchCatalog(id: string, shown: { package: string; hash: string }): Promise<FetchedPackage>;
  /** What the signed index says of a plugin, before anything is downloaded (`card.ts` reads it). */
  catalogCard(id: string): Promise<unknown>;
  /** The installed plugins the signed index lists a later release of (`updates.svelte.ts` reads it). */
  catalogUpdates(): Promise<unknown>;
  /** A download whose sheet the viewer confirmed, with that sheet's switches (`choice`) saved with the approval. */
  installFetched(ticket: string, hash: string, choice: Choice, on: boolean): Promise<unknown>;
  forgetFetched(ticket: string): Promise<void>;
}

/** A package downloaded for a link, looked at and not installed. */
export interface FetchedPackage {
  ticket: string;
  /** What `inspect` answers for a file. */
  inspection: unknown;
  /** Its files are the ones the signed catalog index names for its id: the host's word, never the link's. */
  catalog: boolean;
  url: string;
}

// ---- skathi:isolator ----

export interface IsolateExit {
  reason: 'closed' | 'terminated' | 'timeout' | 'memory' | 'crashed';
  exitCode?: number;
  storageError?: string;
}

/** What the host tells of an isolate's connections and nothing tells the isolate: a trusted event of Skathi's. */
export type NetworkEvent =
  | { kind: 'address-refused'; host: string; address: string; port: number }
  | { kind: 'certificate-refused'; origin: string; fingerprint: string }
  | { kind: 'reports-dropped'; count: number };

export interface ModuleLike {
  readonly exports: readonly string[];
  call(name: string, ...args: unknown[]): Promise<unknown>;
}

export interface IsolateLike {
  readonly exited: Promise<IsolateExit>;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  /** Absent from a host before argon-chat/skathi#459. */
  onnetwork?: ((event: Event & NetworkEvent) => void) | null;
  define(specifier: string, source: string | { source: string; url?: string }): void;
  import(specifier: string): Promise<ModuleLike>;
  postMessage(message: unknown, transfer?: readonly ArrayBuffer[]): void;
  terminate(): Promise<IsolateExit>;
}

export type HostFunctions = Record<string, (...args: never[]) => unknown>;

export interface CreateOptions {
  level: Level;
  name: string;
  partition: string;
  modules: readonly string[];
  net?: { fetch: readonly string[]; cookies: 'own'; cache: true; pins?: Record<string, string[]> };
  limits: { memory: number; taskTime: number };
  wasm: false;
  expose: { player: HostFunctions };
}

export interface IsolatorLike {
  create(options: CreateOptions): Promise<IsolateLike>;
  supports(level: Level): { available: boolean; reason?: string };
}

// ---- ui/ ----

/** One event of the viewer's on a plugin's surface, as it is posted to the isolate. */
export interface SurfaceEvent {
  t: 'ev';
  s: number;
  n: number;
  e: string;
  v?: unknown;
  /** The revision of a value the viewer changed (`ui/wire.ts`). */
  r?: number;
}

export interface SurfaceView {
  /** A batch as it came: the decoder finds what is wrong with it, and tells `onstop`. */
  apply(buffer: unknown): void;
  /** Its element stands in another box than it did. */
  moved(): void;
  /** Escape, or the head's button (`pressed`): sends the way back of the page on screen; false when it has none, or did not react to the last Escape. */
  back(pressed?: boolean): boolean;
  /** Kept on screen while the next isolate draws: nothing of it stands outside its box or takes the keyboard (a card's menu). */
  hold?(): void;
  destroy(): void;
  /** What the plugin sent that this player does not draw, counted by name. */
  readonly dropped?: unknown;
}

export interface SurfaceOptions {
  plugin: { id: string; name: string };
  post(event: SurfaceEvent): void;
  /** Whether a picture at this address may be drawn for this plugin. */
  allowedImage(url: string): boolean;
  /** Where the page loads that picture from: never the address itself, which would be fetched with the page's own network. */
  pictureAt(url: string): string | null;
  /** Its stream was broken or over a limit: nothing more is drawn or sent. */
  onstop?(fault: string, detail: string): void;
  /** The sheet's head around it draws the way back, so the page does not. */
  headed?: boolean;
  /** What is drawn became another page, or the way back on it changed. */
  onpage?(page: PageSeen): void;
  /** Another title's page came in place of what stood: it is read from its top. */
  onturn?(): void;
}

export type MountSurface = (target: HTMLElement, surface: number, options: SurfaceOptions) => SurfaceView;

interface Seam {
  host: PluginHost | null;
  isolator: IsolatorLike | null;
  mountSurface: MountSurface | null;
}

export const seam: Seam = { host: null, isolator: null, mountSurface: null };

export function connectPlugins(parts: Partial<Seam>): void {
  Object.assign(seam, parts);
}

export type { Locales, PluginInspection, PluginRecord };
