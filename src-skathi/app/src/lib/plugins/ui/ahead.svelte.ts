/** The one queue of pictures fetched ahead (`ahead.ts`): what is under way, and what on screen holds it back. */
import { Ahead } from './ahead';

let changes = $state(0);

export const ahead = new Ahead(
  (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  () => changes++,
);

/** The pictures under way, each drawn by `AheadPictures.svelte` until it has loaded or failed. */
export function underWay(): string[] {
  void changes;
  return [...ahead.running];
}

/**
 * Which `AheadPictures.svelte` draws them: the first one mounted, while it is. Two plugin pages on screen at once
 * would otherwise fetch each picture twice.
 */
let drawer = $state<symbol | null>(null);
export const drawing = {
  claim(me: symbol): void {
    drawer ??= me;
  },
  /** The one that drew went with its page: what it drew is gone, and another page's takes over what comes. */
  release(me: symbol): void {
    if (drawer !== me) return;
    drawer = null;
    ahead.stop();
  },
  free(): boolean {
    return drawer === null;
  },
  is(me: symbol): boolean {
    return drawer === me;
  },
};

/**
 * `{@attach loading(src)}` on a picture of the page: while it loads, nothing is fetched ahead (`busy`). Again for
 * each `src` the element is given; one already in (the gate's memory answered at once) holds nothing back.
 */
export function loading(src: string | null | undefined) {
  return (img: HTMLImageElement) => {
    if (!src || img.complete) return;
    ahead.busy(1);
    let open = true;
    const end = () => {
      if (!open) return;
      open = false;
      img.removeEventListener('load', end);
      img.removeEventListener('error', end);
      ahead.busy(-1);
    };
    img.addEventListener('load', end);
    img.addEventListener('error', end);
    return end;
  };
}
