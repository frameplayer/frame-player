import { describe, expect, it } from 'vitest';
import { BAR_STYLES } from './appearance';
import { GLYPHS, parseBarIconChoice, resolveBarIcons } from './bar-icons';

describe('bar icons', () => {
  it('follows the bar until a set is chosen by hand', () => {
    expect(resolveBarIcons('auto', 'minimal')).toBe('classic');
    expect(resolveBarIcons('auto', 'glass')).toBe('thin');
    expect(resolveBarIcons('auto', 'matte')).toBe('thin');
    for (const bar of BAR_STYLES) {
      expect(resolveBarIcons('classic', bar)).toBe('classic');
      expect(resolveBarIcons('thin', bar)).toBe('thin');
    }
  });

  it('reads anything unknown as auto', () => {
    expect(parseBarIconChoice(null)).toBe('auto');
    expect(parseBarIconChoice('bold')).toBe('auto');
    expect(parseBarIconChoice('thin')).toBe('thin');
  });

  it('draws every glyph in both sets', () => {
    const names = Object.keys(GLYPHS.classic).sort();
    expect(Object.keys(GLYPHS.thin).sort()).toEqual(names);
    for (const set of [GLYPHS.classic, GLYPHS.thin]) {
      for (const g of Object.values(set)) expect(g.fill || g.line).toBeTruthy();
    }
  });
});
