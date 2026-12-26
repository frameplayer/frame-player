/**
 * The announcement surfaces open on screen. Apart from `announce.svelte.ts` so that `overlays.svelte.ts` can
 * close the post on Escape without an import cycle.
 */
import type { Entry } from './feed';

/** `autoClose`: seconds, 0 for never. */
export interface Shown {
  entry: Entry;
  autoClose: number;
  /// Bumped on every opening, so the countdown restarts on the same entry.
  seq: number;
}

class Surfaces {
  toast = $state.raw<Shown | null>(null);
  post = $state.raw<Shown | null>(null);
}

export const surfaces = new Surfaces();

export function closePost() {
  surfaces.post = null;
}

export function closeToast() {
  surfaces.toast = null;
}
