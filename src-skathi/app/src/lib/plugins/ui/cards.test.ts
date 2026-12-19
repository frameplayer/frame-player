import { describe, expect, it } from 'vitest';
import { cardStep, Drawn, EndCalls, entryOf, gridCells, gridStep, inView, lengthOf, listCells, nearEnd } from './cards';

it('a grid fills its width with whole pixels and never goes under two columns', () => {
  for (const shape of ['poster', 'wide', 'square'] as const) {
    for (let room = 100; room < 2600; room += 7) {
      const c = gridCells(room, shape);
      const used = c.columns * c.width + (c.columns - 1) * 16;
      expect(c.columns).toBeGreaterThanOrEqual(2);
      expect(Number.isInteger(c.width) && Number.isInteger(c.height)).toBe(true);
      expect(used).toBeLessThanOrEqual(room);
      expect(room - used).toBeLessThan(c.columns);
    }
  }
});

it('draws what is in view and a little more, for any place it is scrolled to', () => {
  const c = gridCells(1000, 'poster');
  const count = 2000;
  for (let from = -900; from < lengthOf(c, count) + 900; from += 173) {
    const seen = { from, to: from + 700 };
    const [a, b] = inView(c.stepY, c.height, c.columns, count, seen, 2);
    expect(b - a).toBeLessThanOrEqual(c.columns * 8);
    for (let i = 0; i < count; i++) {
      const top = Math.floor(i / c.columns) * c.stepY;
      if (top < seen.to && top + c.height > seen.from) expect(i >= a && i < b).toBe(true);
    }
  }
  expect(inView(c.stepY, c.height, c.columns, 0, { from: 0, to: 700 }, 2)).toEqual([0, 0]);
  expect(lengthOf(listCells(600, 'wide'), 0)).toBe(0);
});

it('the arrows walk a grid and stay in it', () => {
  // 0 1 2 3 / 4 5 6 7 / 8 9
  expect(gridStep('ArrowRight', 3, 10, 4)).toBe(4);
  expect(gridStep('ArrowDown', 1, 10, 4)).toBe(5);
  expect(gridStep('ArrowDown', 6, 10, 4)).toBe(9);
  expect(gridStep('ArrowDown', 9, 10, 4)).toBe(null);
  expect(gridStep('ArrowUp', 2, 10, 4)).toBe(null);
  expect(gridStep('ArrowLeft', 0, 10, 4)).toBe(null);
  expect(gridStep('End', 0, 10, 4)).toBe(9);
  expect(gridStep('ArrowRight', 3, 10, 1)).toBe(null);
});

it('a key goes over the cards that are switched off', () => {
  const step = (key: string, at: number, columns: number, off: number[]) => cardStep(key, at, 10, columns, (i) => !off.includes(i));
  expect(step('ArrowRight', 0, 4, [1, 2])).toBe(3);
  expect(step('ArrowDown', 1, 4, [5])).toBe(9);
  expect(step('ArrowUp', 9, 4, [5, 1])).toBe(null);
  expect(step('Home', 5, 1, [0, 1])).toBe(2);
  expect(step('End', 0, 4, [9])).toBe(8);
  expect(step('End', 8, 4, [9])).toBe(null);
  // A shelf is one line: the ends are of all its cards, drawn or not.
  expect(step('End', 0, Infinity, [])).toBe(9);
  expect(step('ArrowRight', 3, Infinity, [])).toBe(4);
  expect(step('ArrowDown', 3, Infinity, [])).toBe(null);
});

it('the Tab key comes to a card that is drawn and can be pressed', () => {
  const on = (i: number) => i !== 0 && i !== 20;
  expect(entryOf([0, 1, 2], -1, on)).toBe(1);
  expect(entryOf([0, 1, 2], 2, on)).toBe(2);
  // The last one is scrolled out of the page, or was switched off.
  expect(entryOf([20, 21, 22], 2, on)).toBe(21);
  expect(entryOf([20, 21, 22], 20, on)).toBe(21);
  expect(entryOf([], -1, on)).toBe(-1);
});

it('a large row has a poster as large as the catalog page\'s, 116 wide, and room for it, the other shapes as tall as stands well', () => {
  expect(listCells(800, 'poster', true)).toMatchObject({ picture: { width: 116, height: 174 }, height: 190, stepY: 194, columns: 1 });
  expect(listCells(800, 'wide', true).picture).toEqual({ width: 160, height: 90 });
  expect(listCells(800, 'square', true).picture).toEqual({ width: 96, height: 96 });
  expect(listCells(800, 'poster')).toMatchObject({ picture: { width: 48, height: 72 }, height: 88, stepY: 92 });
});

describe('when a list says its end is near', () => {
  const near = (calls: EndCalls, length: number, page?: string) => calls.due(true, length, page);

  it('is once for each length without a page', () => {
    const calls = new EndCalls();
    expect(calls.due(false, 60, undefined)).toBe(false);
    expect(near(calls, 0)).toBe(false);
    expect([near(calls, 60), near(calls, 60), near(calls, 120), near(calls, 120), near(calls, 60)]).toEqual([true, false, true, false, true]);
  });

  it('is once for each page while the length stands', () => {
    const calls = new EndCalls();
    expect([near(calls, 3, '1'), near(calls, 3, '1'), near(calls, 3, '2'), near(calls, 3, '2')]).toEqual([true, false, true, false]);
    // A page that comes again asks for nothing: two of them in turn would never stop.
    expect([near(calls, 3, '1'), near(calls, 3, '2')]).toEqual([false, false]);
    expect([near(calls, 5, '2'), near(calls, 5, '2'), near(calls, 5, '3')]).toEqual([true, false, true]);
    // Changed while the end was far away: told when it is near.
    expect(calls.due(false, 5, '4')).toBe(false);
    expect(near(calls, 5, '4')).toBe(true);
  });

  it('does not come again for a page it has forgotten', () => {
    const calls = new EndCalls();
    const round = () => Array.from({ length: 1001 }, (_, i) => near(calls, 3, `p${i}`)).filter(Boolean).length;
    expect([round(), round(), round()]).toEqual([1000, 0, 0]);
    expect(near(calls, 4, 'p0')).toBe(true);
  });

  it('is not for a page that is named late or taken away, but for the one named', () => {
    const calls = new EndCalls();
    expect([near(calls, 3), near(calls, 3, 'next'), near(calls, 3), near(calls, 3, 'next')]).toEqual([true, true, false, false]);
  });
});

it('the end of a list is near from three lines under the view on, and never of a list that is away from it', () => {
  const near = (count: number, from: number) => nearEnd(inView(100, 90, 6, count, { from, to: from + 300 }, 1)[1], count, 6);
  // Ten lines, three in view.
  expect([near(60, 0), near(60, 300), near(60, 400), near(60, 700)]).toEqual([false, false, true, true]);
  // One line, two, and two with the last not full, far below the view; then in it.
  expect([6, 12, 7].map((count) => near(count, -4000))).toEqual([false, false, false]);
  expect([6, 12, 7].map((count) => near(count, 0))).toEqual([true, true, true]);
});

it('a card drawn where it was is the very object it was, so that a scroll writes only to the cards that came', () => {
  const drawn = new Drawn<string>();
  const row = (from: number, cards: string) => [...cards].map((card, k) => ({ card, i: from + k }));
  const first = drawn.of(row(0, 'abcd'));
  const next = drawn.of(row(2, 'cdef'));
  expect(next).toEqual(row(2, 'cdef'));
  expect([next[0] === first[2], next[1] === first[3]]).toEqual([true, true]);
  // Moved by a card put before it, it is another: its place is written.
  const moved = drawn.of(row(3, 'cdef'));
  expect(moved).toEqual(row(3, 'cdef'));
  // Gone and back, nothing of it was kept.
  drawn.of([]);
  expect(drawn.of(row(3, 'cdef'))[0]).not.toBe(moved[0]);
});
