/**
 * What one plugin's isolate is created with: the manifest the viewer agreed to and their record of the
 * plugin, turned into the options of `isolator.create`. Pure.
 *
 * What is not asked for is absent in the isolate: no `fetch` without an address to fetch from, no
 * `host:player` function the manifest does not declare. Grants cannot change while an isolate lives, so a new
 * address is a new isolate.
 *
 * **Addresses are written as patterns, and only from parts that were checked.** A URLPattern is a small
 * language (`*`, `:name`, `(…)`, `{…}?`), so an entry of a manifest never goes into one as it came:
 * `readHost` lets host characters through and nothing else, `originOf` writes a granted address from a parsed
 * URL, and the colons of an IPv6 address are escaped, where `:fd00` would be a named group that matches
 * anything.
 *
 * A private address is reached only when its pattern names it literally (Skathi's rule): a *name* that
 * resolves to one works only when the same scheme, port and path are granted in digits beside it.
 * `requestOrigin` asks the viewer about the name with the addresses it leads to (`addresses`).
 *
 * A certificate the viewer accepted for one of their own servers (`pins`) goes to `net.pins`: for that origin
 * Skathi takes a match in place of the system's trust, and refuses any other certificate.
 */
import { originOf } from './origin';
import type { Access } from './origin';
import { has } from './manifest';
import type { Level, Manifest, Permission, PluginRecord } from './types';

const MIB = 1024 * 1024;
const MEMORY: Record<Level, number> = { vm: 64 * MIB, process: 192 * MIB };
const TASK_MS = 2000;

/** Standard modules that compute and reach nothing. */
export const PURE_MODULES = [
  'skathi:binary',
  'skathi:collections',
  'skathi:encoding',
  'skathi:numeric',
  'skathi:text',
  'skathi:time',
  'skathi:toml',
  'skathi:units',
] as const;

export type PlayerCall = 'open' | 'replace' | 'capabilities' | 'toast' | 'catalogOpen' | 'requestOrigin' | 'openExternal' | 'log';

export interface Grants {
  level: Level;
  name: string;
  partition: string;
  modules: string[];
  net?: { fetch: string[]; cookies: 'own'; cache: true; pins?: Record<string, string[]> };
  limits: { memory: number; taskTime: number };
  wasm: false;
  /** The functions of `host:player` this plugin gets. */
  player: PlayerCall[];
}

/** Whether the plugin has this permission now: declared, and not an optional one the viewer withholds. */
export const may = (record: Pick<PluginRecord, 'manifest' | 'refused'>, name: Permission): boolean => has(record.manifest, name) && !record.refused?.includes(name);

/** The manifest as it stands with what the viewer withholds taken out. */
export const asGranted = (record: Pick<PluginRecord, 'manifest' | 'refused'>): Manifest => {
  const { manifest, refused } = record;
  if (!refused?.length) return manifest;
  const net = !refused.includes('net');
  return { ...manifest, hosts: net ? manifest.hosts : [], userHosts: net && manifest.userHosts, permissions: manifest.permissions.filter((p) => !refused.includes(p.name)) };
};

/** Where the viewer's switches stand for the optional permissions a consent sheet shows, by name. */
export type Choice = Partial<Record<Permission, boolean>>;

/**
 * What the viewer gave the plugin (`was`, the record as it stands) stays given; what it did not have, or asks
 * for the first time, is off.
 */
export function sheetChoice(manifest: Manifest, was: Pick<PluginRecord, 'manifest' | 'refused'> | null): Choice {
  const choice: Choice = {};
  for (const p of manifest.permissions) if (p.optional) choice[p.name] = !!was && may(was, p.name);
  return choice;
}

/**
 * The sheet's switches as the host takes them with an approval. A permission the sheet did not show is in
 * neither list, and the host keeps it as it was.
 */
export function choiceLists(choice: Choice): { give: Permission[]; refuse: Permission[] } {
  const named = (on: boolean) => (Object.keys(choice) as Permission[]).filter((p) => choice[p] === on);
  return { give: named(true), refuse: named(false) };
}

/** The pattern of a declared host: https (a developer's own server also http), its own port, any path. */
export function hostPattern(host: string): string {
  return host.startsWith('http://') ? `${host}/*` : `https://${host}/*`;
}

/** The pattern of an address the viewer granted; null when it is not in `originOf`'s spelling. */
export function originPattern(origin: string): string | null {
  if (originOf(origin) !== origin) return null;
  const url = new URL(origin);
  const host = url.hostname.startsWith('[') ? url.hostname.replace(/:/g, '\\:') : url.hostname;
  if (!/^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[0-9a-f:\\.]+\])$/.test(host)) return null;
  return `${url.protocol}//${host}${url.port ? `:${url.port}` : ''}/*`;
}

/**
 * What the page's own checks read (`origin.ts`). No isolate pattern is made from the media hosts: they are
 * the player's requests, agreed to as a line of their own, and stay where `net` is withheld.
 */
export function accessOf(record: Pick<PluginRecord, 'manifest' | 'origins' | 'refused' | 'addresses'>): Access {
  const manifest = asGranted(record);
  // Granted addresses do not outlive the version's right to ask for them; a name brings the addresses in
  // digits it may lead to.
  const granted = manifest.userHosts ? record.origins.flatMap((o) => [o, ...(record.addresses?.[o] ?? [])]) : [];
  return { hosts: manifest.hosts, media: manifest.mediaHosts ?? [], origins: [...new Set(granted)].filter((o) => originPattern(o) !== null) };
}

/** The certificates the viewer accepted, of origins the plugin may reach now, for `net.pins`. */
export function pinsOf(record: Pick<PluginRecord, 'manifest' | 'origins' | 'refused' | 'addresses' | 'pins'>): Record<string, string[]> {
  const reach = accessOf(record).origins;
  const pins: Record<string, string[]> = {};
  for (const [origin, fingerprints] of Object.entries(record.pins ?? {})) {
    const good = fingerprints.filter((f) => /^[0-9a-f]{64}$/.test(f));
    // Skathi keys a pin by the origin as a URL writes it: the port of `https` left out.
    if (origin.startsWith('https://') && reach.includes(origin) && good.length) pins[origin.replace(/:443$/, '')] = good;
  }
  return pins;
}

function playerCalls(manifest: Manifest): PlayerCall[] {
  const calls: PlayerCall[] = [];
  if (has(manifest, 'player.open')) calls.push('open', 'replace', 'capabilities');
  if (has(manifest, 'toast')) calls.push('toast');
  if (has(manifest, 'catalog.open')) calls.push('catalogOpen');
  if (manifest.userHosts) calls.push('requestOrigin');
  if (has(manifest, 'browser')) calls.push('openExternal');
  calls.push('log');
  return calls;
}

/**
 * The isolate's name (`<id>#<hash>`). Skathi hands it to every native call, and the host refuses one whose
 * files the record no longer approves (`plugins::Who`): an update made by another player while this isolate
 * runs the old code grants that code nothing.
 */
export const instanceName = (id: string, hash: string): string => `${id}#${hash}`;

export function grantsOf(record: PluginRecord): Grants {
  const manifest = asGranted(record);
  const level: Level = record.level === 'process' ? 'process' : 'vm';
  const modules: string[] = [...PURE_MODULES];
  // By what is declared, not by what the viewer gives: the code imports the module and does not link without
  // it. The host refuses what is withheld at every call.
  if ((['storage', 'storage.synced', 'secrets'] as const).some((name) => has(record.manifest, name))) modules.push('native:pluginapi');
  if (has(manifest, 'image')) modules.push('skathi:image');
  // `access.media` is the player's alone and goes into nothing of the isolate's.
  const access = accessOf(record);
  const fetch = has(manifest, 'net')
    ? [...access.hosts.map(hostPattern), ...access.origins.map((o) => originPattern(o) as string)]
    : [];
  const pins = fetch.length ? pinsOf(record) : {};
  return {
    level,
    name: instanceName(manifest.id, record.hash),
    partition: manifest.id,
    modules,
    ...(fetch.length ? { net: { fetch, cookies: 'own' as const, cache: true as const, ...(Object.keys(pins).length ? { pins } : {}) } } : {}),
    limits: { memory: MEMORY[level], taskTime: TASK_MS },
    wasm: false,
    player: playerCalls(manifest),
  };
}
