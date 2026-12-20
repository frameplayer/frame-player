// Plugins: packages of somebody else's code, installed, approved and kept by the host
// (`src-skathi/src/plugins/`, `native:plugins`). What runs one is `host/isolator.ts`. A plugin itself
// has another module, `native:pluginapi` (its stores and its secrets), which this page is refused by,
// as a plugin is by this one.
//
// Every call is a task, a moment of the disk, but those that wait on a server (a link's download, the
// catalog's card): each of those is started, and answered by the module's `done` event, as in
// `host/catalog.ts`, so that no worker of Skathi's waits on the network. A failure is the host's message.
import type { CatalogUpdate, DevLink, Fetched as NativeFetched, Info as NativeInfo, Labels, Level, Permission, RemoteFilm } from 'native:plugins';

import { call } from './calls';
import { plugins } from './native';

export type PluginInfo = NativeInfo;
export type PluginFetched = NativeFetched;
export type PluginDevLink = DevLink;
export type PluginCatalogUpdate = CatalogUpdate;
export type PluginLabels = Labels;
export type PluginLevel = Level;
export type PluginPermission = Permission;
export interface PluginInspection {
  plugin: PluginInfo;
  /** What it would replace. */
  installed: PluginInfo | null;
  /** That record as one value, handed back to `install`: the host refuses if it is another by then. */
  incumbent: string;
}
export interface PluginCode {
  main: string;
  locales: Record<string, Record<string, string>>;
  hash: string;
}
/** What this build decodes, by FFmpeg's codec names. */
export interface Codecs {
  video: string[];
  audio: string[];
  subtitle: string[];
}

type Module = NonNullable<typeof plugins>;

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
// From a random start, not 0: a download started before a reload answers into the new page's numbering.
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

/** A call the host answers later, with `done`: its promise, which a failure to start rejects too. */
function started<T>(name: string, start: (host: Module, job: number) => void): Promise<T> {
  return ask(name, (host) => {
    if (!listening) {
      listening = true;
      host.on('done', (answer) => {
        const asked = waiting.get(answer.id);
        if (!asked) return;
        waiting.delete(answer.id);
        if (answer.ok) asked.resolve(answer.value ?? null);
        else asked.reject(String(answer.error ?? 'failed'));
      });
    }
    const n = ++nextJob;
    return new Promise<T>((resolve, reject) => {
      waiting.set(n, { resolve: (value) => resolve(value as T), reject: (message) => reject(new Error(message)) });
      try {
        start(host, n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
}

function ask<T>(name: string, run: (host: Module) => Promise<T>): Promise<T> {
  return call(`plugins.${name}`, async () => {
    if (!plugins) throw 'plugins need the player\'s own host';
    try {
      return await run(plugins);
    } catch (e) {
      // As the rest of the host layer fails: with its message.
      throw e instanceof Error ? e.message : String(e);
    }
  });
}

/** Every plugin, a folder that is not one included (`error`); none without a host. */
export const listPlugins = (): Promise<PluginInfo[]> => (plugins ? ask('list', (h) => h.list()) : Promise.resolve([]));
/** A package looked at, for the consent sheet: nothing is installed. */
export const inspectPlugin = (path: string): Promise<PluginInspection> => ask('inspect', (h) => h.inspect(path));
/** Installs the package whose sheet the viewer confirmed (`hash`), with what its switches `give` and `refuse`. A new one is off unless `on`. */
export const installPlugin = (path: string, hash: string, incumbent: string, give: PluginPermission[], refuse: PluginPermission[], on: boolean): Promise<PluginInfo> =>
  ask('install', (h) => h.install(path, hash, incumbent, give, refuse, on));
/** A link's package, downloaded after the viewer's press and checked against the link's hash; nothing is installed. */
export const fetchPluginLink = (url: string, hash: string): Promise<PluginFetched> => started('fetchLink', (h, job) => h.fetchLink(job, url, hash));
/** The same for the plugin in the latest release of a GitHub repository, `<owner>/<repository>`. */
export const fetchGithubPlugin = (repository: string): Promise<PluginFetched> => started('fetchGithub', (h, job) => h.fetchGithub(job, repository));
/** The same for an entry of the signed catalog index: its address, size and hash are the index's, and still the release shown (`hash`, `package`). */
export const fetchCatalogPlugin = (id: string, hash: string, package_: string): Promise<PluginFetched> =>
  started('fetchCatalog', (h, job) => h.fetchCatalog(job, id, hash, package_));
/** What the signed catalog index says of a plugin, for a catalog link's first question; nothing is downloaded but from the site. */
export const catalogCard = (id: string): Promise<unknown> => started('catalogCard', (h, job) => h.catalogCard(job, id));
/** The installed plugins the signed catalog index lists a later release of; the site is not told which are installed. */
export const pluginCatalogUpdates = (): Promise<PluginCatalogUpdate[]> => started('catalogUpdates', (h, job) => h.catalogUpdates(job));
/** Installs the download whose sheet the viewer confirmed (`hash`), with what its switches `give` and `refuse`. A new one is off unless `on`. */
export const installFetchedPlugin = (ticket: string, hash: string, give: PluginPermission[], refuse: PluginPermission[], on: boolean): Promise<PluginInfo> =>
  ask('installFetched', (h) => h.installFetched(ticket, hash, give, refuse, on));
export const forgetFetchedPlugin = (ticket: string): Promise<void> => ask('forgetFetched', (h) => h.forgetFetched(ticket));
/** Developer mode: what `fp-plugin dev` registered, read again while the switch is on (`dev-mode.svelte.ts`). */
export const pluginDevLinks = (): Promise<PluginDevLink[]> => ask('devLinks', (h) => h.devLinks());
/** Developer mode: a registration's folder run (`reload` false, after the viewer's yes) or a new build of it loaded. */
export const devPluginLink = (id: string, path: string, reload: boolean): Promise<PluginInfo> => ask('devLink', (h) => h.devLink(id, path, reload));
/** Developer mode: a plugin run from its author's folder, on from the start, read again by `pluginCode`. */
export const devPluginFolder = (path: string): Promise<PluginInfo> => ask('devFolder', (h) => h.devFolder(path));
/** On approves the files `hash` names, with what the sheet's switches `give` and `refuse`, in one change. */
export const setPluginEnabled = (id: string, on: boolean, hash: string, give: PluginPermission[], refuse: PluginPermission[]): Promise<PluginInfo> =>
  ask('setEnabled', (h) => h.setEnabled(id, on, hash, give, refuse));
/** For the next isolate: the one that runs keeps its level. */
export const setPluginLevel = (id: string, level: PluginLevel): Promise<void> => ask('setLevel', (h) => h.setLevel(id, level));
/** The viewer's answer about a permission the plugin marked optional. A running isolate keeps its grants. */
export const setPluginPermission = (id: string, permission: PluginPermission, on: boolean): Promise<void> =>
  ask('setPermission', (h) => h.setPermission(id, permission, on));
/** Everything kept for the plugin goes. Its isolate is ended first, or its partition is only emptied. */
export const removePlugin = (id: string): Promise<void> => ask('remove', (h) => h.remove(id));
/** The code and the words of a plugin that is on. */
export const pluginCode = (id: string): Promise<PluginCode> => ask('source', (h) => h.source(id));
/** The plugin's addresses with one more. Grants are fixed when an isolate is made: the next one has it. */
export const grantPluginOrigin = (id: string, address: string, addresses: string[]): Promise<string[]> => ask('grantOrigin', (h) => h.grantOrigin(id, address, addresses));
/** What a name leads to on this network that is a private address, in digits: shown to the viewer before it may. */
export const privateAddresses = (origin: string): Promise<string[]> =>
  started<string[]>('privateAddresses', (h, job) => h.privateAddresses(job, origin));
/** The certificate the viewer accepted for a granted `https` origin. Grants are fixed for an isolate: the next one has it. */
export const pinPluginOrigin = (id: string, origin: string, fingerprint: string): Promise<void> => ask('pinOrigin', (h) => h.pinOrigin(id, origin, fingerprint));
export const revokePluginOrigin = (id: string, origin: string): Promise<string[]> => ask('revokeOrigin', (h) => h.revokeOrigin(id, origin));
/** The plugin's own session as mpv's `cookies-file`, for a film at `url` and for `others` it may be sent on to; null for none. */
export const pluginFilmCookies = (id: string, url: string, others: string[]): Promise<{ file: string; values: string[] } | null> =>
  ask('filmCookies', (h) => h.filmCookies(id, url, others));
/** Where its pictures are asked for: the address of one follows, percent-encoded. The host fetches it, and holds every hop to the plugin's addresses. */
export const pluginPictures = (id: string): Promise<string> => ask('pictures', (h) => h.pictures(id));
/** The proxy one film of the plugin's is opened through, for mpv's `http-proxy`: every request of the file is held to the plugin's addresses there. */
export const pluginFilmProxy = (id: string): Promise<string> => ask('filmProxy', (h) => h.filmProxy(id));
/** What a plugin's film carried, and the addresses it played from, blanked in mpv's log. */
export const blankPluginLog = (values: string[], url: string): Promise<void> => ask('blankLog', (h) => h.blankLog(values, url));
/** Why a picture or a film was refused since the last time, for the plugin's own log. */
export const pluginRefusals = (id: string): Promise<string[]> => ask('refusals', (h) => h.refusals(id));
export const pluginCodecs = (): Promise<Codecs> => ask('capabilities', (h) => h.capabilities());

export type PluginRemoteFilm = RemoteFilm;

// A search over a plugin's film waits on the network and on FFmpeg, so it is started and answered with the
// module's `done` event, through `started` like a link's download.

/**
 * The opening (`intro`) or the closing credits (`credits`) of a plugin's film, by its sound shared with other
 * episodes of the same plugin; null for none. Only the minutes each search needs are read, through the plugins'
 * gate. A host without plugins finds nothing.
 */
export function pluginSkipFind(kind: 'intro' | 'credits', film: RemoteFilm, others: RemoteFilm[]): Promise<{ start: number; end: number } | null> {
  if (!plugins) return Promise.resolve(null);
  return started('skipFind', (host, job) => host.skipFind(job, kind, film, others));
}
