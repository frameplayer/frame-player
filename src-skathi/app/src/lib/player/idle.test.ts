/**
 * When mpv is unloaded on the start screen. A reason forgotten here is an open
 * that finds its player gone under it, which no screenshot shows.
 */
import { describe, expect, it } from 'vitest';

import { mpvIdle, unloadIn, unloadPlan, WANTED_MS, type MpvUse } from './idle';

const none: MpvUse = {
  file: false,
  opening: false,
  torrent: false,
  choosing: false,
  onboarding: false,
  casting: false,
  settings: false,
  room: false,
};

describe('unloadPlan', () => {
  const fallback = { what: 'mpv', afterMs: 60_000 } as const;
  it('reads the switch', () => {
    expect(unloadPlan('off', fallback)).toBeNull();
    expect(unloadPlan('15', fallback)).toEqual({ what: 'mpv', afterMs: 15_000 });
    expect(unloadPlan('0', null)).toEqual({ what: 'mpv', afterMs: 0 });
    expect(unloadPlan('context:2.5', fallback)).toEqual({ what: 'context', afterMs: 2500 });
  });
  it('is the default for anything else', () => {
    for (const s of ['', ' ', 'soon', '-1', 'context:', 'Infinity']) expect(unloadPlan(s, fallback)).toEqual(fallback);
    expect(unloadPlan('', null)).toBeNull();
  });
});

describe('mpvIdle', () => {
  it('is a start screen with an mpv nobody uses', () => {
    expect(mpvIdle(true, true, none)).toBe(true);
    expect(mpvIdle(false, true, none)).toBe(false);
    expect(mpvIdle(true, false, none)).toBe(false);
  });
  it.each(Object.keys(none))('is refused by %s alone', (why) => {
    expect(mpvIdle(true, true, { ...none, [why]: true })).toBe(false);
  });
});

describe('unloadIn', () => {
  it('waits out an open that has just begun', () => {
    expect(unloadIn(10_000, 9_000)).toBe(WANTED_MS - 1000);
    expect(unloadIn(10_000, 10_000 - WANTED_MS)).toBe(0);
    expect(unloadIn(10_000, -Infinity)).toBe(0);
  });
});
