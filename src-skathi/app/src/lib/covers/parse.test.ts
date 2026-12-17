import { describe, expect, it } from 'vitest';
import { foldersOf, parseName, skipReason, type ParsedName } from './parse';

function skip(path: string, dur: number, opts: { private?: boolean; link?: boolean; audio?: boolean } = {}) {
  const folders = foldersOf(path);
  return skipReason({ path, folders, dur, parsed: parseName(path, folders), link: !!opts.link, audio: !!opts.audio, private: !!opts.private });
}

const of = (path: string, folders = foldersOf(path)): ParsedName | null => parseName(path, folders);

describe('parseName', () => {
  it('cuts a film at its year and its technical words', () => {
    expect(of('/Users/anna/Films/Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-GROUP.mkv')).toEqual({
      title: 'Dune Part Two',
      year: 2024,
      season: null,
      episode: null,
      absolute: null,
      tv: false,
    });
    expect(of('/Users/anna/Films/Interstellar.mkv')).toMatchObject({ title: 'Interstellar', year: null, tv: false });
    expect(of('/Users/anna/Films/Home.2019.1080p.mkv')).toMatchObject({ title: 'Home', year: 2019, tv: false });
    expect(of('/Users/anna/Films/The Matrix (1999) [1080p].mkv')).toMatchObject({ title: 'The Matrix', year: 1999 });
    // A year that opens the name is the title.
    expect(of('/Users/anna/Films/1917.2019.1080p.mkv')).toMatchObject({ title: '1917', year: 2019 });
  });

  it('reads an episode, its season from the folder, and the title from the folder over it', () => {
    expect(of('/Users/anna/Сериал/Season 2/03.mkv')).toMatchObject({ title: 'Сериал', season: 2, episode: 3, tv: true });
    expect(of('/Users/anna/Show/S02/Show.S02E05.1080p.WEB.mkv')).toMatchObject({ title: 'Show', season: 2, episode: 5, tv: true });
    expect(of('/Users/anna/Show (2019)/Season 1/E07.mkv')).toMatchObject({ title: 'Show', year: 2019, season: 1, episode: 7 });
    expect(of('/Users/anna/Series/The.Show.2019.S01E02.mkv')).toMatchObject({ title: 'The Show', year: 2019, season: 1, episode: 2 });
  });

  it('reads the years a series ran as its first year, and as a series', () => {
    const run = { title: 'The Mentalist', year: 2008, season: null, episode: null, absolute: null, tv: true };
    expect(parseName('The Mentalist 2008-2015 Complete Series 1080p', [], { bare: true })).toEqual(run);
    expect(parseName('The.Mentalist.2008-2015.Complete.Series.WEB-DL', [], { bare: true })).toEqual(run);
    expect(parseName('The Mentalist (2008–2015) [Complete]', [], { bare: true })).toEqual(run);
    // An episode named only by its number takes the series from the torrent's name.
    expect(parseName('s01e01.mkv', ['The Mentalist 2008-2015 Complete'])).toMatchObject({ title: 'The Mentalist', year: 2008, season: 1, episode: 1 });
    // Backwards, or a year to come, is not a run: the ordinary reading of years.
    expect(parseName('Show 2015-2008', [], { bare: true })).toMatchObject({ tv: false });
  });

  it('reads an episode numbered through the series, and never a resolution as one', () => {
    expect(of('/Users/anna/Anime/[Group] Show - 137 [1080p].mkv')).toMatchObject({ title: 'Show', absolute: 137, season: null, tv: true });
    expect(of('/Users/anna/Anime/[Group] Show - 137 (1080p) [ABCD1234].mkv')).toMatchObject({ title: 'Show', absolute: 137 });
    expect(of('/Users/anna/Films/Film.1080p.mkv')).toMatchObject({ title: 'Film', absolute: null, episode: null });
  });

  it('reads a season pack the way its torrent names it', () => {
    expect(parseName('Some.Show.S03.1080p.WEB-DL.[group]', [])).toMatchObject({ title: 'Some Show', season: 3, episode: null, tv: true });
    expect(parseName('Some Show Season 2 Complete', [])).toMatchObject({ title: 'Some Show', season: 2, tv: true });
  });

  it('reads a torrent episode with the torrent name as its folder', () => {
    expect(parseName('http://127.0.0.1:8123/t/0123456789abcdef0123456789abcdef01234567/4/04.mkv', ['Show.S01.1080p'])).toMatchObject({
      title: 'Show',
      season: 1,
      episode: 4,
    });
  });

  it('has no title for a bare number with nothing above it', () => {
    expect(parseName('03.mkv', [])).toBeNull();
  });
});

describe('skipReason', () => {
  it('sends nothing for a benchmark, a camera clip or a trailer', () => {
    expect(skip('/Users/anna/Downloads/bench 4k.mp4', 134)).toBe('marker');
    expect(skip('/Users/anna/DCIM/IMG_4821.MOV', 48)).toBe('camera');
    expect(skip('/Users/anna/Films/Interstellar - trailer.mp4', 150)).toBe('marker');
    expect(skip('/Users/anna/Films/Dune/Extras/Making the worm.mkv', 900)).toBe('marker');
    expect(skip('/Users/anna/Movies/Screen Recording 2024-03-01 at 10.00.00.mov', 300)).toBe('camera');
    expect(skip('/Users/anna/Movies/Запись экрана 2024-03-01.mov', 300)).toBe('camera');
    expect(skip('/Users/anna/DCIM/PXL_20240301_101010.mp4', 30)).toBe('camera');
    expect(skip('/Users/anna/DCIM/VID_20240301_101010.mp4', 30)).toBe('camera');
  });

  it('sends nothing for a short clip that says neither a year nor an episode', () => {
    expect(skip('/Users/anna/Downloads/Some clip.mp4', 600)).toBe('short');
    expect(skip('/Users/anna/Downloads/Short Film 2021.mp4', 600)).toBeNull();
    expect(skip('/Users/anna/Show/Show.S01E01.mkv', 600)).toBeNull();
  });

  it('sends nothing for a private file, a link or a sound file', () => {
    expect(skip('/Users/anna/Private/Show/S05E14.mkv', 2820, { private: true })).toBe('private');
    expect(skip('https://example.com/watch?v=1', 3000, { link: true })).toBe('link');
    expect(skip('/Users/anna/Music/Album/01 Song.flac', 3000, { audio: true })).toBe('audio');
  });

  it('sends nothing when too little of the name is left', () => {
    expect(skip('/Users/anna/x.mkv', 3000)).toBe('thin');
    expect(skip('/Users/anna/Ran.mkv', 3000)).toBe('thin');
    expect(skip('/Users/anna/Ran.1985.mkv', 3000)).toBeNull();
    expect(skip('/Users/anna/Interstellar.mkv', 169 * 60)).toBeNull();
  });

  it('sends nothing for a sample in brackets', () => {
    expect(skip('/Users/anna/Films/Dune.2021.[sample].mkv', 60)).toBe('marker');
    expect(skip('/Users/anna/Films/[Extras]/Dune.2021.mkv', 60)).toBe('marker');
  });

  it('keeps a title of digits that has a year beside it, and not a bare number', () => {
    expect(skip('/Users/anna/Films/1917.2019.1080p.mkv', 119 * 60)).toBeNull();
    expect(skip('03.mkv', 3000)).toBe('thin');
  });
});

describe('a name with # or ?', () => {
  it('keeps them in a file’s name and drops them from a URL’s', () => {
    expect(of('/Users/anna/Films/#Alive.2020.mkv')).toMatchObject({ title: '#Alive', year: 2020 });
    expect(parseName('Who?.1974.1080p', [], { bare: true })).toMatchObject({ title: 'Who?', year: 1974 });
    // A file's `%20` is its own text; only a URL's name is decoded.
    expect(of('/Users/anna/Films/Film%20Name.2021.mkv')?.title).toBe('Film%20Name');
    expect(of('https://example.com/Film%20Name.2021.mkv')?.title).toBe('Film Name');
    expect(of('https://example.com/Dune.2021.mkv?token=1#t=5')).toMatchObject({ title: 'Dune', year: 2021 });
  });
});
