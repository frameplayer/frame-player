import { call, count } from './calls';
import { hostCall, mpv, optional } from './native';

/** Wherever the pointer is. */
export function primaryButtonDown(): Promise<boolean> {
  return call('input.primaryButtonDown', () => mpv.primaryButtonDown());
}

/** In the system's own units: for telling a move of the pointer from a window that moved under it. */
export function pointerPlace(): { x: number; y: number } | null {
  count('input.pointerPlace');
  return hostCall(() => optional.pointerPlace?.() ?? null, null);
}

/** In ms. */
export function doubleClickTime(): Promise<number> {
  return call('input.doubleClickTime', () => mpv.doubleClickTime());
}

/**
 * What the `wheel` event being handled came from (AppKit's phases, scroll_phase.rs): a trackpad's gesture (a
 * Magic Mouse's surface is one too), or a wheel that reports pixels (`smooth`) or lines (`notch`). Only from
 * inside a `wheel` handler: the host answers for the last scroll event it saw. Null on Windows.
 */
export function scrollSource(): 'began' | 'moved' | 'ended' | 'momentum' | 'smooth' | 'notch' | null {
  count('input.scrollSource');
  return hostCall(() => (optional.scrollSource?.() ?? null) as ReturnType<typeof scrollSource>, null);
}
