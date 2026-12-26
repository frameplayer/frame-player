/**
 * Where the floating control bar stands, pure (the state is bar-place.svelte.ts). One place for the
 * whole app, the window and fullscreen alike.
 *
 * - **Kept as shares of the free travel, not of the window**, so a bar put against an edge stays
 *   against it in a window of any width. While it stands **docked** near the bottom the gap under
 *   it is kept in px instead, the same in a tall window and a flat one.
 * - **Held inside the window, and the held place is not written back**: a smaller window does not
 *   lose the place chosen for a bigger one.
 */

import type { Density } from './appearance';
import { EDGE_GAP } from './window-look';

/// By density; with the times above the seekbar it is wider. Never wider than the window less 10px
/// a side.
export const FLOAT_W: Record<Density, number> = { compact: 520, regular: 560 };
const SIDE = EDGE_GAP;
/// What the bar keeps clear of the window's edges (and of the title bar) wherever it is dragged.
export const MARGIN = EDGE_GAP;
export const HOME_GAP = EDGE_GAP;
/// What older profiles have stored for home.
const OLD_HOME_GAP = 16;
/// Under this gap the bar is docked at the bottom and its gap is kept in px.
export const DOCK = 48;
/// How close to the middle line, or to the home gap, a drag is taken to it, in px. Nothing snaps to
/// the side edges.
export const SNAP = 8;
/// The share of the window's height that is its lower part, where the bar covers what is drawn
/// there (the subtitles).
export const LOW_SHARE = 0.35;

export interface BarPos {
  /// Share of the sideways travel, 0..1; 0.5 is the middle.
  x: number;
  /// The gap under the bar in px while it is docked at the bottom; null when it is not.
  gap: number | null;
  /// Share of the upward travel while not docked, 0 at the top margin, 1 at the bottom margin.
  y: number;
}

/// No resize says so; shell/glass-content.ts listens.
export const BAR_MOVED_EVENT = 'fp-bar-moved';
/** A drag of the bar has begun: the glass is given the whole picture until it ends (shell/glass-content.ts). */
export const BAR_DRAG_EVENT = 'fp-bar-drag';
/** The bar is on its way to another layout (bar-motion.ts), `detail` the highest its top gets, in px
 *  from the window's: the glass is given the picture up to there. BAR_MOVED_EVENT says it has
 *  arrived. */
export const BAR_MOVING_EVENT = 'fp-bar-moving';

export const HOME: BarPos = { x: 0.5, gap: HOME_GAP, y: 1 };

export interface Win {
  w: number;
  h: number;
  /// The title bar's height, which the bar keeps clear of as of an edge.
  top: number;
}

export interface Placed {
  left: number;
  bottom: number;
  width: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
const share = (v: number) => (Number.isFinite(v) ? clamp(v, 0, 1) : 0.5);

export function floatWidth(density: Density, winW: number): number {
  return Math.max(0, Math.min(FLOAT_W[density], winW - 2 * SIDE));
}

function travel(win: Win, barW: number, barH: number) {
  return {
    x: win.w - barW - 2 * MARGIN,
    y: win.h - win.top - barH - 2 * MARGIN,
  };
}

/** Where a kept place puts a bar of this size in this window. */
export function place(pos: BarPos, win: Win, barW: number, barH: number): Placed {
  const free = travel(win, barW, barH);
  const left = free.x > 0 ? MARGIN + share(pos.x) * free.x : (win.w - barW) / 2;
  const maxBottom = win.h - win.top - MARGIN - barH;
  const bottom = pos.gap !== null ? pos.gap : win.h - (win.top + MARGIN + share(pos.y) * Math.max(0, free.y)) - barH;
  return { left: Math.round(left), bottom: Math.round(clamp(bottom, MARGIN, maxBottom)), width: barW };
}

/**
 * The place a drag has the bar at, held inside the window, snapped, and turned into what is kept.
 * `left` and `bottom` are where the pointer would put it.
 */
export function fromDrag(
  left: number,
  bottom: number,
  win: Win,
  barW: number,
  barH: number,
): { pos: BarPos; placed: Placed; centered: boolean; snaps: { x: boolean; y: boolean } } {
  const free = travel(win, barW, barH);
  let l = clamp(left, MARGIN, win.w - MARGIN - barW);
  const middle = (win.w - barW) / 2;
  const centered = Math.abs(l - middle) <= SNAP || free.x <= 0;
  if (centered) l = middle;
  let b = clamp(bottom, MARGIN, win.h - win.top - MARGIN - barH);
  const atGap = Math.abs(b - HOME_GAP) <= SNAP;
  if (atGap) b = HOME_GAP;
  const x = centered ? 0.5 : (l - MARGIN) / free.x;
  let pos: BarPos;
  if (b < DOCK) pos = { x, gap: Math.round(b), y: 1 };
  else {
    const topOf = win.h - b - barH;
    pos = { x, gap: null, y: free.y > 0 ? share((topOf - win.top - MARGIN) / free.y) : 1 };
  }
  // Which guides hold the bar, but not the middle line where it has no room to move at all.
  const snaps = { x: centered && free.x > 0, y: atGap };
  return { pos, placed: { left: Math.round(l), bottom: Math.round(b), width: barW }, centered, snaps };
}

export function isLow(bottom: number, winH: number): boolean {
  return bottom <= winH * LOW_SHARE;
}

/// What stands in the window's lower right corner keeps this off its edges, and this off the bar.
export const CORNER_EDGE = 20;
const CORNER_GAP = 10;

export interface Spot {
  right: number;
  bottom: number;
}

/**
 * Where the skip button (and what shares its place) stands while the bar floats: the window's lower
 * right corner, so that it does not move as the bar comes and goes, and over the bar only where the
 * bar, as laid out, takes that corner. `side` is what the room's panel takes at the right, `reach`
 * 0 without a bar.
 */
export function cornerSpot(
  bar: { insetR: number; reach: number; below: number },
  size: { w: number; h: number },
  side = 0,
): Spot {
  const right = Math.max(CORNER_EDGE, side);
  const free =
    bar.reach <= 0 ||
    bar.insetR >= right + size.w + CORNER_GAP ||
    bar.below >= CORNER_EDGE + size.h + CORNER_GAP;
  return { right, bottom: free ? CORNER_EDGE : bar.reach + CORNER_GAP };
}

export function isHome(pos: BarPos): boolean {
  return Math.abs(pos.x - HOME.x) < 1e-3 && pos.gap === HOME.gap;
}

// ---- Storage ----------------------------------------------------------------

export const BAR_PLACE_KEY = 'frameplayer.barPlace';

export function parsePlace(text: string | null): BarPos {
  if (!text) return HOME;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const x = num(raw.x);
    const y = num(raw.y);
    const gap = raw.gap === null ? null : num(raw.gap);
    if (x === null || (gap === null && y === null)) return HOME;
    return {
      x: share(x),
      gap: gap === null ? null : gap === OLD_HOME_GAP ? HOME_GAP : clamp(Math.round(gap), MARGIN, DOCK),
      y: y === null ? 1 : share(y),
    };
  } catch {
    return HOME;
  }
}

export function serializePlace(pos: BarPos): string {
  return JSON.stringify({ x: Math.round(pos.x * 1e4) / 1e4, gap: pos.gap, y: Math.round(pos.y * 1e4) / 1e4 });
}
