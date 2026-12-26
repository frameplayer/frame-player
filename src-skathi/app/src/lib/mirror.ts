/**
 * A second name for each of our own services, and which of the two to try first. Some networks cut
 * or never open a connection to the edge our services sit behind; a mirror reaches the same backend
 * by another way, so two members of a room on different names are in one room.
 *
 * Only the built-in addresses have one: an address the viewer wrote is used as it is (`builtIn`). A
 * verdict holds for `REMEMBER_MS`: the primary's timeout is paid once, and a block that lifts is
 * noticed.
 */

export const MIRRORS: Readonly<Record<string, string>> = {
  'relay.frameplayer.app': 'relay-mirror.frameplayer.app',
  'tmdb.frameplayer.app': 'tmdb-mirror.frameplayer.app',
};

/// How long a verdict holds before the primary is tried first again.
export const REMEMBER_MS = 30 * 60_000;

const verdicts = new Map<string, { mirror: boolean; until: number }>();

/** For the tests. */
export function resetMirrors() {
  verdicts.clear();
}

/// The paths a built-in address has: the relay's socket and its page, the proxy's root. Anything
/// else on our host is the viewer's endpoint.
const BUILT_IN_PATHS: Readonly<Record<string, readonly string[]>> = {
  'relay.frameplayer.app': ['/', '/ws'],
  'tmdb.frameplayer.app': ['/'],
};

/**
 * The pair `base` is the built-in address of, or null when it is anything else. Exact: a secure
 * scheme, our host, the default port, a built-in path and nothing more. Nothing says the mirror
 * leads to the same host's other port or path.
 */
function builtIn(base: string): { primary: string; mirror: boolean } | null {
  const raw = base.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'wss:') return null;
  if (url.port || url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase();
  const primary = host in MIRRORS ? host : (Object.keys(MIRRORS).find((p) => MIRRORS[p] === host) ?? '');
  if (!primary || !BUILT_IN_PATHS[primary]?.includes(url.pathname)) return null;
  return { primary, mirror: host !== primary };
}

/// The first occurrence is the authority.
function withHost(base: string, from: string, to: string): string {
  const at = base.toLowerCase().indexOf(from);
  return at < 0 ? base : base.slice(0, at) + to + base.slice(at + from.length);
}

/**
 * The addresses to try for `base`, the one remembered to work first. The mirror written out by hand
 * gives itself alone.
 */
export function routes(base: string, now = Date.now()): string[] {
  const own = builtIn(base);
  if (!own || own.mirror) return [base];
  const host = own.primary;
  const other = withHost(base, host, MIRRORS[host]);
  const v = verdicts.get(host);
  const mirrorFirst = v !== undefined && v.until > now && v.mirror;
  return mirrorFirst ? [other, base] : [base, other];
}

export function noteWorked(base: string, now = Date.now()) {
  const pair = builtIn(base);
  if (pair) verdicts.set(pair.primary, { mirror: pair.mirror, until: now + REMEMBER_MS });
}

export function noteFailed(base: string, now = Date.now()) {
  const pair = builtIn(base);
  if (pair) verdicts.set(pair.primary, { mirror: !pair.mirror, until: now + REMEMBER_MS });
}

/**
 * The first of `routes`, for what cannot try two in turn (an `<img>`'s address, a link to hand
 * out).
 */
export function preferred(base: string, now = Date.now()): string {
  return routes(base, now)[0];
}

/**
 * Call `call` with each address of `routes(base)` until one answers. `retry` says whether a failure
 * is the network's, or the service's own answer, which the other name would give again. The last
 * failure is what the caller gets.
 */
export async function viaMirror<T>(
  base: string,
  call: (base: string) => Promise<T>,
  retry: (error: unknown) => boolean = () => true,
): Promise<T> {
  const list = routes(base);
  let last: unknown;
  for (let i = 0; i < list.length; i++) {
    try {
      const out = await call(list[i]);
      noteWorked(list[i]);
      return out;
    } catch (e) {
      last = e;
      if (i === list.length - 1 || !retry(e)) throw e;
      noteFailed(list[i]);
    }
  }
  throw last;
}
