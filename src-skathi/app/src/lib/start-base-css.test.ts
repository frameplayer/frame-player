import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { BLACK_BASE, START_BASE, startBase } from './appearance';

// The macOS host paints these over the video layer for the page's own `--base`, the Windows host over the window
// through a fullscreen change (bridge.svelte.ts).
it('START_BASE is app.css `--base` in every theme', () => {
  const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  const baseAfter = (selector: string): string | undefined => {
    const at = css.indexOf(selector);
    return at < 0 ? undefined : /--base:\s*(#[0-9a-f]{6})/i.exec(css.slice(at, css.indexOf('}', at)))?.[1];
  };
  expect(baseAfter(':root {')).toBe(START_BASE.glass);
  expect(baseAfter("html[data-theme='matte'] {")).toBe(START_BASE.matte);
  expect(baseAfter("html[data-theme='minimal'] {")).toBe(START_BASE.minimal);
  expect(baseAfter('html[data-black-ground] {')).toBe(BLACK_BASE);
  // Equal weights: the black one wins by standing after the themes.
  expect(css.indexOf('html[data-black-ground] {')).toBeGreaterThan(css.indexOf("html[data-theme='minimal'] {"));
});

it('the black ground stands in for every theme', () => {
  expect(startBase('matte', false)).toBe(START_BASE.matte);
  expect(startBase('matte', true)).toBe(BLACK_BASE);
});
