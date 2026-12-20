// How much of the processor the system gives the player against other programs: the priority of its
// process (`src/windows/priority.rs`). Windows only; a Mac has no such call.
import { count } from './calls';
import { optional } from './native';

/** Whether this host can raise it. */
export const canRaisePriority = typeof optional.raisePriority === 'function';

/** The process above the ordinary ones (`on`), or back among them. */
export function raisePriority(on: boolean): void {
  count('priority.raisePriority');
  try {
    optional.raisePriority?.(on);
  } catch (e) {
    console.warn('the priority is not changed:', e);
  }
}
