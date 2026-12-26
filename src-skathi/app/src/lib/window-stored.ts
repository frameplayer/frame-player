/**
 * The window's stored preferences as far as the start needs them, a leaf with no imports: the shell places the
 * window at its remembered frame before the page's first frame (`placeAtStoredFrame`). `restoreGeometry` reads the
 * same entry after the page is mounted, and is the path that decides.
 */

export const WINDOW_PREFS_KEY = 'frameplayer.window';

export type StoredFrame = { x: number; y: number; w: number; h: number };

/**
 * The remembered frame (physical px, the outer frame) in the stored entry, or null for none. `remember` counts only
 * from a payload of version 2 on, as in `loadWindowPrefs`; a frame under 100 px is never stored
 * (`captureGeometry`).
 */
export function storedFrame(raw: string | null): StoredFrame | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as { v?: unknown; remember?: unknown; geometry?: Partial<Record<keyof StoredFrame, unknown>> | null };
    const v = typeof saved?.v === 'number' ? saved.v : 0;
    if (v < 2 || saved.remember !== true || !saved.geometry) return null;
    const { x, y, w, h } = saved.geometry;
    const n = (a: unknown): a is number => typeof a === 'number' && Number.isFinite(a);
    if (!n(x) || !n(y) || !n(w) || !n(h) || w < 100 || h < 100) return null;
    return { x, y, w, h };
  } catch {
    return null;
  }
}

/**
 * How far a window another player opened stands from where the settings would put it, in physical px each way: a
 * title bar's height (32 CSS px) for each window open when it started, eight steps, then from the start. 0 for the
 * first player.
 */
export function guestStep(index: number, scale: number): number {
  return index > 0 ? Math.round(32 * (((index - 1) % 8) + 1) * (scale || 1)) : 0;
}
