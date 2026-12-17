import { describe, expect, it } from 'vitest';
import { foldersOf, parseName, skipReason } from './parse';
import { decide, episodeFits, movieLength, titleSimilarity, type Candidate, type Verdict } from './score';

const film = (id: number, title: string, year: number | null, runtime: number | null): Candidate => ({
  kind: 'movie',
  id,
  title,
  original_title: title,
  year,
  runtime,
});

const show = (id: number, title: string, year: number | null, episodes: { number: number; runtime: number | null }[] | null): Candidate => ({
  kind: 'tv',
  id,
  title,
  original_title: title,
  year,
  episodes,
});

const season = (count: number, runtime: number) => Array.from({ length: count }, (_, i) => ({ number: i + 1, runtime }));

/**
 * The whole road for one file, as the lookup takes it: the filters, the parse, then the verdict over
 * the candidates the search would have answered. `private` stands for the privacy decision.
 */
function resolve(path: string, durMin: number, candidates: Candidate[], opts: { private?: boolean } = {}): Verdict | 'filtered' {
  const folders = foldersOf(path);
  const parsed = parseName(path, folders);
  const why = skipReason({ path, folders, dur: durMin * 60, parsed, link: false, audio: false, private: !!opts.private });
  if (why || !parsed) return 'filtered';
  return decide(parsed, durMin * 60, candidates);
}

describe('the accuracy corpus', () => {
  it('filters before any request', () => {
    expect(resolve('/Users/anna/Downloads/bench 4k.mp4', 2.23, [film(1, 'Bench', 2020, 90)])).toBe('filtered');
    expect(resolve('/Users/anna/DCIM/IMG_4821.MOV', 0.8, [])).toBe('filtered');
    expect(resolve('/Users/anna/Films/Interstellar - trailer.mp4', 2.5, [film(157336, 'Interstellar', 2014, 169)])).toBe('filtered');
    expect(resolve('/Users/anna/Excluded/Show/S05E14.mkv', 47, [show(1, 'Show', 2008, season(16, 47))], { private: true })).toBe('filtered');
  });

  it('vetoes a 47-minute file against two-hour films', () => {
    const v = resolve('/Users/anna/Downloads/Ozymandias.mkv', 47, [film(10, 'Ozymandias', 2016, 104), film(11, 'Ozymandias', 2009, 118)]);
    expect(v).toEqual({ state: 'none' });
  });

  it('asks rather than picks between two close films of one name and year', () => {
    const v = resolve('/Users/anna/Films/Home.2019.1080p.mkv', 92, [film(20, 'Home', 2019, 90), film(21, 'Home', 2019, 95)]);
    expect(v === 'filtered' ? v : v.state).not.toBe('match');
  });

  it('takes a film without a year when its length agrees and nothing else is close', () => {
    const v = resolve('/Users/anna/Films/Interstellar.mkv', 169, [film(157336, 'Interstellar', 2014, 169), film(30, 'Interstellar Wars', 2016, 85)]);
    expect(v).toMatchObject({ state: 'match', pick: { id: 157336 } });
  });

  it('takes a film by its title, year and length', () => {
    const v = resolve('/Users/anna/Films/Dune.Part.Two.2024.2160p.mkv', 166, [
      film(693134, 'Dune: Part Two', 2024, 167),
      film(438631, 'Dune', 2021, 155),
    ]);
    expect(v).toMatchObject({ state: 'match', pick: { id: 693134 } });
  });

  it('takes an episode named by its folders when the episode exists and its length fits', () => {
    const v = resolve('/Users/anna/Сериал/Season 2/03.mkv', 42, [show(40, 'Сериал', 2019, season(10, 44))]);
    expect(v).toMatchObject({ state: 'match', pick: { id: 40 }, posterOnly: false });
  });

  it('takes the series alone for an episode numbered through it', () => {
    const v = resolve('/Users/anna/Anime/[Group] Show - 137 [1080p].mkv', 23.7, [show(50, 'Show', 2015, null), show(51, 'Show Me What You Got', 2020, null)]);
    expect(v).toMatchObject({ state: 'match', pick: { id: 50 }, posterOnly: true });
  });

  it('vetoes an episode the season does not have, or one of another length', () => {
    expect(resolve('/Users/anna/Show/Season 1/Show.S01E12.mkv', 44, [show(60, 'Show', 2019, season(8, 44))])).toEqual({ state: 'none' });
    expect(resolve('/Users/anna/Show/Season 1/Show.S01E02.mkv', 22, [show(60, 'Show', 2019, season(8, 60))])).toEqual({ state: 'none' });
  });

  it('leaves out what the viewer rejected', () => {
    const parsed = parseName('/Users/anna/Films/Interstellar.mkv')!;
    const list = [film(157336, 'Interstellar', 2014, 169)];
    expect(decide(parsed, 169 * 60, list, new Set(['movie:157336']))).toEqual({ state: 'none' });
  });
});

describe('the rules under the verdict', () => {
  it('compares titles by their words', () => {
    expect(titleSimilarity('Dune Part Two', 'Dune: Part Two')).toBe(1);
    expect(titleSimilarity('Ёлки', 'Елки')).toBe(1);
    expect(titleSimilarity('Dune', 'Dune: Part Two')).toBe(0.5);
    expect(titleSimilarity('', 'Dune')).toBe(0);
  });

  it('reads a film length against the runtime', () => {
    expect(movieLength(169, 169)).toBe('strong');
    expect(movieLength(100, 110)).toBe('strong');
    expect(movieLength(80, 110)).toBe('short');
    expect(movieLength(47, 104)).toBe('veto');
    expect(movieLength(200, 110)).toBe('veto');
    expect(movieLength(130, 110)).toBe('neutral');
    // Under half is a veto even inside the eight minutes.
    expect(movieLength(2, 9)).toBe('veto');
    expect(movieLength(14, 9)).toBe('strong');
  });

  it('reads an episode length within a quarter or six minutes', () => {
    expect(episodeFits(42, 44)).toBe(true);
    expect(episodeFits(22, 24)).toBe(true);
    expect(episodeFits(22, 45)).toBe(false);
  });
});
