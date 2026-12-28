/**
 * The A–B filmstrip's arithmetic (`filmstrip.svelte.ts` holds the state, `Filmstrip.svelte` draws it): which part of
 * the film is on it, which frames stand in it, where the scene cuts are and where a dragged mark lands.
 */

/// The part of the film the strip shows, s.
export interface View {
  from: number;
  span: number;
}

/// A picture's height on the strip, and all the strip takes from the bar: the times over the pictures and the gap to
/// the seekbar's row, CSS px.
export const FRAME_H = 64;
export const STRIP_PX = 90;

/// How much of the film a fresh strip shows, s.
const FRESH_SPAN = 60;
/// Where A stands on it, and the room on both sides of a whole loop, as shares of the strip.
const LEAD = 0.15;

export function clampView(v: View, duration: number, least: number): View {
  const span = Math.min(duration, Math.max(least, v.span));
  return { span, from: Math.min(duration - span, Math.max(0, v.from)) };
}

/// The view for the marks: the loop with room on both sides, or with B not set yet what follows A, up to `at` where
/// playback has gone further.
export function viewFor(a: number, b: number | null, at: number, duration: number, least: number): View {
  if (b !== null && b > a) {
    const span = (b - a) / (1 - 2 * LEAD);
    // Clamped about the loop's middle, not its start.
    const wide = Math.max(span, least);
    return clampView({ span: wide, from: (a + b) / 2 - wide / 2 }, duration, least);
  }
  const span = Math.max(FRESH_SPAN, ((at - a) * 1.6) / (1 - LEAD));
  return clampView({ span, from: a - span * LEAD }, duration, least);
}

/// `times` the span, with the film's time under `share` of the strip staying there.
export function zoomed(v: View, times: number, share: number, duration: number, least: number): View {
  const span = Math.min(duration, Math.max(least, v.span * times));
  return clampView({ span, from: v.from + (v.span - span) * share }, duration, least);
}

/// A picture keeps its size and its place against its cell's left edge at every zoom, so nothing in it moves where
/// the cells split or join. This share of it is cut off on the left; the next cell lies over its right.
export const CUT_LEFT = 1 / 8;
/// The widest cell the rest of the picture fills, as a share of the picture. The narrowest is half of that.
const WIDEST = 1 - CUT_LEFT;

/// Frames between two pictures: a power of two, so that every picture of one zoom is also one of the next closer.
export function strideFor(span: number, width: number, ideal: number, fps: number): number {
  if (width <= 0 || span <= 0) return 1;
  const widest = ((WIDEST * ideal) / width) * span * fps;
  return 2 ** Math.max(0, Math.floor(Math.log2(Math.max(1e-6, widest)) + 1e-6));
}

/// The least span: every cell one frame.
export function leastSpan(width: number, ideal: number, fps: number): number {
  return Math.max(2, width / Math.max(1, WIDEST * ideal)) / fps;
}

/// The cells `v` touches, by the number of the frame each begins with.
export function cellsIn(v: View, stride: number, fps: number, duration: number): number[] {
  const out: number[] = [];
  const last = Math.max(0, Math.ceil(duration * fps) - 1);
  for (let n = Math.max(0, Math.floor((v.from * fps) / stride + 1e-6)) * stride; n <= last && n / fps < v.from + v.span; n += stride) out.push(n);
  return out;
}

/// Steps between the times over the strip that a reader counts by, s.
const ROUND = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

/// The times written over the strip, `gap` px apart at least: whole ones, and closer than a second apart the beginnings
/// of the frames themselves (`fine`).
export function labelsIn(v: View, stride: number, width: number, fps: number, duration: number, gap: number): { fine: boolean; times: number[] } {
  if (width <= 0) return { fine: false, times: [] };
  const least = (gap / width) * v.span;
  const step = ROUND.find((s) => s >= least) ?? Math.ceil(least / 3600) * 3600;
  if (least > 0.5) {
    const times: number[] = [];
    for (let k = Math.ceil(v.from / step - 1e-9); k * step < Math.min(duration, v.from + v.span); k++) times.push(k * step);
    return { fine: false, times };
  }
  const every = stride * 2 ** Math.max(0, Math.ceil(Math.log2(least / (stride / fps))));
  return { fine: true, times: cellsIn(v, every, fps, duration).map((n) => n / fps).filter((t) => t >= v.from) };
}

/// The storyboard's step for a film this long: the host's own (thumbs.rs `interval_for`).
export function gridStep(duration: number): number {
  return Math.max(Math.min(10, Math.max(0.25, duration / 240)), duration / 1000);
}

/// The nearest cell of that storyboard (thumbs.rs `bucket_for`).
export function gridCell(pos: number, step: number, duration: number): number {
  const count = Math.min(1000, Math.max(1, Math.ceil(duration / step)));
  return Math.min(count - 1, Math.floor(Math.max(0, pos) / step + 0.5));
}

/// How far a frame is from the one before it (0..255), at the frame's time.
export interface Change {
  at: number;
  change: number;
}

/// The least change that may be a cut, and how many times the change around it. Movement changes many frames in a
/// row, a cut one.
const CUT_LEAST = 9;
const CUT_TIMES = 3;
const CUT_AROUND = 4;

/// The times of the first frame of each shot, in `changes` sorted by time.
export function cutsOf(changes: Change[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < changes.length; i++) {
    const { at, change } = changes[i];
    if (change < CUT_LEAST) continue;
    let sum = 0;
    let n = 0;
    let top = 0;
    for (let k = Math.max(0, i - CUT_AROUND); k <= Math.min(changes.length - 1, i + CUT_AROUND); k++) {
      if (k === i || Math.abs(changes[k].at - at) > 1) continue;
      sum += changes[k].change;
      top = Math.max(top, changes[k].change);
      n++;
    }
    if (n > 0 && change > top && change >= CUT_TIMES * (sum / n)) out.push(at);
  }
  return out;
}

/// Where a mark dragged to `at` lands: the cut within `reach` s of it, else the nearest frame.
export function snapped(at: number, cuts: number[], reach: number, fps: number): number {
  let best: number | null = null;
  for (const cut of cuts) {
    if (Math.abs(cut - at) <= reach && (best === null || Math.abs(cut - at) < Math.abs(best - at))) best = cut;
  }
  return best ?? Math.round(at * fps) / fps;
}

/// A mark kept on its own side of the other, two frames off it at least, and inside the film.
export function bounded(mark: 'a' | 'b', at: number, other: number | null, duration: number, fps: number): number {
  const gap = 2 / fps;
  if (mark === 'a') return Math.max(0, Math.min(at, (other ?? duration) - gap));
  return Math.min(duration, Math.max(at, (other ?? 0) + gap));
}
