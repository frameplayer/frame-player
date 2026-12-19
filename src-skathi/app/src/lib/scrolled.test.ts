import { expect, it } from 'vitest';
import { scrolledTo } from './scrolled';

it('a box is read once for an event, however many hear it, and again for the next one', () => {
  let reads = 0;
  const box = { get scrollTop() { return ++reads * 10; } } as HTMLElement;
  const e = new Event('scroll');
  expect([scrolledTo(e, box), scrolledTo(e, box)]).toEqual([10, 10]);
  expect(scrolledTo(new Event('scroll'), box)).toBe(20);
  expect(reads).toBe(2);
});
