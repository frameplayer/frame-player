/**
 * What a file's name says it is (a title, a year, a season and an episode), and whether the name is worth
 * asking about at all. Pure.
 *
 * **Restraint is the design**, as for `parseEpisode`: a number in a release name is far more often a
 * resolution, a codec or a channel layout than an episode, and a cover for the wrong film is worse than none.
 * A title is what stands before the first thing that is clearly not one, and an episode number without a
 * marker is read only where nothing else could be meant (`Show - 137`, a file named `03` in a season's
 * folder).
 */

import { episodeMarker } from '../format';

export interface ParsedName {
  /// As the name spells it, cleaned: what is searched for.
  title: string;
  year: number | null;
  season: number | null;
  /// In no name: the first was taken for want of one.
  guessed?: true;
  episode: number | null;
  /// Numbered through the whole series (`[Group] Show - 137`), as anime releases are: the series can be found,
  /// the season cannot.
  absolute: number | null;
  tv: boolean;
}

/** The words that say "not the film itself", matched whole in the folded name. */
const MARKERS = [
  'sample',
  'trailer',
  'teaser',
  'bench',
  'benchmark',
  'test',
  'demo',
  'featurette',
  'featurettes',
  'extras',
  'bonus',
  'promo',
  'behind the scenes',
  'deleted scenes',
  'deleted scene',
  'making of',
  'interview',
  'трейлер',
  'тизер',
  'сэмпл',
  'семпл',
  'тест',
  'демо',
  'бонус',
  'допы',
  'доп материалы',
  'дополнительные материалы',
  'за кадром',
  'удаленные сцены',
  'удалённые сцены',
  'фильм о фильме',
  'интервью',
];

const CAMERA = /^(?:img|dsc|dscf|dscn|mvi|vid|pxl|mov|gopr|gp|gh|gx|dji|cimg|mah|sam|wp|video)[_ -]?\d{2,}/i;
const SCREEN = /(?:^|[^\p{L}])(?:screen ?recording|screencast|screen ?shot|запись экрана|снимок экрана|whatsapp video|bildschirmaufnahme)(?![\p{L}])/iu;

/// About the copy, not the work: the title ends before the first of them.
const TECH = new Set([
  '480p', '540p', '576p', '720p', '1080p', '1080i', '1440p', '2160p', '4320p', '4k', '8k', 'uhd', 'fhd', 'hd', 'sd',
  'x264', 'x265', 'h264', 'h265', 'h 264', 'h 265', 'hevc', 'avc', 'av1', 'vp9', 'xvid', 'divx', '10bit', '8bit', '12bit', 'hi10p',
  'hdr', 'hdr10', 'hdr10+', 'hdr10plus', 'dv', 'dovi', 'dolby', 'vision', 'sdr', 'hlg', 'imax',
  'bluray', 'blu', 'bdrip', 'brrip', 'bdremux', 'remux', 'webrip', 'web', 'webdl', 'web-dl', 'hdtv', 'hdtvrip', 'dvdrip', 'dvd', 'dvd5', 'dvd9', 'hdrip', 'camrip', 'cam', 'ts', 'tc', 'telesync', 'satrip', 'iptvrip', 'amzn', 'nf', 'dsnp', 'hmax', 'atvp', 'hulu',
  'aac', 'ac3', 'eac3', 'dts', 'dts-hd', 'truehd', 'atmos', 'flac', 'mp3', 'opus', 'ddp', 'dd', 'ddp5', 'dd5', 'lpcm',
  'proper', 'repack', 'rerip', 'extended', 'unrated', 'remastered', 'uncut', 'directors', 'theatrical', 'limited', 'internal', 'complete',
  'multi', 'dual', 'dub', 'dubbed', 'sub', 'subs', 'subbed', 'rus', 'eng', 'ukr', 'jap', 'jpn', 'ita', 'fre', 'ger', 'esp', 'mvo', 'dvo', 'avo', 'vo',
  'itunes', 'open matte', 'hybrid',
]);

/// As `recents.ts` reads one.
const SEASON_FOLDER = /^(?:(?:season|series|сезон|s)[ ._-]*(\d{1,2})|(\d{1,2})[ ._-]*(?:season|сезон)|第\s*(\d{1,2})\s*季)$/i;
/// A season alone in a name, as a season's torrent spells it: `Show.S03.1080p`, `Show Season 3`.
const SEASON_ONLY = /(?:^|[^a-z0-9])(?:s(\d{1,2})(?![0-9]|e\d)|season[ ._-]*(\d{1,2})|сезон[ ._-]*(\d{1,2}))(?![0-9])/i;
/// An episode number with nothing else to mean: `Show - 137`, `Show Ep 12`, `Серия 5`.
const ABSOLUTE = /(?:\s[-–—]\s*|(?:^|\s)(?:ep|episode|эпизод|серия|e)\.?\s*)(\d{1,4})(?:v\d)?(?=\s|$|[[(])/i;
/// A name that is only an episode number: `03`, `E03`, `Episode 3`, `Серия 3`.
const BARE_EPISODE = /^(?:e|ep|episode|серия|эпизод)?[ ._-]*(\d{1,3})$/i;
const YEAR = /(?:^|[^0-9a-zа-я])((?:19|20)\d{2})(?![0-9a-zа-я])/gi;
/// The years a series ran, as a whole series' release names them: `Show 2008-2015`, `Show (2008–2015)`.
const YEARS = /(?:^|[^0-9a-zа-я])((?:19|20)\d{2}) ?[-–—] ?((?:19|20)\d{2})(?![0-9a-zа-я])/i;

/**
 * Raised whenever a change here makes a name read as a different title: a "nothing found" of an older reading
 * is looked up again at once rather than after `NONE_TTL` (`settled`, `store.ts`).
 */
export const PARSE_VERSION = 1;

export function foldName(s: string): string {
  return s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .normalize('NFC');
}

/** `bare`: a name with no extension (a torrent's). */
function stemOf(name: string, bare = false): string {
  // A query and a fragment only end a URL: `#` and `?` are letters of a file's or a torrent's name.
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(name);
  const clean = url ? name.split(/[?#]/)[0] : name;
  const base = clean.slice(Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\')) + 1);
  // Only a URL's name is percent-encoded: `%20` in a file's name is its own text.
  let decoded = base;
  if (url) {
    try {
      decoded = decodeURIComponent(base);
    } catch {
      // as it is
    }
  }
  return !bare && /\.[a-z0-9]{2,4}$/i.test(decoded) ? decoded.replace(/\.[^.]+$/, '') : decoded;
}

/** Nearest first; none for a URL. */
export function foldersOf(path: string): string[] {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return [];
  const parts = path.split(/[\\/]+/).filter(Boolean);
  parts.pop();
  return parts.reverse();
}

/** Separators as spaces, group tags and bracketed tags out. */
function spaced(s: string): string {
  return s
    .replace(/^(?:\s*\[[^\]]*\]\s*)+/, ' ')
    .replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** In a spaced name; -1 for none. */
function techAt(s: string): number {
  const words = s.split(' ');
  let at = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i].toLowerCase().replace(/[()]/g, '');
    const two = i + 1 < words.length ? `${w} ${words[i + 1].toLowerCase()}` : '';
    // The first word is the title's whatever it looks like: `Dune 4K` and `4K Wonder` alike.
    if (i > 0 && (TECH.has(w) || TECH.has(two) || /^\d{3,4}p$/.test(w) || /^(?:dd|ddp|dts|aac)\d/.test(w) || /^\d\.\d$/.test(words[i]))) return at;
    at += words[i].length + 1;
  }
  return -1;
}

/**
 * The year in a spaced name, and where it stands; a year that opens the name is a title (`1917`). Two years
 * joined by a dash are the years a series ran (`run`): the first is its year, as TMDB dates a series by its
 * first episode.
 */
function yearIn(s: string, runs = true): { year: number; at: number; run: boolean } | null {
  const years = runs ? YEARS.exec(s) : null;
  if (years) {
    const at = years.index + years[0].indexOf(years[1]);
    const [from, to] = [Number(years[1]), Number(years[2])];
    if (at > 0 && to >= from && to <= new Date().getFullYear() + 1) return { year: from, at, run: true };
  }
  let found: { year: number; at: number; run: boolean } | null = null;
  for (const m of s.matchAll(YEAR)) {
    const at = (m.index ?? 0) + m[0].indexOf(m[1]);
    if (at === 0) continue;
    const year = Number(m[1]);
    if (year > new Date().getFullYear() + 1) continue;
    found = { year, at, run: false };
  }
  return found;
}

function tidy(s: string): string {
  return s
    .replace(/\(\s*\)/g, ' ')
    .replace(/[([]+\s*$/, '')
    .replace(/^[\s\-–—:,]+|[\s\-–—:,(]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleBefore(s: string, cuts: number[]): string {
  const at = Math.min(...cuts.filter((c) => c >= 0), s.length);
  return tidy(s.slice(0, at));
}

function seasonOfFolder(folder: string): number | null {
  const m = SEASON_FOLDER.exec(spaced(folder));
  if (!m) return null;
  return Number(m[1] ?? m[2] ?? m[3]);
}

/** One name without its folders. `title` may be empty: a name that opens with its episode marker. */
function parseOne(raw: string, runs = true): ParsedName {
  const s = spaced(raw);
  const marker = episodeMarker(s);
  const year = yearIn(s, runs);
  const tech = techAt(s);
  if (marker) {
    return {
      title: titleBefore(s, [marker.index, year?.at ?? -1, tech]),
      year: year && year.at < marker.index ? year.year : null,
      season: marker.season,
      episode: marker.episode,
      absolute: null,
      tv: true,
    };
  }
  const season = SEASON_ONLY.exec(s);
  if (season) {
    const at = season.index + (season[0].length - season[0].trimStart().length);
    return {
      title: titleBefore(s, [at, year?.at ?? -1, tech]),
      year: year && year.at < at ? year.year : null,
      season: Number(season[1] ?? season[2] ?? season[3]),
      episode: null,
      absolute: null,
      tv: true,
    };
  }
  const bare = BARE_EPISODE.exec(s);
  if (bare) return { title: '', year: null, season: null, episode: Number(bare[1]), absolute: null, tv: true };
  // Before the technical words, or `[Group] Show - 137 [1080p]` would read 1080 as the episode.
  const head = tech >= 0 ? s.slice(0, tech) : s;
  const absolute = ABSOLUTE.exec(head);
  if (absolute && !year && Number(absolute[1]) > 0) {
    return { title: tidy(head.slice(0, absolute.index)), year: null, season: null, episode: null, absolute: Number(absolute[1]), tv: true };
  }
  return { title: titleBefore(s, [year?.at ?? -1, tech]), year: year?.year ?? null, season: null, episode: null, absolute: null, tv: !!year?.run };
}

/**
 * What a video's name says it is, its folders read where the name says too little: `03.mkv` in `Show/Season
 * 2/`. `folders` are nearest first (`foldersOf`), and a torrent's name stands in for its folder. Null when no
 * title can be read.
 */
export function parseName(
  name: string,
  folders: readonly string[] = [],
  /// `formerYears`: the last of a series' years taken as the year and the first left in the title, only to
  /// find where an entry was filed then (`Subject.former`, `covers.svelte.ts`).
  opts: { bare?: boolean; formerYears?: boolean } = {},
): ParsedName | null {
  const runs = !opts.formerYears;
  const own = parseOne(stemOf(name, opts.bare), runs);
  let season = own.season;
  let title = own.title;
  let year = own.year;
  let rest = [...folders];
  // A season's folder says the season and hands the title to the folder over it.
  const folderSeason = rest.length ? seasonOfFolder(rest[0]) : null;
  if (folderSeason !== null) {
    season ??= folderSeason;
    rest = rest.slice(1);
  }
  if (!title) {
    for (const folder of rest.slice(0, 2)) {
      const up = parseOne(folder, runs);
      if (up.title) {
        title = up.title;
        year ??= up.year;
        season ??= up.season;
        break;
      }
    }
  }
  if (!title) return null;
  const tv = own.tv || folderSeason !== null;
  // No season, in a series' folder: the first's, since a single-season show keeps its files loose.
  const guessed = tv && own.episode !== null && season === null;
  if (guessed) season = 1;
  return { title, year, season, ...(guessed && { guessed }), episode: own.episode, absolute: own.absolute, tv };
}

export type SkipReason = 'link' | 'audio' | 'private' | 'marker' | 'camera' | 'short' | 'thin';

/**
 * Why a video's name is not worth asking about, or null when it is. Nothing is sent for any of these.
 * `private` is the caller's privacy decision, the history switched off included.
 */
export function skipReason(arg: {
  path: string;
  /// The name has no extension (a torrent's own name).
  bare?: boolean;
  folders: readonly string[];
  /// Seconds; 0 when not known.
  dur: number;
  parsed: ParsedName | null;
  link: boolean;
  audio: boolean;
  private: boolean;
}): SkipReason | null {
  if (arg.link) return 'link';
  if (arg.audio) return 'audio';
  if (arg.private) return 'private';
  const stem = stemOf(arg.path, arg.bare);
  // Brackets opened, not dropped: `Dune.2021.[sample]` is a sample as surely as `Dune.2021.sample`.
  const words = ` ${foldName(spaced(stem.replace(/[[\]{}]/g, ' '))).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const near = arg.folders.slice(0, 2).map((f) => ` ${foldName(spaced(f.replace(/[[\]{}]/g, ' '))).replace(/[^\p{L}\p{N}]+/gu, ' ')} `);
  if (MARKERS.some((m) => words.includes(` ${m} `) || near.some((f) => f.trim() === m))) return 'marker';
  if (CAMERA.test(stem.trim()) || SCREEN.test(stem)) return 'camera';
  const p = arg.parsed;
  if (!p) return 'thin';
  if (arg.dur > 0 && arg.dur < 20 * 60 && p.episode === null && p.absolute === null && p.year === null) return 'short';
  const letters = p.title.replace(/[^\p{L}]/gu, '');
  // A title of digits is a film's name when a year stands beside it (`1917.2019`); alone (`03`) it is a number.
  const numbered = p.year !== null && p.title.replace(/[^\p{N}]/gu, '').length >= 2;
  const tokens = p.title.split(/\s+/).filter(Boolean);
  if ((letters.length < 2 && !numbered) || (tokens.length === 1 && tokens[0].length <= 3 && p.year === null && !p.tv)) return 'thin';
  return null;
}
