/**
 * The arithmetic behind frame stepping, kept apart from mpv so it can be tested. The measurements
 * are in docs/rules/mpv-playback.md, "Frame stepping".
 *
 * - A native step back (`frame-back-step`) is an exact seek: a decode from the previous keyframe.
 *   In hardware it is 2–10× slower than in software, so the decoder is switched for a stepping
 *   session.
 * - Backward playback decodes that group once and hands the frames out in reverse, but holds it
 *   decoded in memory, and when it does not fit mpv discards frames silently and lands seconds
 *   away. Hence the budget, and the landing check after every step.
 */

/// A native step back slower than this, in ms, means the file is worth decoding backward; one fast
/// step never takes it back. A 4K web release with two-second groups takes 130–220 ms in software,
/// a 1080p film with the same groups ~60 ms.
export const SLOW_BACKSTEP_MS = 100;

const GiB = 1024 ** 3;

/// A quarter of the machine, never more than 4 GiB. Without the machine's size, mpv's own default.
export function reversalBudget(ram: number): number {
  if (!(ram > 0)) return GiB;
  return Math.min(Math.floor(ram / 4), 4 * GiB);
}

export interface PictureFormat {
  /// Decoded size (`video-params/w`, `/h`) — not the display size.
  w: number;
  h: number;
  /// `video-params/average-bpp`: 12 for 8-bit 4:2:0, 24 for 10-bit 4:2:0.
  bpp: number;
  fps: number;
}

/// What holding one group of pictures costs: every frame of the longest group, decoded, and a tenth
/// for the decoder's stride and padding.
export function reversalNeed(format: PictureFormat, longestGopSecs: number): number {
  const frameBytes = (format.w * format.h * format.bpp) / 8;
  const frames = Math.ceil(longestGopSecs * format.fps) + 1;
  return frameBytes * frames * 1.1;
}

/// Whether a session should take the decoder to software: whenever it is in hardware and has
/// reported a picture, at any size.
export function swapsDecoder(hwdecCurrent: string | null, w: number, h: number): boolean {
  if (!hwdecCurrent || hwdecCurrent === 'no') return false;
  return w > 0 && h > 0;
}

export interface ReverseInputs {
  /// The viewer's switch in Settings → Video.
  enabled: boolean;
  /// A native step back on this file took longer than SLOW_BACKSTEP_MS.
  slow: boolean | null;
  /// Backward playback already misbehaved on this file.
  broken: boolean;
  /// The file is on this disk, whole where it is needed: a torrent still downloading has holes that
  /// read back as zeros.
  onDisk: boolean;
  /// Both A–B loop points are set: mpv loops in the playing direction, so
  /// backward it would wrap from A to B.
  abLoop: boolean;
  /// Several audio tracks are mixed through `lavfi-complex`: the graph owns the tracks and ignores
  /// an `aid` write, so the track could not be switched off for the turn.
  audioGraph: boolean;
  /// mpv is decoding in software right now: in hardware the frames take GPU memory that the buffer
  /// does not count.
  software: boolean;
  /// What the longest group around here costs, decoded, and what may be spent.
  need: number | null;
  budget: number;
}

export function shouldReverse(i: ReverseInputs): boolean {
  if (!i.enabled || i.slow !== true || i.broken || !i.onDisk || i.abLoop || i.audioGraph || !i.software) {
    return false;
  }
  return i.need !== null && i.need > 0 && i.need <= i.budget;
}

/// How far a stretch is widened before it is looked up in a torrent's map: the map is of bytes and
/// the stretch of time, and a variable bitrate makes them disagree. The preview gate has the same
/// margin (`positionBuffered`).
export const BUFFER_MARGIN = 0.004;

/**
 * Whether one downloaded band covers the stretch `[from, to]`, both fractions of the file. One
 * band, not several: they are already merged, so between two there is a hole.
 */
export function stretchInBands(bands: [number, number][], from: number, to: number): boolean {
  const a = Math.max(0, from - BUFFER_MARGIN);
  const b = Math.min(1, to + BUFFER_MARGIN);
  return bands.some(([s, e]) => s <= a && b <= e);
}

/// From whichever rate mpv knows; 1/24 when it knows none.
export function frameDuration(fps: number | null | undefined): number {
  return fps && fps > 1 && fps < 1000 ? 1 / fps : 1 / 24;
}

/// Does a probe answer for backward decoding from `here`? It measured the group holding its own
/// position (`start` to `next`) and the one before; before `start`, the group behind was never
/// read.
export function probeCovers(gop: { start: number; next: number | null }, here: number): boolean {
  return gop.start <= here && (gop.next === null || here < gop.next);
}

/// The longest group backward decoding may have to hold. Without a keyframe after the probe's
/// position its group may run to the end of the file, which the probe did not read.
export function groupSpan(gop: { start: number; next: number | null; longest: number }, duration: number): number {
  if (gop.next !== null) return gop.longest;
  return Math.max(gop.longest, duration > 0 ? duration - gop.start : Infinity);
}

/// Did a step land where it should have? An overflowed buffer lands seconds off, a step that
/// skipped frames a few frames off. Two and a half frames, or 0.1 s, catches both and lets a
/// variable frame rate through.
export function landedRight(expected: number, landed: number | null, frame: number): boolean {
  if (landed === null || !Number.isFinite(landed)) return false;
  return Math.abs(landed - expected) <= Math.max(2.5 * frame, 0.1);
}
