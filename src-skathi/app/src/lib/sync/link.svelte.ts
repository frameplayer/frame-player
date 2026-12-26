/**
 * The links the player is opened with: `frameplayer2://join/<code>`, `magnet:`, and
 * `frameplayer2://plugin/install?…` (`pluginLinkFrom`). Any web page can aim at a scheme, and a
 * browser told to "always allow" fires it without a click, so a link only ever **offers**: it opens
 * a dialog with something typed in, and the viewer's press starts it. Anything else is ignored in
 * silence.
 *
 * Version 1 keeps `frameplayer://`, whose links are read here but never arrive from the system.
 * `magnet:` arrives on Windows only, where the player is one candidate for the scheme; macOS
 * declares none.
 */

import { launchUrls, onOpenUrl, registerLinkScheme, takeLaunchMagnet } from '$host/app';

import { CODE_LENGTH, normalizeCode } from './protocol';

/// The code a link asked for, until the page raises the room dialog with it.
class Invite {
  code = $state('');
  /// A magnet a link asked to open, until the page puts it in the link box. Assigned rather than
  /// queued, so the same link arriving twice is offered once.
  magnet = $state('');
  /// A plugin link, waiting for the page to put its question
  /// (`lib/plugins/link-install.svelte.ts`). Assigned, not queued: one arriving while a question is
  /// up is dropped there.
  plugin = $state<PluginLink | null>(null);
}

export const invite = new Invite();

/** The player's own scheme, and version 1's, whose links carry the same code. */
const SCHEME = /^frameplayer2?:\/\//i;

/**
 * The code of `frameplayer2://join/<code>` (or version 1's `frameplayer://join/<code>`), or '' for
 * anything else. This parser decides what a string from outside may do to the player.
 */
export function codeFromLink(raw: string): string {
  const text = raw.trim();
  const scheme = SCHEME.exec(text);
  if (!scheme) return '';
  // Not `new URL`: for a custom scheme engines disagree on whether the first segment is `hostname`
  // or `pathname`.
  const rest = text.slice(scheme[0].length);
  const match = /^join\/+([^/?#]+)/i.exec(rest);
  if (!match) return '';
  // `decodeURIComponent` throws on a malformed escape, which would take down the delivery of every
  // link. The undecoded text is what a sender that escaped nothing produced.
  let decoded = match[1];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // kept as it arrived
  }
  const code = normalizeCode(decoded);
  return code.length === CODE_LENGTH ? code : '';
}

/**
 * A `magnet:` link, trimmed, or '' for anything else. What is inside is the torrent engine's to
 * judge, as for a pasted one.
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
 * `frameplayer2://plugin/install?catalog=<id>`, `?github=<owner>/<repository>` or
 * `?url=<https>&hash=sha256:<hex>`, or null for anything else.
 *
 * As careful as `codeFromLink`; a parameter it does not know is ignored. One given twice, or two
 * kinds at once, is a link that says two things and is read as none. A `url` needs a valid hash; a
 * repository needs none, since GitHub says which file its latest release has.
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
 * Start listening, and pick up a link that opened the player: that one was delivered before any of
 * this runs and has to be asked for.
 */
export async function initDeepLinks() {
  // Windows: the scheme is registered at each start, so a link works after an update moved the
  // executable. On macOS the bundle declares it. A scheme somebody else holds is refused, which is
  // no error.
  await registerLinkScheme().catch(() => {});

  onOpenUrl((urls) => offer(urls));

  const current = await launchUrls().catch(() => null);
  if (current) offer(current);
  // A cold start from a magnet.
  const magnet = await takeLaunchMagnet().catch(() => null);
  if (magnet) offer([magnet]);
}
