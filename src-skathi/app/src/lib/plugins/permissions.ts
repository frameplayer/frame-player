/**
 * What the viewer is asked to agree to: the lines of the consent sheet, made from the manifest.
 *
 * **The words are the player's.** A plugin gives the facts (which hosts, which permissions) and one
 * line of its own reason for each, shown as the author's and never in place of what the permission
 * means. The lines are ordered by what they cost: what could be used against the viewer first, what
 * costs nothing said in one sentence after the rest (`sheetLines`).
 *
 * Pure: it names keys of the dictionaries and gives no text.
 */
import { asGranted } from './grants';
import { has } from './manifest';
import type { Manifest, Permission } from './types';

export type Tier = 'high' | 'sensitive' | 'ordinary' | 'info';
export type Group = 'network' | 'data' | 'player';

/** The line's own name, by which two versions are compared; each has `plugin.perm_<id>` and, under it, `plugin.perm_<id>_hint`. */
export type LineId =
  | 'hosts'
  | 'hosts_wide'
  | 'user_hosts'
  | 'media'
  | 'media_wide'
  | 'secrets'
  | 'playback'
  | 'open'
  | 'catalog'
  | 'storage'
  | 'synced'
  | 'toast'
  | 'browser'
  | 'sections'
  | 'image';

export interface ConsentLine {
  id: LineId;
  tier: Tier;
  group: Group;
  /** Addresses the line is about, shown as they are. */
  hosts: string[];
  /** The plugin's own reason, a key of its locales. */
  reason: string | null;
}

/**
 * The permission a line is about, where there is one: three lines can be of `net`. The media hosts are of none:
 * they are the player's own requests, and stay when `net` is withheld, so no switch takes them.
 */
export const LINE_PERMISSION: Partial<Record<LineId, Permission>> = {
  hosts: 'net', hosts_wide: 'net', user_hosts: 'net', secrets: 'secrets', playback: 'playback', open: 'player.open',
  catalog: 'catalog.open', storage: 'storage', synced: 'storage.synced', toast: 'toast', image: 'image', browser: 'browser',
};

/**
 * The lines of a sheet that carry the switch of an optional permission, in the order the sheet shows them:
 * the first line of each, so that `net` has one switch however many of its lines there are.
 */
export function switchLines(manifest: Manifest, lines: readonly ConsentLine[]): Map<LineId, Permission> {
  const out = new Map<LineId, Permission>();
  const taken = new Set<Permission>();
  for (const line of lines) {
    const name = LINE_PERMISSION[line.id];
    if (!name || taken.has(name) || !manifest.permissions.some((p) => p.name === name && p.optional)) continue;
    taken.add(name);
    out.set(line.id, name);
  }
  return out;
}

/**
 * A sheet's lines as it shows them: what costs nothing and has no switch (`quiet`) is said in one sentence
 * after the list, without a fold to open; everything else is a line, an optional permission's line with its
 * switch among them, however little it costs: what the viewer can decide is never out of sight.
 */
export function sheetLines(lines: readonly ConsentLine[], switches: ReadonlyMap<LineId, Permission>): { listed: ConsentLine[]; quiet: ConsentLine[] } {
  const listed: ConsentLine[] = [];
  const quiet: ConsentLine[] = [];
  for (const line of lines) (line.tier === 'info' && !switches.has(line.id) ? quiet : listed).push(line);
  return { listed, quiet };
}

/** From this many hosts on, "which servers" is no longer something a viewer can weigh. */
const MANY_HOSTS = 12;

const reasonOf = (manifest: Manifest, name: Permission): string | null => manifest.permissions.find((p) => p.name === name)?.reason ?? null;

const ORDER: Record<Tier, number> = { high: 0, sensitive: 1, ordinary: 2, info: 3 };

export function consentLines(manifest: Manifest): ConsentLine[] {
  const lines: ConsentLine[] = [];
  const add = (id: LineId, tier: Tier, group: Group, name: Permission | null, hosts: string[] = []) =>
    lines.push({ id, tier, group, hosts, reason: name ? reasonOf(manifest, name) : null });

  const wide = manifest.hosts.filter((h) => h.startsWith('*.'));
  const single = manifest.hosts.filter((h) => !h.startsWith('*.'));
  if (wide.length) add('hosts_wide', 'high', 'network', 'net', wide);
  if (single.length) add('hosts', single.length > MANY_HOSTS ? 'high' : 'ordinary', 'network', 'net', single);
  if (manifest.userHosts) add('user_hosts', 'sensitive', 'network', 'net');
  const media = manifest.mediaHosts ?? [];
  const mediaWide = media.filter((h) => h.startsWith('*.'));
  const mediaSingle = media.filter((h) => !h.startsWith('*.'));
  if (mediaWide.length) add('media_wide', 'high', 'network', null, mediaWide);
  if (mediaSingle.length) add('media', mediaSingle.length > MANY_HOSTS ? 'high' : 'ordinary', 'network', null, mediaSingle);
  if (has(manifest, 'secrets')) add('secrets', 'sensitive', 'data', 'secrets');
  if (has(manifest, 'playback')) add('playback', 'sensitive', 'data', 'playback');
  if (has(manifest, 'player.open')) add('open', 'ordinary', 'player', 'player.open');
  if (has(manifest, 'catalog.open')) add('catalog', 'ordinary', 'player', 'catalog.open');
  if (has(manifest, 'storage')) add('storage', 'info', 'data', 'storage');
  if (has(manifest, 'storage.synced')) add('synced', 'info', 'data', 'storage.synced');
  if (manifest.sections?.length) add('sections', 'info', 'player', null);
  if (has(manifest, 'browser')) add('browser', 'ordinary', 'player', 'browser');
  if (has(manifest, 'toast')) add('toast', 'info', 'player', 'toast');
  if (has(manifest, 'image')) add('image', 'info', 'player', 'image');
  return lines.sort((a, b) => ORDER[a.tier] - ORDER[b.tier]);
}

/** Whether it reaches no server at all. */
export const offline = (manifest: Manifest): boolean => manifest.hosts.length === 0 && !manifest.userHosts && !manifest.mediaHosts?.length;

export interface ConsentChange {
  /** Asked for the first time, or wider than it was; `hosts` are the new ones alone. */
  added: ConsentLine[];
  /** No longer asked for; `hosts` are the ones gone. */
  removed: ConsentLine[];
  /** As it was. */
  same: ConsentLine[];
}

/**
 * What an update asks for against what the viewer agreed to. A permission the viewer withholds
 * (`refused`) was never agreed to: an update that cannot do without it asks for it anew.
 *
 * A host the script may fetch from is wider than one the player alone loads from: one that moved from
 * `hosts` to `mediaHosts` is not new, and one that moved the other way is. The first only where `net` was
 * given: without it the viewer had agreed to nothing of that host.
 */
export function consentChange(old: Manifest, now: Manifest, refused: readonly Permission[] = []): ConsentChange {
  const was = asGranted({ manifest: old, refused: refused.filter((name) => now.permissions.some((p) => p.name === name && !p.optional)) });
  const before = consentLines(was);
  const after = consentLines(now);
  const change: ConsentChange = { added: [], removed: [], same: [] };
  const oldMedia = [...(old.mediaHosts ?? []), ...(has(old, 'net') && !refused.includes('net') ? old.hosts : [])];
  const nowMedia = [...(now.mediaHosts ?? []), ...now.hosts];
  const agreedTo = (line: ConsentLine, host: string) => covered(isMedia(line) ? oldMedia : was.hosts, host);
  const put = (to: ConsentLine[], line: ConsentLine, hosts: string[]) => hosts.length && to.push({ ...line, hosts });
  // Hosts are compared one by one and not by their line: a wildcard that became one of its names is
  // another line, and no new host.
  for (const line of after) {
    if (isHosts(line)) {
      put(change.added, line, line.hosts.filter((h) => !agreedTo(line, h)));
      put(change.same, line, line.hosts.filter((h) => agreedTo(line, h)));
    } else (before.some((l) => l.id === line.id) ? change.same : change.added).push(line);
  }
  for (const line of before) {
    if (isHosts(line)) put(change.removed, line, line.hosts.filter((h) => !covered(isMedia(line) ? nowMedia : now.hosts, h)));
    else if (!after.some((l) => l.id === line.id)) change.removed.push(line);
  }
  return change;
}

const isMedia = (line: ConsentLine): boolean => line.id === 'media' || line.id === 'media_wide';
const isHosts = (line: ConsentLine): boolean => line.id === 'hosts' || line.id === 'hosts_wide' || isMedia(line);

/** Whether a list of hosts already allows this one. */
export function covered(hosts: readonly string[], host: string): boolean {
  if (hosts.includes(host)) return true;
  const bare = host.startsWith('*.') ? host.slice(2) : host;
  // `*.cdn.example.com` is inside `*.example.com`, and so is `cdn.example.com`; `example.com` is not.
  return hosts.some((h) => h.startsWith('*.') && bare.endsWith(h.slice(1)));
}

const letters = ([name, version]: [string, string]): string => name.replace(version, '').replace(/[^\p{L}]/gu, '').toLowerCase();

/** A download's address, or null for a file's name or a folder. */
function addressOf(from: string): URL | null {
  if (!/^https?:\/\//i.test(from)) return null;
  try {
    return new URL(from);
  } catch {
    return null;
  }
}

/**
 * Whether two files are named as two versions of one: everything but the version, the digits (a browser's
 * "(1)") and the signs between them is the same. Each version of a plugin comes in a file of another name,
 * which is not "from another place".
 *
 * Two download addresses (a link, the catalog) are the same place only on the same scheme, host and port,
 * digits and all (`cdn1` is not `cdn2`), with the same query but for the version itself (`?publisher=a` is not
 * `?publisher=b`; `?v=1.0.0` and `?v=1.1.0` are one place, wherever and however often it is written), and with the same path but for its last two parts,
 * the release's folder and the file, which are compared as file names are.
 */
export function sameFile(a: [string, string], b: [string, string]): boolean {
  const [from, to] = [addressOf(a[0]), addressOf(b[0])];
  if (!from && !to) return letters(a) === letters(b);
  if (!from || !to || from.origin !== to.origin) return false;
  // Every time the version is there (`?v=1.0.0&file=plugin-1.0.0.fpplugin`), not only the first.
  if (from.search.replaceAll(a[1], '') !== to.search.replaceAll(b[1], '')) return false;
  const [was, now] = [from.pathname.split('/'), to.pathname.split('/')];
  if (was.length !== now.length) return false;
  const fixed = was.length - 2;
  return was.every((part, i) => (i < fixed ? part === now[i] : letters([part, a[1]]) === letters([now[i], b[1]])));
}
