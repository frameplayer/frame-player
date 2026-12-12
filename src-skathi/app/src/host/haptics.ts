// The trackpad's tick (Skathi's `appHaptics`): a Force Touch trackpad on macOS, a haptic touchpad or pen
// on Windows; nothing anywhere else, and never an error.
import { appHaptics } from 'skathi:app';

/** A guide took hold of something being dragged (the floating bar at the window's middle or its home):
 *  the system's alignment tick, delivered with the frame that shows it, for the pointer doing the drag. */
export function alignmentTick(pointerId?: number): void {
  try {
    if (appHaptics?.supported) appHaptics.perform('alignment', { pointerId, when: 'next-frame', fallback: 'generic' });
  } catch {
    // no haptics on this host
  }
}
