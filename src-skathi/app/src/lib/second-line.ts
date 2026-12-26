/**
 * Where the second subtitle sits; sublines.lua draws it. Pure.
 *
 * mpv's own second subtitle is pinned to the top edge: `secondary-sub-pos` hangs a
 * line from a fixed *bottom*, and no option reaches its margin. So
 * `secondary-sub-visibility=no` keeps it selected and timed, and sublines.lua draws
 * `secondary-sub-text` as an OSD overlay anchored at one edge.
 *
 * The viewer can drag it (`SecondSubLine.svelte`). A place is fractions of the
 * window, so it survives a resize, and an edge: a line in the lower half hangs from
 * its bottom, so a cue with an extra line grows away from the frame's edge.
 */

import { bandSides, clearOf, overAnyway, type Band } from './bar-clear';

/// The height mpv's sizes are expressed against.
const REFERENCE_H = 720;

/// Between a bar and the line while the bar is up, in CSS pixels.
const BAR_GAP = 4;

/// How close to the middle, in CSS pixels, a dragged line's center is taken there exactly.
export const SNAP_PX = 12;

export type Edge = 'top' | 'bottom';

/// As fractions of the window: `x` is its center, `y` is its `edge`.
export interface LinePlace {
  x: number;
  y: number;
  edge: Edge;
}

/// Where the line was drawn, outline and shadow included, as fractions of the window.
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/// Centered, at mpv's own subtitle margin (`sub-margin-y`, in 720-high units) from the top.
export function defaultPlace(marginY: number): LinePlace {
  return { x: 0.5, y: marginY / REFERENCE_H, edge: 'top' };
}

/// The viewer's place, kept clear of a bar while it is up. `controls` is null where the viewer does not
/// let subtitles get out of the control bar's way. As the main line's lift: off the band the bar covers,
/// on the nearer side with room for a line `need` pixels tall (bar-clear.ts); a line hanging from the top
/// too, since a floating bar can be dragged onto it.
export function placeInForce(
  place: LinePlace,
  windowH: number,
  topBarPx: number,
  controls: Band | null,
  need: number,
  chromeUp: boolean,
): LinePlace {
  if (!chromeUp || windowH <= 0) return place;
  const lo = topBarPx + BAR_GAP;
  if (place.edge === 'top') {
    const y = Math.max(place.y, lo / windowH);
    if (!controls || need <= 0) return { ...place, y };
    const own = y * windowH + need;
    const bottom = clearOf(own, bandSides(controls, need, BAR_GAP, lo, windowH));
    return { ...place, y: bottom === own ? y : (bottom - need) / windowH };
  }
  if (!controls) return place;
  const own = place.y * windowH;
  const sides = need > 0 ? bandSides(controls, need, BAR_GAP, 0, windowH) : { above: null, under: null };
  // No room on either side, or none known of: over the bar, unless it is a high one.
  if (sides.above === null && sides.under === null) {
    if (!overAnyway(controls, windowH)) return place;
    sides.above = controls.top - BAR_GAP;
  }
  const bottom = clearOf(own, sides);
  return bottom === own ? place : { ...place, y: bottom / windowH };
}

/// `user-data/sublines/second`, or null while nothing is drawn. mpv keeps `user-data` as a node, which
/// read as a string arrives in quotes.
export function parseBox(value: string): Box | null {
  const parts = value.trim().replace(/^"|"$/g, '').trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [x0, y0, x1, y1] = parts;
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Where a drag puts the line. `start` is the place in force when the drag began,
 * `box` where the line was drawn then; `dx`/`dy` are the pointer's way, in CSS
 * pixels of the window. The center snaps to the middle within `SNAP_PX`, and the
 * edge follows the box's half.
 *
 * The drawn box is off its anchor by the outline and the line box (0.007 and 0.010
 * of the window), so the offset of `start` is kept: grabbing the line moves nothing.
 */
export function dragPlace(
  start: LinePlace,
  box: Box,
  dx: number,
  dy: number,
  windowW: number,
  windowH: number,
): { place: LinePlace; snapped: boolean } {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const offset = (start.edge === 'top' ? box.y0 : box.y1) - start.y;

  let x = start.x + (windowW > 0 ? dx / windowW : 0);
  const snapped = Math.abs(x - 0.5) * windowW <= SNAP_PX;
  if (snapped) x = 0.5;
  x = clamp(x, Math.min(w / 2, 0.5), Math.max(1 - w / 2, 0.5));

  const top = clamp(box.y0 + (windowH > 0 ? dy / windowH : 0), 0, Math.max(0, 1 - h));
  const place: LinePlace =
    top + h / 2 > 0.5 ? { x, y: top + h - offset, edge: 'bottom' } : { x, y: top - offset, edge: 'top' };
  return { place, snapped };
}

/// A place read back from storage, or null when it is not one.
export function validPlace(value: unknown): LinePlace | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, edge } = value as Record<string, unknown>;
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  if (edge !== 'top' && edge !== 'bottom') return null;
  return { x, y, edge };
}

/// The `place` message for sublines.lua. Rounded, so a resize that leaves the line where it was sends nothing.
export function placeArgs(shown: boolean, place: LinePlace): string[] {
  return ['sublines', 'place', shown ? '1' : '0', place.x.toFixed(4), place.y.toFixed(4), place.edge];
}
