import { describe, expect, it } from 'vitest';
import { filterChoices, placeList, rowsInView, scrollToRow, STEP } from './choices';

const episodes = Array.from({ length: 1200 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} · Episode ${i + 1}` }));

describe('filterChoices', () => {
  it('keeps every choice when nothing is typed', () => {
    expect(filterChoices(episodes, '  ')).toHaveLength(1200);
  });

  it('keeps the order and every word, whatever the case', () => {
    expect(filterChoices(episodes, '107').slice(0, 3)).toEqual([106, 1069, 1070]);
    expect(filterChoices([{ value: 'a', label: 'Dub · Studio' }, { value: 'b', label: 'Sub' }], 'studio DUB')).toEqual([0]);
  });
});

describe('rowsInView', () => {
  it('draws the rows in view and a few each way', () => {
    expect(rowsInView(1200, 0, 300)).toEqual([0, Math.ceil(300 / STEP) + 6]);
    const [from, to] = rowsInView(1200, 500 * STEP, 300);
    expect(from).toBe(494);
    expect(to).toBeGreaterThan(500 + 300 / STEP);
  });

  it('never goes past the list', () => {
    expect(rowsInView(3, 0, 300)).toEqual([0, 3]);
    expect(rowsInView(0, 0, 300)).toEqual([0, 0]);
  });
});

describe('scrollToRow', () => {
  it('scrolls only as far as brings the row into view', () => {
    expect(scrollToRow(5, 0, 300)).toBe(0);
    expect(scrollToRow(100, 0, 300)).toBe(100 * STEP + 30 - 300);
    expect(scrollToRow(2, 50 * STEP, 300)).toBe(2 * STEP);
  });
});

describe('placeList', () => {
  const field = { left: 100, top: 200, bottom: 236, width: 300 };

  it('hangs under the field where there is room', () => {
    expect(placeList(field, 1280, 800, 360)).toEqual({ left: 100, width: 300, top: 242, bottom: null, maxHeight: 360 });
  });

  it('stands on the field when the room under it is short and the room over it is larger', () => {
    const low = { ...field, top: 700, bottom: 736 };
    expect(placeList(low, 1280, 800, 360)).toEqual({ left: 100, width: 300, top: null, bottom: 106, maxHeight: 360 });
  });

  it('is no narrower than its least and never past the window', () => {
    const p = placeList({ left: 1200, top: 100, bottom: 136, width: 120 }, 1280, 800, 248);
    expect(p.width).toBe(220);
    expect(p.left).toBe(1280 - 8 - 220);
  });
});
