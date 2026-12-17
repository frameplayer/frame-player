import { describe, expect, it } from 'vitest';
import { barIconLine, BAR_ICON_STYLES, GLYPHS, parseBarIconStyle } from './bar-icons';

describe('bar icons', () => {
  it('is the outline unless the filled style was picked', () => {
    expect(parseBarIconStyle(null)).toBe('outline');
    expect(parseBarIconStyle('bold')).toBe('outline');
    expect(parseBarIconStyle('solid')).toBe('solid');
  });

  it('keeps a pick of the two sets there were before', () => {
    expect(parseBarIconStyle('thin')).toBe('outline');
    expect(parseBarIconStyle('classic')).toBe('solid');
  });

  it('draws a thinner line on the floating bar', () => {
    expect(barIconLine('outline', false)).toBe(2.1);
    expect(barIconLine('outline', true)).toBe(1.8);
    expect(barIconLine('solid', true)).toBe(1.9);
  });

  it('draws every glyph in both styles', () => {
    const names = Object.keys(GLYPHS.outline).sort();
    expect(Object.keys(GLYPHS.solid).sort()).toEqual(names);
    for (const style of BAR_ICON_STYLES) {
      for (const g of Object.values(GLYPHS[style])) expect(g.fill || g.line).toBeTruthy();
    }
  });
});
