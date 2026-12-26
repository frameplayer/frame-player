/**
 * Where the main subtitle line is and how far `sub-pos` moves it. mpv draws that line itself, and
 * for a plain-text track libass puts the bottom of the line box at
 *
 * frame top + (frame height − margin) · sub-pos / 100
 *
 * (ass_render.c), the margin being `sub-margin-y` in 720-high units, scaled like the font. The
 * bottom does not depend on the number of lines. Above 100 the line goes under the bottom edge, so
 * a drag stops there.
 */

import { bandSides, overAnyway, type Band, type Room, type Sides } from './bar-clear';
import type { Box } from './second-line';

/// mpv's own `sub-margin-y`, assumed until mpv answers.
export const DEFAULT_SUB_MARGIN_Y = 34;

const REFERENCE_H = 720;

/// What sublines.lua reports for the main line: where it is drawn, the `sub-pos` it was measured
/// at, and the share of the window's height that 100 units of `sub-pos` span.
export interface MainLine {
  box: Box;
  pos: number;
  range: number;
}

/// `user-data/sublines/main`, or null without a plain-text line on screen. mpv keeps `user-data` as
/// a node, so the string arrives in quotes.
export function parseMainLine(value: string): MainLine | null {
  const parts = value.trim().replace(/^"|"$/g, '').trim().split(/\s+/).map(Number);
  if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n))) return null;
  const [x0, y0, x1, y1, pos, range] = parts;
  if (x1 <= x0 || y1 <= y0 || range <= 0) return null;
  return { box: { x0, y0, x1, y1 }, pos, range };
}

/**
 * The highest `sub-pos` (the lowest line) whose line box still ends `gap` pixels above a bar whose
 * top edge is `barPx` over the window's bottom (`bars.reach`); null without room. `marginY` is
 * mpv's option, unscaled: with `sub-scale` above 1 the line sits a little higher than this assumes,
 * clear of the bar.
 */
export function liftCeiling(windowPx: number, barPx: number, marginY: number, gap: number): number | null {
  const range = windowPx - (marginY * windowPx) / REFERENCE_H;
  if (windowPx <= 0 || range <= 0) return null;
  const limit = windowPx - barPx - gap;
  return Math.min(100, Math.max(0, (limit / range) * 100));
}

/**
 * Where the main line may stand with the bar up, as `sub-pos`: over the bar, or under it where a
 * floating bar leaves room for `need` (a share of the window's height). Past 100, the lowest place
 * a drag reaches, `under` only says what is clear already (`underRule`). With no room on either
 * side it goes over the bar, or stays (null) where there is less picture over it. Counted in the
 * frame as measured (`room`), `sub-scale` included.
 */
export function mainSides(windowPx: number, band: Band, room: Room, need: number, gap: number): Sides | null {
  if (windowPx <= 0) return null;
  const top = room.top * windowPx;
  const range = room.range * windowPx;
  const px = bandSides(band, need * windowPx, gap, top, windowPx);
  const at = (y: number) => Math.max(0, ((y - top) / range) * 100);
  const under = px.under === null ? null : at(px.under);
  const above = Math.min(100, at(band.top - gap));
  if (px.above !== null) return { above, under };
  if (under !== null && under <= 100) return { above: null, under };
  return overAnyway(band, windowPx) ? { above, under } : null;
}

/// Where a vertical drag of `dyPx` CSS pixels takes a line that was at `startPos`, in a window
/// `windowH` high whose `sub-pos` spans `range` of it. To a tenth, which is under a pixel at any
/// window size.
export function dragSubPos(startPos: number, dyPx: number, windowH: number, range: number): number {
  if (windowH <= 0 || range <= 0) return startPos;
  const pos = startPos + (dyPx / (windowH * range)) * 100;
  return Math.round(Math.min(100, Math.max(0, pos)) * 10) / 10;
}
