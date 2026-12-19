import { expect, it } from 'vitest';
import { roundRow } from './round';

it('rounds the buttons of a title\'s page and those beside a compact select, not those beside a field or a full select', () => {
  const button = { tag: 'fp-button', props: {} };
  const select = (compact: boolean) => ({ tag: 'fp-select', props: { compact } });
  expect(roundRow([button], true)).toBe(true);
  expect(roundRow([button], false)).toBe(false);
  for (const titled of [true, false]) {
    expect(roundRow([button, select(true)], titled)).toBe(true);
    expect(roundRow([button, select(false)], titled)).toBe(false);
    expect(roundRow([button, select(false), select(true)], titled)).toBe(false);
    expect(roundRow([button, { tag: 'fp-input', props: {} }], titled)).toBe(false);
    expect(roundRow([button, { tag: 'fp-tabs', props: {} }], titled)).toBe(false);
  }
});
