/**
 * Getting a file ready for a Chromecast (the prepare rung and the HLS rendition, with their
 * progress on the OSD), and what a DLNA renderer is handed beside the file.
 */

import { castDlnaSoundCopy, castForgetPrepared, castHlsPrepare, castPrepare, castPrepareCached, onCastPrepareProgress } from '$host/cast';
import { getProperty } from '$host/mpv';

import { isTextSub } from '../airplay-choice';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { player, soundOnly, type Track } from '../player.svelte';
import { convertAudioIndex } from './conversion';
import { castCacheCapGb } from './prefs';
import type { SoundShape } from './sound';
import { session } from './state.svelte';
import { isPrivatePath } from '../history.svelte';

/**
 * The subtitle a DLNA renderer gets beside the file: the external one chosen in the player, if it
 * is text. The file's own the television lists and switches itself.
 */
export function dlnaSubtitle(): string | null {
  const sub = player.subTracks.find((tr) => tr.selected);
  return sub?.external && sub.path && isTextSub(sub) ? sub.path : null;
}

/**
 * A DLNA renderer's copy of `path` with the sound in `codecs` re-encoded, or null when the file has
 * no such track and goes as it is. The popup waits a moment: a cached copy answers at once. Once
 * up, every exit path of the caller replaces it.
 *
 * A start no longer in charge (`alive`) is answered at once with "canceled": a copy can take
 * minutes, and the queue holds the session's poll meanwhile. The copy is let go when it arrives
 * (`dropPrepared`, with `hidden`).
 */
export async function prepareDlnaSound(path: string, codecs: string[], hidden: boolean, alive: () => boolean): Promise<string | null> {
  stillWanted(alive);
  let shown = false;
  let done = false;
  const wanted = () => !done && alive();
  const put = (frac: number) => {
    shown = true;
    showOsd(t('cast.preparing', { pct: Math.round(frac * 100) }), { sticky: true, progress: frac });
  };
  const timer = setTimeout(() => {
    if (wanted() && !shown) put(0);
  }, 400);
  const unlisten = onCastPrepareProgress((fraction) => {
    if (wanted()) put(Math.max(0, Math.min(1, fraction)));
  });
  let watch: ReturnType<typeof setInterval> | undefined;
  const copy = castDlnaSoundCopy({ path, codecs, duration: player.duration, capBytes: castCacheCapGb() * 1024 ** 3 });
  const gone = new Promise<never>((_, reject) => {
    watch = setInterval(() => {
      if (!alive()) reject(new Error('canceled'));
    }, 250);
  });
  try {
    return await Promise.race([copy, gone]);
  } catch (e) {
    // Overtaken: whatever the host still hands back is nobody's.
    if (!alive()) void copy.then((made) => made && dropPrepared(made, hidden), () => {});
    throw e;
  } finally {
    done = true;
    clearTimeout(timer);
    clearInterval(watch);
    unlisten();
  }
}

/**
 * Run the prepare rung with its progress on the sticky OSD; every exit path of the caller replaces
 * the popup.
 */
/// `sound`: a sound file's copy (`sound.ts`) in place of the film's MP4.
export async function prepareForCast(
  path: string,
  transcodeAudio: boolean,
  audioIndex: number,
  channels: number,
  sound?: SoundShape,
  alive?: () => boolean,
): Promise<string> {
  // A variant already in the cache needs no popup.
  const cached = await castPrepareCached({
    path,
    audioIndex,
    transcodeAudio,
    sound: sound ? { ...sound, channels } : null,
  }).catch(() => null);
  if (cached) return cached;

  const video = sound ? '' : ((await getProperty('video-format', 'string').catch(() => null)) ?? '');
  stillWanted(alive);
  return withPrepareProgress(() =>
    castPrepare({
      path,
      audioIndex,
      transcodeAudio,
      channels,
      hevcTag: video === 'hevc',
      duration: player.duration,
      capBytes: castCacheCapGb() * 1024 ** 3,
      sound: sound ? { ...sound, channels } : null,
    }),
    alive,
  );
}

/**
 * A sound file's copy of `track` (the selected one when none is given), in `sound`'s shape: from
 * the file mpv opened, at the track's place among its own audio streams, or from an external
 * track's own file.
 */
export async function prepareSound(path: string, sound: SoundShape, track?: Track | null, alive?: () => boolean): Promise<string> {
  // A list still left from the previous file would name its track, so then the file's first is
  // taken.
  const listed = player.tracksOf === player.filePath ? player.audioTracks : [];
  // `null`: planned with no track known, so the file's first stream.
  const audio = track === null ? undefined : (track ?? listed.find((tr) => tr.selected) ?? listed[0]);
  // An external track without its file cannot be prepared: the file mpv opened would give another.
  if (audio?.external && !audio.path) throw new Error('external track without a path');
  const external = audio?.external ? audio.path : null;
  // By id: the track may come from a list mpv has replaced since.
  const index = audio && !audio.external ? Math.max(0, player.audioTracks.filter((tr) => !tr.external).findIndex((tr) => tr.id === audio.id)) : 0;
  const copy = await prepareForCast(external ?? path, sound.codec !== 'copy', index, audio?.channels ?? 2, sound, alive);
  if (external && isPrivatePath(external)) privateCopies.add(copy);
  return copy;
}

/// Copies made of a private file that the load itself did not mark private: a public sound file's
/// external track from a private root. The copy is as private as what it was made of.
const privateCopies = new Set<string>();
export function copyIsPrivate(path: string, hidden: boolean): boolean {
  return hidden || privateCopies.has(path);
}

/// Copies a load in flight names, by count. The host serves a copy from the moment the load
/// registers it, before its reply reaches the page, so another switch must not forget it in
/// between. The release is called right before that load's own record or drop, never in a
/// `finally`, which two replies arriving together would both run first.
const loading = new Map<string, number>();
export function holdLoading(path: string): () => void {
  loading.set(path, (loading.get(path) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (loading.get(path) ?? 1) - 1;
    if (left > 0) loading.set(path, left);
    else loading.delete(path);
  };
}

/// Track switches and the AirPlay fallback hand their copies to the receiver one at a time: the
/// host does not keep the order loads were sent in. `run` decides, once its turn has come, whether
/// it still loads. The line is the session's own.
let replacing: { attempt: number; tail: Promise<unknown> } = { attempt: -1, tail: Promise.resolve() };
export function inLoadOrder<T>(run: () => Promise<T>): Promise<T> {
  const ahead = replacing.attempt === session.attempt ? replacing.tail : Promise.resolve();
  const mine = ahead.then(run, run);
  replacing = { attempt: session.attempt, tail: mine.catch(() => {}) };
  return mine;
}

/// A copy made for a load that is gone: a private one is forgotten now.
export function dropPrepared(path: string, hidden: boolean): void {
  // Not the copy the session serves now, nor one another load is handing over.
  if (path === session.preparedPath || loading.has(path)) return;
  // The cache's own sweep spares a copy just made, so with "keep nothing" a public one goes here.
  if (copyIsPrivate(path, hidden) || castCacheCapGb() === 0) void castForgetPrepared({ path }).catch(() => {});
}

/// A prepared copy is the session's now. The one it replaces is let go when it was a private
/// file's: the end of the session forgets only the last. With `deferPrevious` (the receiver may
/// still be fetching it) the replaced copy is returned instead, for the caller to drop once the
/// receiver has the new one.
export function recordPrepared(path: string, hidden: boolean, deferPrevious = false): { path: string; hidden: boolean } | null {
  const previous = session.preparedPath;
  const previousHidden = session.preparedHidden;
  session.preparedPath = path;
  session.preparedHidden = copyIsPrivate(path, hidden);
  if (!previous || previous === path) return null;
  if (deferPrevious) return { path: previous, hidden: previousHidden };
  if (previousHidden && !loading.has(previous)) void castForgetPrepared({ path: previous }).catch(() => {});
  return null;
}

/// The caller's session still wants the work: nothing is started, and no popup put up, for one that
/// has ended.
export function stillWanted(alive?: () => boolean): void {
  if (alive && !alive()) throw new Error('canceled');
}

/// ffmpeg's progress on the sticky OSD while `run` works; every caller replaces the popup on every
/// exit path. Once `alive` says no, nothing is put up again over whatever replaced it.
export async function withPrepareProgress<T>(run: () => Promise<T>, alive?: () => boolean): Promise<T> {
  showOsd(t('cast.preparing', { pct: 0 }), { sticky: true, progress: 0 });
  // A progress event already queued must not land after the caller's final popup: that sticky would
  // have no owner left.
  let live = true;
  const unlisten = onCastPrepareProgress((fraction) => {
    if (!live || (alive && !alive())) return;
    const frac = Math.max(0, Math.min(1, fraction));
    showOsd(t('cast.preparing', { pct: Math.round(frac * 100) }), {
      sticky: true,
      progress: frac,
    });
  });
  try {
    return await run();
  } finally {
    live = false;
    unlisten();
  }
}

/**
 * The HLS twin of `prepareForCast`: a full VOD rendition in a transient session directory, made
 * anew each time.
 */
export async function prepareHls(
  path: string,
  transcodeAudio: boolean,
  audioIndex: number,
  channels: number,
  fmp4: boolean,
  alive?: () => boolean,
): Promise<string> {
  stillWanted(alive);
  return withPrepareProgress(() =>
    castHlsPrepare({
      path,
      audioIndex,
      transcodeAudio,
      channels,
      fmp4,
      duration: player.duration,
    }),
    alive,
  );
}

/// The selected audio track as the prepare rung needs it: its index among the film's own audio
/// streams and its channel count (else the live decoder's). `audioIndex` is `null` for a dub from a
/// separate file, which neither the copy nor the rendition can carry.
export async function selectedAudioParams(): Promise<{ audioIndex: number | null; channels: number }> {
  const selected = player.audioTracks.find((track) => track.selected) ?? null;
  const audioIndex = selected ? convertAudioIndex(player.audioTracks, selected) : 0;
  const channels =
    selected?.channels ??
    (await getProperty('audio-params/channel-count', 'int64').catch(() => null)) ??
    6;
  return { audioIndex, channels };
}

/// Which HLS rendition to build, or `null` for the progressive path. **HLS is H.264 only**: a
/// television that plays 4K HEVC HDR over progressive MP4 refused the same codec over HLS, whatever
/// the segments and the tag. TS rather than fMP4: the Default Media Receiver has always taken it.
export async function hlsVariant(): Promise<'ts' | 'fmp4' | null> {
  // A sound file has no picture to segment against, and a cover is not one.
  if (soundOnly(player)) return null;
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  return video === 'h264' ? 'ts' : null;
}
