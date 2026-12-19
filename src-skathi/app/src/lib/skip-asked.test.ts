import { describe, expect, it } from 'vitest';
import { parseName } from './covers/parse';
import { askedOf, askedOfIds, startsWellBefore } from './skip-asked';

const tv = (name: string, title: string, season: number | null = null) => askedOf({ kind: 'tv', title, season, parsed: parseName(name) });

describe('askedOf', () => {
  it('reads a season and an episode', () => {
    expect(tv('Silo.S03E01.1080p.WEB-DL.mkv', 'Silo')).toEqual({ season: 3, episode: 1 });
    expect(tv('The Show - s03e23-24.avi', 'The Show')).toEqual({ season: 3, episode: 23 });
  });

  it('leaves an episode numbered through its series without a season', () => {
    expect(tv('[Group] Sakamoto Days - 14 (1080p).mkv', 'Sakamoto Days')).toEqual({ season: null, episode: 14 });
  });

  it('does not take a later part\'s own numbers for the series\'', () => {
    for (const name of ['[Group] Sakamoto Days Part 2 - 01 (1080p).mkv', '[Group] Some Show 2nd Season - 03.mkv', '[Group] Some Show III - 03.mkv']) {
      expect(tv(name, 'Some Show')).toBeNull();
    }
    // A number that belongs to the title itself.
    expect(tv('[Group] Mob Psycho 2 - 03.mkv', 'Mob Psycho 2')).toEqual({ season: null, episode: 3 });
  });

  it('takes the season from the release, and not a first one guessed for a bare number', () => {
    const bare = (folder: string, season: number | null) => askedOf({ kind: 'tv', title: 'Some Show', season, parsed: parseName('03.mkv', [folder]) });
    expect(bare('Some Show', null)).toEqual({ season: 1, episode: 3 });
    expect(bare('Some Show', 2)).toEqual({ season: 2, episode: 3 });
    expect(bare('Some Show Part 2', null)).toBeNull();
    expect(bare('Some Show S02', null)).toEqual({ season: 2, episode: 3 });
  });

  it('asks about a film by the film alone, and about nothing it cannot read', () => {
    expect(askedOf({ kind: 'movie', title: 'Dune', season: null, parsed: null })).toEqual({ season: null, episode: null });
    expect(askedOf({ kind: 'tv', title: 'Show', season: 1, parsed: null })).toBeNull();
  });
});

it('takes an ending others marked over black frames found after it, and not over the same ending', () => {
  expect(startsWellBefore({ start: 1226 }, { start: 1410 })).toBe(true);
  expect(startsWellBefore({ start: 3047 }, { start: 3051 })).toBe(false);
  expect(startsWellBefore({ start: 1300 }, { start: 1226 })).toBe(false);
});

describe('askedOfIds', () => {
  it("goes by an anime's own entry before the series', whose season and episode it is not counted in", () => {
    expect(askedOfIds({ mal: 60285, tmdb: 207332, imdb: 'tt17069148', season: 1, episode: 3 })).toEqual({ kind: 'tv', mal: 60285, imdb: null, season: null, episode: 3 });
  });

  it('asks about an episode of a series only with its season, and about a film without either', () => {
    expect(askedOfIds({ imdb: 'tt1', season: 2, episode: 3 })).toEqual({ kind: 'tv', imdb: 'tt1', season: 2, episode: 3 });
    expect(askedOfIds({ tmdb: 7, episode: 3 })).toBeNull();
    expect(askedOfIds({ imdb: 'tt1' })).toEqual({ kind: 'movie', imdb: 'tt1', season: null, episode: null });
  });
});
