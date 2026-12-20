import { describe, expect, it } from 'vitest';
import { GLYPHS } from './bar-icons';
import { ICON_DRAWINGS, iconLine } from './glyphs';
import { ICONS } from './plugins/ui/schema';

describe('glyphs', () => {
  it('draws every name, the plugins\' among them', () => {
    for (const g of Object.values(ICON_DRAWINGS)) expect(g.fill || g.line).toBeTruthy();
    for (const name of ICONS) expect(ICON_DRAWINGS[name]).toBeDefined();
  });

  it('draws what the bar draws with the bar\'s own paths', () => {
    expect(ICON_DRAWINGS.headphones).toBe(GLYPHS.outline.audio);
    expect(ICON_DRAWINGS.queue).toBe(GLYPHS.outline.queue);
    expect(ICON_DRAWINGS.gear).toBe(GLYPHS.outline.more);
  });

  it('is lighter in a large box', () => {
    expect(iconLine(16)).toBe(2.1);
    expect(iconLine(28)).toBe(1.8);
  });
});
