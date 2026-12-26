/**
 * Which rung of the compatibility ladder a file takes, for Cast and for AirPlay, and the plan the
 * picker's rows are drawn from.
 */

import { torrentFolder, torrentLocalPath } from '$host/torrents';
import { getProperty } from '$host/mpv';

import { AIRPLAY_AUDIO_COPY, airplayMode, hlsWorthIt, tracksPlan } from '../airplay-choice';
import { hasPrivateInside } from '../history.svelte';
import { t } from '../i18n.svelte';
import { isNetworkSource, player, soundOnly } from '../player.svelte';
import { IS_MAC } from '../platform';
import { parseTorrentUrl } from '../source';
import { codecName, pictureLimit, type PictureLimit } from './conversion';
import { extensionOf } from './devices';
import { soundCopy, soundEncode, soundPlan, type SoundReceiver } from './sound';
import { cast, type CastVerdict } from './state.svelte';

/// Containers the receiver takes as-is over HTTP.
const DIRECT_CONTAINERS = ['mp4', 'm4v', 'webm'];
/// Containers the prepare step repacks into MP4 losslessly.
const REMUX_CONTAINERS = ['mkv', 'mov', 'avi', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'vob', 'flv', '3gp'];
/// HEVC/VP9/AV1 pass deliberately: whether the device decodes them cannot be asked, so it is tried
/// and the television's own refusal reported.
const CAST_VIDEO = ['h264', 'hevc', 'vp9', 'av1'];
/// AC-3/E-AC-3 pass for the same reason. Anything else (DTS, TrueHD, PCM) is transcoded, not
/// refused.
export const CAST_AUDIO_COPY = ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'ac3', 'eac3'];


/**
 * The rung this source takes (casting.md): direct play → remux → remux + audio transcode → refuse
 * naming the offender. Only incompatible video refuses. Codecs are read from mpv, the container
 * from the resolved source path.
 */
export async function castVerdict(src: string, opened: string | null = player.filePath): Promise<CastVerdict> {
  const file = await tracksArrived(opened);
  const ext = src.split('.').pop()?.toLowerCase() ?? '';
  const audio = (await getProperty('audio-codec-name', 'string').catch(() => null)) ?? '';
  if (soundOnly(player)) return soundVerdict(audio, ext, 'cast', file);
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  if (video && !CAST_VIDEO.includes(video)) {
    // The one refusal the conversion rung answers, for a picture it takes (up to 1080p, SDR,
    // 8-bit).
    const limit = await conversionLimit();
    if (limit === 'too_large') return { kind: 'refuse', reason: t('cast.err_format_large', { what: codecName(video) }) };
    return { kind: 'refuse', reason: t('cast.err_format', { what: codecName(video) }), convert: limit === null };
  }
  const audioCopy = !audio || CAST_AUDIO_COPY.includes(audio);
  if (DIRECT_CONTAINERS.includes(ext) && audioCopy) {
    return { kind: 'direct', transcodeAudio: false };
  }
  if (DIRECT_CONTAINERS.includes(ext) || REMUX_CONTAINERS.includes(ext)) {
    return { kind: 'prepare', transcodeAudio: !audioCopy };
  }
  return { kind: 'refuse', reason: t('cast.err_format', { what: ext || '?' }) };
}

/// The verdict waits a short while for the tracks of a file just opened: a sound file sent as it is
/// plays its first track, whichever mpv picked. Without a list in time it plans with what can be
/// known without one. Another file opened meanwhile ends the wait and plans nothing here. `opened`:
/// the file the caller's work began for, as the player names it, never the resolved source.
async function tracksArrived(file: string | null): Promise<string | null> {
  for (let waited = 0; soundOnly(player) && player.filePath === file && player.tracksOf !== file && waited < 2000; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return file;
}

/**
 * A sound file: no picture, or only a cover. Never refused: what the receiver does not play is
 * copied or re-encoded (`sound.ts`). The codec is the selected track's, else the decoder's.
 */
function soundVerdict(decoder: string, ext: string, receiver: SoundReceiver, file: string | null): CastVerdict {
  // The track list may still be the previous file's, or another file may have opened: then nothing
  // is read from either, the rate is unknown, and a lossless track is re-encoded under the rate
  // filter.
  const same = player.filePath === file;
  const ours = same && player.tracksOf === file;
  if (!same) decoder = '';
  const selected = ours ? player.audioTracks.find((tr) => tr.selected) : undefined;
  const codec = selected?.codec || decoder;
  // A receiver given the file plays its first track: any other is cut out of it, an external one
  // taken from its own file.
  const first = ours ? player.audioTracks.find((tr) => !tr.external) : undefined;
  const another = !!selected && (selected.external || selected.id !== first?.id);
  const rate = selected?.sampleRate ?? 0;
  // With no list, the decoder's codec is of the track mpv picked, which need not be the first, so
  // nothing is sent or copied on its word: the first stream is re-encoded, the guess only choosing
  // lossless.
  const sound = !ours
    ? soundEncode(decoder, receiver)
    : another
      ? soundCopy(codec, receiver, rate)
      : soundPlan(codec, ext, receiver, rate);
  return sound
    ? { kind: 'prepare', transcodeAudio: sound.codec !== 'copy', sound, track: selected ?? null }
    : { kind: 'direct', transcodeAudio: false };
}

/// Whether the open picture is one the conversion rung takes, from what mpv says of it.
export async function conversionLimit(): Promise<PictureLimit> {
  const int = async (name: string) => Number((await getProperty(name, 'int64').catch(() => null)) ?? 0);
  const str = async (name: string) => (await getProperty(name, 'string').catch(() => null)) ?? '';
  return pictureLimit(
    await int('video-params/w'),
    await int('video-params/h'),
    await str('video-params/gamma'),
    await str('video-params/pixelformat'),
  );
}

/// What an AirPlay receiver decodes: AVFoundation's set, without VP8/VP9 and Opus/Vorbis.
const AIRPLAY_VIDEO = ['h264', 'hevc', 'av1'];
const AIRPLAY_DIRECT = ['mp4', 'm4v', 'mov'];

/**
 * The AirPlay ladder. **HEVC is always prepared**, even in an MP4: AVFoundation plays it only
 * tagged `hvc1`, the tag cannot be read from mpv, and `hev1` is a black screen with no error. AV1
 * is an attempt: it needs the receiver's hardware.
 */
export async function airplayVerdict(src: string, opened: string | null = player.filePath): Promise<CastVerdict> {
  const file = await tracksArrived(opened);
  const ext = extensionOf(src);
  const audio = (await getProperty('audio-codec-name', 'string').catch(() => null)) ?? '';
  if (soundOnly(player)) return soundVerdict(audio, ext, 'airplay', file);
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  if (video && !AIRPLAY_VIDEO.includes(video)) {
    return { kind: 'refuse', reason: t('cast.err_format', { what: video }) };
  }
  const audioCopy = !audio || AIRPLAY_AUDIO_COPY.includes(audio);
  const container = AIRPLAY_DIRECT.includes(ext) || REMUX_CONTAINERS.includes(ext) || ext === 'webm';
  if (!container) return { kind: 'refuse', reason: t('cast.err_format', { what: ext || '?' }) };
  if (AIRPLAY_DIRECT.includes(ext) && audioCopy && video !== 'hevc') {
    return { kind: 'direct', transcodeAudio: false };
  }
  return { kind: 'prepare', transcodeAudio: !audioCopy };
}

/// The AirPlay row's second line: what happens to this file.
export function airplaySummary(): string[] {
  const plan = cast.plan;
  if (!plan) return [t('cast.airplay_sum')];
  if (plan.streaming) return [t('cast.sum_stream_wait')];
  if (isNetworkSource(plan.src)) return [t('cast.local_only')];
  const verdict = plan.airplayVerdict;
  if (!verdict) return [t('cast.airplay_sum')];
  if (verdict.kind === 'refuse') return [t('cast.sum_refuse')];
  // An HLS rendition is cut first, for tracks and subtitles.
  const tracks = !soundOnly(player) && hlsWorthIt(tracksPlan(player.audioTracks, player.subTracks));
  if (airplayMode() !== 'original' && tracks) return [t('cast.sum_prepare'), t('cast.airplay_sum_tracks')];
  return verdict.kind === 'prepare' ? [t('cast.sum_prepare')] : [t('cast.sum_direct')];
}

/**
 * What is fed to the television or ffmpeg for the current mpv source. A torrent stream resolves to
 * its file on disk only when complete: a hole in a sparse file reads as zeros.
 */
/// A file on disk, or a torrent still downloading.
type CastSource =
  | { src: string }
  | { stream: { infoHash: string; index: number; name: string; ext: string; diskPath: string | null } }
  | { refuse: string };

export async function resolveCastSource(path: string): Promise<CastSource> {
  const torrent = parseTorrentUrl(path);
  if (torrent) {
    const local = await torrentLocalPath<{ path: string; complete: boolean } | null>({ infoHash: torrent.infoHash, index: torrent.index },
    ).catch(() => null);
    // An incomplete file can only be streamed: nothing can repack bytes that have not arrived.
    if (local?.complete) return { src: local.path };
    // Where the data is written decides whether the stream is private: the file's path once it
    // exists, else the torrent's folder. Never served from. Null when that is not known (no folder
    // found, or one with an excluded folder somewhere inside it), which the session treats as
    // private.
    const folder = local?.path
      ? null
      : await torrentFolder<string | null>({ infoHash: torrent.infoHash }).catch(() => null);
    const where = local?.path ?? (folder && !hasPrivateInside(folder) ? folder : null);
    const name = decodeURIComponent(path.split('/').pop() ?? 'video');
    return {
      stream: {
        infoHash: torrent.infoHash,
        index: torrent.index,
        name,
        ext: name.split('.').pop()?.toLowerCase() ?? '',
        diskPath: where,
      },
    };
  }
  if (isNetworkSource(path)) return { refuse: t('cast.local_only') };
  return { src: path };
}

/// Read once when the picker opens: the verdict is about the file, not the device.
export async function refreshCastPlan() {
  const path = player.filePath;
  if (!path) {
    cast.plan = null;
    return;
  }
  const resolved = await resolveCastSource(path);
  const src = 'src' in resolved ? resolved.src : path;
  cast.plan = {
    src,
    container: extensionOf(src),
    verdict: await castVerdict(src),
    airplayVerdict: IS_MAC ? await airplayVerdict(src) : null,
    streaming: 'stream' in resolved,
  };
}
