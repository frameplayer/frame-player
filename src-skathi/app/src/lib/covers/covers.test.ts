import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/// The races of the lookup: an answer on its way when the history is cleared, when the viewer says
/// "Don't look up", when a subtitle hash names the title, when the service throttles.
const h = vi.hoisted(() => ({
  dropped: [] as ((matches: (id: string) => boolean) => void)[],
  forgotten: [] as ((items: readonly { id: string; path: string; dur: number }[]) => (() => void) | void)[],
  recent: [] as { id: string; path: string; dur: number }[],
  torrentExcluded: false,
  whitelist: false,
  isPrivate: (_: string): boolean => false,
  folder: null as string | null,
  undone: () => {},
  config: async () => true,
  entered: [] as ((path: string, dur: number) => void)[],
}));

const isNetworkSource = (s: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s);

vi.mock('$host/catalog', () => ({ coverSearch: vi.fn(), coverDetails: vi.fn(), coverNfo: vi.fn(async () => null) }));
vi.mock('$lib/catalog.svelte', () => ({
  askMetadata: (f: (proxy: string) => Promise<unknown>) => f('https://proxy.example'),
  coversOn: () => true,
  ensureCatalogConfig: () => h.config(),
}));
vi.mock('$lib/history.svelte', () => ({
  COVERS_KEY: 'frameplayer.covers',
  history: { prefs: { enabled: true, excluded: [] }, recent: h.recent, stores: 0 },
  forgetUndo: () => h.undone(),
  isPrivatePath: (p: string) => h.isPrivate(p),
  whitelistOn: () => h.whitelist,
  torrentRootExcluded: () => h.torrentExcluded,
  onEntered: (hook: (path: string, dur: number) => void) => h.entered.push(hook),
  onStoresDropped: (hook: (matches: (id: string) => boolean) => void) => h.dropped.push(hook),
  onCardsForgotten: (hook: (typeof h.forgotten)[number]) => h.forgotten.push(hook),
}));
vi.mock('$host/torrents', () => ({ torrentFolder: async () => h.folder }));
vi.mock('$lib/subs.svelte', () => ({ onExactSubtitle: () => {} }));
vi.mock('$lib/i18n.svelte', () => ({ locale: () => 'en', t: (k: string) => k }));
vi.mock('$lib/torrent/remembered', () => ({ rememberedTorrent: () => null, rememberedTorrents: () => [], watchedFiles: () => new Set() }));
vi.mock('$lib/player.svelte', () => ({ isNetworkSource }));
vi.mock('$lib/player/files', () => ({ isAudioPath: () => false, isNetworkSource }));

const { coverDetails, coverSearch } = await import('$host/catalog');
const covers = await import('./covers.svelte');
const { readCovers, settled } = await import('./store');

const search = vi.mocked(coverSearch);
const details = vi.mocked(coverDetails);

function film(n: number) {
  const path = `/films/${n}/Dune.2021.mkv`;
  return { id: path, path, dur: 155 * 60 };
}

const hit = (id: number) => ({ kind: 'movie' as const, id, title: 'Dune', original_title: 'Dune', year: 2021, poster: '/p.jpg' });
const detailed = (id: number) => ({ ...hit(id), runtime: 155, episode_runtime: null, season: null, episodes: null });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

/** Let the queue, its pacing and its gaps run. */
const settle = () => vi.advanceTimersByTimeAsync(20_000);

// One fake clock for the file: the pacing remembers when the next request may go, and a clock set
// back between tests would make it wait.
beforeAll(() => {
  vi.useFakeTimers();
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  localStorage.clear();
  search.mockReset();
  details.mockReset();
  h.recent.length = 0;
  h.whitelist = false;
  h.isPrivate = () => false;
  h.folder = null;
  h.config = async () => true;
});

afterEach(async () => {
  await settle();
});

describe('an answer on its way', () => {
  it('writes nothing after the history was cleared', async () => {
    const item = film(1);
    const s = covers.subjectOfItem(item);
    // The last request is held, so the clear lands between it and the write.
    const pending = deferred<ReturnType<typeof detailed>>();
    search.mockResolvedValue([hit(10)]);
    details.mockReturnValue(pending.promise);
    covers.lookAgain(s);
    await vi.advanceTimersByTimeAsync(500);
    expect(details).toHaveBeenCalled();
    for (const hook of h.dropped) hook(() => true);
    localStorage.clear();
    pending.resolve(detailed(10));
    await settle();
    expect(readCovers()[s.scope]).toBeUndefined();
  });

  it('keeps a "Don\'t look up" made while an exact id’s details were read', async () => {
    const item = film(2);
    const s = covers.subjectOfItem(item);
    const pending = deferred<ReturnType<typeof detailed>>();
    details.mockReturnValue(pending.promise);
    covers.noteSubtitleMatch(item.path, item.dur, { hash_match: true, tmdb_id: 20, feature_type: 'Movie' });
    await vi.advanceTimersByTimeAsync(50);
    expect(details).toHaveBeenCalled();
    covers.stopLookingUp(s.scope, true);
    pending.resolve(detailed(20));
    await settle();
    expect(readCovers()[s.scope]?.state).toBe('off');
  });

  it('takes a subtitle hash match that arrived while the search was under way', async () => {
    const item = film(3);
    const s = covers.subjectOfItem(item);
    const pending = deferred<ReturnType<typeof hit>[]>();
    search.mockReturnValue(pending.promise);
    details.mockImplementation(async (arg) => detailed(arg.id));
    covers.lookAgain(s);
    await vi.advanceTimersByTimeAsync(50);
    covers.noteSubtitleMatch(item.path, item.dur, { hash_match: true, tmdb_id: 33, feature_type: 'Movie' });
    pending.resolve([]);
    await settle();
    expect(readCovers()[s.scope]).toMatchObject({ state: 'match', id: 33, sure: true });
  });

  it('does not take an exact id the viewer rejected', async () => {
    const item = film(4);
    const s = covers.subjectOfItem(item);
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [s.scope]: { ts: Date.now(), state: 'none', rejected: ['movie:44'] } }));
    covers.noteSubtitleMatch(item.path, item.dur, { hash_match: true, tmdb_id: 44, feature_type: 'Movie' });
    await settle();
    expect(details).not.toHaveBeenCalled();
    expect(readCovers()[s.scope]?.state).toBe('none');
  });
});

describe('an excluded torrents’ folder', () => {
  it('sends nothing for a torrent, without a whitelist too, and still looks a local file up', async () => {
    h.torrentExcluded = true;
    try {
      search.mockResolvedValue([]);
      covers.lookAgain(covers.subjectOfTorrent('0123456789abcdef0123456789abcdef01234567', 'Dune.2021.1080p.WEB'));
      await settle();
      expect(search).not.toHaveBeenCalled();
      covers.lookAgain(covers.subjectOfItem(film(9)));
      await settle();
      expect(search).toHaveBeenCalledTimes(1);
    } finally {
      h.torrentExcluded = false;
    }
  });
});

describe('a torrent’s own folder under a whitelist', () => {
  it('outside the allowed folders sends nothing, inside is looked up', async () => {
    h.whitelist = true;
    h.isPrivate = (p) => p.startsWith('/old/');
    search.mockResolvedValue([]);
    const s = covers.subjectOfTorrent('1123456789abcdef0123456789abcdef01234567', 'Dune.2021.1080p.WEB');
    h.folder = '/old/torrents/a';
    covers.lookAgain(s);
    await settle();
    await expect(covers.searchManually(s, 'movie', 'Dune')).rejects.toThrow('cover_refused');
    expect(search).not.toHaveBeenCalled();
    h.folder = '/new/torrents/a';
    covers.lookAgain(s);
    await settle();
    expect(search).toHaveBeenCalledTimes(1);
  });
});

describe('the catalog’s configuration', () => {
  it('is waited for before a matched series’ missing season is asked', async () => {
    const path = '/shows/Third/Season 2/Third.S02E01.mkv';
    const s = covers.subjectOfItem({ id: path, path, dur: 2700 });
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [s.scope]: { ts: 1, state: 'match', kind: 'tv', id: 90, title: 'Third', seasons: {} } }));
    details.mockResolvedValue({ ...detailed(90), kind: 'tv' as const, season: 2, episodes: [{ number: 1, name: 'One', air_date: null, runtime: 45 }] });
    h.config = async () => false;
    for (const hook of h.entered) hook(path, 2700);
    await settle();
    expect(details).not.toHaveBeenCalled();
    h.config = async () => true;
    for (const hook of h.entered) hook(path, 2700);
    await settle();
    expect(details).toHaveBeenCalledTimes(1);
    expect(readCovers()[s.scope]?.seasons?.['2']).toHaveLength(1);
  });
});

describe('details that failed', () => {
  it('ask about a candidate whose length could not be compared, never take it unasked', async () => {
    const item = { ...film(10), dur: 40 * 60 };
    const s = covers.subjectOfItem(item);
    search.mockResolvedValue([hit(100)]);
    details.mockRejectedValue(new Error('timeout'));
    covers.lookAgain(s);
    await settle();
    expect(readCovers()[s.scope]?.state).toBe('ask');
  });
});

describe('what TMDB said long ago', () => {
  const DAY = 24 * 3600 * 1000;
  const put = (scope: string, days: number, extra = {}) =>
    localStorage.setItem(
      'frameplayer.covers',
      JSON.stringify({ [scope]: { ts: Date.now() - days * DAY, state: 'match', kind: 'movie', id: 300, title: 'Old', poster: '/old.jpg', sure: true, rejected: ['movie:9'], ...extra } }),
    );

  it('is read again by its id, without a search, and stays as certain as it was', async () => {
    const item = film(30);
    const s = covers.subjectOfItem(item);
    h.recent.push(item);
    put(s.scope, 151);
    details.mockImplementation(async (arg) => detailed(arg.id));
    covers.renewCovers();
    await settle();
    expect(search).not.toHaveBeenCalled();
    expect(details).toHaveBeenCalledTimes(1);
    expect(readCovers()[s.scope]).toMatchObject({ state: 'match', id: 300, title: 'Dune', poster: '/p.jpg', sure: true, rejected: ['movie:9'] });
    expect(Date.now() - readCovers()[s.scope].ts).toBeLessThan(DAY);
  });

  it('is let go after half a year when it cannot be read again, and the viewer’s decisions stay', async () => {
    const item = film(31);
    const s = covers.subjectOfItem(item);
    h.recent.push(item);
    put(s.scope, 181);
    details.mockRejectedValue(new Error('offline'));
    covers.renewCovers();
    await settle();
    const kept = readCovers()[s.scope];
    expect(kept.title).toBeUndefined();
    expect(kept.poster).toBeUndefined();
    expect(kept).toMatchObject({ id: 300, sure: true, rejected: ['movie:9'] });
  });

  it('nothing is looked up because the start screen showed it', async () => {
    const item = film(32);
    h.recent.push(item, film(33));
    put(covers.subjectOfItem(item).scope, 100);
    covers.renewCovers();
    await settle();
    expect(search).not.toHaveBeenCalled();
    expect(details).not.toHaveBeenCalled();
  });
});

describe('a name read differently now', () => {
  it('looks up again a "nothing found" an older reading made, and not one the viewer’s "not this" left', () => {
    const now = Date.now();
    expect(settled({ ts: now, state: 'none' }, now)).toBe(false);
    expect(settled({ ts: now, state: 'none', pv: 1 }, now)).toBe(true);
    expect(settled({ ts: now, state: 'none', rejected: ['tv:1'] }, now)).toBe(true);
  });

  it('keeps what the viewer said under the title an older reading gave', async () => {
    const path = '/Videos/The Mentalist 2008-2015/s01e01.mkv';
    const former = '/videos/the mentalist 2008-2015\nthe mentalist 2008';
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [former]: { ts: 1, state: 'off', rejected: ['tv:7'] } }));
    const item = { id: path, path, dur: 2700 };
    const s = covers.subjectOfItem(item);
    expect(s.scope).toBe('/videos/the mentalist 2008-2015\nthe mentalist');
    // Read where it is, nothing written: another card may own that place.
    expect(readCovers()).toEqual({ [former]: { ts: 1, state: 'off', rejected: ['tv:7'] } });
    // "Don't look up" still holds: the start screen's backfill sends nothing about it.
    h.recent.push(item);
    covers.backfillCovers();
    await settle();
    expect(search).not.toHaveBeenCalled();
  });

  it('keeps a sibling season’s "Don’t look up" filed under the former title', async () => {
    const off = '/videos/show 2008-2015/season 1\nshow 2008';
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [off]: { ts: 1, state: 'off' } }));
    const path = '/Videos/Show 2008-2015/Season 2/s02e01.mkv';
    const item = { id: path, path, dur: 2700 };
    const s = covers.subjectOfItem(item);
    expect(s.scope).toBe('/videos/show 2008-2015/season 2\nshow');
    expect(s.former).toBe('/videos/show 2008-2015/season 2\nshow 2008');
    h.recent.push(item);
    covers.backfillCovers();
    await settle();
    expect(search).not.toHaveBeenCalled();
    expect(readCovers()).toEqual({ [off]: { ts: 1, state: 'off' } });
  });

  it('holds the former place’s "Don’t look up" over an entry the new title has, until "Look up again"', async () => {
    // A file of its own once, now a series' (`tv`): its old key was the file.
    const path = '/Videos/The Mentalist 2008-2015 Complete.mkv';
    const former = path;
    const scope = '/videos\nthe mentalist';
    const item = { id: path, path, dur: 2700 };
    // A "nothing found" long expired: looked up again, but for the former place's mark.
    const both = { [former]: { ts: 1, state: 'off' }, [scope]: { ts: 2, state: 'none', pv: 1 } };
    localStorage.setItem('frameplayer.covers', JSON.stringify(both));
    const s = covers.subjectOfItem(item);
    expect(readCovers()).toEqual(both);
    h.recent.push(item);
    covers.backfillCovers();
    await settle();
    expect(search).not.toHaveBeenCalled();
    search.mockResolvedValue([]);
    covers.lookAgain(s);
    await settle();
    expect(search).toHaveBeenCalled();
    expect(readCovers()[former]).toBeUndefined();
    expect(readCovers()[scope]).toMatchObject({ state: 'none', pv: 1 });
    expect(Date.now() - readCovers()[scope].ts).toBeLessThan(60_000);
  });

  it('offers "Look up again" for a "Don’t look up" an older reading filed for the card', () => {
    const path = '/Videos/The Mentalist 2008-2015 Complete.mkv';
    const scope = '/videos\nthe mentalist';
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [path]: { ts: 1, state: 'off' }, [scope]: { ts: 2, state: 'none', pv: 1 } }));
    const s = covers.subjectOfItem({ id: path, path, dur: 2700 });
    expect(covers.coverMenuOf(s).entry?.state).toBe('off');
  });

  it('takes back a former "Don’t look up" and keeps its rejections', () => {
    const path = '/Videos/The Mentalist 2008-2015 Complete.mkv';
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [path]: { ts: 1, state: 'off', rejected: ['tv:5920'] }, '/videos\nthe mentalist': { ts: 2, state: 'match', kind: 'tv', id: 1, title: 'X' } }));
    covers.lookAgain(covers.subjectOfItem({ id: path, path, dur: 2700 }));
    expect(readCovers()[path]).toEqual({ ts: 0, state: 'none', rejected: ['tv:5920'] });
    // The cover the new title has is not the mark, and stays.
    expect(readCovers()['/videos\nthe mentalist']).toMatchObject({ state: 'match', id: 1 });
  });


  it('keeps a rejection an older reading filed for the card against a subtitle’s hint', async () => {
    const path = '/Videos/The Mentalist 2008-2015 Complete.mkv';
    const scope = '/videos\nthe mentalist';
    localStorage.setItem(
      'frameplayer.covers',
      JSON.stringify({ [path]: { ts: 1, state: 'none', rejected: ['tv:5920'] }, [scope]: { ts: Date.now(), state: 'none', pv: 1 } }),
    );
    details.mockImplementation(async (arg) => detailed(arg.id));
    covers.noteSubtitleMatch(path, 2700, { hash_match: true, feature_type: 'Tvshow', tmdb_id: 5920 });
    await settle();
    expect(details).not.toHaveBeenCalled();
    expect(readCovers()[scope].state).toBe('none');
  });

  it('keeps a torrent file’s "Don’t look up" when its name now reads as a series', async () => {
    const id = 'torrent:0123456789abcdef0123456789abcdef01234567/3';
    const item = { id, path: 'The.Mentalist.2008-2015.Complete.1080p.mkv', dur: 2700 };
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [id]: { ts: 1, state: 'off' } }));
    const s = covers.subjectOfItem(item);
    expect(s.scope).not.toBe(id);
    expect(readCovers()).toEqual({ [id]: { ts: 1, state: 'off' } });
    h.recent.push(item);
    covers.backfillCovers();
    await settle();
    expect(search).not.toHaveBeenCalled();
  });
});

describe('a throttled service', () => {
  it('retries, and leaves the lookup undecided rather than deciding without the runtime', async () => {
    const item = film(5);
    const s = covers.subjectOfItem(item);
    search.mockResolvedValue([hit(50)]);
    details.mockRejectedValue(new Error('http_429'));
    covers.lookAgain(s);
    await settle();
    // The first try and three more.
    expect(details).toHaveBeenCalledTimes(4);
    expect(readCovers()[s.scope]).toBeUndefined();
    // Not marked failed for the run: the next play asks again through the ordinary path, and is answered.
    details.mockResolvedValue(detailed(50));
    for (const hook of h.entered) hook(item.path, item.dur);
    await settle();
    expect(readCovers()[s.scope]).toMatchObject({ state: 'match', id: 50 });
  });
});

describe('what the viewer says', () => {
  it('a manual choice waiting for the gate is let go by a clear', async () => {
    const item = film(11);
    const s = covers.subjectOfItem(item);
    const gate = deferred<boolean>();
    h.config = () => gate.promise;
    details.mockResolvedValue(detailed(110));
    const done = covers.pickCover(item, s.scope, s.source, hit(110), null);
    await vi.advanceTimersByTimeAsync(50);
    for (const hook of h.dropped) hook(() => true);
    gate.resolve(true);
    await settle();
    await done;
    expect(details).not.toHaveBeenCalled();
    expect(readCovers()[s.scope]).toBeUndefined();
  });

  it('an exact id’s late answer does not replace a cover picked meanwhile', async () => {
    const item = film(12);
    const s = covers.subjectOfItem(item);
    const late = deferred<ReturnType<typeof detailed>>();
    details.mockImplementation((arg) => (arg.id === 120 ? late.promise : Promise.resolve(detailed(arg.id))));
    covers.noteSubtitleMatch(item.path, item.dur, { hash_match: true, tmdb_id: 120, feature_type: 'Movie' });
    await vi.advanceTimersByTimeAsync(500);
    expect(details).toHaveBeenCalledTimes(1);
    const done = covers.pickCover(item, s.scope, s.source, hit(121), null);
    await settle();
    await done;
    late.resolve(detailed(120));
    await settle();
    expect(readCovers()[s.scope]?.id).toBe(121);
  });

  it('cannot put a cover back with its undo once the history was cleared', () => {
    const item = film(6);
    const s = covers.subjectOfItem(item);
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [s.scope]: { ts: 1, state: 'match', kind: 'movie', id: 60, title: 'Dune' } }));
    covers.rejectCover(s.scope, 'Dune');
    expect(covers.covers.undo).not.toBeNull();
    for (const hook of h.dropped) hook(() => true);
    localStorage.clear();
    expect(covers.covers.undo).toBeNull();
    covers.undoCover();
    expect(readCovers()[s.scope]).toBeUndefined();
  });

  it('offers one undo at a time: the last one', () => {
    const item = film(6);
    const s = covers.subjectOfItem(item);
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [s.scope]: { ts: 1, state: 'match', kind: 'movie', id: 60, title: 'Dune' } }));
    const undone = vi.spyOn(h, 'undone');
    covers.rejectCover(s.scope, 'Dune');
    expect(undone).toHaveBeenCalledOnce();
    expect(covers.covers.undo).not.toBeNull();
    for (const hook of h.forgotten) hook([film(7)]);
    expect(covers.covers.undo).toBeNull();
  });

  it('a manual choice read across a clear is not written', async () => {
    const item = film(7);
    const s = covers.subjectOfItem(item);
    const pending = deferred<ReturnType<typeof detailed>>();
    details.mockReturnValue(pending.promise);
    const done = covers.pickCover(item, s.scope, s.source, hit(70), null);
    await vi.advanceTimersByTimeAsync(50);
    for (const hook of h.dropped) hook(() => true);
    pending.resolve(detailed(70));
    await done;
    expect(readCovers()[s.scope]).toBeUndefined();
  });

  it('"Don\'t look up for this series" said in one season holds in the next', async () => {
    const s1 = covers.subjectOfItem({ id: '/shows/Other/Season 1/Other.S01E01.mkv', path: '/shows/Other/Season 1/Other.S01E01.mkv', dur: 2700 });
    const s2 = covers.subjectOfItem({ id: '/shows/Other/Season 2/Other.S02E01.mkv', path: '/shows/Other/Season 2/Other.S02E01.mkv', dur: 2700 });
    covers.stopLookingUp(s1.scope, true);
    search.mockResolvedValue([]);
    covers.lookAgain(s2);
    await settle();
    expect(search).not.toHaveBeenCalled();
  });

  it('forgetting a series’ last card takes its cover, and the undo puts it back', () => {
    const ep = { id: '/shows/Show/Season 1/Show.S01E01.mkv', path: '/shows/Show/Season 1/Show.S01E01.mkv', dur: 2700 };
    const scope = covers.subjectOfItem(ep).scope;
    expect(scope).toBe('/shows/show/season 1\nshow');
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [scope]: { ts: 1, state: 'match', kind: 'tv', id: 80, title: 'Show' } }));
    const undo = h.forgotten.map((hook) => hook([ep]));
    expect(readCovers()[scope]).toBeUndefined();
    for (const put of undo) put?.();
    expect(readCovers()[scope]?.id).toBe(80);
  });
});

describe('the IMDb id of a title', () => {
  const item = film(90);
  const path = item.path;
  const kept = (extra: object) => {
    const scope = covers.subjectOfItem(item).scope;
    localStorage.setItem('frameplayer.covers', JSON.stringify({ [scope]: { ts: Date.now(), state: 'match', kind: 'movie', id: 90, title: 'Dune', ...extra } }));
    return scope;
  };

  it('is asked for once by the title\'s id, and kept with the cover', async () => {
    const scope = kept({});
    details.mockResolvedValue({ ...detailed(90), imdb: 'tt90' });
    const first = covers.imdbOf(path, item.dur);
    await settle();
    expect(await first).toBe('tt90');
    expect(readCovers()[scope].imdb).toBe('tt90');
    expect(await covers.imdbOf(path, item.dur)).toBe('tt90');
    expect(details).toHaveBeenCalledTimes(1);
  });

  it('is not asked for a private file, nor for a title only offered as a question', async () => {
    kept({ state: 'ask' });
    expect(await covers.imdbOf(path, item.dur)).toBeNull();
    expect(covers.titleOfFile(path, item.dur)).toBeNull();
    kept({});
    h.isPrivate = () => true;
    expect(await covers.imdbOf(path, item.dur)).toBeNull();
    expect(covers.titleOfFile(path, item.dur)).toBeNull();
    expect(details).not.toHaveBeenCalled();
  });

  it('is not kept when there was no answer', async () => {
    const scope = kept({});
    details.mockRejectedValue(new Error('offline'));
    const asked = covers.imdbOf(path, item.dur);
    await settle();
    expect(await asked).toBeNull();
    expect('imdb' in readCovers()[scope]).toBe(false);
  });
});
