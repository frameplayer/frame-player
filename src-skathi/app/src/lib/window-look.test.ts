import { describe, expect, it } from 'vitest';
import { ROUNDING, corners, parseRounding, parseWindowButtons, withAll, withCorner } from './window-look';

describe('the corners', () => {
  it('are concentric by default: the window less the gap', () => {
    expect(corners(ROUNDING)).toEqual({ window: 26, islands: 16, bar: 16 });
    expect(corners(withAll(ROUNDING, 20))).toEqual({ window: 20, islands: 10, bar: 10 });
  });

  it('the one slider goes from 20 to 26', () => {
    expect(withAll(ROUNDING, 4).all).toBe(20);
    expect(withAll(ROUNDING, 90).all).toBe(26);
  });

  it('one set apart leaves the others where they were', () => {
    const r = withCorner(withAll(ROUNDING, 22), 'bar', 23);
    expect(corners(r)).toEqual({ window: 22, islands: 12, bar: 23 });
    expect(corners({ ...r, own: null })).toEqual({ window: 22, islands: 12, bar: 12 });
    expect(corners(withCorner(ROUNDING, 'islands', 40)).islands).toBe(16);
  });

  it('a bar saved rounder than its limit comes back at the limit', () => {
    expect(corners(parseRounding('{"all":26,"own":{"bar":32}}')).bar).toBe(24);
  });

  it('round-trips, and broken text is the default', () => {
    const r = withCorner(withAll(ROUNDING, 21), 'window', 17);
    expect(parseRounding(JSON.stringify(r))).toEqual(r);
    expect(parseRounding('{"all":"x","own":3}')).toEqual(ROUNDING);
    expect(parseRounding('no')).toEqual(ROUNDING);
    expect(parseRounding(null)).toEqual(ROUNDING);
  });

  it('the window buttons are round unless picked', () => {
    expect(parseWindowButtons(null)).toBe('round');
    expect(parseWindowButtons('island')).toBe('island');
    expect(parseWindowButtons('dots')).toBe('round');
  });
});
