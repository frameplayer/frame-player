import { describe, expect, it } from 'vitest';
import { guestStep, storedFrame } from './window-stored';

const entry = (o: Record<string, unknown>) => JSON.stringify(o);
const g = { x: 300, y: 200, w: 2400, h: 1350 };

describe('the remembered frame the shell places the window at', () => {
  it('is the stored frame when remembering is on', () => {
    expect(storedFrame(entry({ v: 3, remember: true, geometry: g }))).toEqual(g);
    // A frame on a monitor left of or above the main one.
    expect(storedFrame(entry({ v: 3, remember: true, geometry: { ...g, x: -2000, y: -300 } }))).toEqual({ ...g, x: -2000, y: -300 });
  });

  it('is none when remembering is off, or from a payload before version 2', () => {
    expect(storedFrame(entry({ v: 3, remember: false, geometry: g }))).toBeNull();
    expect(storedFrame(entry({ v: 3, geometry: g }))).toBeNull();
    expect(storedFrame(entry({ remember: true, geometry: g }))).toBeNull();
    expect(storedFrame(entry({ v: 1, remember: true, geometry: g }))).toBeNull();
  });

  it('is none for nothing stored, a broken entry or a frame nobody stores', () => {
    expect(storedFrame(null)).toBeNull();
    expect(storedFrame('')).toBeNull();
    expect(storedFrame('{')).toBeNull();
    expect(storedFrame('null')).toBeNull();
    expect(storedFrame(entry({ v: 3, remember: true, geometry: null }))).toBeNull();
    expect(storedFrame(entry({ v: 3, remember: true, geometry: { ...g, w: 80 } }))).toBeNull();
    expect(storedFrame(entry({ v: 3, remember: true, geometry: { ...g, h: '900' } }))).toBeNull();
  });
});

describe('the step a window opened by another player stands aside by', () => {
  it('is none for the first player and grows by 32 px a window, restarting after eight', () => {
    expect(guestStep(0, 1)).toBe(0);
    expect(guestStep(1, 1)).toBe(32);
    expect(guestStep(8, 1)).toBe(256);
    expect(guestStep(9, 1)).toBe(32);
  });
  it('is in physical px at the display scale', () => {
    expect(guestStep(1, 1.5)).toBe(48);
    expect(guestStep(2, 0)).toBe(64);
  });
});
