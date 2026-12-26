import { describe, expect, it } from 'vitest';

import { hashOfMagnet, isQueuedRef, keyOfTorrent, nameOfMagnet, noteTorrentSource, parseQueuedRef, queuedRef, torrentSourceOf } from './queue-ref';
import { sourceId, torrentId } from './source';

const HASH = 'a'.repeat(40);

describe('a queued torrent’s reference', () => {
  it('names the torrent and the file, or the whole of it', () => {
    expect(parseQueuedRef(queuedRef(HASH.toUpperCase(), 3))).toEqual({ key: HASH, file: 3 });
    expect(parseQueuedRef(queuedRef('f1', null))).toEqual({ key: 'f1', file: null });
    expect(isQueuedRef('/films/a.mkv')).toBe(false);
    expect(isQueuedRef(null)).toBe(false);
  });

  it('never carries the magnet, whose tracker may have a key in it', () => {
    const magnet = `magnet:?xt=urn:btih:${HASH}&dn=Film&tr=https%3A%2F%2Ft.example%2Fsecret0123456789abcdef%2Fannounce`;
    const ref = queuedRef(keyOfTorrent(magnet), null);
    expect(ref).toBe(`queued://torrent/${HASH}/all`);
    expect(torrentSourceOf(HASH)).toBe(magnet);
    // A bare one said later does not cost the torrent its trackers.
    noteTorrentSource(HASH, `magnet:?xt=urn:btih:${HASH}`);
    expect(torrentSourceOf(HASH)).toBe(magnet);
  });

  it('takes the trackers of a later magnet when the first had none, and never joins those of two', () => {
    const hash = 'd'.repeat(40);
    const bare = `magnet:?xt=urn:btih:${hash}&dn=Film`;
    const one = `${bare}&tr=https%3A%2F%2Fone.example%2Fannounce`;
    keyOfTorrent(bare);
    keyOfTorrent(one);
    expect(torrentSourceOf(hash)).toBe(one);
    keyOfTorrent(`${bare}&tr=https%3A%2F%2Ftwo.example%2Fannounce`);
    expect(torrentSourceOf(hash)).toBe(one);
    // Read as the host reads it: the parameter's name may be encoded.
    const other = `magnet:?xt=urn:btih:${'e'.repeat(40)}`;
    keyOfTorrent(other);
    keyOfTorrent(`${other}&%74r=https%3A%2F%2Fone.example%2Fannounce`);
    expect(torrentSourceOf('e'.repeat(40))).toContain('%74r=');
  });

  it('gives a .torrent nobody has read a name of its own, the same one each time', () => {
    const key = keyOfTorrent('/downloads/a.torrent');
    expect(keyOfTorrent('/downloads/a.torrent')).toBe(key);
    expect(keyOfTorrent('/downloads/b.torrent')).not.toBe(key);
  });

  it('is the same film to the player as the address it will play from', () => {
    expect(sourceId(queuedRef(HASH, 2))).toBe(torrentId(HASH, 2));
    expect(sourceId(`http://127.0.0.1:4000/t/${HASH}/2/film.mkv`)).toBe(sourceId(queuedRef(HASH, 2)));
    expect(sourceId(queuedRef(HASH, null))).toBe(queuedRef(HASH, null));
  });

  it('reads the hash and the name of a magnet', () => {
    expect(hashOfMagnet(`magnet:?dn=A&xt=urn:btih:${HASH.toUpperCase()}`)).toBe(HASH);
    expect(hashOfMagnet('magnet:?xt=urn:btmh:1220aa')).toBeNull();
    expect(nameOfMagnet(`magnet:?xt=urn:btih:${HASH}&dn=My+Film%202`)).toBe('My Film 2');
    expect(nameOfMagnet('magnet:?dn=%E0%A4%A')).toBeNull();
  });
});
