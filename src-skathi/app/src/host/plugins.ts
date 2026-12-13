// Plugins as the host keeps them (`native:plugins`, src-skathi/src/plugins/): the packages in the
// data folder, the viewer's decisions about each, and the three things the host does on a plugin's
// behalf: a request to an address it may reach, its store, its secrets.
//
// Every function names the plugin it is for. Whether that plugin may have what is asked is the
// host's to decide, from its own record: a plugin that is off, or whose files are not the ones the
// viewer approved, is refused there, whatever the page asks.
import type * as nativePlugins from 'native:plugins';

import { call } from './calls';
import { plugins } from './native';

type Module = typeof nativePlugins;

export type PluginInfo = nativePlugins.Info;
export type PluginSection = nativePlugins.Section;
export type PluginLabels = nativePlugins.Labels;

/** A package looked at before it is installed, and the plugin it would replace. */
export interface PluginInspection {
  plugin: PluginInfo;
  installed: PluginInfo | null;
}

/** The code of a plugin that is on. */
export interface PluginSource {
  main: string;
  locales: Record<string, Record<string, string>>;
  hash: string;
}

export interface PluginRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface PluginResponse {
  status: number;
  /** The address that answered, after redirects. */
  url: string;
  /** Lower-case names. */
  headers: Record<string, string>;
  body: string;
}

/** What this build decodes, by FFmpeg's codec names. */
export interface DecodeCapabilities {
  video: string[];
  audio: string[];
  subtitle: string[];
}

/** What a host without the module (a stock workload) refuses a call with. */
const ABSENT = 'no plugins in this host';

/** Whether this host keeps plugins at all. */
export const hostHasPlugins = (): boolean => plugins !== null;

function need(): Module {
  if (!plugins) throw new Error(ABSENT);
  return plugins;
}

type Answer = { id: number; ok: boolean; value?: unknown; error?: string };

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: string) => void }>();
// From a random start, not 0: a call the page made before a reload answers into the new page's numbering.
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

function listen(module: Module): void {
  if (listening) return;
  listening = true;
  module.on('done', (answer: Answer) => {
    const asked = waiting.get(answer.id);
    if (!asked) return;
    waiting.delete(answer.id);
    if (answer.ok) asked.resolve(answer.value ?? null);
    else asked.reject(String(answer.error ?? 'failed'));
  });
}

/** A call the host answers later, with its `done` event. */
function job<R>(id: string, start: (module: Module, job: number) => void): Promise<R> {
  return call(id, () => {
    const module = need();
    listen(module);
    const n = ++nextJob;
    const answer = new Promise<R>((resolve, reject) => {
      waiting.set(n, { resolve: resolve as (value: unknown) => void, reject });
      try {
        start(module, n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
    return { answer };
  }).then((started) => started.answer);
}

/** Every folder of the plugins folder; none where the host keeps no plugins. */
export function pluginsList(): Promise<PluginInfo[]> {
  return call('plugins.list', () => (plugins ? plugins.pluginsList() : []));
}

export function pluginsInspect(arg: { path: string }): Promise<PluginInspection> {
  return call('plugins.inspect', () => need().pluginsInspect(arg.path));
}

export function pluginsInstall(arg: { path: string; hash: string }): Promise<PluginInfo> {
  return call('plugins.install', () => need().pluginsInstall(arg.path, arg.hash));
}

/** On: the viewer approves the files `hash` names. Off: `hash` is not read. */
export function pluginsSetEnabled(arg: { id: string; on: boolean; hash: string }): Promise<PluginInfo> {
  return call('plugins.setEnabled', () => need().pluginsSetEnabled(arg.id, arg.on, arg.hash));
}

export function pluginsRemove(arg: { id: string }): Promise<void> {
  return job('plugins.remove', (m, n) => m.pluginsRemove(n, arg.id));
}

export function pluginSource(arg: { id: string }): Promise<PluginSource> {
  return call('plugins.source', () => need().pluginsSource(arg.id));
}

export function pluginFetch(arg: { id: string; request: PluginRequest }): Promise<PluginResponse> {
  return job('plugins.fetch', (m, n) => m.pluginsFetch(n, arg.id, arg.request));
}

export function pluginGrantOrigin(arg: { id: string; address: string }): Promise<string[]> {
  return call('plugins.grantOrigin', () => need().pluginsGrantOrigin(arg.id, arg.address));
}

export function pluginRevokeOrigin(arg: { id: string; origin: string }): Promise<string[]> {
  return call('plugins.revokeOrigin', () => need().pluginsRevokeOrigin(arg.id, arg.origin));
}

export function pluginStorageRead(arg: { id: string }): Promise<string | null> {
  return call('plugins.storageRead', () => need().pluginsStorageRead(arg.id));
}

export function pluginStorageWrite(arg: { id: string; text: string }): Promise<void> {
  return call('plugins.storageWrite', () => need().pluginsStorageWrite(arg.id, arg.text));
}

export function pluginSecret(arg: { id: string; op: 'get' | 'set' | 'delete'; key: string; value?: string }): Promise<string | null> {
  return job('plugins.secret', (m, n) => m.pluginsSecret(n, arg.id, arg.op, arg.key, arg.value ?? null));
}

export function decodeCapabilities(): Promise<DecodeCapabilities> {
  return call('plugins.capabilities', () => (plugins ? plugins.pluginsCapabilities() : { video: [], audio: [], subtitle: [] }));
}
