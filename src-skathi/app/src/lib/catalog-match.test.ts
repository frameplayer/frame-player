import { describe, expect, it } from 'vitest';

import { matchNamed, nameKey, type Listed } from './catalog-match';

const film = (title: string, original_title: string, year: number | null, kind: 'movie' | 'tv' = 'movie'): Listed => ({ kind, title, original_title, year });

describe('a name as it is compared', () => {
  it('is letters and digits, without case, accents or punctuation', () => {
    expect(nameKey('Amélie')).toBe('amelie');
    expect(nameKey('Stuart: A Life Backwards')).toBe(nameKey('stuart — a life backwards'));
    expect(nameKey('Жизнь задом наперёд')).toBe(nameKey('Жизнь задом наперед'));
    expect(nameKey('  ')).toBe('');
  });
});

describe('the answer that is the named title', () => {
  const answers = [film('The Straight Story', 'The Straight Story', 2024, 'tv'), film('Простая история', 'The Straight Story', 1999), film('Простая история', 'Простая история', 1960)];

  it('is found by either name and the year, not by its place among the answers', () => {
    expect(matchNamed(answers, { title: 'Простая история', original: 'The Straight Story', year: 1999, kind: null })).toBe(answers[1]);
    expect(matchNamed(answers, { title: 'Простая история', original: '', year: 1960, kind: null })).toBe(answers[2]);
  });

  it('takes a year one apart, and the same year before it', () => {
    const two = [film('Fjord', 'Fjord', 2025), film('Fjord', 'Fjord', 2026)];
    expect(matchNamed(two, { title: 'Фьорд', original: 'Fjord', year: 2026, kind: null })).toBe(two[1]);
    expect(matchNamed([two[0]], { title: 'Фьорд', original: 'Fjord', year: 2026, kind: null })).toBe(two[0]);
  });

  it('goes by a known year before none when the namer knew no year', () => {
    const two = [film('Fjord', 'Fjord', null), film('Fjord', 'Fjord', 2026)];
    expect(matchNamed(two, { title: '', original: 'Fjord', year: null, kind: null })).toBe(two[1]);
    expect(matchNamed([two[0]], { title: '', original: 'Fjord', year: null, kind: null })).toBe(two[0]);
  });

  it('is nobody when the year is another film’s, or the name is', () => {
    expect(matchNamed(answers, { title: 'Простая история', original: 'The Straight Story', year: 1985, kind: null })).toBeNull();
    expect(matchNamed(answers, { title: 'Непростая история', original: '', year: 1999, kind: null })).toBeNull();
    expect(matchNamed(answers, { title: '', original: '', year: 1999, kind: null })).toBeNull();
  });

  it('keeps to films or to series when told which', () => {
    expect(matchNamed(answers, { title: '', original: 'The Straight Story', year: null, kind: 'tv' })).toBe(answers[0]);
    expect(matchNamed(answers, { title: '', original: 'The Straight Story', year: 1999, kind: 'tv' })).toBeNull();
  });

  it('with no year to go by, takes a known year’s answer in the catalog’s own order', () => {
    expect(matchNamed(answers, { title: 'Простая история', original: '', year: null, kind: 'movie' })).toBe(answers[1]);
  });
});
