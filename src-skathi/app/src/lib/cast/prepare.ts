/**
 * Getting a file ready for a Chromecast — the prepare rung and the HLS
 * rendition, both with their progress on the OSD — and what a DLNA renderer
 * is handed beside the file.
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
 * The subtitle a DLNA renderer gets beside the file: the external one chosen
 * in the player, if it is text. The television lists the file's own subtitles
 * itself and switches between them from its own menu, but it cannot know about
 * a file next to the video unless it is told — so only the viewer's choice of
 * one travels, and a choice of nothing, or of an embedded track, sends nothing
 * extra.
 */
export function dlnaSubtitle(): string | null {
  const sub = player.subTracks.find((tr) => tr.selected);
  return sub?.external && sub.path && isTextSub(sub) ? sub.path : null;
}

/**
 * A DLNA renderer's copy of `path` with the sound in `codecs` re-encoded (`dlna-sound.ts`), or null
 * when the file has no such track after all and goes as it is. The popup waits a moment before it
 * goes up: a copy already in the cache, or a file with nothing to change, answers at once, and
 * "preparing 0%" over work that takes no time reads as a glitch. Once up, every exit path of the
 * caller replaces it, as `withPrepareProgress` asks.
 *
 * A start that is no longer in charge (`alive`: a newer start, the queue moving on, the end) is
 * answered at once with "canceled", not when ffmpeg is done: a copy can take minutes, and the queue
 * holds the session's poll for as long as the start it began is waiting. The copy is let go when it
 * does arrive (`dropPrepared`, with `hidden`); the host ends that ffmpeg at the next prepare or at
 * the session's end.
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
 * Run the prepare rung with its progress on the sticky OSD.
 *
 * The announcement obeys the slow-operation rule: the popup is up before
 * ffmpeg starts, carries the real figure (ffmpeg's own out_time against the
 * known duration), and every exit path of the caller replaces it.
 */
///
/// `sound`: a sound file's copy (`sound.ts`) in place of the film's MP4.
export async function prepareForCast(
  path: string,
  transcodeAudio: boolean,
  audioIndex: number,
  channels: number,
  sound?: SoundShape,
  alive?: () => boolean,
): Promise<string> {
  // A variant already in the cache needs no popup at all: "preparing 0%" over
  // work that takes no time reads as a glitch, and anything that delays its
  // replacement makes it read as a hang.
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
 * A sound file's copy of `track` (the selected one when none is given), in `sound`'s shape: from the
 * file mpv opened, at the track's place among that file's own audio streams, or from the track's own
 * file when it is an external one — never an external track's place read as one of the file's.
 */
export async function prepareSound(path: string, sound: SoundShape, track?: Track | null, alive?: () => boolean): Promise<string> {
  // With no track given, the list is read only while it is the open file's: a list still left from
  // the previous file would name its track (an external one, even), so the file's first is taken.
  const listed = player.tracksOf === player.filePath ? player.audioTracks : [];
  // `null`: the plan was made with no track known — the file's first stream, and no list is read.
  const audio = track === null ? undefined : (track ?? listed.find((tr) => tr.selected) ?? listed[0]);
  // An external track without its file cannot be prepared: the file mpv opened would give another.
  if (audio?.external && !audio.path) throw new Error('external track without a path');
  const external = audio?.external ? audio.path : null;
  // By id, not by identity: the track may come from a list mpv has replaced since (a plan made
  // before the viewer picked another).
  const index = audio && !audio.external ? Math.max(0, player.audioTracks.filter((tr) => !tr.external).findIndex((tr) => tr.id === audio.id)) : 0;
  const copy = await prepareForCast(external ?? path, sound.codec !== 'copy', index, audio?.channels ?? 2, sound, alive);
  if (external && isPrivatePath(external)) privateCopies.add(copy);
  return copy;
}

/// Copies made of a private file that the load itself did not mark private: a public sound file's
/// external track from a private root (`prepareSound`). The copy is as private as what it was made
/// of, whatever the item it plays for.
const privateCopies = new Set<string>();
export function copyIsPrivate(path: string, hidden: boolean): boolean {
  return hidden || privateCopies.has(path);
}

/// Copies a load in flight names, by count (two switches may ask for the same cached copy). The host
/// serves a copy from the moment the load registers it, before its reply reaches the page, so another
/// switch's bookkeeping must not forget it in between. The hold lasts until its owner decides: the
/// returned release is called right before that load's own record or drop, never in a `finally` that
/// two replies arriving together would both run first.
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

/// Track switches and the AirPlay fallback hand their copies to the receiver one at a time: the host
/// runs each load as a job of its own and does not keep the order they were sent in, so the page does.
/// `run` decides, once its turn has come, whether it still loads (a switch picked since overtakes it).
/// The line is the session's: a new session does not wait behind a load left from the last one.
let replacing: { attempt: number; tail: Promise<unknown> } = { attempt: -1, tail: Promise.resolve() };
export function inLoadOrder<T>(run: () => Promise<T>): Promise<T> {
  const ahead = replacing.attempt === session.attempt ? replacing.tail : Promise.resolve();
  const mine = ahead.then(run, run);
  replacing = { attempt: session.attempt, tail: mine.catch(() => {}) };
  return mine;
}

/// A copy made for a load that is gone: a private one is forgotten now, since no end is left to.
export function dropPrepared(path: string, hidden: boolean): void {
  // The copy the session serves now (the same track asked for again, one cache path) is not let go,
  // nor one another load is handing to the receiver.
  if (path === session.preparedPath || loading.has(path)) return;
  // A public copy goes too when the cache is to keep nothing: the cache's own sweep spares a copy just made.
  if (copyIsPrivate(path, hidden) || castCacheCapGb() === 0) void castForgetPrepared({ path }).catch(() => {});
}

/// A prepared copy is the session's now: the one it replaces is let go when it was a private file's,
/// which must not outlive what it was made for (the queue moves from one prepared file to the next,
/// and the end of the session forgets only the last). With `deferPrevious` (a start that has not yet
/// handed its copy to the receiver, which may still be fetching the previous one) the copy replaced
/// is not let go here but returned, for the caller to drop once the receiver has the new one
/// (`dropPrepared`).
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

/// The caller's session still wants the work (`alive`, when it gave one). A disconnect while the
/// cache was asked found no encoder to stop: nothing is started for it after that, and no
/// "preparing" popup is put up that nobody is left to replace. The caller's own check after the
/// rejection says nothing, since the session that ended has spoken.
export function stillWanted(alive?: () => boolean): void {
  if (alive && !alive()) throw new Error('canceled');
}

/// ffmpeg's progress on the sticky OSD for as long as `run` takes. The popup is
/// up before the work starts and every caller replaces it on every exit path.
///
/// `alive`: whether the caller still wants the work. Once it does not (the session ended, a later
/// track pick took over and has said its own word), no figure of this run is put up again over
/// whatever replaced it — a sticky popup with no owner left is one that hangs.
export async function withPrepareProgress<T>(run: () => Promise<T>, alive?: () => boolean): Promise<T> {
  showOsd(t('cast.preparing', { pct: 0 }), { sticky: true, progress: 0 });
  // `live` guards against a progress event already dispatched into the JS
  // queue landing AFTER the caller's final popup: a resurrected sticky has no
  // owner left to replace it, which is a popup that hangs for good.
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
 * The HLS twin of `prepareForCast`: a full VOD rendition (playlist + segments)
 * in a transient session directory. No cache probe — HLS sessions are
 * regenerated each time by contract, which is the mode's storage story.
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

/// The selected audio track as the prepare rung needs it: its index among the
/// film's own audio streams — ffmpeg opens the film and nothing beside it — and its channel count
/// (falling back to the live decoder's). `audioIndex` is `null` for a dub from a separate file,
/// which neither the copy nor the rendition can carry.
export async function selectedAudioParams(): Promise<{ audioIndex: number | null; channels: number }> {
  const selected = player.audioTracks.find((track) => track.selected) ?? null;
  const audioIndex = selected ? convertAudioIndex(player.audioTracks, selected) : 0;
  const channels =
    selected?.channels ??
    (await getProperty('audio-params/channel-count', 'int64').catch(() => null)) ??
    6;
  return { audioIndex, channels };
}

/// Which HLS rendition to build — or `null` for "this file cannot go over HLS
/// at all", which sends it down the progressive path instead.
///
/// **HLS is H.264 only on the receiver this was measured against.** Measured against a real television with a
/// rendition per cell: H.264 plays in TS and (once the LOAD stopped carrying
/// `hlsSegmentFormat`) in fMP4, while HEVC is refused in fMP4 — with the tag
/// corrected to `hvc1`, and refused a beat earlier when a master playlist
/// declares `CODECS="hvc1…"`, i.e. it is the codec being turned down and not
/// the packaging. The same TV plays 4K HEVC HDR perfectly over progressive
/// MP4, because that path reaches its own decoder rather than the receiver's
/// browser pipeline. Carrying HEVC over HLS would need a video transcode rung,
/// which is out of scope; so in HLS mode a HEVC file quietly gets the
/// progressive rung, which for a local file is the better answer anyway.
///
/// TS rather than fMP4 for the H.264 case: both play, and TS is the format the
/// Default Media Receiver has always taken.
export async function hlsVariant(): Promise<'ts' | 'fmp4' | null> {
  // A sound file has no picture to segment against, and a cover is not one.
  if (soundOnly(player)) return null;
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  return video === 'h264' ? 'ts' : null;
}
