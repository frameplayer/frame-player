import { describe, expect, it } from 'vitest';
import { coerce, GLYPH, SCHEMA, SHAPES_OF_GLYPH, TONES, validGlyph, type PropSpec } from './schema';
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

  it('take a link or a key whole, on one line', () => {
    const value = prop('fp-copy', 'value');
    const link = `https://films.example/watch?token=${'x'.repeat(4000)}`;
    expect(coerce(value, link, any)).toBe(link);
    for (const end of ['\n', '\r', '\t', '\v', '\f', '\u0085', '\u2028', '\u2029']) expect(coerce(value, `https://films.example/a${end}b`, any)).toBeUndefined();
    expect(coerce(value, 'x'.repeat(9000), any)).toHaveLength(8192);
  });

  it('take a drawing of filled shapes in colours of its own, whole or not at all', () => {
    const glyph = prop('fp-button', 'glyph');
    const red = { d: 'M4 14a8 7 0 1 0 16 0z', fill: '#fa320a' };
    const plain = { d: 'M12 2l1 3z' };
    expect(coerce(glyph, [red, plain], any)).toEqual([red, plain]);
    expect(coerce(glyph, [{ ...plain, fill: null, stroke: 'red', onclick: 'x' }], any)).toEqual([plain]);
    for (const bad of [[], [red, { d: 'L0 0' }], [red, null], [{ fill: '#fa320a' }], Array(SHAPES_OF_GLYPH.count + 1).fill(plain)]) expect(coerce(glyph, bad, any)).toBeUndefined();
    // A colour is six digits: no name, no address, nothing after it.
    for (const fill of ['red', '#fff', 'url(https://example.com/x.svg)', '#fa320a;x', 'var(--fg)', '#fa320a\n', 7]) expect(coerce(glyph, [{ d: plain.d, fill }], any)).toBeUndefined();
    // The path data is bounded together, and one shape may have all of it.
    const long = (n: number) => ({ d: 'M' + '0'.repeat(n - 1) });
    expect(coerce(glyph, [long(SHAPES_OF_GLYPH.max)], any)).toHaveLength(1);
    expect(coerce(glyph, [long(SHAPES_OF_GLYPH.max), plain], any)).toBeUndefined();
    // On a mark and an action, and the icon in its place where it cannot be drawn.
    expect(coerce(prop('fp-card', 'marks'), [{ text: '95%', glyph: [red], icon: 'star' }, { text: '40%', glyph: [{ ...red, fill: 'red' }], icon: 'star' }], any)).toEqual([
      { text: '95%', glyph: [red] },
      { text: '40%', icon: 'star' },
    ]);
    expect(coerce(prop('fp-detail', 'actions'), [{ id: 'a', label: 'A', glyph: [red] }, { id: 'b', label: 'B', glyph: [] }], any)).toEqual([{ id: 'a', label: 'A', glyph: [red] }]);
  });

  it('take a button’s tip on one line and of a bounded length, and only the sizes there are', () => {
    const tip = prop('fp-button', 'tip');
    expect(coerce(tip, '1 h 25 min left', any)).toBe('1 h 25 min left');
    expect(coerce(tip, 'two\nlines', any)).toBeUndefined();
    expect(coerce(tip, 'x'.repeat(200), any)).toHaveLength(120);
    const size = prop('fp-button', 'size');
    expect(coerce(size, 'l', any)).toBe('l');
    expect(coerce(size, 'xl', any)).toBeUndefined();
    expect(coerce(prop('fp-button', 'icon'), 'start', any)).toBe('start');
  });

  it('take marks with a tone of the player’s, a few of them and short', () => {
    const marks = prop('fp-card', 'marks');
    expect(coerce(marks, [{ text: '8.1', tone: 'ok' }, { text: '2h 5m' }, { text: 'IMAX', tone: 'accent' }], any)).toEqual([
      { text: '8.1', tone: 'ok' },
      { text: '2h 5m' },
      { text: 'IMAX', tone: 'accent' },
    ]);
    // A tone of a later player is an ordinary fact here; a colour is not a tone; an empty one is nothing.
    expect(coerce(marks, [{ text: 'a', tone: 'gold' }, { text: 'b', tone: '#ff0000' }, { text: ' ' }, 'c', null], any)).toEqual([
      { text: 'a' },
      { text: 'b' },
    ]);
    const many = Array.from({ length: 9 }, (_, i) => ({ text: `${i}\n${'x'.repeat(40)}` }));
    const kept = coerce(marks, many, any) as readonly { text: string }[];
    expect(kept).toHaveLength(4);
    expect(kept.every((m) => m.text.length <= 24 && !m.text.includes('\n'))).toBe(true);
    expect(coerce(marks, 'not a list', any)).toBeUndefined();
    expect(TONES).toEqual(['normal', 'muted', 'accent', 'ok', 'warn', 'error']);
  });

  it('take a card\'s pictures ahead only as its pictures are taken, each once, and no more than three', () => {
    const prefetch = prop('fp-card', 'prefetch');
    const ours = (url: string) => url.startsWith('https://media.example/');
    const a = 'https://media.example/a.jpg';
    const b = 'https://media.example/b.jpg';
    expect(coerce(prefetch, [a, 'https://elsewhere.example/x.jpg', 7], ours)).toEqual([a]);
    // The first three are looked at, as the entries of `strings` are: what follows is never read.
    expect(coerce(prefetch, [a, 'https://elsewhere.example/x.jpg', b, b], ours)).toEqual([a, b]);
    expect(coerce(prefetch, a, ours)).toBeUndefined();
    // Each address once: a card names its poster twice when its page has no backdrop of its own.
    expect(coerce(prefetch, [a, a, b], ours)).toEqual([a, b]);
    // A broken surrogate cannot be encoded for the gate: such an address is none.
    expect(coerce(prefetch, [`${a}\ud800`, b], ours)).toEqual([b]);
    expect(coerce(prop('fp-card', 'image'), `${a}\ud800`, ours)).toBeUndefined();
  });

  it('take a mark\'s drawing when it is a line drawing, and its words for a screen reader', () => {
    const marks = prop('fp-card', 'marks');
    const star = 'M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z';
    expect(coerce(marks, [{ text: '7.8', tone: 'ok', glyph: star, label: 'IMDb' }], any)).toEqual([{ text: '7.8', tone: 'ok', glyph: star, label: 'IMDb' }]);
    // Wide only with a drawing, and only when said so.
    expect(coerce(marks, [{ text: '7.8', glyph: star, wide: true }, { text: '1', glyph: star, wide: 'yes' }, { text: '2', wide: true }], any)).toEqual([
      { text: '7.8', glyph: star, wide: true },
      { text: '1', glyph: star },
      { text: '2' },
    ]);
    // Not path data: the drawing is left out with its words, the fact stays.
    expect(coerce(marks, [{ text: '91%', glyph: '<svg onload=x>', label: 'IMDb' }], any)).toEqual([{ text: '91%' }]);
    // An icon of the player's, and the plugin's own drawing in its place; one this player does not have leaves the text.
    expect(coerce(marks, [{ text: '7.7', icon: 'star', label: 'Rating', wide: true }, { text: '1', icon: 'star', glyph: star }, { text: '2', icon: 'star', glyph: 'x' }, { text: '3', icon: 'moon', label: 'Moon' }], any)).toEqual([
      { text: '7.7', icon: 'star', label: 'Rating' },
      { text: '1', glyph: star },
      { text: '2', icon: 'star' },
      { text: '3' },
    ]);
  });

  it('take a title’s facts as texts and as marks, in their order', () => {
    const facts = prop('fp-detail', 'facts');
    expect(coerce(facts, ['1963', '', { text: '7.7\n', icon: 'star' }, 'Com\u0007edy', 5, null, { tone: 'ok' }, { text: '95%', tone: 'ok' }], any)).toEqual([
      '1963',
      { text: '7.7', icon: 'star' },
      'Comedy',
      { text: '95%', tone: 'ok' },
    ]);
    expect(coerce(facts, Array(20).fill('x'.repeat(100)), any)).toEqual(Array(12).fill('x'.repeat(80)));
    expect(coerce(facts, '1963', any)).toBeUndefined();
  });

  it('take a title’s actions by their ids: each once, named, and drawn by something this player has', () => {
    const actions = prop('fp-detail', 'actions');
    expect(
      coerce(actions, [{ id: 'seen', icon: 'check', label: ' Wat\nched\u202e', on: false, busy: 'yes', more: 1 }, { id: 'like', glyph: 'M4 4h16', icon: 'heart', label: 'Favorite', on: true, busy: true, disabled: true }], any),
    ).toEqual([
      { id: 'seen', label: 'Wat ched', icon: 'check', on: false },
      { id: 'like', label: 'Favorite', glyph: 'M4 4h16', on: true, busy: true, disabled: true },
    ]);
    const good = { id: 'a', icon: 'plus', label: 'Add' };
    expect(coerce(actions, [good, { ...good, label: 'Again' }, { ...good, id: '' }, { ...good, id: 7 }, { ...good, id: 'x'.repeat(201) }], any)).toEqual([good]);
    expect(coerce(actions, [{ ...good, label: '\u0007' }, { ...good, icon: 'moon' }, null, 'a', good], any)).toEqual([good]);
    expect(coerce(actions, Array.from({ length: 9 }, (_, i) => ({ ...good, id: `${i}` })), any)).toHaveLength(5);
    expect(coerce(actions, {}, any)).toBeUndefined();
  });

  it('take a card’s menu by its ids: each once, named on one line, a few of them, with a drawing or without', () => {
    const menu = prop('fp-card', 'menu');
    const own = 'M4 4h16v16H4z';
    expect(
      coerce(menu, [{ id: 'site', label: ' Open on\nthe\tsite\u202e', icon: 'external', more: 1 }, { id: 'list', label: 'Add to a list', glyph: own, icon: 'plus' }, { id: 'bare', label: 'Bare' }], any),
    ).toEqual([
      { id: 'site', label: 'Open on the site', icon: 'external' },
      { id: 'list', label: 'Add to a list', glyph: own },
      { id: 'bare', label: 'Bare' },
    ]);
    // A drawing this player does not have leaves the row without one; the row stays.
    expect(coerce(menu, [{ id: 'a', label: 'A', icon: 'moon' }, { id: 'b', label: 'B', glyph: '<svg onload=x>' }], any)).toEqual([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ]);
    // Nothing to call it by, or nothing to say of it: left out. Of two with one id, the first.
    const good = { id: 'a', label: 'Open' };
    expect(coerce(menu, [good, { ...good, label: 'Again' }, { ...good, id: '' }, { ...good, id: 7 }, { ...good, id: 'x'.repeat(201) }, { id: 'b', label: ' \n ' }, { id: 'c', label: '\u0007' }, { id: 'd' }, null, 'e'], any)).toEqual([good]);
    expect(coerce(menu, [{ id: 'x'.repeat(200), label: 'L'.repeat(100) }], any)).toEqual([{ id: 'x'.repeat(200), label: 'L'.repeat(80) }]);
    // The first eight are looked at, those left out among them too.
    expect(coerce(menu, Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, label: `${i}` })), any)).toHaveLength(8);
    expect(coerce(menu, [null, ...Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, label: `${i}` }))], any)).toHaveLength(7);
    expect(coerce(menu, { id: 'a', label: 'A' }, any)).toBeUndefined();
    expect(SCHEMA['fp-card'].events.menu.fields).toEqual({ id: 'string' });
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
