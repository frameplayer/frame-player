import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { tick } from 'svelte';

import { keepScroll } from './keep-scroll';

/** A box 100 high over a page of `length`, as the engine scrolls it: no further than the page goes. */
class Box extends EventTarget {
  length = 100;
  #top = 0;
  get scrollTop() {
    return this.#top;
  }
  set scrollTop(to: number) {
    this.#top = Math.max(0, Math.min(to, this.length - 100));
    this.dispatchEvent(new Event('scroll'));
  }
}

let grew: () => void;
let box: Box;
const keep = (back: number) => keepScroll(box as unknown as HTMLElement, {} as HTMLElement, back);

beforeEach(() => {
  box = new Box();
  vi.stubGlobal('ResizeObserver', class {
    constructor(said: () => void) {
      grew = said;
    }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => void vi.unstubAllGlobals());

it('brings a page back to where it was left, at once when it is as long as it was', async () => {
  box.length = 2000;
  const end = keep(1000);
  await tick();
  expect(box.scrollTop).toBe(1000);
  box.scrollTop = 300;
  expect(end()).toBe(300);
});

it('waits for a page that is drawn anew to be long enough', async () => {
  const end = keep(1000);
  await tick();
  expect(box.scrollTop).toBe(0);
  box.length = 600;
  grew();
  expect(box.scrollTop).toBe(500);
  box.length = 2000;
  grew();
  expect(box.scrollTop).toBe(1000);
  // Reached: what grows from here on moves nothing.
  box.scrollTop = 40;
  grew();
  expect(box.scrollTop).toBe(40);
  expect(end()).toBe(40);
});

it('left before it was long enough, is still where it was; scrolled by hand, where the hand put it', async () => {
  expect(keep(1000)()).toBe(1000);
  const end = keep(1000);
  box.length = 600;
  box.dispatchEvent(new Event('wheel'));
  box.scrollTop = 200;
  box.length = 2000;
  grew();
  await tick();
  expect(end()).toBe(200);
  // A press stops it half-way, and scrolls nothing itself.
  box.length = 600;
  const pressed = keep(1000);
  grew();
  box.dispatchEvent(new Event('pointerdown'));
  expect(pressed()).toBe(500);
});
