import { describe, expect, it } from 'vitest';

import { movedTo, placeFrom, rowsInSight, titlesWith, windowAround } from './queue-window';

describe('a long queue', () => {
  it('is held around the entry that plays, and up to its ends', () => {
    expect(windowAround(1180, 670, 300)).toEqual([520, 820]);
    expect(windowAround(1180, 0, 300)).toEqual([0, 300]);
    expect(windowAround(1180, 1179, 300)).toEqual([880, 1180]);
    expect(windowAround(12, 5, 300)).toEqual([0, 12]);
  });

  it('goes round its own ends only when it repeats', () => {
    expect(placeFrom(1180, 1179, 1, true)).toBe(0);
    expect(placeFrom(1180, 0, -1, true)).toBe(1179);
    expect(placeFrom(1180, 1179, 1, false)).toBeNull();
    expect(placeFrom(1180, 299, 1, false)).toBe(300);
    expect(placeFrom(0, 0, 1, true)).toBeNull();
  });

  it('is reordered by place', () => {
    expect(movedTo(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(movedTo(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('draws the rows in sight and no others, at the end of the list too', () => {
    expect(rowsInSight(1180, 34, 0, 300, 0)).toEqual([0, 9]);
    const [from, to] = rowsInSight(1180, 34, 1180 * 34 - 300, 300, 8);
    expect(to).toBe(1180);
    expect(to - from).toBeLessThan(20);
    // Scrolled past a list a filter has just made short.
    expect(rowsInSight(3, 34, 20_000, 300)[1]).toBe(3);
    expect(rowsInSight(0, 34, 0, 300)).toEqual([0, 0]);
  });

  it('is searched by the words of its titles', () => {
    expect(titlesWith(['Episode 1', 'Episode 671: The Harbour', 'Episode 67'], 'harb 671')).toEqual([1]);
    expect(titlesWith(['a', 'b'], '  ')).toEqual([0, 1]);
  });
});
