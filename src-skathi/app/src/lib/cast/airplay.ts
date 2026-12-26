/**
 * AirPlay's half of a session: the MP4 copy or the HLS rendition the receiver is given, the
 * fallback from one to the other, and a track picked while it plays. The pure decisions are in
 * airplay-choice.ts.
 */

import { airplayHlsPrepare, airplayReplace, airplaySelect, castForgetPrepared, castPrepareTracks } from '$host/cast';
import { getProperty } from '$host/mpv';

import {
  AIRPLAY_AUDIO_COPY,
  airplayMode,
  rememberRefusal,
  tracksPlan,
  videoRange,
  type TrackSource,
} from '../airplay-choice';
import { isPrivatePath } from '../history.svelte';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { player, soundOnly, type Track } from '../player.svelte';
import { endCast } from './handback';
import { airplayVerdict } from './ladder';
import { castCacheCapGb } from './prefs';
import {
  copyIsPrivate,
  dropPrepared,
  holdLoading,
  inLoadOrder,
  prepareSound,
  recordPrepared,
  stillWanted,
  withPrepareProgress,
} from './prepare';
import { soundCopy, soundEncode } from './sound';
import { cast, session } from './state.svelte';

/**
 * Where an audio track comes from, as `cast_prepare_tracks` addresses it: an embedded track by its
 * position among the container's audio streams, an external one as its file's first stream. Null
 * for an external track with no file.
 */
export function airplayAudioSource(track: Track, audioTracks: Track[]): TrackSource | null {
  let source: { file: string | null; index: number } | null;
  if (track.external) {
    source = track.path ? { file: track.path, index: 0 } : null;
  } else {
    source = { file: null, index: audioTracks.filter((tr) => !tr.external).indexOf(track) };
  }
  if (!source || source.index < 0) return null;
  const codec = track.codec?.toLowerCase() ?? '';
  return {
    ...source,
    lang: track.lang,
    title: track.title,
    transcode: !!codec && !AIRPLAY_AUDIO_COPY.includes(codec),
    channels: track.channels ?? 6,
  };
}

/**
 * The copy AirPlay plays: the video copied and **only the audio track the viewer chose**. With
 * several in it a television played the first, whatever the Mac selected, and showed no `mov_text`
 * subtitle.
 */
export async function prepareAirPlayCopy(src: string, track?: Track, alive?: () => boolean): Promise<string> {
  const audio = track ?? player.audioTracks.find((tr) => tr.selected) ?? player.audioTracks[0];
  // A sound file: its track alone, in a container AVFoundation opens. A list still left from the
  // previous file names none of this one's tracks, so then the first stream is re-encoded.
  if (soundOnly(player)) {
    const sound = track ?? (player.tracksOf === player.filePath ? audio : undefined);
    if (sound) return prepareSound(src, soundCopy(sound.codec ?? '', 'airplay', sound.sampleRate ?? 0), sound, alive);
    // The decoder's codec may be of another track: it only chooses lossless or not (`soundEncode`).
    const guess = (await getProperty('audio-codec-name', 'string').catch(() => null)) ?? '';
    return prepareSound(src, soundEncode(guess, 'airplay'), null, alive);
  }
  const source = audio ? airplayAudioSource(audio, player.audioTracks) : null;
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  const args = {
    path: src,
    audio: source ? [source] : [],
    subs: [],
    hevcTag: video === 'hevc',
    duration: player.duration,
    capBytes: castCacheCapGb() * 1024 ** 3,
  };
  // A copy already in the cache needs no popup.
  const cached = await castPrepareTracks({ ...args, probe: true }).catch(() => null);
  if (cached) return cached;
  stillWanted(alive);
  const path = await withPrepareProgress(() => castPrepareTracks({ ...args, probe: false }), alive);
  if (!path) throw new Error('no copy');
  return path;
}

/**
 * Cut the HLS rendition with every audio track and text subtitle. The master declares the picture's
 * size and range, which a receiver decides by, and AVFoundation refuses an HDR rendition without a
 * range (docs/airplay.md).
 */
export async function prepareAirPlayHls(src: string, alive?: () => boolean): Promise<AirPlayHls> {
  const plan = tracksPlan(player.audioTracks, player.subTracks);
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  // The container's rate, else the decoder's estimate: the master needs one for an HDR picture
  // (airplay_hls.rs).
  const fps =
    (await getProperty('container-fps', 'double').catch(() => null)) ??
    (await getProperty('estimated-vf-fps', 'double').catch(() => null)) ??
    0;
  stillWanted(alive);
  const dir = await withPrepareProgress(() =>
    airplayHlsPrepare({
      path: src,
      plan: {
        audio: plan.audio,
        subs: plan.subs,
        hevcTag: video === 'hevc',
        width: player.videoW,
        height: player.videoH,
        frameRate: Number.isFinite(fps) ? fps : 0,
        range: videoRange(player.sourceTransfer),
        hidden: isPrivatePath(src),
      },
      duration: player.duration,
    }),
    alive,
  );
  return { dir, ids: { audioIds: plan.audioIds, subIds: plan.subIds } };
}

/// A rendition and the tracks it carries by mpv id, in its master's order.
export interface AirPlayHls {
  dir: string;
  ids: { audioIds: number[]; subIds: number[] };
}

/// A rendition the receiver never took: nothing registers it, so it goes now, whatever the film.
/// The host refuses to remove the one it serves.
export function dropRendition(dir: string): void {
  void castForgetPrepared({ path: dir }).catch(() => {});
}

/// The rendition's tracks become the session's, only by the start or switch still in charge once
/// the receiver has it.
export function adoptAirPlayHls(ids: AirPlayHls['ids']): void {
  session.airplayHls = ids;
  cast.airplayTracks = true;
}

/// The rendition's indices for a choice: `audio`/`sub` override the current selection, which lags a
/// pick; a `null` sub is none.
export function airplaySelection(over: { audio?: Track; sub?: Track | null } = {}): { audio: number; sub: number } {
  const ids = session.airplayHls ?? { audioIds: [], subIds: [] };
  const audio = over.audio ?? player.audioTracks.find((tr) => tr.selected);
  const sub = 'sub' in over ? over.sub : player.subTracks.find((tr) => tr.selected);
  return {
    audio: Math.max(0, audio ? ids.audioIds.indexOf(audio.id) : 0),
    sub: sub ? ids.subIds.indexOf(sub.id) : -1,
  };
}

/**
 * Whether a file AirPlay could take as it is goes as a copy anyway: the chosen audio is not the
 * file's first, which a receiver would play.
 */
export function airplayNeedsCopy(): boolean {
  const audio = player.audioTracks.find((tr) => tr.selected);
  if (!audio) return false;
  const firstEmbedded = player.audioTracks.find((tr) => !tr.external);
  return audio.external || audio.id !== firstEmbedded?.id;
}

/**
 * The receiver turned the HLS rendition down. Under "auto" the session goes on as the MP4 copy at
 * the set's position, and the refusal is filed under this receiver and kind of picture, so the next
 * such file goes straight to the copy. Under "tracks" the viewer asked for HLS and gets the reason.
 */
export async function airplayFallback(known: boolean): Promise<void> {
  const src = session.castSrcPath;
  if (!src) return;
  session.airplayFellBack = true;
  if (airplayMode() === 'tracks') {
    await endCast({ osd: t('cast.airplay_hls_refused'), resumeLocal: true });
    return;
  }
  if (session.airplayReceiver && !known) {
    rememberRefusal(session.airplayReceiver, session.airplayKind);
    cast.airplayRevision++;
  }
  console.warn(`airplay: ${session.airplayReceiver ?? 'the receiver'} refused HLS for ${session.airplayKind}, falling back to the copy`);
  session.airplayHls = null;
  cast.airplayTracks = false;
  cast.notice = t('cast.airplay_original_note');
  showOsd(t('cast.airplay_hls_fallback'), { sticky: true });
  // A queue move made meanwhile owns the route and its record; this result is let go.
  const mine = session.attempt;
  // It takes its place among the track switches: one picked while the copy is made goes over it.
  const turn = ++session.switchSeq;
  try {
    const verdict = await airplayVerdict(src);
    const hidden = isPrivatePath(src);
    const path = verdict.kind === 'prepare' || airplayNeedsCopy() ? await prepareAirPlayCopy(src) : src;
    if (!cast.active || session.attempt !== mine || session.switchSeq !== turn) {
      if (path !== src) dropPrepared(path, hidden);
      return;
    }
    const release = path !== src ? holdLoading(path) : () => {};
    let loaded: boolean;
    try {
      loaded = await inLoadOrder(async () => {
        if (!cast.active || session.attempt !== mine || session.switchSeq !== turn) return false;
        await airplayReplace({ path, position: cast.time, hidden: copyIsPrivate(path, hidden), fresh: true });
        return true;
      });
    } catch (e) {
      release();
      // Refused or cut off: let go here, or the copy outlives the session.
      if (path !== src && path !== session.preparedPath) dropPrepared(path, hidden);
      throw e;
    }
    release();
    // Overtaken while it waited for its turn, or replaced since.
    if (!loaded || session.attempt !== mine || session.switchLoaded > turn) {
      if (path !== src) dropPrepared(path, hidden);
      return;
    }
    session.switchLoaded = turn;
    if (path !== src) recordPrepared(path, hidden);
    session.loadStartedAt = Date.now();
    showOsd(t('cast.airplay_hls_fallback'));
  } catch (e) {
    console.warn('airplay fallback failed:', e);
    if (cast.active && session.attempt === mine) await endCast({ osd: t('cast.prepare_failed'), resumeLocal: true });
  }
}

/**
 * A track picked while AirPlay plays. On an HLS rendition that carries it, a selection on the
 * receiver; one it does not carry means a new rendition at the set's position. On the MP4 copy an
 * audio track is another copy, and a subtitle cannot go.
 */
export async function airplaySwitch(over: { audio?: Track; sub?: Track | null }): Promise<void> {
  const src = session.castSrcPath;
  if (!cast.remote || !src) return;
  // The session and the pick this switch is for: once either is replaced, nothing of this one
  // reaches the receiver or the session.
  const mine = session.attempt;
  const turn = ++session.switchSeq;
  const overtaken = () => !cast.active || session.attempt !== mine || session.switchSeq !== turn;
  const current = () => !overtaken();
  const hidden = isPrivatePath(src);
  const label = over.audio?.label ?? (over.sub ? over.sub.label : t('osd.subs_off'));
  // A rendition made, until the receiver has it: one it never took is removed.
  let cut: string | null = null;
  try {
    if (session.airplayHls) {
      const carried = over.audio
        ? session.airplayHls.audioIds.includes(over.audio.id)
        : !over.sub || session.airplayHls.subIds.includes(over.sub.id);
      if (!carried) {
        const rendition = await prepareAirPlayHls(src, current);
        cut = rendition.dir;
        if (!current()) {
          dropRendition(rendition.dir);
          return;
        }
        await airplayReplace({ path: rendition.dir, position: cast.time, hidden });
        // The host lets it go with the session or the next rendition.
        cut = null;
        if (session.attempt !== mine) return;
        adoptAirPlayHls(rendition.ids);
      }
      // A later pick, answered on the old rendition, is what the new one selects.
      await airplaySelect(airplaySelection(session.switchSeq === turn ? over : {}));
      if (current()) showOsd(label);
      return;
    }
    if (!over.audio) {
      showOsd(t('cast.airplay_no_subs'));
      return;
    }
    // One that ended or was replaced (the queue moved on, a new start) while the copy was made gets
    // nothing of it, and a private copy is let go.
    const prepared = await prepareAirPlayCopy(src, over.audio, current);
    if (overtaken()) {
      dropPrepared(prepared, hidden);
      return;
    }
    const release = holdLoading(prepared);
    let loaded: boolean;
    try {
      loaded = await inLoadOrder(async () => {
        if (overtaken()) return false;
        await airplayReplace({ path: prepared, position: cast.time, hidden: copyIsPrivate(prepared, hidden) });
        return true;
      });
    } catch (e) {
      release();
      if (prepared !== session.preparedPath) dropPrepared(prepared, hidden);
      throw e;
    }
    release();
    // A newer switch still preparing does not count: until it loads, this copy is served.
    if (!loaded || !cast.active || session.attempt !== mine || session.switchLoaded > turn) {
      dropPrepared(prepared, hidden);
      return;
    }
    session.switchLoaded = turn;
    recordPrepared(prepared, hidden);
    showOsd(label);
  } catch (e) {
    console.warn('airplay track switch failed:', e);
    if (cut) dropRendition(cut);
    if (current()) showOsd(t('cast.prepare_failed'));
  }
}
