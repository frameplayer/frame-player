/** The way in for the rest of the page: a plugin's surface drawn in an element. */
import { mount, unmount } from 'svelte';
import { Surface, type SurfaceOptions } from './surface.svelte';
import SurfaceView from './SurfaceView.svelte';
import type { Dropped } from './tree.svelte';

export type { PageSeen, SurfaceEvent, SurfaceOptions } from './surface.svelte';

export interface MountedSurface {
  /** A batch as it came from the isolate, whatever it is: nothing thrown here is the plugin's doing. */
  apply(buffer: unknown): void;
  /** Its element stands in another box than it did. */
  moved(): void;
  /** Escape, or the head's button (`pressed`): the way back of the page on screen. False when it has none, or did not react to the last Escape. */
  back(pressed?: boolean): boolean;
  /** Kept on screen while the next isolate draws: what it lifted out of its box (a card's menu) goes. */
  hold(): void;
  destroy(): void;
  /** What the plugin sent that this player does not draw, for its log. */
  readonly dropped: Dropped;
}

/** Draws surface `id` of a plugin in `target`. The batches must come in the order they were sent. */
export function mountSurface(target: HTMLElement, id: number, options: SurfaceOptions): MountedSurface {
  const surface = new Surface(id, options);
  const view = mount(SurfaceView, { target, props: { surface } });
  return {
    apply: (buffer) => surface.apply(buffer),
    moved: () => surface.moved(),
    back: (pressed) => surface.back(pressed),
    hold: () => surface.hold(),
    destroy() {
      surface.end();
      void unmount(view);
    },
    get dropped() {
      return surface.dropped;
    },
  };
}
