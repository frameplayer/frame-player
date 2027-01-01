/**
 * What the player can be handed: the extensions a drop is sorted by, a network source told from a
 * local file, and where mpv looks for a release's external tracks.
 */

import { externalTrackDirs } from '$host/files';
import { command } from '$host/mpv';

import { IS_MAC } from '../platform';

import { AUDIO_EXTENSIONS } from '../media-extensions';

export { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from '../media-extensions';

// Attached to the current file instead of played.
export const SUBTITLE_EXTENSIONS = [
  'srt', 'ass', 'ssa', 'sub', 'idx', 'vtt', 'sup', 'smi', 'mks',
];

/// By the extension, which is known before the file opens; the tracks decide in the end
/// (`audio-screen.svelte.ts`).
export function isAudioPath(path: string | null): boolean {
  if (!path || isNetworkSource(path)) return false;
  const dot = path.lastIndexOf('.');
  return dot > 0 && AUDIO_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

/// A sound and nothing to watch: by the tracks once they are read for this file, by the extension
/// until then, so an album going from one track to the next is sound the whole way.
export function soundOnly(p: { filePath: string | null; tracksOf: string | null; audioTracks: unknown[]; pictureTracks: number }): boolean {
  if (!p.filePath) return false;
  if (p.tracksOf !== p.filePath) return isAudioPath(p.filePath);
  return p.audioTracks.length > 0 && p.pictureTracks === 0;
}

/// Known to have a picture. Not the opposite of `soundOnly`: before the tracks are read, or when
/// that failed, neither is known.
export function hasPicture(p: { filePath: string | null; tracksOf: string | null; pictureTracks: number }): boolean {
  return !!p.filePath && p.tracksOf === p.filePath && p.pictureTracks > 0;
}

/// A longer audio file (an audiobook, a podcast) resumes where it stopped. A shorter one is a song:
/// it starts from the top and stays out of the history.
export const SONG_MAX_S = 20 * 60;

export function isSong(path: string | null, duration: number): boolean {
  return isAudioPath(path) && duration > 0 && duration < SONG_MAX_S;
}

/**
 * A source mpv can open that is not a file on this machine. The storyboard, the folder's queue and
 * "show in Finder" are local only: run against a URL they would fail or fetch the stream a second
 * time.
 *
 * A scheme, not `://`, which shows up in file names. `queued` is a torrent's file waiting in the
 * queue (queue-ref.ts).
 */
const NETWORK_SCHEME = /^(?:queued|https?|rtmps?|rtsp|srt|udp|mmsh?|magnet):/i;

export function isNetworkSource(path: string | null): boolean {
  return !!path && NETWORK_SCHEME.test(path.trim());
}

/// The subtitle folders mpv always looks in, whatever is found on disk.
export const SUB_DIRS = ['Subs', 'subs', 'Subtitles', 'subtitles'];
export const PATH_LIST_SEP = IS_MAC ? ':' : ';';

/**
 * Point mpv's own search for external tracks at the folders this release keeps them in, before the
 * file is opened: mpv does not descend, and releases nest one folder per studio. mpv's search
 * rather than a `sub-add`, because only a track mpv finds itself gets a language from its file name
 * and takes part in `alang`/`slang`.
 *
 * Names are relative to the video's folder, so moving on inside one folder needs no new answer, and
 * a stale list for another is harmless.
 */
export async function pointAtExternalTracks(path: string) {
  if (isNetworkSource(path)) return;
  const found = await externalTrackDirs({ path }).catch(
    () => null,
  );
  const subs = [...new Set([...(found?.subs ?? []), ...SUB_DIRS])];
  await command('set', ['sub-file-paths', subs.join(PATH_LIST_SEP)]).catch(() => {});
  await command('set', ['audio-file-paths', (found?.audio ?? []).join(PATH_LIST_SEP)]).catch(() => {});
}
