import { beforeEach, describe, expect, it } from 'vitest';

import { purgePluginHistory } from '../history.svelte';
import { roomAnswer, setRoomAnswer } from '../plugins/room-share.svelte';
import { addPluginSource, addressOfOpening, type PluginSource } from '../plugins/sources';
import { compareLocal, contentOf, contentTitle, isStreamAddress, localOpen, sameContent } from './content';
import { contentKey, lengths } from './panel';
import type { ContentRef, RoomFilm } from './protocol';
import { roomFilmOf } from './room-film';

// What a room may learn of a plugin's film, and what another member's word for one may do here.

const film = (over: Partial<RoomFilm> = {}): ContentRef => ({
  kind: 'hidden',
  film: { title: 'Episode 1', duration: 1400, by: 'Shelf', open: { plugin: 'example.shelf', source: 'home', key: 's1-1' }, ...over },
});
const bare: ContentRef = { kind: 'hidden' };

function opened(over: Partial<PluginSource> = {}): string {
  const url = addressOfOpening('https://media.example.com/a.mkv?token=secret-token');
  addPluginSource({
    plugin: 'example.shelf', source: 'home', key: 's1-1', group: 's1', url, title: 'Episode 1', session: 1, options: '',
    start: { pos: 0, dur: 0, resumed: false }, audio: null, subtitle: null, by: 'Shelf', ...over,
  });
  return url;
}
const told = (src: string) => contentOf(src, { title: null, duration: 1400, torrent: null });

beforeEach(() => localStorage.clear());

describe('what a room is told of a plugin’s film', () => {
  beforeEach(() => setRoomAnswer('example.shelf', null));

  it('is nothing until the viewer agreed, and nothing after a no', async () => {
    const src = opened({ shareable: true });
    expect(await told(src)).toEqual(bare);
    setRoomAnswer('example.shelf', false);
    expect(await told(src)).toEqual(bare);
  });

  it('is the title after a yes, the key only with the plugin’s word, the address never', async () => {
    setRoomAnswer('example.shelf', true);
    const titled = await told(opened());
    expect(titled).toEqual({ kind: 'hidden', film: { title: 'Episode 1', duration: 1400, by: 'Shelf' } });
    const whole = await told(opened({ shareable: true }));
    expect(whole).toEqual(film());
    expect(JSON.stringify([titled, whole])).not.toMatch(/media\.example|secret-token/);
  });

  it('is asked about again once the plugin was removed', () => {
    setRoomAnswer('example.shelf', true);
    setRoomAnswer('example.other', true);
    purgePluginHistory('example.shelf');
    expect([roomAnswer('example.shelf'), roomAnswer('example.other')]).toEqual([null, true]);
    expect(localStorage.getItem('frameplayer.pluginRooms')).toBe('{"example.other":true}');
  });

  it('never has the set-up’s backdrop in it', async () => {
    expect(await told('av://lavfi:color=black:s=1280x720[out0];amovie=/Applications/a.opus[out1]')).toBeNull();
  });
});

describe('a film as another member’s player described it', () => {
  it('is read field by field', () => {
    expect(roomFilmOf(bare)).toBeNull();
    expect(roomFilmOf(null)).toBeNull();
    const bad = { title: 7, duration: 'long', by: 'a\u202eb\nc', open: { plugin: '../x', source: '', key: 'k' } };
    expect(roomFilmOf({ kind: 'hidden', film: bad as unknown as RoomFilm })).toEqual({ title: '', duration: 0, by: 'a b c' });
    for (const open of [
      { plugin: 'example.shelf', source: 'home', key: '' },
      { plugin: 'example.shelf', source: 'home', key: 'k'.repeat(201) },
      { plugin: 'example.shelf', source: 'home', key: 'a\nb' },
      { plugin: 'example.shelf', source: 'home', key: '\ud800' },
      { plugin: 'example.shelf', key: 'k' },
    ])
      expect(roomFilmOf(film({ open: open as RoomFilm['open'] }))?.open).toBeUndefined();
  });

  it('is one film by its key, whatever its name and length came to', () => {
    expect(sameContent(film(), film({ title: 'Серия 1', duration: 0 }))).toBe(true);
    expect(sameContent(film(), film({ open: { plugin: 'example.shelf', source: 'home', key: 's1-2' } }))).toBe(false);
    expect(sameContent(film({ open: undefined }), film({ open: undefined, duration: 1401 }))).toBe(true);
    expect(sameContent(film({ open: undefined }), film({ open: undefined, title: 'Episode 2' }))).toBe(false);
    // Shown since, or no longer: the room has something else to say.
    expect(sameContent(bare, film())).toBe(false);
    expect(contentKey(bare)).not.toBe(contentKey(film()));
  });

  it('is recognized in this player’s own plugin, else by its length', () => {
    expect(compareLocal(film(), { src: opened(), duration: 0 })).toBe('exact');
    expect(compareLocal(film(), { src: opened({ key: 's1-2' }), duration: 900 })).toBe('mismatch');
    // Another episode of as many minutes is another film still.
    expect(compareLocal(film(), { src: opened({ key: 's1-2' }), duration: 1400 })).toBe('mismatch');
    expect(compareLocal(film(), { src: '/Videos/one.mkv', duration: 1401 })).toBe('rip');
    expect(compareLocal(bare, { src: '/Videos/one.mkv', duration: 1400 })).toBe('unknown');
    expect(lengths(film(), 900)).toEqual({ room: 1400, mine: 900 });
    expect(contentTitle(film())).toBe('Episode 1');
  });

  it('is changed, not copied, by a file of another length once a copy was open', () => {
    const copy: ContentRef = { kind: 'file', title: 'One', duration: 1400, size: 1, hash: 'h' };
    expect(localOpen(film(), copy, 1400, { waiting: true, had: 'unknown' })).toBe('copy');
    expect(localOpen(film(), copy, 900, { waiting: true, had: 'rip' })).toBe('change');
    expect(localOpen(bare, copy, 900, { waiting: true, had: 'rip' })).toBe('copy');
  });
});

describe('a link from a room', () => {
  it('opens only when it is an address on the network', () => {
    for (const ok of ['https://example.com/a.mp4', 'rtmp://example.com/live', 'srt://example.com:9000']) expect(isStreamAddress(ok)).toBe(true);
    for (const no of ['av://lavfi:color', 'file:///etc/hosts', '/etc/hosts', 'C:\\a.mkv', 'edl://a', 'memory://x', 'magnet:?xt=urn:btih:a', ''])
      expect(isStreamAddress(no)).toBe(false);
  });
});
