import { describe, expect, it } from 'vitest';

import { readNamedTitle } from './titles';

describe('a title a plugin names for the catalog', () => {
  it('is read field by field, each held to its shape', () => {
    expect(readNamedTitle({ title: ' Простая история ', originalTitle: 'The Straight Story', year: 1999, kind: 'movie', id: 7, html: '<b>' })).toEqual({
      title: 'Простая история',
      original: 'The Straight Story',
      year: 1999,
      kind: 'movie',
    });
  });

  it('keeps a name to one line of a bounded length, and drops a year or a kind that is not one', () => {
    const named = readNamedTitle({ title: `A\nfilm${'x'.repeat(400)}`, year: '1999', kind: 'cartoon' });
    expect(named.title.startsWith('A film')).toBe(true);
    expect(named.title).toHaveLength(200);
    expect(named).toMatchObject({ original: '', year: null, kind: null });
    expect(readNamedTitle({ title: 'A film', year: 1999.5 }).year).toBeNull();
    expect(readNamedTitle({ title: 'A film', year: 12 }).year).toBeNull();
  });

  it('is refused without a name', () => {
    expect(() => readNamedTitle({ year: 1999 })).toThrow('has a name');
    expect(() => readNamedTitle('A film')).toThrow('has a name');
    expect(() => readNamedTitle(null)).toThrow('has a name');
  });
});
