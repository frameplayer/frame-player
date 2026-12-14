/**
 * The order of undo. What these guard is silent on screen: a position handed to another file, an
 * origin taken from the middle of a gesture, a redo that survives a newer gesture.
 */

import { describe, expect, it } from 'vitest';

import { UNDO_LIMIT, UndoStack, type SeekEntry } from './undo-stack';

type P = { id: string; pos: number | null };
const film = (id: string, pos: number | null = null): P => ({ id, pos });
const stack = () => new UndoStack<P>();

/** The positions undo would go through for `id`, newest first. */
function walk(s: UndoStack<P>, id: string) {
  const out: number[] = [];
  for (let e = s.find('undo', id); e?.kind === 'seek'; e = s.find('undo', id)) {
    out.push(e.from);
    s.move('undo', e, e.to);
  }
  return out;
}

describe('seeks', () => {
  it('joins a run, keeping where it began', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 100, at: 0 }, 105, 0, 'step');
    s.seek({ id: 'a', pos: 105, at: 300 }, 110, 300, 'step');
    s.seek({ id: 'a', pos: 110, at: 1200 }, 115, 1200, 'step');
    expect(walk(s, 'a')).toEqual([100]);
  });

  it('starts anew after a pause, for another kind and in another file', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 100, at: 0 }, 105, 0, 'step');
    s.seek({ id: 'a', pos: 107, at: 2000 }, 112, 2000, 'step');
    s.seek({ id: 'a', pos: 112, at: 2100 }, 300, 2100, 'scrub');
    s.seek({ id: 'a', pos: 300, at: 2200 }, 900, 2200);
    s.seek({ id: 'a', pos: 900, at: 2300 }, 1200, 2300);
    s.seek({ id: 'b', pos: 5, at: 2400 }, 10, 2400, 'step');
    expect(walk(s, 'b')).toEqual([5]);
    expect(walk(s, 'a')).toEqual([900, 300, 112, 107, 100]);
  });

  it('measures a run from the end of one gesture to the beginning of the next', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 100, at: 0 }, 200, 3000, 'scrub');
    s.seek({ id: 'a', pos: 200, at: 3400 }, 400, 9000, 'scrub');
    expect(walk(s, 'a')).toEqual([100]);
  });

  it('keeps nothing of a gesture that ends where it began', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 100, at: 0 }, 100.2, 0);
    expect(s.find('undo', 'a')).toBeNull();
    s.seek({ id: 'a', pos: 100, at: 0 }, 105, 0, 'step');
    s.seek({ id: 'a', pos: 105, at: 200 }, 100, 200, 'step');
    expect(s.find('undo', 'a')).toBeNull();
  });

  it('leads redo to where playback was when undo was pressed, and back again', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 600, at: 0 }, 3000, 0);
    const e = s.find('undo', 'a') as SeekEntry;
    s.move('undo', e, 3300);
    expect((s.find('redo', 'a') as SeekEntry).to).toBe(3300);
    s.move('redo', e, 615);
    expect((s.find('undo', 'a') as SeekEntry).from).toBe(615);
  });

  it('drops redo at a new gesture, and does not join one that undo has moved', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 100, at: 0 }, 105, 0, 'step');
    const e = s.find('undo', 'a') as SeekEntry;
    s.move('undo', e, 105);
    s.move('redo', e, 100);
    s.seek({ id: 'a', pos: 105, at: 100 }, 110, 100, 'step');
    expect(s.find('redo', 'a')).toBeNull();
    expect(walk(s, 'a')).toEqual([105, 100]);
  });

  it('is capped', () => {
    const s = stack();
    for (let i = 0; i < UNDO_LIMIT + 20; i++) s.seek({ id: 'a', pos: i * 10, at: i }, i * 10 + 10, i);
    expect(s.size.past).toBe(UNDO_LIMIT);
    expect(walk(s, 'a').at(-1)).toBe(200);
  });
});

describe('films', () => {
  it('passes over the seeks of a file that is not playing, and keeps them while nothing else applies', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 10, at: 0 }, 500, 0);
    // The queue moved on to b.
    expect(s.find('undo', 'b')).toBeNull();
    expect(s.find('undo', 'a')).not.toBeNull();
  });

  it('goes back to the film before, then through its seeks, and forward again', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 10, at: 0 }, 500, 0);
    s.film(film('a', 520), film('b'));
    s.seek({ id: 'b', pos: 1, at: 0 }, 50, 0);
    // b's queue is on c by now: b's seek is passed over.
    const back = s.find('undo', 'c')!;
    expect(back).toMatchObject({ kind: 'film', from: { id: 'a', pos: 520 } });
    if (back.kind !== 'film') throw new Error();
    s.move('undo', back, film('c', 77));
    expect(s.find('undo', 'a')).toMatchObject({ kind: 'seek', from: 10 });
    expect(s.find('redo', 'a')).toMatchObject({ kind: 'film', to: { id: 'c', pos: 77 } });
    s.move('redo', back, film('a', 530));
    expect(s.find('undo', 'c')).toMatchObject({ kind: 'film', from: { id: 'a', pos: 530 } });
  });

  it('does not move an entry that was dropped meanwhile', () => {
    const s = stack();
    s.film(film('a', 5), film('b'));
    const e = s.find('undo', 'b')!;
    s.drop((id) => id === 'a');
    if (e.kind !== 'film') throw new Error();
    expect(s.move('undo', e, film('b', 1))).toBe(false);
    expect(s.size).toEqual({ past: 0, future: 0 });
  });

  it('drops what names a forgotten source, on both sides', () => {
    const s = stack();
    s.seek({ id: 'a', pos: 0, at: 0 }, 50, 0);
    s.film(film('a', 50), film('b'));
    s.seek({ id: 'b', pos: 0, at: 0 }, 50, 0);
    s.move('undo', s.find('undo', 'b') as SeekEntry, 50);
    s.drop((id) => id === 'b');
    expect(s.size).toEqual({ past: 1, future: 0 });
    expect(s.find('undo', 'a')).toMatchObject({ kind: 'seek', id: 'a' });
  });
});
