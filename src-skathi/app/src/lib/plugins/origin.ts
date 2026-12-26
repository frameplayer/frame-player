/**
 * Which addresses a plugin may reach, as two questions that are never one:
 *
 * - `playerLoads`: may the **player** load this for the plugin (a picture the page draws, a film with its
 * subtitles)? An `<img>` and mpv fetch by themselves, so without the question a plugin could make the player
 * call any address. The manifest's `mediaHosts` count here.
 * - `scriptFetches`: may the plugin's own **script** fetch this? Its isolate is held to that by its grants
 * (`grantsOf`); asked here before the viewer is asked for an address. `mediaHosts` never count.
 *
 * Both are held to the host's own cases, `src/plugins/access-vectors.txt`.
 */

/** What the viewer's record lets a plugin reach: the approved manifest's hosts, and the addresses granted. */
export interface Access {
  hosts: readonly string[];
  /** The manifest's `mediaHosts`: the player's to load from, never the script's to fetch from. */
  media?: readonly string[];
  origins: readonly string[];
}

export type Via = 'declared' | 'granted' | 'media';

const DEFAULT_PORT: Record<string, number> = { 'http:': 80, 'https:': 443 };

function parse(address: string): URL | null {
  try {
    return new URL(address.trim());
  } catch {
    return null;
  }
}

/**
 * An address in the one spelling a grant is kept in: `scheme://host:port`, the port always written.
 * Null for anything but an http or https address without a user in it.
 */
export function originOf(address: string): string | null {
  const url = parse(address);
  if (!url || !(url.protocol in DEFAULT_PORT)) return null;
  if (url.username || url.password || !url.hostname) return null;
  const port = url.port ? Number(url.port) : DEFAULT_PORT[url.protocol];
  return `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
}

/** One entry of a manifest's `hosts` or `mediaHosts` against an address: `name`, `*.name`, either with `:port`; `http://` in front of a developer's alone. */
function ruleMatches(rule: string, protocol: string, host: string, port: number): boolean {
  let entry = rule.trim().toLowerCase();
  const plain = entry.startsWith('http://');
  if (plain) entry = entry.slice(7);
  if (protocol !== (plain ? 'http:' : 'https:')) return false;
  const wildcard = entry.startsWith('*.');
  if (wildcard) entry = entry.slice(2);
  const colon = entry.lastIndexOf(':');
  const name = colon < 0 ? entry : entry.slice(0, colon);
  const rulePort = colon < 0 ? (plain ? 80 : 443) : Number(entry.slice(colon + 1));
  if (port !== rulePort || !name) return false;
  return wildcard ? host.length > name.length + 1 && host.endsWith(`.${name}`) : host === name;
}

/** By which part of the record `address` is allowed, or null when it is not; `player`: the media hosts count. */
function reach(access: Access, address: string, player: boolean): Via | null {
  const url = parse(address);
  if (!url || !(url.protocol in DEFAULT_PORT)) return null;
  if (url.username || url.password || !url.hostname) return null;
  const origin = originOf(address);
  if (origin && access.origins.includes(origin)) return 'granted';
  const port = url.port ? Number(url.port) : DEFAULT_PORT[url.protocol];
  const host = url.hostname.toLowerCase();
  const named = (rules: readonly string[] = []) => rules.some((rule) => ruleMatches(rule, url.protocol, host, port));
  if (named(access.hosts)) return 'declared';
  return player && named(access.media) ? 'media' : null;
}

export const playerLoads = (access: Access, address: string): Via | null => reach(access, address, true);

export const scriptFetches = (access: Access, address: string): Via | null => reach(access, address, false);
