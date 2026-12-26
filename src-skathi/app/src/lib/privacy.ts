/**
 * Whether the player may keep anything about a source: the one decision every privacy check asks.
 *
 * **Excluded folders** refuse what is inside them. **Allowed folders** (empty means "everywhere") turn the
 * default around: a file is remembered only inside one of them. An excluded folder inside an allowed one
 * wins. The comparison is of strings, and paths reach the player in many spellings, so under a whitelist
 * **every branch that cannot decide refuses**:
 *
 * - a torrent (its id, its loopback stream, a magnet) is judged by the folder torrents are downloaded to,
 *   and is private while that folder is not known;
 * - a link is in no folder: remembered only with `links` on;
 * - anything else (a relative path, a name with no scheme) is refused, and so is a `.` or `..` segment,
 *   which is not resolved: `/Movies/../Private/a.mkv` would pass as inside `/Movies`;
 * - an allowed `/` covers every absolute path, although the comparison reads `/` as "no folder".
 *
 * Mirrored in Rust (`is_private` in thumbs.rs), which decides what is written to disk;
 * `src-skathi/shared/privacy-decision.txt`, read by both test suites, holds the two to one another.
 */

import { normalizePath, pathUnder } from './format';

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

/** `/` (or `\\`): the root of the file system, which the comparison reads as no folder at all. */
export function isFsRoot(root: string): boolean {
  return /^[\\/]+$/.test(root.trim());
}

function hasDotSegment(path: string): boolean {
  return normalizePath(path)
    .split('/')
    .some((segment) => segment === '.' || segment === '..');
}

/**
 * Whether the path names a place on a disk: `/…`, `X:/…` or `//host/…`. A `file:` URL without an
 * absolute path (`file:relative.mkv`) does not, and would pass as a file under an allowed `/`.
 */
function placeable(path: string): boolean {
  const p = normalizePath(path);
  return p.startsWith('/') || /^[a-z]:\//.test(p);
}

/** Is this folder (or file) outside every allowed folder, or inside an excluded one? */
function folderRefused(path: string, rules: PrivacyRules): boolean {
  if (hasDotSegment(path) || !placeable(path)) return true;
  const allowed = rules.allowed.some((root) => (isFsRoot(root) ? sourceKind(path) === 'file' : pathUnder(path, root)));
  return !allowed || rules.excluded.some((root) => pathUnder(path, root));
}

export function isPrivateUnder(src: string, rules: PrivacyRules): boolean {
  if (rules.all) return true;
  if (rules.excluded.some((root) => pathUnder(src, root))) return true;
  // Only the non-empty entries: an empty root matches nothing (`pathUnder`), and a list of them would
  // refuse everything.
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

/**
 * Whether a purge deletes what is kept about `src` now. As `isPrivateUnder`, except that under a
 * whitelist a torrent stays stored while the torrents' folder is unknown, since it may yet be allowed:
 * the purge is marked (`frameplayer.privacyPurge`) and runs again once the folder is known. Mirrored by
 * `doomed_now` in thumbs.rs.
 */
export function doomedNow(src: string, rules: PrivacyRules): boolean {
  return isPrivateUnder(src, rules) && !waitsForTorrentRoot(src, rules);
}

/** A torrent whose fate under a whitelist only the torrents' folder decides, before it is known. */
export function waitsForTorrentRoot(src: string, rules: PrivacyRules): boolean {
  return (
    !rules.all &&
    hasWhitelist(rules) &&
    (rules.torrentRoot === null || rules.torrentRoot.trim() === '') &&
    sourceKind(src) === 'torrent' &&
    !rules.excluded.some((root) => pathUnder(src, root))
  );
}

export function hasWhitelist(rules: Pick<PrivacyRules, 'allowed'>): boolean {
  return rules.allowed.some((root) => root.trim() !== '');
}

// ---- Where torrents go ------------------------------------------------------
// Set by the history module once the host has answered, and written down, so that a change of folder
// between runs is seen. No decision judges by the written copy alone, which may be stale
// (`trustedTorrentRoot` in history.svelte.ts).

/** Where the last answer is written down. A window's own: not handed over by an additional one. */
export const TORRENT_ROOT_KEY = 'frameplayer.torrentRoot';

let torrentRoot: string | null | undefined;

export function knownTorrentRoot(): string | null {
  if (torrentRoot === undefined) {
    try {
      const saved = localStorage.getItem(TORRENT_ROOT_KEY);
      torrentRoot = saved ? saved : null;
    } catch {
      torrentRoot = null;
    }
  }
  return torrentRoot;
}

export function setKnownTorrentRoot(root: string | null) {
  torrentRoot = root;
  try {
    if (root) localStorage.setItem(TORRENT_ROOT_KEY, root);
    else localStorage.removeItem(TORRENT_ROOT_KEY);
  } catch {
    // not critical: the host is asked at every start
  }
}
