import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { START_BASE } from './appearance';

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
});
