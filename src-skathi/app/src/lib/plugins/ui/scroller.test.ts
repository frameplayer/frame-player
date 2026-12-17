import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$lib/chrome.svelte', () => ({ deferWhileResizing: () => false, forgetDeferred: () => {} }));

import { watchView, type Seen } from './scroller';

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
