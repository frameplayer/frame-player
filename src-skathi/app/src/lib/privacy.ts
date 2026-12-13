/**
 * Whether the player may keep anything about a source: the one decision every privacy check asks.
 *
 * Two lists decide it, in a fixed order. **Excluded folders** (a blacklist) refuse what is inside
 * them, as they always have. **Allowed folders** (a whitelist, empty means "everywhere") turn the
 * default around: once there is one, a file is remembered only inside one of them, and what the
 * player cannot place in a folder at all is refused unless the viewer said otherwise. An excluded
 * folder inside an allowed one still wins.
 *
 * The whitelist is the stronger guarantee because of which way it fails. Paths reach the player in
 * many spellings (issue #66: a drive's long form, a `file:` URL), and the comparison is a string
 * comparison: a spelling it does not recognise is a leak under a blacklist and only a video that
 * was not remembered under a whitelist. So every branch below that cannot decide refuses.
 *
 * - **A local file** is judged by its path.
 * - **A torrent** — its id (`torrent:<hash>/…`), its loopback stream, a magnet — has no path of its
 *   own until its data is on disk, so it is judged by the folder torrents are downloaded to. While
 *   that folder is not known the answer is "private".
 * - **A link** (any other URL) is in no folder; it is remembered only with `links` on.
 * - **Anything else** (a relative path, a name with no scheme) cannot be placed: refused.
 *
 * Mirrored in Rust (`is_private` in thumbs.rs), which decides whether a thumbnail, a poster or an
 * opening's fingerprint is written to disk. The two are held to one another by
 * `src-skathi/shared/privacy-decision.txt`, which both test suites read.
 */

import { pathUnder } from './format';

export interface PrivacyRules {
  /** The history is off: everything is private, the folders are not consulted. */
  all: boolean;
  excluded: readonly string[];
  /** Empty: no whitelist, everything outside the excluded folders is remembered. */
  allowed: readonly string[];
  /** With a whitelist: links (which are in no folder) are remembered too. */
  links: boolean;
  /** Where torrents are downloaded to, or null while it is not known. */
  torrentRoot: string | null;
}

export type SourceKind = 'file' | 'torrent' | 'link' | 'other';

const TORRENT_STREAM = /^https?:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]{40}\/\d+(?:\/|$)/i;

/** What kind of source this is, for the privacy decision. Mirrored in Rust (`source_kind`). */
export function sourceKind(src: string): SourceKind {
  const s = src.trim();
  if (/^(?:torrent|magnet):/i.test(s) || TORRENT_STREAM.test(s)) return 'torrent';
  if (/^file:/i.test(s) || s.startsWith('/') || s.startsWith('\\') || /^[a-z]:[\\/]/i.test(s)) return 'file';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return 'link';
  return 'other';
}

/** Is this folder (or file) outside every allowed folder, or inside an excluded one? */
function folderRefused(path: string, rules: PrivacyRules): boolean {
  return !rules.allowed.some((root) => pathUnder(path, root)) || rules.excluded.some((root) => pathUnder(path, root));
}

/** Whether nothing may be kept about `src` under these rules. */
export function isPrivateUnder(src: string, rules: PrivacyRules): boolean {
  if (rules.all) return true;
  if (rules.excluded.some((root) => pathUnder(src, root))) return true;
  // Only the non-empty entries: an empty root matches nothing (`pathUnder`), so a list of them
  // would refuse everything while the settings showed no folder at all.
  if (!rules.allowed.some((root) => root.trim() !== '')) return false;
  switch (sourceKind(src)) {
    case 'file':
      return folderRefused(src, rules);
    case 'torrent':
      return rules.torrentRoot === null || rules.torrentRoot.trim() === '' || folderRefused(rules.torrentRoot, rules);
    case 'link':
      return !rules.links;
    default:
      return true;
  }
}

/** Whether these rules have a whitelist at all. */
export function hasWhitelist(rules: Pick<PrivacyRules, 'allowed'>): boolean {
  return rules.allowed.some((root) => root.trim() !== '');
}

// ---- Where torrents go ------------------------------------------------------
// Kept here rather than in history.svelte.ts so the import from version 1 (which history imports)
// can ask it too without a cycle. Set by the history module once the host has answered.

let torrentRoot: string | null = null;

export function knownTorrentRoot(): string | null {
  return torrentRoot;
}

export function setKnownTorrentRoot(root: string | null) {
  torrentRoot = root;
}
