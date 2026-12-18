import { describe, expect, it } from 'vitest';
import { coerce, GLYPH, SCHEMA, TONES, validGlyph, type PropSpec } from './schema';
import { readManifest } from '../manifest';

const any = () => true;
const prop = (tag: keyof typeof SCHEMA, name: string): PropSpec => (SCHEMA[tag].props as Record<string, PropSpec>)[name];

describe('the props added for plugins of media servers and film lists', () => {
  it('keep a code to one short line, and refuse rather than change one that is not', () => {
    const value = prop('fp-code', 'value');
    expect(coerce(value, 'ABCD-1234', any)).toBe('ABCD-1234');
    expect(coerce(value, 'AB\nCD', any)).toBeUndefined();
    expect(coerce(value, 'AB\tCD', any)).toBeUndefined();
    // What draws nothing or turns a line round is taken out, as of any text: what is copied is what is seen.
    expect(coerce(value, 'AB‮CD\u0007', any)).toBe('ABCD');
    expect(coerce(value, 'x'.repeat(100), any)).toHaveLength(64);
    expect(coerce(value, 1234, any)).toBe('1234');
  });

  it('take marks with a tone of the player’s, a few of them and short', () => {
    const marks = prop('fp-card', 'marks');
    expect(coerce(marks, [{ text: '8.1', tone: 'ok' }, { text: '2h 5m' }, { text: 'IMAX', tone: 'accent' }], any)).toEqual([
      { text: '8.1', tone: 'ok' },
      { text: '2h 5m', tone: 'normal' },
      { text: 'IMAX', tone: 'accent' },
    ]);
    // A tone of a later player is an ordinary fact here; a colour is not a tone; an empty one is nothing.
    expect(coerce(marks, [{ text: 'a', tone: 'gold' }, { text: 'b', tone: '#ff0000' }, { text: ' ' }, 'c', null], any)).toEqual([
      { text: 'a', tone: 'normal' },
      { text: 'b', tone: 'normal' },
    ]);
    const many = Array.from({ length: 9 }, (_, i) => ({ text: `${i}\n${'x'.repeat(40)}` }));
    const kept = coerce(marks, many, any) as readonly { text: string }[];
    expect(kept).toHaveLength(4);
    expect(kept.every((m) => m.text.length <= 24 && !m.text.includes('\n'))).toBe(true);
    expect(coerce(marks, 'not a list', any)).toBeUndefined();
    expect(TONES).toEqual(['normal', 'muted', 'accent', 'ok', 'warn', 'error']);
  });

  it('take a mark\'s drawing when it is a line drawing, and its words for a screen reader', () => {
    const marks = prop('fp-card', 'marks');
    const star = 'M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z';
    expect(coerce(marks, [{ text: '7.8', tone: 'ok', glyph: star, label: 'IMDb' }], any)).toEqual([{ text: '7.8', tone: 'ok', glyph: star, label: 'IMDb' }]);
    // Wide only with a drawing, and only when said so.
    expect(coerce(marks, [{ text: '7.8', glyph: star, wide: true }, { text: '1', glyph: star, wide: 'yes' }, { text: '2', wide: true }], any)).toEqual([
      { text: '7.8', tone: 'normal', glyph: star, wide: true },
      { text: '1', tone: 'normal', glyph: star },
      { text: '2', tone: 'normal' },
    ]);
    // Not path data: the drawing is left out with its words, the fact stays.
    expect(coerce(marks, [{ text: '91%', glyph: '<svg onload=x>', label: 'IMDb' }], any)).toEqual([{ text: '91%', tone: 'normal' }]);
  });

  it('let the corner be one line, its tone one of the tones', () => {
    expect(coerce(prop('fp-card', 'corner'), '7.4', any)).toBe('7.4');
    expect(coerce(prop('fp-card', 'corner'), '7\n4', any)).toBeUndefined();
    expect(coerce(prop('fp-card', 'cornertone'), 'warn', any)).toBe('warn');
    expect(coerce(prop('fp-card', 'cornertone'), 'red', any)).toBeUndefined();
  });

  it('hold a button’s glyph to the manifest’s rule, path data and nothing else', () => {
    const glyph = prop('fp-button', 'glyph');
    for (const d of ['M4 4h16v16H4z', 'm12 3.5c-2.5 0-9 12-8 14s15 2.2 16 0S14.5 3.5 12 3.5z M9 14a3 3 0 1 0 6 0', 'M1e1 2L20,20']) {
      expect(coerce(glyph, d, any)).toBe(d);
      expect(readManifest({ id: 'org.example.g', api: 1, glyph: d }).glyph).toBe(d);
    }
    for (const d of ['icon.png', 'url(https://example.com/x.svg)', '<path d="M0 0"/>', 'L4 4h16', 'M4 4" onload="x', 'M4 4;fill:red', ' ', 'M\n4 4', 'M' + '1'.repeat(GLYPH.max)]) {
      expect(coerce(glyph, d, any)).toBeUndefined();
      expect(validGlyph(d)).toBe(false);
      expect(readManifest({ id: 'org.example.g', api: 1, glyph: d }).glyph).toBeUndefined();
    }
  });

  it('size a list and number it, and let a child of a row grow', () => {
    expect(coerce(prop('fp-list', 'size'), 'l', any)).toBe('l');
    expect(coerce(prop('fp-list', 'size'), 'xl', any)).toBeUndefined();
    expect(coerce(prop('fp-list', 'numbered'), '', any)).toBe(true);
    for (const tag of ['fp-text', 'fp-heading', 'fp-stack'] as const) expect(coerce(prop(tag, 'grow'), true, any)).toBe(true);
  });
});
