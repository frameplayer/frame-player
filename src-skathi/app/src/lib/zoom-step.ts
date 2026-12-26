/**
 * How far one Ctrl+wheel event zooms the picture, in the log2 units `zoom.svelte.ts` keeps (0 is 100 %, 1 is 200 %).
 *
 * Two gestures arrive as the same event: a wheel notch, a fixed step, and a trackpad pinch, dozens of events each,
 * where that step would drive any pinch to the 800 % ceiling. The size of the delta tells them apart: a pinch is
 * `deltaY = −100 × magnification` and stays under 15 per event (measured), a mouse notch is 100 or 120 pixels, or a
 * line or a page. A pinch zooms by what the fingers did.
 */

/// One notch of a wheel, log2.
export const WHEEL_ZOOM_STEP = 0.1;

/// The smallest `deltaY` that is a notch rather than a pinch, in pixels.
const NOTCH_PX = 40;

export function zoomStep(deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  if (deltaMode !== 0 || Math.abs(deltaY) >= NOTCH_PX) {
    return deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
  }
  // |deltaY| < 40 here, so the logarithm is finite.
  return Math.log2(1 - deltaY / 100);
}
