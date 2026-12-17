/**
 * The arithmetic of `fp-select`'s unfolded list (`Choose.svelte`): which choices a typed filter leaves, which rows
 * of a long list are drawn, and where the list stands in the window.
 *
 * Pure.
 */

import type { Choice } from './schema';

/** A list longer than this unfolds with a field to filter it, and draws only the rows in view. */
export const LONG = 30;

/** One row of a long list and the line between two: rows of one height, so that a row's place is arithmetic. */
export const ROW = 30;
export const STEP = ROW + 1;

/** The indexes of the choices whose label holds every word typed, in their own order. Nothing typed is all. */
export function filterChoices(choices: readonly Choice[], typed: string): number[] {
  const words = typed.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const out: number[] = [];
  for (let i = 0; i < choices.length; i++) {
    if (!words.length) {
      out.push(i);
      continue;
    }
    const label = choices[i].label.toLocaleLowerCase();
    if (words.every((w) => label.includes(w))) out.push(i);
  }
  return out;
}

/** The rows to draw, `[from, to)`, of `count` rows scrolled to `top` in a box `height` high, with `spare` more each way. */
export function rowsInView(count: number, top: number, height: number, spare = 6): [number, number] {
  if (count <= 0) return [0, 0];
  const from = Math.max(0, Math.floor(top / STEP) - spare);
  const to = Math.min(count, Math.ceil((top + Math.max(height, STEP)) / STEP) + spare);
  return [from, Math.max(from, to)];
}

/** The scroll that brings row `i` into a box `height` high now scrolled to `top`, as `scrollIntoView` 'nearest' would. */
export function scrollToRow(i: number, top: number, height: number): number {
  const rowTop = i * STEP;
  if (rowTop < top) return rowTop;
  if (rowTop + ROW > top + height) return Math.max(0, rowTop + ROW - height);
  return top;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

export interface Placed {
  readonly left: number;
  readonly width: number;
  /** One of the two is set: the list hangs under the field, or stands on it. */
  readonly top: number | null;
  readonly bottom: number | null;
  readonly maxHeight: number;
}

/** Kept from the window's edges. */
const EDGE = 8;
/** Between the field and the list. */
const GAP = 6;

/**
 * Where the unfolded list of a field at `box` stands in a window `w` by `h`: under the field, or over it when there
 * is less room under it than it wants and more over it. As wide as the field, at least `minWidth`, never past an edge.
 */
export function placeList(box: Box, w: number, h: number, wanted: number, minWidth = 220): Placed {
  const width = Math.min(Math.max(box.width, minWidth), w - EDGE * 2);
  const left = Math.min(Math.max(EDGE, box.left), w - EDGE - width);
  const below = h - box.bottom - GAP - EDGE;
  const above = box.top - GAP - EDGE;
  if (below >= wanted || below >= above) return { left, width, top: box.bottom + GAP, bottom: null, maxHeight: Math.max(0, Math.min(wanted, below)) };
  return { left, width, top: null, bottom: h - box.top + GAP, maxHeight: Math.max(0, Math.min(wanted, above)) };
}
