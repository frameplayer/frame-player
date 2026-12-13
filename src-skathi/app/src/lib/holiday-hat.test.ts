import { describe, expect, it } from 'vitest';
import { hatSeason, hatWorn, parseHatOff } from './holiday-hat';

/// Local dates: the season goes by the viewer's calendar, not UTC's.
const on = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

describe('holiday hat', () => {
  it('is in season from 20 December to 7 January, named by the December', () => {
    expect(hatSeason(on(2026, 12, 19, 23))).toBeNull();
    expect(hatSeason(on(2026, 12, 20, 0))).toBe(2026);
    expect(hatSeason(on(2026, 12, 31, 23))).toBe(2026);
    expect(hatSeason(on(2027, 1, 1, 0))).toBe(2026);
    expect(hatSeason(on(2027, 1, 7, 23))).toBe(2026);
    expect(hatSeason(on(2027, 1, 8, 0))).toBeNull();
    expect(hatSeason(on(2027, 7, 1))).toBeNull();
  });

  it('does not move in a leap year', () => {
    expect(hatSeason(on(2028, 12, 19))).toBeNull();
    expect(hatSeason(on(2028, 12, 20))).toBe(2028);
  });

  it('stays off for the season it was taken off in, and comes back the next', () => {
    expect(hatWorn(on(2026, 12, 24), null)).toBe(true);
    expect(hatWorn(on(2026, 12, 24), 2026)).toBe(false);
    expect(hatWorn(on(2027, 1, 5), 2026)).toBe(false);
    expect(hatWorn(on(2027, 12, 20), 2026)).toBe(true);
    expect(hatWorn(on(2027, 3, 1), null)).toBe(false);
  });

  it('reads anything but a year as a hat that is on', () => {
    expect(parseHatOff(null)).toBeNull();
    expect(parseHatOff('')).toBeNull();
    expect(parseHatOff('yes')).toBeNull();
    expect(parseHatOff('2026')).toBe(2026);
  });
});
