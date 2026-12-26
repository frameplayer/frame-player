import { describe, expect, it } from 'vitest';

import {
  cleanName,
  expandAt,
  freeName,
  nextTry,
  readPlaylists,
  sameItems,
  withoutPlaces,
  withoutPlaylist,
  withPlaylist,
  type SavedPlaylist,
} from './queue-items';

const HASH = 'b'.repeat(40);
const list = (over: Partial<SavedPlaylist> = {}): SavedPlaylist => ({
  id: 'x',
  name: 'Evening',
  items: [{ src: '/films/a.mkv', title: 'A' }, { src: 'https://example.org/b.mp4' }, { src: `magnet:?xt=urn:btih:${HASH}`, hash: HASH, file: 3 }],
  at: 1,
  ts: 5,
  ...over,
});

describe('the store of the playlists', () => {
  it('reads back what was written, the last used first', () => {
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

  it('drops an item it cannot read, and what only a session can open, with the place following', () => {
    const raw = JSON.stringify({ x: { v: 1, name: 'n', at: 2, ts: 0, items: [{ src: 'plugin://a/_/1' }, { src: '/a.mkv' }, { src: '/b.mkv' }, 5] } });
    expect(readPlaylists(raw)[0]).toMatchObject({ at: 1, items: [{ src: '/a.mkv' }, { src: '/b.mkv' }] });
  });

  it('forgets a place and keeps the list', () => {
    const raw = withPlaylist(null, list());
    expect(withoutPlaces(raw, (i) => i.src === '/films/a.mkv')).toBeNull();
    expect(readPlaylists(withoutPlaces(raw, () => true))[0]).toEqual(list({ at: 0 }));
  });
});

describe('a list and the queue', () => {
  it('compares by the film, not by its title or by the magnet it came by', () => {
    const a = list().items;
    expect(sameItems(a, [{ src: '/films/a.mkv' }, a[1], { src: 'magnet:?other', hash: HASH, file: 3 }])).toBe(true);
    expect(sameItems(a, [a[1], a[0], a[2]])).toBe(false);
    expect(sameItems(a, a.slice(1))).toBe(false);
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
});
