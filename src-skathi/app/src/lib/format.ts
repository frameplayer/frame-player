/** Pure formatting and path helpers. */

import { plainLine } from './parts';

/** `1:02:03` / `2:03` — hours only when there are any. */
export function formatTime(seconds: number): string {
  let s = seconds;
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

/** The same with milliseconds, to name a single frame. */
export function formatTimeMs(seconds: number): string {
  const ms = Math.floor((Math.max(0, seconds) % 1) * 1000);
  return `${formatTime(seconds)}.${String(ms).padStart(3, '0')}`;
}

/** Last path component. Both separators, because paths arrive from either OS. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** A path before its last name, separator included, and that name: a row that is too narrow cuts the first. */
export function splitPath(path: string): [string, string] {
  const name = /[^\\/]+[\\/]*$/.exec(path);
  return name ? [path.slice(0, name.index), name[0]] : ['', path];
}

/**
 * One spelling of a path, for comparing two of them: case and separators are normalized, for the
 * two sides come from different places (the OS dialog, mpv's `path`, a directory read by the host),
 * and on Windows they disagree about the slash.
 *
 * A string comparison, and not `realpath`: it asks the file system nothing. The host has the same
 * rule (`path_under`); `shared/path-under.txt` pins the two together, and both test suites read it.
 */
export function normalizePath(path: string): string {
  let p = path;
  // A `file:` URL names a file too, and some programs hand one over. Decoded, or
  // `file:///E:/Films/a.mkv` is under no folder.
  const url = /^file:\/\/([^/]*)(.*)$/i.exec(p);
  if (url) {
    const [, host, rest] = url;
    const local = decodeMaybe(rest.replace(/[?#].*$/, ''));
    p = host && host.toLowerCase() !== 'localhost'
      ? `//${host}${local}`
      : local.replace(/^\/([A-Za-z]:)/, '$1');
  }
  p = p.toLowerCase().replace(/\\/g, '/');
  // Windows' own long forms of the same path: `\\?\E:\…` and `\\.\E:\…` are `E:\…`, and
  // `\\?\UNC\host\share` is `\\host\share`. A folder excluded as `E:\` has to cover them.
  p = p.replace(/^\/\/[?.]\/unc\//, '//').replace(/^\/\/[?.]\/(?=[a-z]:)/, '');
  // A doubled separator inside a path is one; the two leading ones of a network path are not.
  return p.slice(0, 2) + p.slice(2).replace(/\/{2,}/g, '/');
}

/**
 * The same file, however the two names were spelled? A wrong answer is silent: the folder queue is
 * simply never built.
 */
export function samePath(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

/**
 * Is `path` inside `root`? On a component boundary, so `/Movies` does not take `/Movies2`: this
 * decides whether a privacy root applies. An empty root, which is what `/` collapses to, matches
 * nothing: "everything is private" is a separate flag.
 */
export function pathUnder(path: string, root: string): boolean {
  const r = normalizePath(root).replace(/\/+$/, '');
  if (r === '') return false;
  const p = normalizePath(path);
  return p === r || p.startsWith(`${r}/`);
}

/** Lower-case extension without the dot; empty for a dotfile or no extension. */
export function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function fileStem(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'frame';
}

/// Percent-decoding that never throws: a lone `%` is legal in a file name.
function decodeMaybe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/// A magnet by what it is, with nothing of where it came from.
function magnetHash(magnet: string): string {
  const hash = /xt=urn:btih:([0-9a-z]+)/i.exec(magnet)?.[1];
  return hash ? `btih:${hash.toLowerCase()}` : 'magnet';
}

/**
 * A file name fit to read, for a list that has only the path; the title mpv reported is always
 * better.
 *
 * A URL loses its query and fragment and is percent-decoded: a torrent's stream has a URL made out
 * of its file's name. A magnet is named by its `dn`, or by its hash, never written out: its
 * trackers may carry the viewer's own key, and a name goes on screen, to a room and to a
 * television.
 */
export function displayName(path: string, local = false): string {
  const trimmed = path.trim();
  if (/^magnet:/i.test(trimmed)) {
    const dn = /[?&]dn=([^&]*)/i.exec(trimmed)?.[1];
    // `+` is a space here; a real plus arrives as %2B.
    return (dn && decodeMaybe(dn.replace(/\+/g, ' ')).trim()) || magnetHash(trimmed);
  }
  // In a file's name on disk `#` and `?` are part of the name (`Show #3.mkv`): `local`.
  const clean = local ? trimmed : trimmed.split(/[?#]/)[0];
  const base = decodeMaybe(baseName(clean));
  const name = base.replace(/\.[^.]+$/, '');
  // Only between non-space characters: a leading dot is not a separator.
  return name.replace(/(?<=\S)\.(?=\S)/g, ' ').trim() || base;
}

/**
 * A link written out for a tooltip on a recents row: a URL percent-decoded; a magnet as its name
 * and its hash, which is what tells two rips of a film apart, without its trackers.
 */
export function readableLink(src: string): string {
  const s = src.trim();
  if (/^magnet:/i.test(s)) {
    const dn = /[?&]dn=([^&]*)/i.exec(s)?.[1];
    const name = dn ? decodeMaybe(dn.replace(/\+/g, ' ')).trim() : '';
    // A tooltip, drawn as text: the separator is a character.
    return plainLine([name, magnetHash(s)]);
  }
  return decodeMaybe(s);
}

export type EpisodeRef = { title: string; season: number; episode: number };

/**
 * Season and episode from a file name, which a subtitle search needs: a title alone can reach a
 * film of the same name.
 *
 * Only unambiguous markers: `1080p`, `2024`, `x264` and `5.1` are numbers in just the places a
 * naive parser would read an episode. `1x03` is bounded by non-digits so that `1920x1080` is not
 * season 20.
 */
const EPISODE_PATTERNS: RegExp[] = [
  // S01E03, s1.e3, S01 E03. The leading boundary keeps it out of a word ending in "s".
  /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]*e(\d{1,3})(?![0-9])/i,
  /(?:^|[^a-z0-9])season[ ._-]*(\d{1,2})[ ._-]*episode[ ._-]*(\d{1,3})(?![0-9])/i,
  /(?:^|[^a-z0-9])сезон[ ._-]*(\d{1,2})[ ._-]*серия[ ._-]*(\d{1,3})(?![0-9])/i,
  // Last: the one with a plausible false positive.
  /(?:^|[^a-z0-9])(\d{1,2})x(\d{1,3})(?![0-9])/i,
];

/** Where a name says which episode it is: the numbers, and the marker's own place in the text. */
export function episodeMarker(
  name: string,
): { season: number; episode: number; index: number; end: number } | null {
  for (const pattern of EPISODE_PATTERNS) {
    const match = pattern.exec(name);
    if (!match) continue;
    const season = Number(match[1]);
    const episode = Number(match[2]);
    // Season 0 is where specials live; episode 0 is not one.
    if (!Number.isFinite(season) || !Number.isFinite(episode) || episode < 1) continue;
    return { season, episode, index: match.index, end: match.index + match[0].length };
  }
  return null;
}

export function parseEpisode(path: string): EpisodeRef | null {
  const base = baseName(path.split(/[?#]/)[0]).replace(/\.[^.]+$/, '');
  const found = episodeMarker(base);
  if (!found) return null;
  // What precedes the marker is the show, and may be empty.
  const title = base
    .slice(0, found.index)
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s\-–—]+$/, '')
    .trim();
  return { title, season: found.season, episode: found.episode };
}

/**
 * Timestamp for an exported frame: the position inside the file, so two frames of one film sort in
 * playback order.
 */
export function shotStamp(seconds: number): string {
  const s = Math.max(0, seconds);
  const pad = (n: number, width = 2) => String(Math.floor(n)).padStart(width, '0');
  return `${pad(s / 3600)}-${pad((s % 3600) / 60)}-${pad(s % 60)}.${pad((s % 1) * 1000, 3)}`;
}

/**
 * A width, in em, that no time of `text`'s shape goes over: every digit counted as the face's
 * widest (Onest's 0.665em; the colon 0.253em, the minus as a digit). Digits are proportional
 * everywhere in version 2, so a box keeps a readout's neighbors still.
 */
export function timeEm(text: string): number {
  let em = 0;
  for (const c of text) em += c === ':' ? 0.26 : 0.67;
  return Math.ceil(em * 100) / 100;
}
