/**
 * What the cover lookup found, kept: one entry per thing looked up (a film's file, a series' folder,
 * a torrent), in `frameplayer.covers`. It names what was watched as plainly as a position does, so it
 * is one of the history's `IDENTIFIED_STORES`: clearing the history empties it, excluding a folder or
 * forgetting a torrent takes what it holds about them, and nothing private is written to it.
 *
 * No picture is kept, only TMDB's paths: the card loads the image as the catalog's grid does, from
 * TMDB's CDN or through the metadata proxy.
 */

import { normalizePath } from '../format';
import { COVERS_KEY, history, isPrivatePath } from '../history.svelte';
import { torrentFolderKey } from '../source';
import { foldName, type ParsedName } from './parse';

/** One episode of a season, as kept. */
export interface KeptEpisode {
  n: number;
  name: string;
  /// `YYYY-MM-DD`, or null while TMDB has no date.
  air: string | null;
  /// Minutes.
  rt: number | null;
}

export interface CoverEntry {
  /// When this was decided, ms.
  at: number;
  /// `match`: shown. `ask`: offered as a question on the card. `none`: looked up and nothing taken
  /// (looked up again after `NONE_TTL`). `off`: the viewer said not to look this one up.
  state: 'match' | 'ask' | 'none' | 'off';
  kind?: 'movie' | 'tv';
  id?: number;
  title?: string;
  year?: number | null;
  poster?: string | null;
  backdrop?: string | null;
  /// The series of an episode numbered through it: its poster, no season.
  posterOnly?: boolean;
  /// Certain: an id the release, a `.nfo` or a subtitle hash named, or the viewer's own choice.
  sure?: boolean;
  /// `kind:id` of what the viewer said this is not.
  rejected?: string[];
  /// The episodes of the seasons asked for, by season number.
  seasons?: Record<string, KeptEpisode[]>;
}

/// A "nothing found" is looked up again after this long: TMDB adds titles, and a name it did not
/// know last month it may know now.
export const NONE_TTL = 30 * 24 * 3600 * 1000;
/// How many entries are kept; the oldest go first.
const LIMIT = 600;

/**
 * What a video is looked up as, and filed under (a torrent's file is decided by the caller first,
 * `torrent-scope.ts`, since a pack's files are each their own): a torrent is one title (`torrent:<hash>/`), an
 * episode of a local series is its series' folder (the season's folder skipped) with its title, a
 * film is its own file.
 */
export function scopeOf(source: { id: string; path: string }, parsed: ParsedName | null, folders: readonly string[]): string {
  const torrent = /^torrent:([0-9a-f]{40})\//i.exec(source.id);
  if (torrent) return torrentFolderKey(torrent[1]);
  if (parsed?.tv && folders.length && /^(?:[a-z]:[\\/]|[\\/])/i.test(source.path)) {
    const cut = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
    let root = cut(source.path);
    if (/^(?:(?:season|series|сезон|s)[ ._-]*\d{1,2}|\d{1,2}[ ._-]*(?:season|сезон)|第\s*\d{1,2}\s*季)$/i.test(folders[0].trim())) root = cut(root);
    if (root) return `${normalizePath(root)}\n${foldName(parsed.title)}`;
  }
  return source.id;
}

/** The identity an entry is filed under, for the privacy rules: the part before the title. */
export function identityOf(scope: string): string {
  return scope.split('\n')[0];
}

let cached: { raw: string | null; map: Record<string, CoverEntry> } = { raw: null, map: {} };

/** Every entry, as stored; read again only when the stored text changed (a purge writes it too). */
export function readCovers(): Record<string, CoverEntry> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(COVERS_KEY);
  } catch {
    return {};
  }
  if (raw === cached.raw) return cached.map;
  let map: Record<string, CoverEntry> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed as Record<string, CoverEntry>;
  } catch {
    // unreadable: as if empty, and the next write replaces it
  }
  cached = { raw, map };
  return map;
}

/** Whether anything may be written about this scope: the history on, and its identity not private. */
export function keptScope(scope: string): boolean {
  return history.prefs.enabled && !isPrivatePath(identityOf(scope));
}

/**
 * Change one entry (`null` removes it) against the store as it is now, not a copy read earlier: a
 * purge may have written it meanwhile. Nothing is written about a private scope. Returns whether it
 * was written.
 */
export function writeCover(scope: string, change: (old: CoverEntry | undefined) => CoverEntry | null): boolean {
  if (!keptScope(scope)) return false;
  try {
    const map = { ...readCovers() };
    const next = change(map[scope]);
    if (next) map[scope] = next;
    else delete map[scope];
    const keys = Object.keys(map);
    if (keys.length > LIMIT) {
      keys.sort((a, b) => map[a].at - map[b].at);
      for (const k of keys.slice(0, keys.length - LIMIT)) delete map[k];
    }
    localStorage.setItem(COVERS_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

/** Whether an entry still answers, or the scope is due a lookup. */
export function settled(entry: CoverEntry | undefined, now = Date.now()): boolean {
  if (!entry) return false;
  if (entry.state === 'none') return now - entry.at < NONE_TTL;
  return true;
}
