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
 * - **A path with a `.` or `..` segment** is refused under a whitelist: the comparison is a string
 *   comparison and does not resolve them, so `/Movies/../Private/a.mkv` would otherwise pass as
 *   inside `/Movies`. A path the player is handed is absolute and resolved; one that is not is
 *   not worth the risk.
 * - **An allowed folder that is the file system's root** (`/`) covers every absolute path. The
 *   comparison reads `/` as "no folder" (an excluded `/` must not mean "everything"), which for
 *   an allowed one would refuse everything instead.
 *
 * Mirrored in Rust (`is_private` in thumbs.rs), which decides whether a thumbnail, a poster or an
 * opening's fingerprint is written to disk. The two are held to one another by
 * `src-skathi/shared/privacy-decision.txt`, which both test suites read.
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
function isFsRoot(root: string): boolean {
  return /^[\\/]+$/.test(root.trim());
}

/** Whether a path has a `.` or `..` segment, which the comparison does not resolve. */
function hasDotSegment(path: string): boolean {
  return normalizePath(path)
    .split('/')
    .some((segment) => segment === '.' || segment === '..');
}

/**
 * Whether the path, once its spelling is undone, names a place on a disk: `/…`, `X:/…` or
 * `//host/…`. A `file:` URL without an absolute path after it (`file:relative.mkv`) does not, and
 * would otherwise pass as a file under an allowed `/`.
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

/**
 * Whether a purge deletes what is kept about `src` now. The same decision, with one difference:
 * under a whitelist, a torrent is private while the torrents' folder is unknown — and stays
 * stored, because that folder may yet be allowed. A narrowing that finds it so marks the purge
 * (`frameplayer.privacyPurge`), which runs again once the folder is known. Mirrored by
 * `doomed_now` in thumbs.rs; the vectors in shared/privacy-decision.txt hold the decision itself.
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

/** Whether these rules have a whitelist at all. */
export function hasWhitelist(rules: Pick<PrivacyRules, 'allowed'>): boolean {
  return rules.allowed.some((root) => root.trim() !== '');
}

// ---- Where torrents go ------------------------------------------------------
// Kept here rather than in history.svelte.ts so the import from version 1 (which history imports)
// can ask it too without a cycle. Set by the history module once the host has answered, and
// written down, because the import waiting for a start is merged before the host is asked: with
// only this run's answer, a whitelist would refuse every torrent the import brings and nothing
// would bring them again. The folder changes only through the player, which asks again then.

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
