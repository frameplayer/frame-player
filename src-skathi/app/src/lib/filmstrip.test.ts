import { describe, expect, it } from 'vitest';
import { bounded, cellsIn, clampView, cutsOf, gridCell, gridStep, labelsIn, leastSpan, snapped, strideFor, viewFor, zoomed, type Change } from './filmstrip';

const FPS = 24;

describe('the view', () => {
  it('stays inside the film and no closer than one frame a cell', () => {
    expect(clampView({ from: -5, span: 20 }, 100, 1)).toEqual({ from: 0, span: 20 });
    expect(clampView({ from: 95, span: 20 }, 100, 1)).toEqual({ from: 80, span: 20 });
    expect(clampView({ from: 50, span: 0.01 }, 100, 1).span).toBe(1);
    expect(clampView({ from: 3, span: 500 }, 100, 1)).toEqual({ from: 0, span: 100 });
  });

  it('shows the whole loop with room on both sides, a very short one in the middle', () => {
    const v = viewFor(100, 170, 120, 3000, 1);
    expect(v.span).toBeCloseTo(100);
    expect(v.from).toBeCloseTo(85);
    const short = viewFor(100, 100.1, 100, 3000, 1);
    expect(short.from + short.span / 2).toBeCloseTo(100.05);
  });

  it('with A alone holds A and the playhead', () => {
    for (const at of [100, 140, 900]) {
      const v = viewFor(100, null, at, 3000, 1);
      expect(v.from).toBeLessThan(100);
      expect(v.from + v.span).toBeGreaterThan(at);
    }
  });

  it('zooms about the pointer', () => {
    const v = zoomed({ from: 100, span: 40 }, 0.5, 0.25, 3000, 1);
    expect(v.from + v.span * 0.25).toBeCloseTo(110);
    expect(v.span).toBe(20);
  });
});

describe('the cells', () => {
  it('are near the picture’s own width at every zoom, and never less than a frame', () => {
    for (let span = 1; span < 3000; span *= 1.3) {
      const stride = strideFor(span, 1200, 114, FPS);
      const px = (stride / FPS / span) * 1200;
      if (stride > 1) expect(px).toBeGreaterThan(114 * 0.7);
      expect(px).toBeLessThan(114 * 1.42);
    }
    expect(strideFor(leastSpan(1200, 114, FPS), 1200, 114, FPS)).toBe(1);
  });

  it('cover the view, and those of one zoom are among those of the next', () => {
    const v = { from: 10.3, span: 8 };
    const cells = cellsIn(v, 16, FPS, 100);
    expect(cells[0] / FPS).toBeLessThanOrEqual(v.from);
    expect((cells[cells.length - 1] + 16) / FPS).toBeGreaterThanOrEqual(v.from + v.span);
    const closer = cellsIn(v, 8, FPS, 100);
    expect(cells.slice(1).every((n) => closer.includes(n))).toBe(true);
  });

  it('end with the film', () => {
    expect(cellsIn({ from: 0, span: 1 }, 8, FPS, 1)).toEqual([0, 8, 16]);
  });

  it('carry times far enough apart', () => {
    for (let span = 0.4; span < 9000; span *= 1.7) {
      const v = { from: 7.3, span };
      const { times } = labelsIn(v, strideFor(span, 1200, 114, FPS), 1200, FPS, 10000, 84);
      expect(times.length).toBeGreaterThan(1);
      for (let i = 1; i < times.length; i++) expect(((times[i] - times[i - 1]) / span) * 1200).toBeGreaterThanOrEqual(83.9);
    }
    expect(labelsIn({ from: 600.7, span: 10.6 }, 32, 1200, FPS, 3000, 84)).toEqual({ fine: false, times: [601, 602, 603, 604, 605, 606, 607, 608, 609, 610, 611] });
  });
});

it('the storyboard’s grid is the host’s', () => {
  expect(gridStep(3130)).toBe(10);
  expect(gridStep(240)).toBe(1);
  expect(gridStep(20)).toBe(0.25);
  expect(gridStep(36000)).toBe(36);
  expect(gridCell(14.9, 10, 3130)).toBe(1);
  expect(gridCell(15, 10, 3130)).toBe(2);
  expect(gridCell(3130, 10, 3130)).toBe(312);
});

describe('the cuts', () => {
  const run = (levels: number[]): Change[] => levels.map((change, i) => ({ at: i / FPS, change }));

  it('are the frames that change alone', () => {
    expect(cutsOf(run([1, 1, 2, 1, 40, 1, 2, 1, 1]))).toEqual([4 / FPS]);
  });

  it('are found inside movement that is weaker by far, and not made of movement', () => {
    expect(cutsOf(run([8, 9, 8, 9, 50, 9, 8, 9, 8]))).toEqual([4 / FPS]);
    expect(cutsOf(run([14, 16, 15, 17, 20, 16, 15, 14, 16]))).toEqual([]);
  });

  it('leaves a quiet picture alone', () => {
    expect(cutsOf(run([0, 0, 0, 0, 5, 0, 0, 0]))).toEqual([]);
  });
});

describe('a mark', () => {
  it('takes the cut near it, else a whole frame', () => {
    expect(snapped(10.1, [8, 10, 10.15], 0.2, FPS)).toBe(10.15);
    expect(snapped(10.51, [8, 10], 0.2, FPS)).toBeCloseTo(252 / FPS);
  });

  it('never crosses the other one', () => {
    expect(bounded('a', 20, 15, 100, FPS)).toBeCloseTo(15 - 2 / FPS);
    expect(bounded('b', 3, 15, 100, FPS)).toBeCloseTo(15 + 2 / FPS);
    expect(bounded('b', 300, 15, 100, FPS)).toBe(100);
    expect(bounded('a', -3, null, 100, FPS)).toBe(0);
  });
});
