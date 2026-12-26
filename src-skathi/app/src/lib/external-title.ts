/**
 * What to call an external track that lives in a subfolder of the release.
 *
 * mpv names an external file by what is left of its file name without the video's, so every
 * studio's dub at `RUS Sound/StudioA/Show - 01.mka` is called "mka". In a release the folder is the
 * name: the folders become the title, minus the ones that only say what is inside ("RUS Sound",
 * "Subs"), which give their language when the file has none. It also makes the remembered choice
 * match the same studio in the next episode.
 */

import { LANG_ALIASES, LANGUAGES } from './languages';

/// Spellings a release folder uses that are not ISO codes.
const FOLDER_LANG: Record<string, string> = { jap: 'ja', ua: 'uk' };

const KINDS =
  /^(?:sounds?|audio|audios|dub|dubs|dubbing|voices?|voice[\s._-]?over|subs?|subtitles?|tracks?)$/i;

/// A language token as a release spells it, as a 639-1 code — or null.
function langOf(token: string): string | null {
  const t = token.toLowerCase().replace(/^[[(]|[\])]$/g, '');
  if (FOLDER_LANG[t]) return FOLDER_LANG[t];
  if (LANG_ALIASES[t]) return LANG_ALIASES[t];
  return LANGUAGES.some((l) => l.code === t) ? t : null;
}

/**
 * A folder that only says what kind of file is in it: "Subs", "RUS Sound", "[ENG] Subtitles",
 * "RUS". Returns its language ('' when it names none), or null for a folder that is a real name.
 */
export function genericFolder(name: string): string | null {
  const words = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (!words.length) return null;
  const lang = langOf(words[0]);
  const rest = (lang ? words.slice(1) : words).join(' ');
  // Only a language has to look like a tag ("RUS", "[EN]"), or a studio called "It" or "No" would
  // be Italian or Norwegian.
  if (!rest) return lang && words[0] === words[0].toUpperCase() ? lang : null;
  return KINDS.test(rest) ? (lang ?? '') : null;
}

function parts(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

/// mpv's own title for an external file without one in its container: the
/// file name with the video's name and the dot after it taken off the front.
export function mpvFallbackTitle(trackPath: string, videoPath: string): string {
  const name = parts(trackPath).at(-1) ?? '';
  const stem = stripExt(parts(videoPath).at(-1) ?? '');
  let title = name.startsWith(stem) ? name.slice(stem.length) : name;
  if (title.startsWith('.')) title = title.slice(1);
  return title;
}

/**
 * The title and language to show for an external track, or null when there is nothing to improve: a
 * file beside the video, or one whose container carries a title of its own.
 */
export function externalTrackName(
  trackPath: string,
  videoPath: string,
  mpvTitle: string | null,
  mpvLang: string | null,
): { title: string; lang: string | null } | null {
  const track = parts(trackPath);
  const dir = parts(videoPath).slice(0, -1);
  const sameRoot =
    track.length > dir.length + 1 &&
    dir.every((p, i) => p.toLowerCase() === track[i].toLowerCase());
  if (!sameRoot) return null;
  if (mpvTitle && mpvTitle !== mpvFallbackTitle(trackPath, videoPath)) return null;

  const folders = track.slice(dir.length, -1);
  let lang = mpvLang;
  const named: string[] = [];
  for (const f of folders) {
    const generic = genericFolder(f);
    if (generic === null) named.push(f);
    else if (!lang && generic) lang = generic;
  }
  // What is left of the file name, unless it is only a language tag. The extension goes first: for
  // `<video>.ass` mpv's remainder is "ass".
  const name = stripExt(track.at(-1)!);
  const stem = stripExt(parts(videoPath).at(-1) ?? '');
  const rest = (name.startsWith(stem) ? name.slice(stem.length) : name).replace(
    /^[\s._-]+|[\s._-]+$/g,
    '',
  );
  const tail = rest && !langOf(rest) ? rest : '';
  const title = named.join(' / ') || tail || folders.at(-1)!;
  return { title, lang };
}
