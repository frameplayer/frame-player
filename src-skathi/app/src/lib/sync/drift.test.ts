import { describe, expect, it } from 'vitest';

import {
  CATCHUP_S,
  HARD_SEEK_S,
  MAX_ADJUST,
  MAX_DEADBAND_S,
  MIN_DEADBAND_S,
  PAUSED_TOLERANCE_S,
  correctionFor,
  deadbandFor,
  speedChanged,
} from './drift';

/// A band for the tests that need a fixed one.
const BAND = MAX_DEADBAND_S;

describe('correctionFor, while playing', () => {
  it('leaves imperceptible differences alone', () => {
    expect(correctionFor(0, 1, false, BAND)).toEqual({ do: 'nothing' });
    expect(correctionFor(BAND - 0.01, 1, false, BAND)).toEqual({ do: 'nothing' });
    expect(correctionFor(-(BAND - 0.01), 1, false, BAND)).toEqual({ do: 'nothing' });
  });

  it('slows down when this player is ahead, and speeds up when it is behind', () => {
    const ahead = correctionFor(0.5, 1, false, BAND);
    const behind = correctionFor(-0.5, 1, false, BAND);
    expect(ahead.do).toBe('speed');
    expect(behind.do).toBe('speed');
    if (ahead.do !== 'speed' || behind.do !== 'speed') return;
    expect(ahead.speed).toBeLessThan(1);
    expect(behind.speed).toBeGreaterThan(1);
    expect(1 - ahead.speed).toBeCloseTo(behind.speed - 1, 5);
  });

  it('aims to erase the difference over CATCHUP_S', () => {
    // Half a second behind: 0.5/10 = 5 % fast.
    const plan = correctionFor(-0.5, 1, false, BAND);
    expect(plan.do).toBe('speed');
    if (plan.do !== 'speed') return;
    expect(plan.speed).toBeCloseTo(1 + 0.5 / CATCHUP_S, 5);
  });

  it('never bends the speed further than MAX_ADJUST', () => {
    // The largest drift this band ever sees: the correction has to stay inaudible even there.
    const plan = correctionFor(-(HARD_SEEK_S - 0.01), 1, false, BAND);
    expect(plan.do).toBe('speed');
    if (plan.do !== 'speed') return;
    expect(plan.speed).toBeLessThanOrEqual(1 + MAX_ADJUST + 1e-9);
  });

  it('corrects around the room’s speed rather than around 1', () => {
    // Around the room's 1.5x, not around 1.
    const plan = correctionFor(-0.5, 1.5, false, BAND);
    expect(plan.do).toBe('speed');
    if (plan.do !== 'speed') return;
    expect(plan.speed).toBeCloseTo(1.5 * (1 + 0.5 / CATCHUP_S), 2);
  });

  it('gives up and seeks once catching up would take too long', () => {
    expect(correctionFor(HARD_SEEK_S + 0.01, 1, false, BAND)).toEqual({ do: 'seek' });
    expect(correctionFor(-60, 1, false, BAND)).toEqual({ do: 'seek' });
  });

  it('does nothing with a difference that is not a number', () => {
    // `NaN > x` is false: without the guard this would write NaN to mpv.
    expect(correctionFor(NaN, 1, false, BAND)).toEqual({ do: 'nothing' });
    expect(correctionFor(Infinity, 1, false, BAND)).toEqual({ do: 'nothing' });
  });
});

describe('correctionFor, while paused', () => {
  it('never touches the speed — there is none to bend', () => {
    for (const drift of [0.3, 1, 5, -0.3, -30]) {
      expect(correctionFor(drift, 1, true, BAND).do).not.toBe('speed');
    }
  });

  it('holds a much tighter tolerance than a playing room', () => {
    expect(correctionFor(PAUSED_TOLERANCE_S - 0.01, 1, true, BAND)).toEqual({ do: 'nothing' });
    expect(correctionFor(PAUSED_TOLERANCE_S + 0.01, 1, true, BAND)).toEqual({ do: 'seek' });
    expect(PAUSED_TOLERANCE_S).toBeLessThan(HARD_SEEK_S);
  });

  it('meets a frame stepped by somebody else when asked to, to the frame', () => {
    // One frame at 24 fps is 42 ms: far under the tolerance.
    const frame = 1 / 24;
    expect(correctionFor(frame * 1.5, 1, true, BAND)).toEqual({ do: 'nothing' });
    expect(correctionFor(frame * 1.5, 1, true, BAND, frame)).toEqual({ do: 'seek' });
    expect(correctionFor(-frame * 1.5, 1, true, BAND, frame)).toEqual({ do: 'seek' });
    // One step, either way: neighboring frames differ by a frame, give or take rounding.
    expect(correctionFor(frame * 0.98, 1, true, BAND, frame)).toEqual({ do: 'seek' });
    expect(correctionFor(-frame * 0.98, 1, true, BAND, frame)).toEqual({ do: 'seek' });
    expect(correctionFor(frame * 0.4, 1, true, BAND, frame)).toEqual({ do: 'nothing' });
    // A frame longer than the tolerance (a slideshow) is no looser than it.
    expect(correctionFor(PAUSED_TOLERANCE_S + 0.01, 1, true, BAND, 1)).toEqual({ do: 'seek' });
  });

  it('asks nothing of the frame while playing', () => {
    expect(correctionFor(0.06, 1, false, BAND, 1 / 24)).toEqual(correctionFor(0.06, 1, false, BAND));
  });
});

describe('speedChanged', () => {
  it('ignores a difference too small to be worth an mpv write', () => {
    expect(speedChanged(1, 1.001)).toBe(false);
    expect(speedChanged(1, 1.02)).toBe(true);
    expect(speedChanged(1.05, 1)).toBe(true);
  });
});

describe('deadbandFor', () => {
  it('is the conservative band before anything has been measured', () => {
    expect(deadbandFor(Infinity)).toBe(MAX_DEADBAND_S);
  });

  it('tightens for a relay that is close', () => {
    expect(deadbandFor(10)).toBe(MIN_DEADBAND_S);
    expect(deadbandFor(5)).toBe(MIN_DEADBAND_S);
  });

  it('never goes below what a speed nudge could act on', () => {
    for (const u of [0, 1, 12]) expect(deadbandFor(u)).toBeGreaterThanOrEqual(MIN_DEADBAND_S);
  });

  it('never claims to know the clock better than it does', () => {
    expect(deadbandFor(40)).toBeCloseTo(0.08, 5);
    expect(deadbandFor(60)).toBeCloseTo(0.12, 5);
  });

  it('is capped, so a bad connection cannot make the room give up entirely', () => {
    expect(deadbandFor(500)).toBe(MAX_DEADBAND_S);
  });
});
