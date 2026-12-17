import { describe, expect, it } from 'vitest';

import { filmOf, recentFilm, torrentWords } from './torrent-title';
import type { RememberedTorrent } from './torrent/remembered';

const known = (origin?: Partial<NonNullable<RememberedTorrent['origin']>>): RememberedTorrent => ({
  infoHash: 'abc',
  magnet: 'magnet:?xt=urn:btih:abc',
  name: 'A.Film.2026.1080p.WEB-DL.mkv',
  videos: 1,
  at: 0,
  ...(origin ? { origin: { url: 'https://tracker.example/1', title: '', original: '', year: null, season: null, quality: 1080, release: '', ...origin } } : {}),
});

describe('what a torrent is called', () => {
  it('is the film’s title where the catalog gave one, with the season for a season', () => {
    expect(filmOf({ known: known({ title: 'Прокси', original: 'En nombre de otro', year: 2026 }) })).toEqual({ title: 'Прокси', season: null });
    expect(filmOf({ known: known({ title: ' Разделение ', season: 2 }) })).toEqual({ title: 'Разделение', season: 2 });
    expect(filmOf({ known: known({ title: 'A film', season: 0 }) })?.season).toBeNull();
  });

  it('is nothing of the catalog’s for a torrent that came another way', () => {
    expect(filmOf({ known: known() })).toBeNull();
    expect(filmOf({ known: known({ title: '  ' }) })).toBeNull();
    expect(filmOf({ known: null })).toBeNull();
  });

  it('is not the typed text of a search made without the metadata service', () => {
    expect(filmOf({ known: known({ title: '1080p', original: '1080p', picked: false }) })).toBeNull();
    // An origin from before `picked` was kept, told by its shape.
    expect(filmOf({ known: known({ title: '1080p', original: '1080p' }) })).toBeNull();
    expect(filmOf({ known: known({ title: 'Прокси', original: 'Прокси', picked: true }) })?.title).toBe('Прокси');
  });

  it('is found by a search under the film’s names as well as its own', () => {
    expect(torrentWords({ known: known({ title: 'Прокси', original: 'En nombre de otro' }), name: 'Proxies.2026.mkv' })).toBe('Прокси En nombre de otro Proxies.2026.mkv');
    expect(torrentWords({ known: known({ title: 'Прокси', original: 'Прокси', year: 2026, release: 'Proxies 2026 1080p TeamA' }), name: 'Proxies' })).toBe(
      'Прокси Прокси Proxies 2026 1080p TeamA Proxies',
    );
    expect(torrentWords({ known: known({ title: 'secret words', original: 'secret words', release: 'Proxies 1080p' }), name: 'Proxies' })).toBe('Proxies 1080p Proxies');
    expect(torrentWords({ known: null, name: null })).toBe('');
  });
});

describe('what a card of the history is called', () => {
  const HASH = '0123456789abcdef0123456789abcdef01234567';
  const id = `torrent:${HASH.toUpperCase()}/0`;
  const store = (entry: RememberedTorrent) => (hash: string) => (hash === HASH ? entry : null);

  it('is the film for a torrent holding that film alone', () => {
    expect(recentFilm(id, store(known({ title: 'От чужого имени', year: 2026 })))).toBe('От чужого имени');
  });

  it('is the series for any episode of a season', () => {
    expect(recentFilm(id, store({ ...known({ title: 'Разделение', season: 2 }), videos: 9 }))).toBe('Разделение');
  });

  it('is the file’s own name for a pack of films, or a torrent from anywhere but the catalog', () => {
    expect(recentFilm(id, store({ ...known({ title: 'Матрица' }), videos: 3 }))).toBeNull();
    expect(recentFilm(id, store(known()))).toBeNull();
    expect(recentFilm(id, () => null)).toBeNull();
    expect(recentFilm('/films/a.mkv', store(known({ title: 'A film' })))).toBeNull();
  });
});

describe('what a torrent is found by', () => {
  it('takes the title the cover lookup accepted, beside the catalog’s words', () => {
    expect(torrentWords({ known: known(), name: 'Proxies.2026.mkv' }, 'Прокси')).toBe('Прокси Proxies.2026.mkv');
    expect(torrentWords({ known: known(), name: 'Proxies.2026.mkv' }, null)).toBe('Proxies.2026.mkv');
  });
});
