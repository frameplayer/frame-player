/**
 * The seekbar's track as pieces with a gap at every chapter boundary: where the
 * pieces end, and what part of a span (the A–B band, a stretch a torrent has on
 * disk) falls into each. A gap is nothing drawn, so every layer of the track has
 * to stop at it.
 */

/// The least distance, in pixels, between two gaps and between a gap and the track's end; a boundary
/// nearer than this gets no gap. Ten leaves six pixels of track between two gaps of four: a shorter piece
/// stops reading as a piece of a line.
export const MIN_PIECE_PX = 10;

/// The pieces' edges as fractions of the track, from 0 to 1 inclusive: `marks` are chapter boundaries in
/// percent, `width` the track's in pixels (0 until measured: one piece). Each edge is on a whole pixel, so
/// a gap of an even width has both sides on the grid.
export function pieceEdges(marks: readonly number[], width: number, minPiece = MIN_PIECE_PX): number[] {
  if (!(width > 0)) return [0, 1];
  const edges = [0];
  let last = 0;
  for (const mark of [...marks].sort((a, b) => a - b)) {
    const px = Math.round((mark / 100) * width);
    if (px - last < minPiece || width - px < minPiece) continue;
    edges.push(px / width);
    last = px;
  }
  edges.push(1);
  return edges;
}

/// The piece a position (a fraction of the track) is in: on an edge, the one that starts there; at the
/// track's end, one past the last.
export function pieceAt(edges: readonly number[], at: number): number {
  let i = 0;
  while (i < edges.length - 1 && at >= edges[i + 1]) i++;
  return i;
}

/// The piece the bar draws thicker under the pointer (SeekBar.svelte, `.seekpiece.hot`), or -1 for none.
/// `at` is a fraction of the track, clamped: the hit band is wider than it. A gap is split at its middle,
/// the boundary itself, so crossing one never leaves the bar with no piece thickened.
export function hotPiece(edges: readonly number[], at: number | null): number {
  if (at === null || !Number.isFinite(at) || edges.length < 2) return -1;
  return Math.min(edges.length - 2, pieceAt(edges, Math.min(1, Math.max(0, at))));
}

/// The part of a span inside one piece, in percent of that piece.
export interface Cut {
  piece: number;
  left: number;
  width: number;
  /// Whether the span's own start and end are in this piece, rather than a cut made by a gap.
  head: boolean;
  tail: boolean;
}

/// A span (`from`..`to`, fractions of the track) cut to the pieces it crosses. One of no length (the A
/// mark alone) is one cut of no width.
export function cutSpan(edges: readonly number[], from: number, to: number): Cut[] {
  const cuts: Cut[] = [];
  const last = edges.length - 2;
  for (let i = 0; i <= last; i++) {
    const a = edges[i];
    const b = edges[i + 1];
    const len = b - a;
    if (!(len > 0)) continue;
    const head = from >= a && (from < b || i === last);
    const tail = to <= b && (to > a || (i === 0 && to >= a) || (head && to === from));
    const l = Math.max(from, a);
    const r = Math.min(to, b);
    if (r <= l && !(head && to === from)) continue;
    cuts.push({ piece: i, left: ((l - a) / len) * 100, width: (Math.max(0, r - l) / len) * 100, head, tail });
  }
  return cuts;
}

/// A first chapter that starts within this of the film's start covers it: a muxer may write a frame's worth
/// past 0.
export const CHAPTER_FROM_START_S = 1;

/// The chapter a position is in, or -1 before the first one, when that starts later than
/// `CHAPTER_FROM_START_S` (a Matroska file may begin its chapters anywhere). `starts` in time order.
export function chapterIndexAt(starts: readonly number[], time: number): number {
  for (let i = starts.length - 1; i >= 0; i--) {
    if (time >= starts[i]) return i;
  }
  return starts.length > 0 && starts[0] <= CHAPTER_FROM_START_S ? 0 : -1;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/// How near, in CSS pixels, the preview may come to a time readout of the bar before that steps aside.
export const ASIDE_GAP_PX = 4;

/// Whether the hover preview covers a time readout. The preview's box is centered on `mid` and `width` wide
/// as it is drawn; one with no width (not laid out yet) covers nothing.
export function previewCovers(mid: number, width: number, top: number, bottom: number, readout: Box, gap = ASIDE_GAP_PX): boolean {
  if (!(width > 0) || readout.right <= readout.left) return false;
  const left = mid - width / 2;
  const right = mid + width / 2;
  return left < readout.right + gap && right > readout.left - gap && top < readout.bottom && bottom > readout.top;
}

/// How much farther, in CSS pixels, the preview has to be before a readout comes back. The preview's width
/// changes with its digits (81 to 89px), so near the bar's ends, where its middle stands still, one
/// threshold made the readout blink. Larger than half of that range.
export const ASIDE_HOLD_PX = 6;

/// `previewCovers` with a memory: a readout that is aside (`was`) comes back `ASIDE_HOLD_PX` later.
export function readoutAside(was: boolean, mid: number, width: number, top: number, bottom: number, readout: Box): boolean {
  return previewCovers(mid, width, top, bottom, readout, was ? ASIDE_GAP_PX + ASIDE_HOLD_PX : ASIDE_GAP_PX);
}
