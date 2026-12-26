import { appWindow } from '$host/native';
import { guestIndex } from '$host/new-window';
import { IS_WINDOWS } from '$host/platform';
import { guestStep, storedFrame, WINDOW_PREFS_KEY } from '$lib/window-stored';

/**
 * Windows: the window at its remembered frame ("remember size and position") before the page lays out its
 * first frame.
 *
 * The window is on screen from the page's first frame, and window-prefs `restoreGeometry` runs only once the
 * page is mounted, so the first layout would be for sk.config.json's size (a title and buttons a size too
 * large, for 155-215 ms). Skathi applies a window request made while the boot script runs before it reveals
 * the window; `restoreGeometry` later finds the window where it would have put it.
 *
 * The frame is the outer one, in physical px, as `captureGeometry` stores it; Skathi keeps it inside the work
 * area of the nearest monitor. A window another player opened stands a step aside (`guestStep`), so its first
 * frame is not on top of the window it came from. macOS keeps the window hidden until `show()`, after
 * `restoreGeometry`: nothing to do there.
 */
export function placeAtStoredFrame(): void {
  if (!IS_WINDOWS) return;
  try {
    const g = storedFrame(localStorage.getItem(WINDOW_PREFS_KEY));
    if (!g) return;
    const k = appWindow.scaleFactor || 1;
    const step = guestStep(guestIndex, k);
    appWindow.setBounds({ x: (g.x + step) / k, y: (g.y + step) / k, width: g.w / k, height: g.h / k });
  } catch {
    /* no storage, or a host without the call: `restoreGeometry` does it after mount */
  }
}
