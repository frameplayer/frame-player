/**
 * Which addresses a plugin may reach, as the page asks it, for the two places an address of a
 * plugin's is used without its isolate: a picture the page draws, and a stream handed to mpv.
 *
 * The isolate's own requests are held by its grants (`grants.ts`). This check exists because an
 * `<img>` and mpv fetch by themselves: without it a plugin could name any address in a card's
 * picture or as a film, and the player would call it. Both are held to the host's own cases,
 * `src/plugins/access-vectors.txt`.
 *
 * Pure.
 */

/** What the viewer's record lets a plugin reach: the approved manifest's hosts, and the addresses granted. */
export interface Access {
  hosts: readonly string[];
  origins: readonly string[];
}

export type Via = 'declared' | 'granted';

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

/** One entry of a manifest's `hosts` against an address: `name`, `*.name`, either with `:port`; `http://` in front of a developer's alone. */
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

/** By which half of the record `address` is allowed, or null when it is not. */
export function reach(access: Access, address: string): Via | null {
  const url = parse(address);
  if (!url || !(url.protocol in DEFAULT_PORT)) return null;
  if (url.username || url.password || !url.hostname) return null;
  const origin = originOf(address);
  if (origin && access.origins.includes(origin)) return 'granted';
  const port = url.port ? Number(url.port) : DEFAULT_PORT[url.protocol];
  const host = url.hostname.toLowerCase();
  if (access.hosts.some((rule) => ruleMatches(rule, url.protocol, host, port))) return 'declared';
  return null;
}

export function mayReach(access: Access, address: string): boolean {
  return reach(access, address) !== null;
}
