/**
 * The main subtitle line: what the script reports, the ceiling that keeps it
 * clear of the control bar, and the `sub-pos` a drag lands on.
 */

import { describe, expect, it } from 'vitest';

import { clearOf, type Room } from './bar-clear';
import { dragSubPos, liftCeiling, mainSides, parseMainLine } from './main-line';

describe('parseMainLine', () => {
  it('reads what the script reports, quoted as mpv formats a node', () => {
    expect(parseMainLine('"0.45234 0.90694 0.55859 0.96250 100.000 0.95278"')).toEqual({
      box: { x0: 0.45234, y0: 0.90694, x1: 0.55859, y1: 0.9625 },
      pos: 100,
      range: 0.95278,
    });
  });

  it('is nothing for no line, or for anything else', () => {
    expect(parseMainLine('""')).toBeNull();
    expect(parseMainLine('0.1 0.2 0.3 0.4')).toBeNull();
    expect(parseMainLine('0.1 0.2 0.3 0.4 100 0')).toBeNull();
  });
});

describe('liftCeiling', () => {
  it("puts the line box's end just above the bar", () => {
    // 720 high, margin 34: the line box ends at 6.86 px per unit.
    const c = liftCeiling(720, 90, 34, 8)!;
    expect(((720 - 34) * c) / 100).toBeCloseTo(720 - 98);
  });

  it('scales the margin with the window, as mpv does', () => {
    const c = liftCeiling(1440, 180, 34, 16)!;
    expect(c).toBeCloseTo(liftCeiling(720, 90, 34, 8)!);
  });

  it('never goes past the bottom, nor above the top', () => {
    expect(liftCeiling(720, 0, 34, 0)).toBe(100);
    expect(liftCeiling(720, 800, 34, 8)).toBe(0);
  });

  it('has nothing to say about a window not measured yet', () => {
    expect(liftCeiling(0, 90, 34, 8)).toBeNull();
  });
});

describe('mainSides', () => {
  const room: Room = { one: 0.06, two: 0.12, top: 0, range: 686 / 720, plain: true };
  const sides = (top: number, bottom: number, need = room.two) =>
    mainSides(720, { top, bottom }, room, need, 8)!;

  it('is the ceiling alone with the bar at the bottom', () => {
    expect(sides(632, 704).above).toBeCloseTo(liftCeiling(720, 88, 34, 8)!);
    expect(sides(632, 704).under).toBeNull();
  });

  it('leaves a line under a bar dragged up where the viewer put it', () => {
    const s = sides(440, 512);
    expect(clearOf(100, s)).toBe(100);
    expect(clearOf(30, s)).toBe(30);
    // Two lines, 86.4 px, end 8 px under the bar.
    expect((686 * s.under!) / 100).toBeCloseTo(512 + 8 + 86.4);
  });

  it('asks for two lines unless told one is enough', () => {
    expect(sides(550, 622).under).toBeGreaterThan(100);
    expect(sides(600, 672).under).toBeNull();
    expect(sides(530, 602, room.one).under).not.toBeNull();
  });

  it('offers only the picture under a bar at the top', () => {
    const s = sides(60, 132);
    expect(s.above).toBeNull();
    expect(clearOf(5, s)).toBe(s.under);
  });

  it('goes over the bar when neither side has room', () => {
    expect(mainSides(135, { top: 90, bottom: 135 }, { ...room, two: 0.8 }, 0.8, 8)!.above).not.toBeNull();
  });

  it('leaves a line too tall for either side alone under a high bar', () => {
    expect(mainSides(720, { top: 120, bottom: 192 }, room, 0.8, 8)).toBeNull();
  });

  it('counts in the measured frame, so a clear line stays at any scale', () => {
    // `sub-scale` 2: the margin is 68 px, and the line at 44.5 ends at 290 px, clear of 292.
    const s = mainSides(720, { top: 300, bottom: 372 }, { ...room, range: 652 / 720 }, 0.2, 8)!;
    expect(s.above).toBeCloseTo((292 / 652) * 100);
    expect(clearOf(44.5, s)).toBe(44.5);
  });
});

describe('dragSubPos', () => {
  it('moves the line with the pointer', () => {
    // 100 units over 0.95 of a 720-high window: 6.84 px each.
    expect(dragSubPos(100, -0.95 * 720 * 0.5, 720, 0.95)).toBe(50);
  });

  it('stops at the top and at the bottom edge', () => {
    expect(dragSubPos(20, -720, 720, 0.95)).toBe(0);
    expect(dragSubPos(90, 300, 720, 0.95)).toBe(100);
  });

  it('keeps a tenth', () => {
    expect(dragSubPos(50, 1, 720, 0.95)).toBe(50.1);
  });

  it('leaves the line alone with nothing to measure against', () => {
    expect(dragSubPos(80, 50, 0, 0.95)).toBe(80);
  });
});
