/**
 * What a plugin may say about the film it opens, checked, and written as mpv's options for that one
 * file.
 *
 * A plugin never names an mpv option. It gives an address, headers, a title, a place to start and a
 * choice of tracks; `readOpen` checks each, and `loadOptions` writes the few options those become.
 * Every value is written in mpv's length-prefixed form (`%n%…`), where nothing inside a value is
 * syntax, so a title or a header cannot end its option and begin another: mpv has options that
 * write files and run scripts, and none of them is reachable from here.
 *
 * Pure.
 */
import { playerLoads, originOf, type Access } from './origin';
import { pluginRef, referable, type FilmId, type FilmIds, type FilmVariant, type TrackChoice } from './sources';
import type { ServiceRecord } from './resume-decision';

export interface OpenRequest {
  key: string;
  source: string;
  group: string;
  url: string;
  title: string;
  headers: Record<string, string>;
  startAt: number | null;
  resume: ServiceRecord | null;
  audio: TrackChoice | null;
  subtitle: TrackChoice | null;
  /** Subtitle files beside the film (a server's `.srt` and `.ass`), each at an address the plugin may reach. */
  subtitles: SubtitleFile[];
  /** The service's chapters, for a stream that carries none of its own (a transcoded one). */
  chapters: FilmChapter[];
  /** Where the service says the opening and the closing credits are: what the Skip button offers. */
  skip: FilmSkip;
  /** Which title it is in the public catalogs (`skip-databases.svelte.ts`); null when the plugin named none. */
  ids: FilmIds | null;
  /** The season around it, by keys (`Film.episodes`, or `previous` and `next`); null when the plugin named none. */
  queue: FilmQueue | null;
  /** The film in other sounds, subtitles or cuts its service keeps as streams of their own, for the two track menus. */
  variants: FilmVariant[];
  /** Which of them this stream is. */
  variant: string | null;
  /** The key and the source may be given to the others of a room, who have the plugin too. */
  shareable: boolean;
}

/** One film of a plugin's queue: its key, never its address, which is asked for just before it plays. */
export interface QueuedFilm {
  key: string;
  title: string;
}

/** The films around the one opened, in the season's order, and where the opened one stands among them. */
export interface FilmQueue {
  films: QueuedFilm[];
  at: number;
}

export interface SubtitleFile {
  url: string;
  title: string;
  lang: string;
}

export interface FilmChapter {
  /** Seconds. */
  start: number;
  title: string;
}

export interface Span {
  start: number;
  end: number;
}

export interface FilmSkip {
  intro?: Span;
  credits?: Span;
}

const MAX_URL = 4000;
const MAX_HEADERS = 16;
const MAX_HEADER = 4000;
const MAX_NAME = 200;
/** A server lists every subtitle file it has beside a film: a release may carry dozens of languages. */
const MAX_SUBTITLES = 32;
const MAX_CHAPTERS = 500;
/** A popular film has a few dozen translations; a menu of more is not one to choose from. */
const MAX_VARIANTS = 64;
/** A season of a daily show with room to spare. mpv is given a part of it (`queuePluginFilms`); the kit is told the number (`runtime.svelte.ts`). */
export const MAX_EPISODES = 5000;
/** The connection's own, and the ones mpv writes itself to read a file in parts. */
const REFUSED = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'range', 'te', 'trailer', 'keep-alive', 'expect', 'icy-metadata']);

const fail = (what: string): never => {
  throw new Error(`player.open: ${what}`);
};

export const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Controls, line breaks, what turns the direction of a line, and what is not seen at all (a tag, a zero-width space). The joiners of emoji and of Persian stay. */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

/** One line of text as the player shows it: no control or direction-changing characters, cut to `max`. */
export function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // Cut before the replacements (a megabyte of text is not walked), and again after, by whole characters.
  const text = v.slice(0, max * 4).replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, max).join('').replace(/\p{Cs}/gu, '');
}

function name(v: unknown, what: string): string {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > MAX_NAME || /\p{Cc}/u.test(v) || !referable(v)) return fail(`${what} is up to ${MAX_NAME} characters of text`);
  return v;
}

const seconds = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 1e7) : null);

/** A stretch of the film in seconds, or null when it is not one. */
function span(v: unknown): Span | null {
  const o = asObject(v);
  const start = seconds(o.start);
  const end = seconds(o.end);
  return start !== null && end !== null && end > start ? { start, end } : null;
}

function subtitleFiles(v: unknown, access: Access): SubtitleFile[] {
  const files = v === undefined ? [] : Array.isArray(v) ? v : fail('subtitles is a list');
  if (files.length > MAX_SUBTITLES) fail(`no more than ${MAX_SUBTITLES} subtitle files`);
  return files.map((file) => {
    const o = asObject(file);
    const at = typeof o.url === 'string' && o.url.length <= MAX_URL ? o.url.trim() : fail('a subtitle file needs an address');
    if (!playerLoads(access, at)) fail('a subtitle file is not at an address this plugin may reach');
    return { url: new URL(at).href, title: cleanLine(o.title, 200), lang: cleanLine(o.lang, 35) };
  });
}

function chapterList(v: unknown): FilmChapter[] {
  const list = v === undefined ? [] : Array.isArray(v) ? v : fail('chapters is a list');
  if (list.length > MAX_CHAPTERS) fail(`no more than ${MAX_CHAPTERS} chapters`);
  const chapters = list.map((c) => {
    const o = asObject(c);
    const start = seconds(o.start);
    return start === null ? fail('a chapter needs a start in seconds') : { start, title: cleanLine(o.title, 200) };
  });
  // In the order of the film, one to a moment.
  return chapters.sort((a, b) => a.start - b.start).filter((c, i, all) => i === 0 || c.start !== all[i - 1].start);
}

function skipOf(v: unknown): FilmSkip {
  const o = asObject(v);
  const intro = span(o.intro);
  const credits = span(o.credits);
  return { ...(intro ? { intro } : {}), ...(credits ? { credits } : {}) };
}

/** The ids that are ids; the rest is left out, since nothing here is worth refusing a film for. */
function idsOf(v: unknown): FilmIds | null {
  const o = asObject(v);
  const ids: FilmIds = {};
  for (const k of ['mal', 'anilist', 'anidb', 'tmdb'] as const) {
    const n = o[k];
    if (typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 2 ** 31) ids[k] = n;
  }
  if (typeof o.imdb === 'string' && /^tt\d{1,12}$/.test(o.imdb)) ids.imdb = o.imdb;
  if (!Object.keys(ids).length) return null;
  for (const [k, least] of [['season', 0], ['episode', 1]] as const) {
    const n = o[k];
    if (n === undefined || n === null) continue;
    // An episode the plugin names wrongly is not a film: nothing is known then.
    if (typeof n !== 'number' || !Number.isInteger(n) || n < least || n > 100_000) return null;
    ids[k] = n;
  }
  return ids;
}

function variantList(v: unknown): FilmVariant[] {
  const list = v === undefined || v === null ? [] : Array.isArray(v) ? v : fail('variants is a list');
  if (list.length > MAX_VARIANTS) fail(`no more than ${MAX_VARIANTS} variants`);
  const seen = new Set<string>();
  let clean = false;
  return list
    .map((e) => {
      const o = asObject(e);
      const id = name(o.id, "a variant's id") || fail('a variant needs an id');
      const lang = cleanLine(o.lang, 35);
      // A kind this player does not know is the audio menu's, as every kind was before there were two.
      return { id, label: cleanLine(o.label, 200) || lang || id, ...(lang ? { lang } : {}), ...(o.kind === 'subtitle' ? { kind: 'subtitle' as const } : {}), ...(o.off === true ? { off: true as const } : {}) };
    })
    .filter((one) => !seen.has(one.id) && !!seen.add(one.id))
    // One stream stands for Off, the first that says so.
    .map(({ off, ...one }) => (off && !clean && (clean = true) ? { ...one, off } : one));
}

function queued(v: unknown, what: string): QueuedFilm {
  const o = asObject(v);
  const key = name(o.key, `${what}'s key`) || fail(`${what} needs a key`);
  return { key, title: cleanLine(o.title, 300) };
}

/**
 * The season around the film: `episodes` when it holds the film's own key, else `previous` and `next`. Keys only:
 * an address in them would be kept and played after it expired. A key named twice is queued once.
 */
export function queueOf(a: Record<string, unknown>, key: string, title: string): FilmQueue | null {
  if (a.episodes !== undefined) {
    const list = Array.isArray(a.episodes) ? a.episodes : fail('episodes is a list');
    if (list.length > MAX_EPISODES) fail(`no more than ${MAX_EPISODES} episodes`);
    const seen = new Set<string>();
    const films = list.map((e) => queued(e, 'an episode')).filter((f) => !seen.has(f.key) && !!seen.add(f.key));
    const at = films.findIndex((f) => f.key === key);
    if (at >= 0 && films.length > 1) {
      films[at] = { key, title: films[at].title || title };
      return { films, at };
    }
  }
  const previous = a.previous === undefined || a.previous === null ? null : queued(a.previous, 'previous');
  const next = a.next === undefined || a.next === null ? null : queued(a.next, 'next');
  const films = [...(previous && previous.key !== key ? [previous] : []), { key, title }, ...(next && next.key !== key && next.key !== previous?.key ? [next] : [])];
  return films.length > 1 ? { films, at: films.findIndex((f) => f.key === key) } : null;
}

/** The season a film plays in: its own, or the last one when that holds its key. */
export function seasonOf(
  film: { plugin: string; source: string; key: string },
  own: FilmQueue | null,
  last: { plugin: string; source: string; films: QueuedFilm[] } | null,
): FilmQueue | null {
  if (own) return own;
  if (!last || last.plugin !== film.plugin || last.source !== film.source) return null;
  const at = last.films.findIndex((f) => f.key === film.key);
  return at >= 0 ? { films: last.films, at } : null;
}

/**
 * mpv's queue for a season: the film playing at its own address (`url`, the opening's), every other one by its
 * reference, with the name it is shown under. No address of another episode is in it.
 */
export function seasonEntries(film: FilmId, url: string, season: FilmQueue): { path: string; title: string }[] {
  return season.films.map((f, i) => ({
    path: i === season.at ? url : pluginRef({ plugin: film.plugin, source: film.source, key: f.key }),
    title: f.title || f.key,
  }));
}

function track(v: unknown, none: boolean): TrackChoice | null {
  if (v === false) return none ? false : null;
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= 999 ? v : null;
  const o = asObject(v);
  const lang = cleanLine(o.lang, 35);
  const title = cleanLine(o.title, 200);
  return lang || title ? { ...(lang ? { lang } : {}), ...(title ? { title } : {}) } : null;
}

/** A plugin's `player.open`, checked against what it may reach. Throws the reason in words. */
export function readOpen(args: unknown, access: Access, fallbackTitle: string): OpenRequest {
  const a = asObject(args);
  const key = name(a.key, 'the key') || fail('the film needs a key');
  const source = name(a.source, 'the source');
  const group = name(a.group, 'the group');
  const url = typeof a.url === 'string' && a.url.length <= MAX_URL ? a.url.trim() : fail('the film needs an address');
  if (!playerLoads(access, url)) fail('the film is not at an address this plugin may reach');
  const headers: Record<string, string> = {};
  const given = Object.entries(asObject(a.headers));
  if (given.length > MAX_HEADERS) fail(`no more than ${MAX_HEADERS} headers`);
  const seen = new Set<string>();
  for (const [header, value] of given) {
    const low = header.toLowerCase();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(header) || REFUSED.has(low) || low.startsWith('proxy-') || seen.has(low)) fail(`the header ${cleanLine(header, 64)} cannot be set`);
    if (typeof value !== 'string' || value.length > MAX_HEADER || /[\p{Cc}]|\\$/u.test(value)) fail(`the header ${header} has a value a header cannot carry`);
    seen.add(low);
    headers[header] = value as string;
  }
  const title = cleanLine(a.title, 300) || fallbackTitle;
  const r = asObject(a.resume);
  const position = seconds(r.position);
  const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? r.updatedAt : null;
  return {
    key,
    source,
    group,
    // As the parser writes it, which is how mpv's own report of the path has to match.
    url: new URL(url).href,
    title,
    headers,
    startAt: seconds(a.startAt),
    resume: position === null ? null : { position, updatedAt },
    audio: track(a.audio, false),
    subtitle: track(a.subtitle, true),
    subtitles: subtitleFiles(a.subtitles, access),
    chapters: chapterList(a.chapters),
    skip: skipOf(a.skip),
    ids: idsOf(a.ids),
    queue: queueOf(a, key, title),
    variants: variantList(a.variants),
    variant: name(a.variant, 'the variant') || null,
    shareable: a.shareable === true,
  };
}

/**
 * The address mpv is given for one the plugin may reach. An `https` origin whose certificate the viewer
 * accepted (`pins`) is written as `http:` with its port: the gate sees the pin for the `https` origin of the same
 * host and port, connects itself and holds the server to it (`plugins/pin.rs`), so mpv is never told to check
 * nothing. The plain hop is the loopback alone.
 */
export function mpvAddress(url: string, pins: Readonly<Record<string, readonly string[]>> | undefined): string {
  const origin = originOf(url);
  if (!origin?.startsWith('https:') || !pins?.[origin]?.length) return url;
  const plain = new URL(url);
  const port = plain.port || '443';
  plain.protocol = 'http:';
  plain.port = port;
  return plain.href;
}

/**
 * The addresses besides its own that a film may be sent on to: what the plugin declared by name
 * (for the player alone, too), and what the viewer granted. The names under a wildcard are not known before they are asked for.
 */
export function addressesOf(access: Access): string[] {
  const declared = [...new Set([...access.hosts, ...(access.media ?? [])])].filter((host) => !host.includes('*')).map((host) => (host.startsWith('http://') ? host : `https://${host}`));
  return [...declared, ...access.origins].map((origin) => `${origin}/`);
}

const utf8 = new TextEncoder();

/** A value in mpv's length-prefixed form: `%` its length in bytes `%` the value, taken as it is. */
export function quoted(value: string): string {
  return `%${utf8.encode(value).length}%${value}`;
}

/**
 * Headers as one value of mpv's `http-header-fields`: a list parted by `,`, where `\,` is a comma of a value.
 * A backslash anywhere else is itself and is not doubled; one at a value's end would take the separator with
 * it and cannot be written, so `readOpen` refuses it.
 */
export function headerList(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([header, value]) => listed(`${header}: ${value}`))
    .join(',');
}

const listed = (value: string): string => value.replace(/,/g, '\\,');

/** A header's value in each way mpv writes it to its log: as sent, as the option has it, and that inside the quotes of a command's argument. */
export function loggedForms(value: string): string[] {
  return [value, listed(value), JSON.stringify(listed(value)).slice(1, -1)];
}

/** What FFmpeg may open for a plugin's film: the network's own, and a key or a segment written in the playlist itself. */
const PROTOCOLS = 'http,https,httpproxy,tcp,tls,crypto,data';

/**
 * mpv's options for the one file, as `loadfile`'s fourth argument takes them (`name=value,…`).
 *
 * `ytdl=no`: the address is the film itself, and a failure to open it must not hand the address,
 * key and all, to yt-dlp to try as a web page.
 *
 * `proxy` is the host's (`plugins::gate`): the check of the address in `readOpen` says nothing of
 * where a redirect leads or what a playlist of segments names, and there every request is asked of
 * the plugin's record. `demuxer=lavf` keeps the answer a film: mpv's own readers take a text for a list
 * of other files (`#EXTM3U`, `.cue`, an edit list), each of which would be opened as the viewer's, without
 * any of these options. FFmpeg reads a Matroska file as well as mpv does.
 *
 * `cookies` is the host's too (`film_cookies`), an address mpv reads its `cookies-file` from: each with
 * its own host and path, where a `Cookie` among the headers would go along to wherever a redirect leads.
 * The plugin's own headers do go along, to every address it may reach.
 *
 * What the viewer's mpv.conf sends with every request is not this plugin's to have: the headers and the
 * options of FFmpeg's reader (which may hold headers, and win over ours) are always undone, and so is the
 * switch of the cookies. No headers is `-clr`: the list written empty is one empty header, and its blank
 * line ends the request before `Proxy-Authorization`, so the gate refuses the film. Their `referrer` is
 * undone where the file is opened (`loadFiles`), and only when there is one: written empty it is sent as
 * an empty header.
 *
 * The place to start is not here: the player sets it
 * for every file the same way (`prepareResume`), knob and all. A track asked for by words is found
 * once mpv has read the file (`tracks.svelte.ts`).
 */
export function loadOptions(request: OpenRequest, proxy: string, cookies: string | null): string {
  const headers = headerList(request.headers);
  const options: [string, string][] = [
    ['force-media-title', request.title],
    ['ytdl', 'no'],
    ['http-proxy', proxy],
    ['demuxer', 'lavf'],
    ['demuxer-lavf-o', `protocol_whitelist=${quoted(PROTOCOLS)}`],
    ['tls-verify', 'yes'],
    ['stream-lavf-o', ''],
    headers ? ['http-header-fields', headers] : ['http-header-fields-clr', ''],
    ['cookies', cookies ? 'yes' : 'no'],
  ];
  if (cookies) options.push(['cookies-file', cookies]);
  if (typeof request.audio === 'number') options.push(['aid', String(request.audio)]);
  if (request.subtitle === false) options.push(['sid', 'no']);
  else if (typeof request.subtitle === 'number') options.push(['sid', String(request.subtitle)]);
  return options.map(([option, value]) => `${option}=${quoted(value)}`).join(',');
}
