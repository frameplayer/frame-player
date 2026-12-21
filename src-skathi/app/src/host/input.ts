// What the page cannot learn about the pointer from its own events.
import { call, count } from './calls';
import { hostCall, mpv, optional } from './native';

/** Whether the primary button is down right now, wherever the pointer is. */
export function primaryButtonDown(): Promise<boolean> {
  return call('input.primaryButtonDown', () => mpv.primaryButtonDown());
}

/**
 * Where the pointer is on the screens, in the system's own units: for telling a move of the pointer from a window that
 * moved under it. Null where the host does not say.
 */
export function pointerPlace(): { x: number; y: number } | null {
  count('input.pointerPlace');
  return hostCall(() => optional.pointerPlace?.() ?? null, null);
}

/** The system's double-click interval, ms. */
export function doubleClickTime(): Promise<number> {
  return call('input.doubleClickTime', () => mpv.doubleClickTime());
}

/**
 * What the `wheel` event being handled came from (AppKit's phases, scroll_phase.rs): a trackpad's gesture as it
 * begins, moves, ends and coasts (a Magic Mouse's surface is one too), a wheel that reports pixels (`smooth`) or
 * lines (`notch`). Only from inside a `wheel` handler: the host answers for the last scroll event it saw. Null on
 * Windows, whose wheel messages say nothing of the device, and Skathi adds nothing.
 */
export function scrollSource(): 'began' | 'moved' | 'ended' | 'momentum' | 'smooth' | 'notch' | null {
  count('input.scrollSource');
  return hostCall(() => (optional.scrollSource?.() ?? null) as ReturnType<typeof scrollSource>, null);
}
