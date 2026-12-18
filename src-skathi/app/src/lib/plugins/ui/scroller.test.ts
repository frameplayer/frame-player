import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$lib/chrome.svelte', () => ({ deferWhileResizing: () => false, forgetDeferred: () => {} }));

import { atNextHand, putBack, reveal, standsAt, watchView, type Seen } from './scroller';

afterEach(() => void vi.unstubAllGlobals());

it('looks again when the list itself is longer or shorter, with everything around it as it was', () => {
  let said!: (entries: unknown[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: typeof said) {
      said = cb;
    }
    observe() {}
    disconnect() {}
  });
  const rect = (top: number, height: number) => () => ({ top, bottom: top + height, width: 600, height });
  const box = Object.assign(new EventTarget(), { scrollTop: 0, getBoundingClientRect: rect(0, 500) });
  vi.stubGlobal('document', { documentElement: box });
  const el = { parentElement: null, closest: () => null, getBoundingClientRect: rect(1000, 400) };
  const size = (target: unknown, height: number) => ({ target, contentRect: { width: 600, height }, borderBoxSize: [{ inlineSize: 600, blockSize: height }], contentBoxSize: [{ inlineSize: 600, blockSize: height }] });

  const seen: Seen[] = [];
  watchView(el as unknown as HTMLElement, (s) => seen.push(s));
  said([size(el, 400), size(box, 500)]);
  expect(seen.at(-1)).toEqual({ width: 600, from: -1000, to: -500 });
  // 300 px of cards came over from the list above: the page is as long as it was.
  el.getBoundingClientRect = rect(700, 700);
  said([size(el, 700)]);
  expect(seen.at(-1)).toEqual({ width: 600, from: -700, to: -200 });
});

/** A page of `rows` rows of cards 100 high under `head` px, in a box 500 high, as the engine scrolls it. */
function paged(head: number, rows: number) {
  const box = {
    top: 0,
    get scrollTop() {
      return this.top;
    },
    set scrollTop(to: number) {
      this.top = Math.max(0, Math.min(to, head + rows * 100 - 500));
    },
    getBoundingClientRect: () => ({ top: 40, bottom: 540 }),
  };
  vi.stubGlobal('document', { documentElement: box });
  const at = (down: number) => ({ parentElement: null, closest: () => null, getBoundingClientRect: () => ({ top: 40 + head + down - box.top }) }) as unknown as HTMLElement;
  return { box, list: at(0), card: (row: number) => at(row * 100) };
}

it('puts a card back where it was pressed, whatever stands above its list now', () => {
  const before = paged(200, 60);
  before.box.scrollTop = 3150;
  const place = standsAt(before.card(31), 3100);
  expect(place).toEqual({ top: 150, list: -2950, left: 0 });

  const same = paged(200, 60);
  putBack(same.list, 3100, place);
  expect(same.box.scrollTop).toBe(3150);
  // A line more over the list, and the card a row further down in it.
  const moved = paged(260, 60);
  putBack(moved.list, 3200, place);
  expect(moved.box.scrollTop).toBe(3310);
  // The card is gone: the list stands where it stood.
  const gone = paged(200, 59);
  putBack(gone.list, null, place);
  expect(gone.box.scrollTop).toBe(3150);
  // Shorter than it was: as far as it goes.
  const short = paged(200, 10);
  putBack(short.list, null, place);
  expect(short.box.scrollTop).toBe(700);
});

it('a card in view is left where it is, and one that is not is brought in', () => {
  const { box, list } = paged(0, 60);
  box.scrollTop = 1000;
  reveal(list, 1200, 100);
  expect(box.scrollTop).toBe(1000);
  reveal(list, 1450, 100);
  expect(box.scrollTop).toBe(1058);
  reveal(list, 300, 100);
  expect(box.scrollTop).toBe(292);
});

it('waits for the next press, not for the one that is being handled', () => {
  vi.useFakeTimers();
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  const then = vi.fn();
  const end = atNextHand(then);
  win.dispatchEvent(new Event('keydown'));
  expect(then).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  win.dispatchEvent(new Event('wheel'));
  expect(then).toHaveBeenCalledTimes(1);
  end();
  win.dispatchEvent(new Event('pointerdown'));
  expect(then).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
