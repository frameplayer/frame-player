/**
 * The place the skip button and the reminder of AnimeJaNai share: with a floating bar the window's
 * lower right corner (`cornerSpot` in bar-place.ts says when it gives way to the bar), with any other
 * bar its top edge at its right end, which their own styles say.
 */

import { cornerSpot, type Spot } from './bar-place';
import { barPlace } from './bar-place.svelte';
import { bars } from './bars.svelte';

class Corner {
  /// The size of what stands there. The width is the widest it has been since it appeared: a countdown's
  /// digits change it every second, and the place is not chosen again for that.
  w = $state(0);
  h = $state(0);

  /// Beside whatever the room's panel takes there (`side`), or null: the styles' own place.
  at(side: number): Spot | null {
    return barPlace.on ? cornerSpot(bars, this, side) : null;
  }

  get spot(): Spot | null {
    return this.at(bars.sideLow);
  }

  measure(w: number, h: number) {
    if (w > this.w) this.w = w;
    this.h = h;
  }

  clear() {
    this.w = this.h = 0;
  }
}

export const corner = new Corner();

/// On the box that stands there: its size is measured before it is painted, and again as it changes.
export function standsInCorner(el: HTMLElement) {
  const measure = () => corner.measure(el.offsetWidth, el.offsetHeight);
  corner.clear();
  measure();
  const resized = new ResizeObserver(measure);
  resized.observe(el);
  return {
    destroy() {
      resized.disconnect();
    },
  };
}
