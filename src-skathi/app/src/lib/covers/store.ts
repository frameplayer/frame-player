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
import { foldName, PARSE_VERSION, type ParsedName } from './parse';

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
  /// When this was decided, ms. Named as the other stores' time is, so an additional window's copy
  /// recorded before a clear is judged by it as theirs are (`keepsGuestEntry`, `guest_save.rs`).
  ts: number;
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
  /// A search's "nothing found": the reading of names it was made by (`PARSE_VERSION`); none before 1.
  pv?: number;
}

/// A "nothing found" is looked up again after this long: TMDB adds titles, and a name it did not
/// know last month it may know now.
export const NONE_TTL = 30 * 24 * 3600 * 1000;
/// What TMDB said is read again once it is this old, and let go at `KEPT_MAX`: their terms forbid
/// keeping it for longer than six months (§1.C), here as in the service's own cache. The month
/// between the two is for a machine that was offline.
export const RENEW_AFTER = 150 * 24 * 3600 * 1000;
export const KEPT_MAX = 180 * 24 * 3600 * 1000;
/// How many entries are kept; the oldest go first.
const LIMIT = 600;

/**
 * What a video is looked up as, and filed under (a torrent's file is decided by the caller first,
 * `torrent-scope.ts`, since a pack's files are each their own): a torrent is one title (`torrent:<hash>/`), an
 * episode of a local series is the folder it is in with its series' title, a film is its own file.
 *
 * The folder is the episode's own, a season's folder included, and not the series' folder over it:
 * the scope's folder is what the privacy rules judge the entry by (`identityOf`), so a season's
 * folder that is excluded must take its entry with it, and one that is the only allowed folder must
 * be enough to look its episodes up. A series in several season folders is one lookup per season.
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

/**
 * An entry filed where an older reading of names put it, moved to where it is read now: a series'
 * years once left "The Mentalist 2008" as its title, and its scope (a viewer's "Don't look up", a
 * title found by hand, what was rejected) would be lost with the new title. Into an empty place it
 * moves whole; onto an entry already there, its "Don't look up" and its rejections are kept and the
 * rest goes, so the old place blocks nothing the viewer later takes back. One write, the old place
 * gone in it, so the store's limit counts the pair as one. Nothing about a private scope.
 */
export function adoptFormer(scope: string, former: string): void {
  if (former === scope || !readCovers()[former] || !keptScope(scope) || !keptScope(former)) return;
  rewrite((map) => {
    const old = map[former];
    if (!old) return;
    delete map[former];
    const now = map[scope];
    if (!now) {
      map[scope] = old;
      return;
    }
    const rejected = [...new Set([...(now.rejected ?? []), ...(old.rejected ?? [])])];
    map[scope] = old.state === 'off' ? { ts: Date.now(), state: 'off', ...(rejected.length && { rejected }) } : { ...now, ...(rejected.length && { rejected }) };
  });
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
  return rewrite((map) => {
    const next = change(map[scope]);
    if (next) map[scope] = next;
    else delete map[scope];
  });
}

/** The store changed in one write, its limit applied after the change; whether it was written. */
function rewrite(change: (map: Record<string, CoverEntry>) => void): boolean {
  try {
    const map = { ...readCovers() };
    change(map);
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

/** Whether an entry holds what TMDB said long enough ago to be read again. */
export function dueRenewal(entry: CoverEntry | undefined, now = Date.now()): boolean {
  return (entry?.state === 'match' || entry?.state === 'ask') && !!entry.id && !!entry.kind && now - entry.ts >= RENEW_AFTER;
}

/**
 * Let go of what TMDB said more than `KEPT_MAX` ago. What the viewer decided stays, with the id it
 * was about: which title a file is, so it can be read again, and what it is not.
 */
export function dropOldContent(now = Date.now()): void {
  for (const [scope, e] of Object.entries(readCovers())) {
    if (e.title === undefined || now - e.ts < KEPT_MAX) continue;
    writeCover(scope, (old) => {
      if (!old) return null;
      const { title: _t, year: _y, poster: _p, backdrop: _b, seasons: _s, ...kept } = old;
      return kept;
    });
  }
}

/** Whether an entry still answers, or the scope is due a lookup. */
export function settled(entry: CoverEntry | undefined, now = Date.now()): boolean {
  if (!entry) return false;
  if (entry.state === 'none') {
    // A search that found nothing under an older reading of the name is tried again now: the viewer
    // saying "not this" is not a search, and waits as before.
    if (!entry.rejected?.length && (entry.pv ?? 0) < PARSE_VERSION) return false;
    return now - entry.ts < NONE_TTL;
  }
  return !dueRenewal(entry, now);
}
