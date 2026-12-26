/**
 * How far down the held speed's pill stands (SpeedPill.svelte): at its own place under the title bar, or
 * under the subtitle lines drawn there. Pure.
 */
import type { Box } from './second-line';

/// Between a line and the pill under it.
const GAP = 8;

export interface PillBox {
  top: number;
  height: number;
  /// Half the pill's width, from the window's middle.
  half: number;
}

/**
 * The pill's top edge in CSS pixels. `lines`: what is drawn there, as fractions of the window. `from`: where
 * it has come down to already, which is where the next line may meet it.
 */
export function pillTop(pill: PillBox, lines: readonly (Box | null)[], windowW: number, windowH: number, from = 0): number {
  let top = Math.max(pill.top, from);
  const boxes = lines.filter((b): b is Box => b !== null).sort((a, b) => a.y0 - b.y0);
  for (const b of boxes) {
    const across = b.x0 * windowW < windowW / 2 + pill.half + GAP && b.x1 * windowW > windowW / 2 - pill.half - GAP;
    if (across && b.y0 * windowH < top + pill.height + GAP && b.y1 * windowH + GAP > top) top = b.y1 * windowH + GAP;
  }
  // Lines that take the picture's upper half, or a window made lower, leave no place under them: over them, at its own.
  return top + pill.height > windowH / 2 ? pill.top : Math.round(top);
}
