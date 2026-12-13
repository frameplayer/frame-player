import { describe, expect, it } from 'vitest';

import type { RememberedTorrent } from '../torrent/remembered';
import { parseName } from './parse';
import { torrentFileScope, torrentOrigin } from './torrent-scope';

const HASH = '0123456789abcdef0123456789abcdef01234567';
const ID = `torrent:${HASH}/2`;

type Origin = NonNullable<RememberedTorrent['origin']>;
const origin = (o: Partial<Origin>): Origin => ({
  url: 'https://tracker.example/1',
  title: 'A Film',
  original: 'A Film',
  year: 2020,
  season: null,
  quality: 1080,
  release: 'A.Film.2020.1080p',
  tmdb: { kind: 'movie', id: 42 },
  ...o,
});
const known = (videos: number, o?: Partial<Origin>, name?: string) => ({ videos, origin: o ? origin(o) : undefined, name });

const film = parseName('Other.Film.2018.1080p.mkv', ['Collection']);
const episode = parseName('Show.S01E02.1080p.mkv', ['Show.S01']);

describe('a torrent file’s cover scope', () => {
  it('is the whole torrent, with the catalog’s id, for a film that is the torrent’s one video', () => {
    const r = torrentFileScope(ID, known(1, { picked: true }), film);
    expect(r.whole).toBe(true);
    expect(r.origin?.tmdb).toEqual({ kind: 'movie', id: 42 });
  });

  it('is the whole torrent for a season, whichever episode', () => {
    const r = torrentFileScope(ID, known(10, { season: 1, tmdb: { kind: 'tv', id: 7 } }), episode);
    expect(r.whole).toBe(true);
    expect(r.origin?.tmdb).toEqual({ kind: 'tv', id: 7 });
  });

  it('is each file of a pack, with no catalog id given to any of them', () => {
    const r = torrentFileScope(ID, known(5, { picked: true }), film);
    expect(r).toEqual({ whole: false, origin: undefined, series: null });
    // Even a file of the pack that reads as an episode is not handed the film's id.
    expect(torrentFileScope(ID, known(5, { picked: true }), episode).origin).toBeUndefined();
  });

  it('never takes a keyless search’s typed text for a film', () => {
    const r = torrentFileScope(ID, known(1, { picked: false, title: '1080p', original: '1080p', year: null }), film);
    expect(r.origin).toBeUndefined();
    expect(r.whole).toBe(true); // one video: still one title, looked up by its name
    expect(torrentFileScope(ID, known(4, { picked: false }), film)).toEqual({ whole: false, origin: undefined, series: null });
  });

  it('without the catalog, is one title for a series or a single video and each file otherwise', () => {
    expect(torrentFileScope(ID, known(8), episode).whole).toBe(true);
    expect(torrentFileScope(ID, known(1), film).whole).toBe(true);
    expect(torrentFileScope(ID, known(3), film).whole).toBe(false);
    expect(torrentFileScope(ID, null, film).whole).toBe(false);
  });
});

describe('series inside one torrent', () => {
  const alpha = parseName('Alpha.S01E01.1080p.mkv', ['Mixed.Pack']);
  const beta = parseName('Beta.S01E01.1080p.mkv', ['Mixed.Pack']);

  it('gives each series its own scope when the torrent is named after neither', () => {
    const a = torrentFileScope(ID, known(4, undefined, 'Mixed.Pack'), alpha);
    const b = torrentFileScope(ID, known(4, undefined, 'Mixed.Pack'), beta);
    expect(a.whole && b.whole).toBe(true);
    expect(a.series).toBe('alpha');
    expect(b.series).toBe('beta');
  });

  it('keeps one scope for the series the torrent is named after', () => {
    const r = torrentFileScope(ID, known(8, undefined, 'Show.S01.1080p.WEB'), episode);
    expect(r).toEqual({ whole: true, origin: undefined, series: null });
  });

  it('keeps a series picked in the catalog whose season was not read, for every file', () => {
    const r = torrentFileScope(ID, known(10, { season: null, tmdb: { kind: 'tv', id: 7 }, picked: true }), episode);
    expect(r.whole).toBe(true);
    expect(r.origin?.tmdb).toEqual({ kind: 'tv', id: 7 });
    // A film's pack is still each file on its own.
    expect(torrentFileScope(ID, known(5, { picked: true }), episode).origin).toBeUndefined();
  });
});

describe('a torrent card’s origin', () => {
  it('is its film’s, a pack’s included, and never a keyless search’s', () => {
    expect(torrentOrigin(known(5, { picked: true }))?.tmdb?.id).toBe(42);
    expect(torrentOrigin(known(1, { picked: false }))).toBeUndefined();
    expect(torrentOrigin(known(1))).toBeUndefined();
    expect(torrentOrigin(null)).toBeUndefined();
  });
});
