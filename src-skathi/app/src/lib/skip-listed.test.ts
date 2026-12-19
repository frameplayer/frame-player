import { expect, it } from 'vitest';
import { listedOf, setListed } from './skip-listed.svelte';

const marks = { intro: { start: 0, end: 90 }, recap: null, credits: { start: 1200, end: 1290 } };

it('keeps where playback was when a mark came inside it, and not the place of a later lookup', () => {
  setListed('a', marks, 30);
  expect(listedOf('a', 'intro')).toEqual({ start: 0, end: 90, late: 30 });
  expect(listedOf('a', 'credits')).toEqual({ start: 1200, end: 1290 });
  setListed('a', marks, 60);
  expect(listedOf('a', 'intro')?.late).toBe(30);
  expect(listedOf('b', 'intro')).toBeNull();
  setListed('a', null);
  expect(listedOf('a', 'intro')).toBeNull();
});
