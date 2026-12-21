import { describe, expect, it } from 'vitest';

import { DragPace, PROBE_LIMIT_MS, SeekCost } from './seek-cost';

describe('what an exact seek costs', () => {
  it('calls a file slow at once when the frame is not there in time', () => {
    const cost = new SeekCost();
    cost.landed(cost.sent(), PROBE_LIMIT_MS);
    expect(cost.slow).toBe(true);
  });

  it('needs two late landings, and forgets neither for a quick one between them', () => {
    const cost = new SeekCost();
    cost.landed(cost.sent(), 300);
    expect(cost.slow).toBe(false);
    cost.landed(cost.sent(), 20);
    cost.landed(cost.sent(), 300);
    expect(cost.slow).toBe(true);
  });

  it('keeps an ordinary film fast', () => {
    const cost = new SeekCost();
    for (const ms of [103, 145, 206, 224]) cost.landed(cost.sent(), ms);
    expect(cost.slow).toBe(false);
  });

  it('does not judge by a seek another one followed, nor by the file before', () => {
    const cost = new SeekCost();
    const first = cost.sent();
    cost.sent();
    cost.landed(first, PROBE_LIMIT_MS);
    const last = cost.sent();
    cost.reset();
    cost.landed(last, PROBE_LIMIT_MS);
    expect(cost.slow).toBe(false);
  });
});

describe('the pace of a drag', () => {
  const run = (pace: DragPace, from: number, perSecond: number, t0: number, ms: number) => {
    for (let t = 0; t <= ms; t += 8) pace.move(from + (perSecond * t) / 1000, t0 + t);
    return from + (perSecond * ms) / 1000;
  };

  it('is fast across a film and calm frame by frame', () => {
    const pace = new DragPace();
    run(pace, 0, 80, 0, 200);
    expect(pace.fast).toBe(true);
    pace.reset();
    run(pace, 0, 5, 0, 200);
    expect(pace.fast).toBe(false);
  });

  it('counts backwards the same', () => {
    const pace = new DragPace();
    run(pace, 600, -80, 0, 200);
    expect(pace.fast).toBe(true);
  });

  it('holds its mode between the two bounds', () => {
    const pace = new DragPace();
    let at = run(pace, 0, 20, 0, 300);
    expect(pace.fast).toBe(false);
    at = run(pace, at, 60, 300, 300);
    expect(pace.fast).toBe(true);
    at = run(pace, at, 20, 600, 300);
    expect(pace.fast).toBe(true);
    run(pace, at, 5, 900, 300);
    expect(pace.fast).toBe(false);
  });

  it('takes nothing from two moves of one frame', () => {
    const pace = new DragPace();
    pace.move(0, 0);
    pace.move(50, 1);
    expect(pace.fast).toBe(false);
  });
});
