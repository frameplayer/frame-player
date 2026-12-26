/**
 * The place the skip button and the reminder of AnimeJaNai share: with a floating bar the window's
 * lower right corner (`cornerSpot` in bar-place.ts says when it gives way to the bar), with any other
 * bar its top edge at its right end, which their own styles say.
 */

import { cornerSpot, type Spot } from './bar-place';
import { barPlace } from './bar-place.svelte';
import { bars } from './bars.svelte';
import { observedSize } from './dom';

class Corner {
  /// The size of what stands there. The width is the widest it has been while it says the same, so
  /// that a countdown's digits do not choose the place again every second.
  w = $state(0);
  h = $state(0);

  /// Null: the styles' own place. `side` is whatever the room's panel takes there.
  at(side: number): Spot | null {
    return barPlace.on ? cornerSpot(bars, this, side) : null;
  }

  get spot(): Spot | null {
    return this.at(bars.sideLow);
  }
}

export const corner = new Corner();

/// On the box that stands there; no box is read during a live resize. `says` names what the box
/// says: with another one the next report's width counts, narrower or not.
export function standsInCorner(el: HTMLElement, says: string) {
  let fresh = false;
  corner.w = el.offsetWidth;
  corner.h = el.offsetHeight;
  const resized = new ResizeObserver((entries) => {
    const size = observedSize(entries[entries.length - 1]);
    const w = Math.round(size.width);
    if (fresh || w > corner.w) corner.w = w;
    corner.h = Math.round(size.height);
    fresh = false;
  });
  resized.observe(el);
  return {
    update(now: string) {
      if (now !== says) fresh = true;
      says = now;
    },
    destroy() {
      resized.disconnect();
    },
  };
}
