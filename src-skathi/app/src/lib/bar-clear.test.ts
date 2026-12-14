/**
 * Keeping a subtitle line off the band the control bar covers.
 */

import { describe, expect, it } from 'vitest';

import { bandSides, clearOf, parseRoom, sameRule, sameSides, underRule } from './bar-clear';

describe('parseRoom', () => {
  it('reads what the script reports, quoted as mpv formats a node', () => {
    expect(parseRoom('"0.05972 0.11250 0.00000 0.95278 1"')).toEqual({
      one: 0.05972,
      two: 0.1125,
      top: 0,
      range: 0.95278,
      plain: true,
    });
  });

  it('is nothing before the first measurement, or for anything else', () => {
    expect(parseRoom('""')).toBeNull();
    expect(parseRoom('0 0 0 1 1')).toBeNull();
    expect(parseRoom('0.1 0.2 0 1')).toBeNull();
  });
});

describe('bandSides', () => {
  it('has a side only where the whole line fits', () => {
    expect(bandSides({ top: 300, bottom: 370 }, 80, 8, 0, 720)).toEqual({ above: 292, under: 458 });
    expect(bandSides({ top: 80, bottom: 150 }, 80, 8, 0, 720).above).toBeNull();
    expect(bandSides({ top: 600, bottom: 670 }, 80, 8, 0, 720).under).toBeNull();
  });
});

describe('clearOf', () => {
  const both = { above: 292, under: 458 };

  it('leaves a line that is clear on either side alone', () => {
    expect(clearOf(200, both)).toBe(200);
    expect(clearOf(700, both)).toBe(700);
  });

  it('takes a covered one to the nearer side with room', () => {
    expect(clearOf(300, both)).toBe(292);
    expect(clearOf(440, both)).toBe(458);
    expect(clearOf(440, { above: 292, under: null })).toBe(292);
    expect(clearOf(300, { above: null, under: 458 })).toBe(458);
  });
});

describe('underRule', () => {
  const rule = {
    lowest: 105,
    sides: { above: 78, under: null },
    drop: { pos: 99.1, sides: { above: 78, under: 98 } },
  };

  it('takes a drop at its word only where it was made', () => {
    expect(underRule(99.0999984741211, rule)).toBe(99.0999984741211);
    expect(underRule(100, rule)).toBe(78);
    expect(underRule(99.1, { ...rule, drop: null })).toBe(78);
  });

  it('lets the drop go once one line no longer clears the bar there', () => {
    const grown = { ...rule, drop: { pos: 99.1, sides: { above: 78, under: 99.8 } } };
    expect(underRule(99.1, grown)).toBe(78);
  });

  it('leaves a line clear past 100 alone, and sends none there', () => {
    const tight = { lowest: 105, sides: { above: 79, under: 103.6 }, drop: null };
    expect(underRule(104, tight)).toBe(104);
    expect(underRule(100, tight)).toBe(79);
  });

  it('brings a line pushed out of the window back into it', () => {
    const room = { lowest: 105, sides: { above: 66, under: 93 }, drop: null };
    expect(underRule(150, room)).toBe(105);
    expect(underRule(103, room)).toBe(103);
    expect(underRule(150, rule)).toBe(78);
  });

  it('is another rule once the drop is another', () => {
    expect(sameRule(rule, { ...rule }, 0.2)).toBe(true);
    expect(sameRule(rule, { ...rule, drop: null }, 0.2)).toBe(false);
  });
});

describe('sameSides', () => {
  it('tells a side that came or went from one that barely moved', () => {
    expect(sameSides({ above: 80, under: null }, { above: 80.1, under: null }, 0.2)).toBe(true);
    expect(sameSides({ above: 80, under: null }, { above: 80, under: 95 }, 0.2)).toBe(false);
    expect(sameSides({ above: 80, under: null }, null, 0.2)).toBe(false);
    expect(sameSides(null, null, 0.2)).toBe(true);
  });
});
