import { expect, it } from 'vitest';

import css from '../shell/Overrides.svelte?raw';
import { cutOut } from './cut-out';

it('cuts the box out of everything the element paints', () => {
  const path = cutOut(8, 8, 180, 100, 8, 196, 136);
  expect(path).toContain('evenodd');
  expect(path).toContain('M-32 -32H228V168H-32Z');
  expect(path).toContain('M16 8H180A');
});

it("leaves the near preview's paint to the plate, which is cut where the host's frame is", () => {
  // The exact frame is a native layer under the page: a background on the popup itself covers it.
  const rule = /\.hovertip\[data-place='near'\]\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toContain('bottom');
  expect(rule).not.toMatch(/background|backdrop-filter|box-shadow/);
});
