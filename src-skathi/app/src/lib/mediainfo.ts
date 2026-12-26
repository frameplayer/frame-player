/**
 * What the open file is: container, codecs, color, decoder. Raw values, so the panel can render
 * them through `t()` and follow a language switch. No `node` property is read
 * (docs/architecture.md).
 */

import { getProperty } from '$host/mpv';

export interface MediaInfo {
  container: string | null;
  size: number | null;
  duration: number | null;
  video: {
    codec: string | null;
    width: number | null;
    height: number | null;
    fps: number | null;
    bitrate: number | null;
    pixelFormat: string | null;
    primaries: string | null;
    gamma: string | null;
    matrix: string | null;
    maxLuma: number | null;
    hwdec: string | null;
  };
  audio: {
    codec: string | null;
    lang: string | null;
    channels: string | null;
    sampleRate: number | null;
    bitrate: number | null;
  };
  playback: Playback;
}

/**
 * How playback is going. Only what is worth sampling: a stall lasts a fraction of a second, so the
 * drop counters are observed continuously in `player.svelte.ts`. `avsync` is the one to watch:
 * audio does not stop for a stalled picture, so a freeze shows there as a step.
 */
export interface Playback {
  avsync: number | null;
  /// What reaches the screen, averaged over recent frames: it dips for seconds after a stall.
  fpsActual: number | null;
  /// Seconds of demuxed data ahead of the playhead: tells "the picture stalled" from "the bytes
  /// stopped arriving".
  cacheAhead: number | null;
}

const str = (name: string) =>
  getProperty(name, 'string')
    .then((v) => v?.trim() || null)
    .catch(() => null);
const num = (name: string) => getProperty(name, 'double').catch(() => null);
const int = (name: string) => getProperty(name, 'int64').catch(() => null);

/**
 * Sequential rather than `Promise.all`: dozens of round-trips over the channel the player is using,
 * on a timer.
 */
export async function loadMediaInfo(): Promise<MediaInfo> {
  return {
    container: await str('file-format'),
    size: await int('file-size'),
    duration: await num('duration'),
    video: {
      // The long name, "H.265 / HEVC (High Efficiency Video Coding)".
      codec: await str('video-codec'),
      width: await int('video-params/w'),
      height: await int('video-params/h'),
      // What the file claims; missing on streams, where the estimate takes over.
      fps: (await num('container-fps')) ?? (await num('estimated-vf-fps')),
      // Averaged over recent packets, so absent for the first moments of playback.
      bitrate: await num('video-bitrate'),
      pixelFormat: await str('video-params/pixelformat'),
      primaries: await str('video-params/primaries'),
      gamma: await str('video-params/gamma'),
      matrix: await str('video-params/colormatrix'),
      maxLuma: await num('video-params/max-luma'),
      hwdec: await str('hwdec-current'),
    },
    audio: {
      codec: await str('audio-codec'),
      lang: await str('current-tracks/audio/lang'),
      channels: await str('audio-params/channels'),
      sampleRate: await int('audio-params/samplerate'),
      bitrate: await num('audio-bitrate'),
    },
    playback: {
      avsync: await num('avsync'),
      fpsActual: await num('estimated-vf-fps'),
      cacheAhead: await num('demuxer-cache-duration'),
    },
  };
}

/** Average bitrate over the whole file: available at once, unlike mpv's live figures. */
export function overallBitrate(info: MediaInfo): number | null {
  if (!info.size || !info.duration || info.duration <= 0) return null;
  return (info.size * 8) / info.duration;
}

/**
 * The color line: transfer, primaries. In mpv's own vocabulary (`pq`, `bt.2020`), which every other
 * tool shows. mpv reports Dolby Vision as the color matrix. The parts of a line (`Parts`), or null
 * when there is none.
 */
export function colorLine(video: MediaInfo['video']): string[] | null {
  const parts: string[] = [];
  if (video.matrix === 'dolbyvision') parts.push('Dolby Vision');
  if (video.gamma) parts.push(video.gamma.toUpperCase());
  if (video.primaries) parts.push(video.primaries.toUpperCase());
  return parts.length ? parts : null;
}

export function isHdr(video: MediaInfo['video']): boolean {
  return video.gamma === 'pq' || video.gamma === 'hlg';
}
