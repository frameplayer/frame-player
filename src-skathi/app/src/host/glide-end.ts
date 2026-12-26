// When an animated move of the window has really ended. Skathi's `setBounds` with `animate` says nothing at
// its end, and its last step lands some frames after the duration asked for (250 to 275 ms into 240). What
// follows a glide, the shape's hold, must not reach the window before that step (KNOWN-ISSUES 59). Pure.

export interface GlideSample {
  /** Ms on any one clock. */
  at: number;
  width: number;
  height: number;
}

export type GlideEnd =
  /** The animation has time left, or the window is still moving. */
  | 'wait'
  | 'there'
  /** The window stopped at another size: something else has it (a drag, a pinch, a limit, the screen). */
  | 'still'
  /** It kept changing past the limit: whoever moves it now is not the glide. */
  | 'late';

/**
 * Within half a point of the size asked for: the window takes whole points. Not a whole point: the
 * animation's last step but one is that near.
 */
export const GLIDE_SLACK = 0.5;
/** No change for this long after the duration: the animation is over. */
export const GLIDE_QUIET_MS = 80;
export const GLIDE_LIMIT_MS = 500;

/** `due` is when the glide's duration ends; `samples` are in the order they were taken, the last one being the window now. */
export function glideEnd(asked: { width: number; height: number }, due: number, samples: readonly GlideSample[]): GlideEnd {
  const last = samples[samples.length - 1];
  if (!last || last.at < due) return 'wait';
  if (Math.abs(last.width - asked.width) <= GLIDE_SLACK && Math.abs(last.height - asked.height) <= GLIDE_SLACK) return 'there';
  if (last.at - due >= GLIDE_LIMIT_MS) return 'late';
  // The oldest sample of the run of equal sizes the last one ends.
  let since = last.at;
  for (let i = samples.length - 2; i >= 0; i--) {
    if (samples[i].width !== last.width || samples[i].height !== last.height) break;
    since = samples[i].at;
  }
  return last.at - Math.max(since, due) >= GLIDE_QUIET_MS ? 'still' : 'wait';
}
