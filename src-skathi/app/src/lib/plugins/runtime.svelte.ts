/**
 * The plugins the viewer has, and the ones that are running.
 *
 * The list is the host's (`$host/plugins`): this module mirrors it, starts a plugin's sandbox the
 * first time something of the plugin's is wanted (its section opened, its settings, a film of its
 * own), and ends it when the plugin is switched off, updated or removed. **A plugin that is off is
 * not running**: it has no worker, so no code, no timer and no request of its own exists.
 *
 * It is also where a plugin's calls arrive (`callOf`): each named method is a function in
 * `METHODS`, which checks what it was handed and does the thing through the host. What a plugin
 * may reach is the host's decision; what it may *ask the viewer* is decided here, since only the
 * page can show a question: an address is asked about only in the wake of the viewer's own press
 * in that plugin's interface, never from a timer.
 *
 * The parts of the player a plugin can drive (its section's stack, the film it opens) register
 * their methods themselves (`registerMethod`), so this module imports neither.
 */
import { getVersion } from '$host/app';
import { open as openDialog } from '$host/dialogs';
import {
  decodeCapabilities,
  pluginFetch,
  pluginGrantOrigin,
  pluginRevokeOrigin,
  pluginSecret,
  pluginSource,
  pluginStorageRead,
  pluginStorageWrite,
  pluginsInspect,
  pluginsInstall,
  pluginsList,
  pluginsRemove,
  pluginsSetEnabled,
  type PluginInfo,
  type PluginInspection,
} from '$host/plugins';

import { APP_NAME } from '$lib/app-name';
import { loadRecent, purgePluginHistory } from '$lib/history.svelte';
import { locale, onLocale } from '$lib/i18n.svelte';

import { mayRun, PLUGIN_API } from './api';
import { type Access, mayReach, originOf } from './origin';
import type { LogLevel } from './protocol';
import { canSandbox, startWorker } from './sandbox';
import { Session, type SessionEnd } from './session';
import { setActivePlugins } from './sources';

/** A question to the viewer that a plugin's installation, switch or request waits on. */
export type PluginAsk =
  /** A package about to be installed, or an update of one that is. */
  | { kind: 'install'; inspection: PluginInspection }
  /** A plugin about to be switched on whose files the viewer has not agreed to (put there by hand, or changed). */
  | { kind: 'enable'; plugin: PluginInfo }
  /** A plugin asks to reach an address the viewer gave it. */
  | { kind: 'origin'; plugin: PluginInfo; origin: string };

class Plugins {
  list = $state<PluginInfo[]>([]);
  /** The list was read at least once. */
  loaded = $state(false);
  /** The plugins with a sandbox, and whether their code is up yet. */
  running = $state<Record<string, 'starting' | 'ready'>>({});
  /** Why a plugin that is on is not running: its last failure, until it starts again. */
  failed = $state<Record<string, SessionEnd>>({});
  /** The question on screen, one at a time. */
  ask = $state<PluginAsk | null>(null);
  /** An installation or a removal is under way. */
  busy = $state(false);
  /** What the last installation, switch or removal failed with, in the host's words. */
  error = $state('');

  /** The plugins whose code may run. */
  active = $derived(this.list.filter(mayRun));
}

export const plugins = new Plugins();

export function pluginById(id: string): PluginInfo | undefined {
  return plugins.list.find((p) => p.id === id);
}

/** What the viewer's record lets a plugin reach, for the page's own checks (`origin.ts`). */
export function accessOf(info: Pick<PluginInfo, 'hosts' | 'origins'>): Access {
  return { hosts: info.hosts, origins: info.origins };
}

// ---- The list ----

/** Which plugins were on when the history was last told. */
let toldOn = '\n';

/**
 * The history is told which plugins are on (it shows a plugin's films only while their plugin is),
 * and the start screen's lists are read again when that changed.
 */
function tellActive(): void {
  const ids = plugins.list.filter(mayRun).map((p) => p.id);
  setActivePlugins(ids);
  const now = ids.join('\n');
  if (now === toldOn) return;
  const first = toldOn === '\n';
  toldOn = now;
  // The first answer is the one the start screen's first read waits for; later ones change it.
  if (!first) void loadRecent();
}

function put(info: PluginInfo): void {
  const at = plugins.list.findIndex((p) => p.id === info.id);
  if (at < 0) plugins.list = [...plugins.list, info].sort((a, b) => a.id.localeCompare(b.id));
  else plugins.list[at] = info;
  tellActive();
}

/** Reads the list again, and ends whatever is running that may no longer run. */
export async function refreshPlugins(): Promise<void> {
  try {
    plugins.list = await pluginsList();
  } catch (e) {
    console.warn(`[plugins] list: ${String(e)}`);
  }
  plugins.loaded = true;
  tellActive();
  for (const [id, live] of sessions) {
    const info = pluginById(id);
    if (!info || !mayRun(info) || info.hash !== live.hash) stopPlugin(id);
  }
}

// ---- Questions ----

let answerAsk: ((yes: boolean) => void) | null = null;

/** Puts a question to the viewer and waits for the answer. A question already up answers the new one "no". */
function askViewer(ask: PluginAsk): Promise<boolean> {
  if (plugins.ask) return Promise.resolve(false);
  plugins.ask = ask;
  return new Promise((resolve) => {
    answerAsk = resolve;
  });
}

/** The viewer's answer to the question on screen (the dialog's buttons, Escape as "no"). */
export function answerPluginAsk(yes: boolean): void {
  const answer = answerAsk;
  answerAsk = null;
  plugins.ask = null;
  answer?.(yes);
}

/** When the viewer last pressed something in a plugin's own interface (`noteGesture`). */
const gestures = new Map<string, number>();
/** How long after such a press the plugin may put a question to the viewer. */
const GESTURE_MS = 60_000;

/** The viewer pressed something of this plugin's: a button, a card, a form's submit. */
export function noteGesture(id: string): void {
  gestures.set(id, Date.now());
}

/** When that last was, as `Date.now()` counts; 0 for never. */
export function lastGesture(id: string): number {
  return gestures.get(id) ?? 0;
}

// ---- Installing, switching, removing ----

async function guarded<T>(work: () => Promise<T>): Promise<T | null> {
  plugins.error = '';
  try {
    return await work();
  } catch (e) {
    plugins.error = String(e);
    return null;
  }
}

/** "Install from a file": the panel, the package looked at, the viewer asked, then installed (off when new). */
export async function installPluginFromFile(): Promise<void> {
  const path = await openDialog({ filters: [{ name: 'Frame Player plugin', extensions: ['fpplugin'] }] });
  if (!path) return;
  await guarded(async () => {
    const inspection = await pluginsInspect({ path });
    if (!(await askViewer({ kind: 'install', inspection }))) return;
    plugins.busy = true;
    try {
      // The files that ran until now are not the ones that will: the old code ends first.
      stopPlugin(inspection.plugin.id);
      put(await pluginsInstall({ path, hash: inspection.plugin.hash }));
    } finally {
      plugins.busy = false;
    }
  });
}

/** The switch. Turning on a plugin the viewer has not agreed to asks first. */
export async function setPluginEnabled(info: PluginInfo, on: boolean): Promise<void> {
  await guarded(async () => {
    if (!on) stopPlugin(info.id);
    else if (!info.approved && !(await askViewer({ kind: 'enable', plugin: info }))) return;
    put(await pluginsSetEnabled({ id: info.id, on, hash: info.hash }));
    delete plugins.failed[info.id];
  });
}

/** Removes the plugin with everything kept for it. */
export async function removePlugin(info: PluginInfo): Promise<void> {
  await guarded(async () => {
    plugins.busy = true;
    try {
      stopPlugin(info.id);
      await pluginsRemove({ id: info.id });
      // Its cards of the start screen go with it: nothing could open them any more.
      purgePluginHistory(info.id);
      await refreshPlugins();
    } finally {
      plugins.busy = false;
    }
  });
}

/** Takes back an address the viewer granted. The plugin keeps running; its next request there is refused. */
export async function revokePluginOrigin(info: PluginInfo, origin: string): Promise<void> {
  await guarded(async () => {
    const origins = await pluginRevokeOrigin({ id: info.id, origin });
    const now = pluginById(info.id);
    if (now) now.origins = origins;
  });
}

// ---- A plugin's own store ----

interface Store {
  data: Record<string, unknown>;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const stores = new Map<string, Promise<Store>>();
const MAX_KEY = 128;

function storeOf(id: string): Promise<Store> {
  let store = stores.get(id);
  if (!store) {
    store = pluginStorageRead({ id }).then(
      (text) => {
        let data: unknown = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          // A store that does not read is an empty one: the plugin starts over.
        }
        return { data: data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}, timer: undefined };
      },
      () => ({ data: {}, timer: undefined }),
    );
    stores.set(id, store);
  }
  return store;
}

function writeStore(id: string, store: Store): void {
  clearTimeout(store.timer);
  store.timer = undefined;
  void pluginStorageWrite({ id, text: JSON.stringify(store.data) }).catch((e) => console.warn(`[plugins] ${id}: its store was not written: ${String(e)}`));
}

function storeChanged(id: string, store: Store): void {
  clearTimeout(store.timer);
  store.timer = setTimeout(() => writeStore(id, store), 300);
}

/** Writes what is waiting, and forgets the copy: the next start reads the store again. */
function closeStore(id: string): void {
  const store = stores.get(id);
  stores.delete(id);
  void store?.then((s) => {
    if (s.timer !== undefined) writeStore(id, s);
  });
}

// ---- The plugin API ----

/** A method of the plugin API: `args` is whatever the plugin sent, unchecked. */
export type Method = (plugin: PluginInfo, args: unknown) => Promise<unknown> | unknown;

const METHODS = new Map<string, Method>();

/** Adds a method of the plugin API. Called once, at start, by the module that carries it out. */
export function registerMethod(name: string, method: Method): void {
  METHODS.set(name, method);
}

/** What a method was handed, as an object: a plugin sends anything. */
export function argsOf(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
}

function keyOf(args: unknown): string {
  const key = argsOf(args).key;
  if (typeof key !== 'string' || !key || key.length > MAX_KEY) throw new Error('a key is 1 to 128 characters');
  return key;
}

registerMethod('net.fetch', (plugin, args) => {
  const a = argsOf(args);
  if (typeof a.url !== 'string') throw new Error('fetch needs an address');
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(argsOf(a.headers))) headers[name] = String(value);
  return pluginFetch({
    id: plugin.id,
    request: {
      url: a.url,
      method: typeof a.method === 'string' ? a.method : undefined,
      headers,
      body: typeof a.body === 'string' ? a.body : undefined,
      timeoutMs: typeof a.timeoutMs === 'number' && Number.isFinite(a.timeoutMs) ? a.timeoutMs : undefined,
    },
  });
});

registerMethod('net.origins', (plugin) => [...plugin.origins]);

// Whether a request to this address would be made now: the same answer a picture's address gets.
// The viewer can take an address back at any time, and a plugin that asks first can say so in its
// own words and offer to ask for it again, in place of a request that fails.
registerMethod('net.allowed', (plugin, args) => mayReach(accessOf(plugin), String(argsOf(args).url ?? '')));

registerMethod('net.requestOrigin', async (plugin, args) => {
  const origin = originOf(String(argsOf(args).url ?? ''));
  if (!origin) throw new Error('not an http or https address');
  if (!plugin.userHosts) throw new Error('this plugin did not ask for addresses of the viewer’s');
  if (plugin.origins.includes(origin)) return true;
  // Only in the wake of the viewer's own press: a plugin cannot raise a question by itself.
  if (Date.now() - lastGesture(plugin.id) > GESTURE_MS) return false;
  if (!(await askViewer({ kind: 'origin', plugin, origin }))) return false;
  const origins = await pluginGrantOrigin({ id: plugin.id, address: origin });
  const now = pluginById(plugin.id);
  if (now) now.origins = origins;
  return origins.includes(origin);
});

registerMethod('storage.get', async (plugin, args) => (await storeOf(plugin.id)).data[keyOf(args)] ?? null);
registerMethod('storage.set', async (plugin, args) => {
  const store = await storeOf(plugin.id);
  store.data[keyOf(args)] = argsOf(args).value ?? null;
  storeChanged(plugin.id, store);
  return null;
});
registerMethod('storage.remove', async (plugin, args) => {
  const store = await storeOf(plugin.id);
  delete store.data[keyOf(args)];
  storeChanged(plugin.id, store);
  return null;
});

registerMethod('secrets.get', (plugin, args) => pluginSecret({ id: plugin.id, op: 'get', key: keyOf(args) }));
registerMethod('secrets.set', (plugin, args) => pluginSecret({ id: plugin.id, op: 'set', key: keyOf(args), value: String(argsOf(args).value ?? '') }));
registerMethod('secrets.remove', (plugin, args) => pluginSecret({ id: plugin.id, op: 'delete', key: keyOf(args) }));

registerMethod('player.capabilities', () => decodeCapabilities());

/** One call of a plugin's, answered. A method the player does not have is this version's "no". */
function callOf(id: string, method: string, args: unknown): Promise<unknown> {
  const plugin = pluginById(id);
  // Asked again at every call: the viewer may have switched it off while the worker was mid-way.
  if (!plugin || !mayRun(plugin)) return Promise.reject(new Error('the plugin is off'));
  const run = METHODS.get(method);
  if (!run) return Promise.reject(new Error(`${method} is not in this version of the player`));
  return Promise.resolve().then(() => run(plugin, args));
}

// ---- What a plugin wrote to its log ----

const LOG_LINES = 300;
const logs = new Map<string, string[]>();

function logLine(id: string, level: LogLevel, text: string): void {
  const lines = logs.get(id) ?? [];
  lines.push(`${new Date().toISOString().slice(11, 19)} ${level === 'info' ? '' : `${level}: `}${text}`);
  if (lines.length > LOG_LINES) lines.splice(0, lines.length - LOG_LINES);
  logs.set(id, lines);
}

/**
 * A plugin's own log, for whoever is writing or debugging it. Kept in memory and shown only in
 * the settings: it is the plugin's words about the viewer's library, so it goes into no report.
 */
export function pluginLog(id: string): string {
  return (logs.get(id) ?? []).join('\n');
}

// ---- Running ----

const sessions = new Map<string, { session: Session; hash: string }>();
const starting = new Map<string, Promise<Session>>();
let appVersion = '';

async function start(info: PluginInfo): Promise<Session> {
  if (!canSandbox()) throw new Error('this build cannot run plugins');
  const source = await pluginSource({ id: info.id });
  appVersion ||= await getVersion().catch(() => '');
  // It may have been switched off while its code was read.
  const now = pluginById(info.id);
  if (!now || !mayRun(now) || now.hash !== source.hash) throw new Error('the plugin is off');
  const session = new Session(
    startWorker,
    { id: info.id, api: Math.min(info.api, PLUGIN_API), appName: APP_NAME, appVersion, locale: locale(), texts: source.locales, code: source.main },
    {
      call: (method, args) => callOf(info.id, method, args),
      log: (level, text) => logLine(info.id, level, text),
      ended: (reason) => {
        logLine(info.id, 'error', `${reason.stage}: ${reason.error}`);
        if (sessions.get(info.id)?.session === session) {
          sessions.delete(info.id);
          delete plugins.running[info.id];
          plugins.failed[info.id] = reason;
          closeStore(info.id);
        }
      },
    },
  );
  sessions.set(info.id, { session, hash: source.hash });
  plugins.running[info.id] = 'starting';
  delete plugins.failed[info.id];
  void session.ready.then(
    () => {
      if (sessions.get(info.id)?.session === session) plugins.running[info.id] = 'ready';
    },
    () => {},
  );
  return session;
}

/** The plugin's running session, started if it is not: only for a plugin that is on. */
export function ensureSession(id: string): Promise<Session> {
  const live = sessions.get(id);
  if (live && !live.session.ended) return Promise.resolve(live.session);
  const info = pluginById(id);
  if (!info || !mayRun(info)) return Promise.reject(new Error('the plugin is off'));
  let pending = starting.get(id);
  if (!pending) {
    pending = start(info).finally(() => starting.delete(id));
    starting.set(id, pending);
  }
  return pending;
}

/** The session of a plugin that is already running; nothing is started. */
export function liveSession(id: string): Session | null {
  const live = sessions.get(id);
  return live && !live.session.ended ? live.session : null;
}

/** Ends a plugin's sandbox now. */
export function stopPlugin(id: string): void {
  const live = sessions.get(id);
  sessions.delete(id);
  delete plugins.running[id];
  live?.session.stop();
  closeStore(id);
  gestures.delete(id);
}

/** Ends every sandbox: the player is closing. */
export function stopAllPlugins(): void {
  for (const id of [...sessions.keys()]) stopPlugin(id);
}

/**
 * Reads the list, and keeps the running plugins told of the interface's language. No plugin is
 * started here: each starts when something of its own is first wanted.
 */
export function initPlugins(): void {
  void refreshPlugins();
  onLocale((next) => {
    for (const { session } of sessions.values()) session.event('locale', next);
  });
}
