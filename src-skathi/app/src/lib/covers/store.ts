/**
 * What the cover lookup found, one entry per thing looked up, in `frameplayer.covers`. It names what was
 * watched as plainly as a position does, so it is one of the history's `IDENTIFIED_STORES`: clearing the
 * history empties it, excluding a folder or forgetting a torrent takes what it holds about them, and nothing
 * private is written to it.
 *
 * No picture is kept, only TMDB's paths.
 */

import { normalizePath } from '../format';
import { COVERS_KEY, history, isPrivatePath } from '../history.svelte';
import { torrentFolderKey } from '../source';
import { foldName, PARSE_VERSION, type ParsedName } from './parse';

export interface KeptEpisode {
  n: number;
  name: string;
  /// `YYYY-MM-DD`, or null while TMDB has no date.
  air: string | null;
  /// Minutes.
  rt: number | null;
}

export interface CoverEntry {
  /// When this was decided, ms. Named as the other stores' time is: an additional window's copy recorded
  /// before a clear is judged by it (`keepsGuestEntry`, `guest_save.rs`).
  ts: number;
  /// `match`: shown. `ask`: offered as a question on the card. `none`: looked up and nothing taken. `off`: the
  /// viewer said not to look this one up.
  state: 'match' | 'ask' | 'none' | 'off';
  kind?: 'movie' | 'tv';
  id?: number;
  title?: string;
  year?: number | null;
  poster?: string | null;
  backdrop?: string | null;
  /// The title's IMDb id, null when it has none; absent in an entry kept before it was asked for.
  imdb?: string | null;
  /// The series of an episode numbered through it: its poster, no season.
  posterOnly?: boolean;
  /// An id the release, a `.nfo` or a subtitle hash named, or the viewer's own choice.
  sure?: boolean;
  /// `kind:id` of what the viewer said this is not.
  rejected?: string[];
  /// The episodes of the seasons asked for, by season number.
  seasons?: Record<string, KeptEpisode[]>;
  /// Of a "nothing found": the reading of names it was made by (`PARSE_VERSION`); none before 1.
  pv?: number;
}

/// TMDB adds titles, so a "nothing found" is looked up again.
export const NONE_TTL = 30 * 24 * 3600 * 1000;
/// What TMDB said is read again once it is this old, and let go at `KEPT_MAX`: their terms forbid keeping it
/// longer than six months (§1.C). The month between the two is for a machine that was offline.
export const RENEW_AFTER = 150 * 24 * 3600 * 1000;
export const KEPT_MAX = 180 * 24 * 3600 * 1000;
/// The oldest go first.
const LIMIT = 600;

/**
 * What a video is looked up as, and filed under: a torrent is one title (`torrent:<hash>/`; a pack's files
 * are decided first, by `torrent-scope.ts`), an episode of a local series is its folder with its series'
 * title, a film is its own file.
 *
 * The folder is the episode's own, a season's included, not the series' over it: the privacy rules judge the
 * entry by it (`identityOf`), so an excluded season's folder must take its entry with it, and one that is the
 * only allowed folder must be enough to look its episodes up.
 */
export function scopeOf(source: { id: string; path: string }, parsed: ParsedName | null, folders: readonly string[]): string {
  const torrent = /^torrent:([0-9a-f]{40})\//i.exec(source.id);
  if (torrent) return torrentFolderKey(torrent[1]);
  if (parsed?.tv && folders.length && /^(?:[a-z]:[\\/]|[\\/])/i.test(source.path)) {
    const root = source.path.slice(0, Math.max(source.path.lastIndexOf('/'), source.path.lastIndexOf('\\')));
    if (root) return `${normalizePath(root)}\n${foldName(parsed.title)}`;
  }
  return source.id;
}

/** For the privacy rules: the part before the title. */
export function identityOf(scope: string): string {
  return scope.split('\n')[0];
}

let cached: { raw: string | null; map: Record<string, CoverEntry> } = { raw: null, map: {} };

/** Read again only when the stored text changed (a purge writes it too). */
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

export function keptScope(scope: string): boolean {
  return history.prefs.enabled && !isPrivatePath(identityOf(scope));
}

/**
 * Changes one entry (`null` removes it) against the store as it is now: a purge may have written it
 * meanwhile. Nothing is written about a private scope. Returns whether it was written.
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
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - LIMIT)) delete map[k];
    }
    localStorage.setItem(COVERS_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function dueRenewal(entry: CoverEntry | undefined, now = Date.now()): boolean {
  return (entry?.state === 'match' || entry?.state === 'ask') && !!entry.id && !!entry.kind && now - entry.ts >= RENEW_AFTER;
}

/**
 * What the viewer decided stays, with the id it was about: which title a file is, so it can be read again,
 * and what it is not.
 */
export function dropOldContent(now = Date.now()): void {
  for (const [scope, e] of Object.entries(readCovers())) {
    if (e.title === undefined || now - e.ts < KEPT_MAX) continue;
    writeCover(scope, (old) => {
      if (!old) return null;
      const { title: _t, year: _y, poster: _p, backdrop: _b, seasons: _s, imdb: _i, ...kept } = old;
      return kept;
    });
  }
}

/** Whether an entry still answers, or the scope is due a lookup. */
export function settled(entry: CoverEntry | undefined, now = Date.now()): boolean {
  if (!entry) return false;
  if (entry.state === 'none') {
    // Made by an older reading of the name: tried again now. The viewer's "not this" is not a search, and
    // waits.
    if (!entry.rejected?.length && (entry.pv ?? 0) < PARSE_VERSION) return false;
    return now - entry.ts < NONE_TTL;
  }
  return !dueRenewal(entry, now);
}
