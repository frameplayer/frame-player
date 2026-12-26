// The trackpad's tick (Skathi's `appHaptics`); nothing where there is none, and never an error.
import { appHaptics } from 'skathi:app';
import { count } from './calls';

/** For the pointer doing the drag, with the frame that shows it. */
export function alignmentTick(pointerId?: number): void {
  count('haptics.alignmentTick');
  try {
    if (appHaptics?.supported) appHaptics.perform('alignment', { pointerId, when: 'next-frame', fallback: 'generic' });
  } catch {
  }
}
