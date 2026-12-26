/**
 * What a click and a double click on the picture do, as two choices; the state is `windowPrefs`.
 *
 * **Telling the two apart costs no wait**:
 * - a click that pauses pauses at once, so a double click's second click undoes its first (`onVideoClick`);
 * - a click that goes fullscreen goes at once, and the second click of a double click is not a click (`detail` 2):
 *   so the double click cannot also be fullscreen, and is nothing (`doubleInForce`).
 */

export type ClickAction = 'pause' | 'fullscreen' | 'none';
export type DoubleAction = 'fullscreen' | 'none';

export interface VideoClicks {
  one: ClickAction;
  two: DoubleAction;
}

/// In this order on the screen.
export const CLICK_CHOICES: readonly ClickAction[] = ['pause', 'fullscreen', 'none'];
export const DOUBLE_CHOICES: readonly DoubleAction[] = ['fullscreen', 'none'];

export const DEFAULT_CLICKS: VideoClicks = { one: 'pause', two: 'fullscreen' };

/**
 * An older single setting (`videoClick`) as the two. `fullscreen` was offered as "Nothing", and becomes nothing and
 * nothing.
 */
export function migrateVideoClick(old: unknown): VideoClicks {
  if (old === 'pause') return { one: 'pause', two: 'none' };
  if (old === 'fullscreen') return { one: 'none', two: 'none' };
  return { ...DEFAULT_CLICKS };
}

/// The stored pair, or the older single value moved over.
export function readClicks(saved: { clickOne?: unknown; clickTwo?: unknown; videoClick?: unknown }): VideoClicks {
  const one = CLICK_CHOICES.find((c) => c === saved.clickOne);
  const two = DOUBLE_CHOICES.find((c) => c === saved.clickTwo);
  if (one && two) return { one, two };
  const from = migrateVideoClick(saved.videoClick);
  return { one: one ?? from.one, two: two ?? from.two };
}

export function doubleOffered(one: ClickAction, two: DoubleAction): boolean {
  return !(one === 'fullscreen' && two === 'fullscreen');
}

/// What a double click does: the chosen one where it is offered, otherwise nothing.
export function doubleInForce(c: VideoClicks): DoubleAction {
  return doubleOffered(c.one, c.two) ? c.two : 'none';
}

/// `detail` is `MouseEvent.detail`: 2 for the second click of a double click.
export function clickAction(c: VideoClicks, detail: number): ClickAction {
  if (c.one === 'fullscreen' && detail >= 2) return 'none';
  return c.one;
}
