import { describe, expect, it } from 'vitest';

import { columnsFor, shelfShown } from './layout';

describe('a page’s columns', () => {
  it('follow the window’s width, as the catalog’s grid does', () => {
    expect(columnsFor(1280)).toEqual({ poster: 5, wide: 3 });
    expect(columnsFor(904)).toEqual({ poster: 5, wide: 3 });
    expect(columnsFor(903)).toEqual({ poster: 4, wide: 3 });
    expect(columnsFor(737)).toEqual({ poster: 3, wide: 2 });
    expect(columnsFor(571)).toEqual({ poster: 2, wide: 1 });
  });
});

describe('a shelf before "All"', () => {
  it('is one row without a limit', () => {
    expect(shelfShown(3, null, 5)).toBe(3);
    expect(shelfShown(5, null, 5)).toBe(5);
    expect(shelfShown(16, null, 5)).toBe(5);
  });

  it('shows everything within its limit, and whole rows of it past that', () => {
    expect(shelfShown(7, 10, 5)).toBe(7);
    expect(shelfShown(10, 10, 5)).toBe(10);
    expect(shelfShown(16, 10, 5)).toBe(10);
    // Four across: ten would end a row half way.
    expect(shelfShown(16, 10, 4)).toBe(8);
    expect(shelfShown(16, 10, 3)).toBe(9);
    // A limit under one row is still a row.
    expect(shelfShown(16, 2, 5)).toBe(5);
    expect(shelfShown(0, 10, 5)).toBe(0);
  });
});
