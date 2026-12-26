import { describe, expect, it } from 'vitest';

import {
  MAX_NAME,
  cleanName,
  expandAt,
  freeName,
  nextTry,
  readPlaylists,
  placeInList,
  readPlaces,
  withPlace,
  withoutPlaylist,
  withPlaylist,
  type QueueItem,
  type SavedPlaylist,
} from './queue-items';

const HASH = 'b'.repeat(40);
const list = (over: Partial<SavedPlaylist> = {}): SavedPlaylist => ({
  id: 'x',
  name: 'Evening',
  items: [{ src: '/films/a.mkv', title: 'A' }, { src: 'https://example.org/b.mp4' }, { src: `magnet:?xt=urn:btih:${HASH}`, hash: HASH, file: 3 }],
  ts: 5,
  ...over,
});

describe('the store of the playlists', () => {
  it('reads back what was written, the last saved first', () => {
    const raw = withPlaylist(withPlaylist(null, list()), list({ id: 'y', name: 'Later', ts: 9 }));
    expect(readPlaylists(raw)).toEqual([list({ id: 'y', name: 'Later', ts: 9 }), list()]);
    expect(readPlaylists(withoutPlaylist(raw, 'y'))).toEqual([list()]);
  });

  it('keeps an entry of a later format and does not show it', () => {
    const later = JSON.stringify({ z: { v: 2, films: [] } });
    const raw = withPlaylist(later, list());
    expect(readPlaylists(raw).map((l) => l.id)).toEqual(['x']);
    expect(JSON.parse(withoutPlaylist(raw, 'x'))).toEqual({ z: { v: 2, films: [] } });
  });

  it('is empty for anything that is not one', () => {
    for (const raw of [null, '', 'nonsense', '[]', '{"a":1}', '{"a":{"v":1,"name":"n","items":[]}}']) expect(readPlaylists(raw)).toEqual([]);
  });

  it('drops an item it cannot read, and what only a session can open', () => {
    const raw = JSON.stringify({ x: { v: 1, name: 'n', ts: 0, items: [{ src: 'plugin://a/_/1' }, { src: '/a.mkv' }, { src: '/b.mkv' }, 5] } });
    expect(readPlaylists(raw)[0]).toMatchObject({ items: [{ src: '/a.mkv' }, { src: '/b.mkv' }] });
  });

  it('reads as many as were written, however many', () => {
    const items = Array.from({ length: 6000 }, (_, i) => ({ src: `/films/${i}.mkv` }));
    expect(readPlaylists(withPlaylist(null, list({ items })))[0].items).toHaveLength(6000);
  });

  it('keeps one place a list, by the film, and none of a list that is gone', () => {
    const lists = withPlaylist(withPlaylist(null, list()), list({ id: 'y' }));
    let raw = withPlace(null, 'x', { film: '/films/a.mkv', at: 0, ts: 1 }, lists);
    raw = withPlace(raw, 'y', { film: '/films/a\nb.mkv', at: 2, ts: 2 }, lists);
    raw = withPlace(raw, 'x', { film: 'https://example.org/b.mp4', at: 1, ts: 3 }, lists);
    expect(JSON.parse(raw)).toEqual({ '/films/a\nb.mkv\ny': { at: 2, ts: 2 }, 'https://example.org/b.mp4\nx': { at: 1, ts: 3 } });
    expect(readPlaces(raw).get('y')).toEqual({ film: '/films/a\nb.mkv', at: 2, ts: 2 });
    // Two windows wrote one each: the newer stands.
    expect(readPlaces(JSON.stringify({ '/new\nx': { at: 1, ts: 9 }, '/old\nx': { at: 0, ts: 1 }, '/bad\nx': { at: -1, ts: 99 } })).get('x')?.film).toBe('/new');
    expect(readPlaces(withPlace(raw, 'x', null, withoutPlaylist(lists, 'y'))).size).toBe(0);
  });
});

describe('a list and the queue', () => {
  it('compares by the film, not by its title or by the magnet it came by', () => {
    const a = list().items;
    const none = () => null;
    expect(placeInList([{ src: '/films/a.mkv' }, a[1], { src: 'magnet:?other', hash: HASH, file: 3 }], 2, a, none)).toBe(2);
    expect(placeInList([a[1], a[0], a[2]], 0, a, none)).toBeNull();
    expect(placeInList(a.slice(1), 0, a, none)).toBeNull();
  });

  it('knows a torrent saved whole in the files it became', () => {
    const files = (item: QueueItem) => (item.hash === HASH && item.file === undefined ? [`torrent:${HASH}/0`, `torrent:${HASH}/2`] : null);
    const whole = { src: 'm', hash: HASH };
    const saved = [{ src: '/a' }, whole, { src: '/b' }];
    const opened = [{ src: '/a' }, { ...whole, file: 0 }, { ...whole, file: 2 }, { src: '/b' }];
    expect([0, 1, 2, 3].map((at) => placeInList(opened, at, saved, files))).toEqual([0, 1, 1, 2]);
    expect(placeInList(saved, 2, saved, files)).toBe(2);
    // One of its files taken out, or moved: another list.
    expect(placeInList(opened.filter((_, i) => i !== 1), 0, saved, files)).toBeNull();
    expect(placeInList([opened[0], opened[2], opened[1], opened[3]], 0, saved, files)).toBeNull();
  });

  it('puts a torrent’s films in the place of the torrent', () => {
    expect(expandAt(['a', 'T', 'b'], 1, ['t1', 't2'])).toEqual(['a', 't1', 't2', 'b']);
  });
});

describe('the entry to try after a dead one', () => {
  it('goes on the way it was going, to the end', () => {
    expect(nextTry(3, 0, 1, false, new Set([0]))).toBe(1);
    expect(nextTry(3, 2, 1, false, new Set([2]))).toBeNull();
    expect(nextTry(3, 1, -1, false, new Set([1]))).toBe(0);
  });

  it('goes round a repeating queue once, past what already failed', () => {
    expect(nextTry(3, 2, 1, true, new Set([2]))).toBe(0);
    expect(nextTry(3, 0, 1, true, new Set([0, 1]))).toBe(2);
    expect(nextTry(3, 0, 1, true, new Set([0, 1, 2]))).toBeNull();
    expect(nextTry(1, 0, 1, true, new Set([0]))).toBeNull();
  });
});

it('a name is one line, and a second of the same name is told apart', () => {
  expect(cleanName('  A\n\tB  ')).toBe('A B');
  expect(freeName('A', ['A', 'A (2)'])).toBe('A (3)');
  expect(freeName('B', ['A'])).toBe('B');
  // At the longest a name may be, it still fits, and is another one once read back.
  const long = 'n'.repeat(MAX_NAME);
  const taken = [long];
  for (let i = 0; i < 12; i++) taken.push(freeName(long, taken));
  expect(new Set(taken.map(cleanName)).size).toBe(13);
});
