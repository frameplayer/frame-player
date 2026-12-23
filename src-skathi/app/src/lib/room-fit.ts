/**
 * Where the room's panel stands: beside the film, under the title bar and over
 * the control bar, or across the window where there is no room beside.
 */

import { EDGE_GAP } from './window-look';

export interface RoomFit {
  top: number;
  bottom: number;
  /// From the window's side, both sides in a sheet.
  inset: number;
  width: number;
  /// Across the window: nothing of the film is beside it.
  sheet: boolean;
  /// Little height: the head is one row and the actions scroll with the rest.
  low: boolean;
  /// What it takes from the window's right side, for what stands there.
  side: number;
  /// The same just over the control bar, where the skip button is: 0 when the
  /// panel ends over the button.
  sideLow: number;
}

/// The inset by a bar that is no panel (one that is gives its own), and the space over the control bar.
export const ROOM_INSET = 12;
/// Under the title bar.
const UNDER_TITLE = 2;

/// A panel and as much film again beside it: below this it is a sheet.
const BESIDE_FROM = 640;
const WIDE_FROM = 1100;
const WIDTH = 360;
const WIDTH_WIDE = 392;

const LOW_BELOW = 340;
/// Less than this between the bars is no panel at all; it then has the window.
const LEAST = 110;

/// The skip button and the space under it, and what a panel keeps for itself
/// where it makes way: the button moved beside it would stand on the subtitles.
const SKIP = 62;
const SKIP_LEAVES = 200;

export function roomFit(
  windowW: number,
  windowH: number,
  topBar: number,
  barReach: number,
  barInset: number,
  /// What the skip button stands on, from the window's bottom; null while it is not up.
  skipOn: number | null = null,
): RoomFit {
  const inset = barInset > 0 ? Math.max(EDGE_GAP, barInset) : ROOM_INSET;
  const sheet = windowW < BESIDE_FROM;
  const width = sheet ? Math.max(0, windowW - 2 * inset) : windowW >= WIDE_FROM ? WIDTH_WIDE : WIDTH;
  let top = topBar + UNDER_TITLE;
  let bottom = barReach + ROOM_INSET;
  // No room between the bars: the panel takes the window, and the skip button, which stays on the
  // bar's top edge, is stood beside it rather than counted under it.
  const whole = windowH - top - bottom < LEAST;
  if (whole) top = bottom = 8;
  const overSkip = Math.max(bottom, (skipOn ?? 0) + ROOM_INSET + SKIP);
  const over = skipOn !== null && !sheet && !whole && windowH - top - overSkip >= SKIP_LEAVES;
  if (over) bottom = overSkip;
  const side = sheet ? 0 : inset + width + ROOM_INSET;
  return {
    top,
    bottom,
    inset,
    width,
    sheet,
    low: windowH - top - bottom < LOW_BELOW,
    side,
    sideLow: over ? 0 : side,
  };
}
