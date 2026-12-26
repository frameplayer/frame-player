// Windows only (`src/windows/priority.rs`).
import { count } from './calls';
import { optional } from './native';

export const canRaisePriority = typeof optional.raisePriority === 'function';

export function raisePriority(on: boolean): void {
  count('priority.raisePriority');
  try {
    optional.raisePriority?.(on);
  } catch (e) {
    console.warn('the priority is not changed:', e);
  }
}
