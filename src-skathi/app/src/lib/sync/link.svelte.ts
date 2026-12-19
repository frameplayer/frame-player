/**
 * `frameplayer://join/<code>` — an invitation somebody clicked —, a
 * `magnet:` link clicked in a browser, and `frameplayer2://plugin/install?…`,
 * a plugin offered from a web page (`pluginLinkFrom`).
 *
 * The link exists because a room code alone is a thing to be dictated, and
 * because "click this and you are watching with me" is the whole of what a
 * viewer wants to do with it. What it deliberately is *not* is a way to reach
 * anything else: exactly two shapes are understood, and everything else is
 * ignored in silence rather than guessed at. A scheme is a surface any page on
 * the internet can aim at, so it may only ever do the one harmless thing — open
 * a dialog with something typed into it.
 *
 * A magnet obeys the same bargain. Opening one is not harmless: it stops what
 * is playing and announces this machine's address to a swarm the *page* chose,
 * and once a browser has been told to "always allow" the scheme, a page can
 * fire it without a click. So a magnet raises the link box with the magnet in
 * the field, and the viewer's "Open" is what starts it. Whether the magnet is a
 * valid one is left to the same path a pasted one takes — a link that cannot
 * work fails there, with the same words, rather than at a second parser here.
 *
 * Which is also why joining is **offered and not performed**. A link that
 * silently pulled a viewer out of what they were watching and into a stranger's
 * room would be a far worse bargain than one extra click, and the dialog is
 * where the room's server address lives anyway — a link naming a relay this
 * player has never heard of has to be looked at rather than obeyed.
 *
 * The scheme is version 2's own, `frameplayer2://`: version 1 keeps
 * `frameplayer://`, and two applications declaring one scheme leave it to the
 * system which of them a link opens. A link in version 1's spelling is still
 * read here, since the code in it is the same code; it only never arrives from
 * the system.
 *
 * Two arrivals, one handler. On macOS the link is an Apple Event the host
 * keeps beside the files it is opened with; on Windows it is the argument of a
 * second process, which the single instance hands to the running one. `$host/app`
 * makes one subscription of the two (`onOpenUrl`), and `launchUrls` is the link
 * that started the player.
 *
 * A `magnet:` clicked in a browser reaches this player on Windows, where it is
 * one candidate for the scheme (never its owner: a torrent client keeps it
 * until the viewer picks the player): the link that started it is
 * `takeLaunchMagnet`, and one handed to the running player arrives through
 * `onOpenUrl` like the player's own links. macOS declares no `magnet:` scheme.
 */

import { launchUrls, onOpenUrl, registerLinkScheme, takeLaunchMagnet } from '$host/app';

import { CODE_LENGTH, normalizeCode } from './protocol';

/// The code a link asked for, waiting to be offered. Read by the page, which
/// raises the room dialog; cleared when it does.
class Invite {
  code = $state('');
  /// A magnet a link asked to open, waiting for the page to put it in the
  /// link box; cleared when it does. Assigned rather than queued, so the same
  /// link arriving twice — the plugin's event and `getCurrent` on a cold
  /// start — offers it once.
  magnet = $state('');
  /// A plugin link, waiting for the page to put its question (`lib/plugins/link-install.svelte.ts`).
  /// Assigned, not queued: a second link while one waits replaces nothing that was asked yet, and one
  /// arriving while a question is up is dropped there.
  plugin = $state<PluginLink | null>(null);
}

export const invite = new Invite();

/** The player's own scheme, and version 1's, whose links carry the same code. */
const SCHEME = /^frameplayer2?:\/\//i;

/**
 * The one shape understood: `frameplayer2://join/<code>` (or version 1's
 * `frameplayer://join/<code>`).
 *
 * Returns '' for anything else — another scheme, another action, a code that
 * cannot exist. Exported for its test, because this is the parser that decides
 * what an arbitrary string from the outside world may do to the player.
 */
export function codeFromLink(raw: string): string {
  const text = raw.trim();
  const scheme = SCHEME.exec(text);
  if (!scheme) return '';
  // Deliberately not `new URL`: for a custom scheme it puts the first segment
  // in `hostname` on one engine and in `pathname` on another, and a parser that
  // disagrees with itself across platforms is how a link works on macOS and
  // does nothing on Windows.
  const rest = text.slice(scheme[0].length);
  const match = /^join\/+([^/?#]+)/i.exec(rest);
  if (!match) return '';
  // `decodeURIComponent` throws on a malformed escape — a lone `%`, a truncated
  // sequence — and this runs inside the deep-link handler, so an exception here
  // would take down the delivery of every link rather than ignoring one. The
  // undecoded text is worth trying anyway: it is what a sender that escaped
  // nothing produced.
  let decoded = match[1];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep it as it arrived
  }
  const code = normalizeCode(decoded);
  return code.length === CODE_LENGTH ? code : '';
}

/**
 * A `magnet:` link, trimmed, or '' for anything else.
 *
 * The scheme and nothing more: what is inside is the torrent engine's to judge,
 * exactly as it is for a magnet pasted into the box. Exported for its test.
 */
export function magnetFromLink(raw: string): string {
  const text = raw.trim();
  return /^magnet:\?/i.test(text) ? text : '';
}

/** What a plugin link asks for: an entry of the signed catalog, the plugin a GitHub repository last released, or a package at an address with its hash. */
export type PluginLink = { kind: 'catalog'; id: string } | { kind: 'github'; repository: string } | { kind: 'url'; url: string; hash: string };

/** A plugin's id, as `manifest.ts` reads one. */
const PLUGIN_ID = /^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/;
/** The player's hash of a package's files, with the name of the function (`fp-plugin pack` prints it so). */
const PLUGIN_HASH = /^sha256:[0-9a-f]{64}$/;
/** `<owner>/<repository>`, as `plugins/github.rs` reads one. */
const PLUGIN_REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
/** Longer than any address a release names; a link past it is not read at all. */
const MAX_PLUGIN_LINK = 4096;

/**
 * `frameplayer2://plugin/install?catalog=<id>`, `?github=<owner>/<repository>` or `?url=<https>&hash=sha256:<hex>`,
 * or null for anything else.
 *
 * Version 2's scheme only: version 1 has no plugins. The same care as `codeFromLink`: no `new URL` on the
 * custom scheme, the exact path, a malformed escape kept as it came, a parameter it does not know
 * ignored. A parameter given twice, or two kinds at once, is a link that says two things and is read as
 * none. A `url` is HTTPS with a host and no name or password in it; one without a valid hash is not a
 * plugin link. A repository needs none: GitHub says which file its latest release has. Exported for its test.
 */
export function pluginLinkFrom(raw: string): PluginLink | null {
  const text = raw.trim();
  if (text.length > MAX_PLUGIN_LINK) return null;
  const match = /^frameplayer2:\/\/plugin\/install\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(text);
  if (!match) return null;
  const params = new Map<string, string>();
  for (const part of (match[1] ?? '').split('&')) {
    if (!part) continue;
    const at = part.indexOf('=');
    const key = (at < 0 ? part : part.slice(0, at)).toLowerCase();
    if (!['catalog', 'github', 'url', 'hash'].includes(key)) continue;
    if (params.has(key)) return null;
    let value = at < 0 ? '' : part.slice(at + 1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // kept as it arrived
    }
    params.set(key, value.trim());
  }
  const catalog = params.get('catalog');
  const repository = params.get('github');
  const url = params.get('url');
  if (catalog !== undefined || repository !== undefined) {
    if (params.size > 1) return null;
    if (repository !== undefined) return PLUGIN_REPOSITORY.test(repository) ? { kind: 'github', repository } : null;
    return PLUGIN_ID.test(catalog!) ? { kind: 'catalog', id: catalog! } : null;
  }
  const hash = params.get('hash')?.toLowerCase() ?? '';
  if (url === undefined || !PLUGIN_HASH.test(hash)) return null;
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  if (address.protocol !== 'https:' || !address.hostname || address.username || address.password) return null;
  return { kind: 'url', url: address.href, hash };
}

function offer(urls: readonly string[]) {
  for (const url of urls) {
    const plugin = pluginLinkFrom(url);
    if (plugin) {
      invite.plugin = plugin;
      return;
    }
    const magnet = magnetFromLink(url);
    if (magnet) {
      invite.magnet = magnet;
      return;
    }
    const code = codeFromLink(url);
    if (code) {
      invite.code = code;
      return;
    }
  }
}

/**
 * Start listening, and pick up a link that opened the player.
 *
 * `getCurrent` is not the same question as the event: a cold start from a link
 * has already delivered it before any of this runs, and without asking, the
 * first launch from an invitation would be the one case that silently did
 * nothing.
 */
export async function initDeepLinks() {
  // An installed copy on Windows registers its scheme here, at each start, so a
  // link works after an update moved the executable; the bundle declares it on
  // macOS. A scheme somebody else holds is refused, and that is not an error.
  await registerLinkScheme().catch(() => {});

  // One subscription for both arrivals.
  onOpenUrl((urls) => offer(urls));

  const current = await launchUrls().catch(() => null);
  if (current) offer(current);
  // A cold start from a magnet (see the top of this file).
  const magnet = await takeLaunchMagnet().catch(() => null);
  if (magnet) offer([magnet]);
}
