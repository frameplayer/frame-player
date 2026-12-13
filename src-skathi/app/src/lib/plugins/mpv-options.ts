/**
 * What a plugin may say about the film it opens, checked, and written as mpv's options for that one
 * file.
 *
 * A plugin never names an mpv option. It gives an address, headers, a title, a place to start and
 * a choice of tracks; `readOpen` checks each, and `loadOptions` writes the handful of options those
 * become. Every value is written in mpv's length-prefixed form (`%n%…`), where nothing inside a
 * value is syntax, so a title or a header cannot end its option and begin another: mpv has
 * options that write files and run scripts, and none of them is reachable from here.
 *
 * Pure.
 */
import { mayReach, type Access } from './origin';

export interface OpenRequest {
  key: string;
  url: string;
  title: string;
  /** Seconds; 0 for the beginning. */
  startAt: number;
  headers: Record<string, string>;
  /** The audio track by its place among the file's audio tracks, from 1; null for mpv's own choice. */
  audioTrack: number | null;
  /** The subtitle track the same way; `false` for none; null for mpv's own choice. */
  subtitleTrack: number | false | null;
}

const MAX_URL = 4000;
const MAX_HEADERS = 16;
const MAX_HEADER = 2000;
/** The connection's own, and the ones mpv writes itself to read a file in parts. */
const REFUSED = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'range', 'te', 'trailer', 'keep-alive', 'expect', 'icy-metadata']);

const fail = (what: string): never => {
  throw new Error(what);
};

function track(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 999 ? v : null;
}

/** A plugin's `player.open`, checked against what it may reach. Throws the reason in words. */
export function readOpen(args: unknown, access: Access, fallbackTitle: string): OpenRequest {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const key = typeof a.key === 'string' && a.key.length > 0 && a.key.length <= 200 ? a.key : fail('player.open needs a key of 1 to 200 characters');
  const url = typeof a.url === 'string' && a.url.length <= MAX_URL ? a.url : fail('player.open needs an address');
  if (!mayReach(access, url)) fail('the film is not at an address this plugin may reach');
  const title = (typeof a.title === 'string' ? a.title : '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 300) || fallbackTitle;
  const startAt = typeof a.startAt === 'number' && Number.isFinite(a.startAt) && a.startAt > 0 ? Math.min(a.startAt, 1e7) : 0;
  const headers: Record<string, string> = {};
  const given = a.headers && typeof a.headers === 'object' && !Array.isArray(a.headers) ? Object.entries(a.headers as Record<string, unknown>) : [];
  if (given.length > MAX_HEADERS) fail(`no more than ${MAX_HEADERS} headers`);
  for (const [name, value] of given) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || REFUSED.has(name.toLowerCase()) || name.toLowerCase().startsWith('proxy-')) fail(`the header ${name.slice(0, 64)} cannot be set`);
    if (typeof value !== 'string' || value.length > MAX_HEADER || /[\u0000-\u001F\u007F]/.test(value)) fail(`the header ${name} has a value a header cannot carry`);
    headers[name] = value as string;
  }
  return { key, url, title, startAt, headers, audioTrack: track(a.audioTrack), subtitleTrack: a.subtitleTrack === false ? false : track(a.subtitleTrack) };
}

const utf8 = new TextEncoder();

/** A value in mpv's length-prefixed form: `%` its length in bytes `%` the value, taken as it is. */
export function quoted(value: string): string {
  return `%${utf8.encode(value).length}%${value}`;
}

/** Headers as one value of mpv's `http-header-fields`: a list whose separator and escape are `,` and `\`. */
export function headerList(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`.replace(/\\/g, '\\\\').replace(/,/g, '\\,'))
    .join(',');
}

/**
 * mpv's options for the one file, as `loadfile`'s fourth argument takes them (`name=value,…`).
 * `ytdl=no`: the address is the film itself, and a failure to open it must not hand the address,
 * key and all, to yt-dlp to try as a web page.
 */
export function loadOptions(request: OpenRequest): string {
  const options: [string, string][] = [
    ['force-media-title', request.title],
    ['ytdl', 'no'],
  ];
  if (request.startAt >= 1) options.push(['start', request.startAt.toFixed(3)]);
  if (Object.keys(request.headers).length) options.push(['http-header-fields', headerList(request.headers)]);
  if (request.audioTrack !== null) options.push(['aid', String(request.audioTrack)]);
  if (request.subtitleTrack !== null) options.push(['sid', request.subtitleTrack === false ? 'no' : String(request.subtitleTrack)]);
  return options.map(([name, value]) => `${name}=${quoted(value)}`).join(',');
}
