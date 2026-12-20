import { describe, expect, it } from 'vitest';

import { compareLocal } from './content';
import { isPrivatePath } from '../history.svelte';
import { backBufferFor } from '../source';
import { isShareSource, noteShareSource, type SharedFile } from './share-source';
import { readWord, type ShareWord } from './share-words';

const film: SharedFile = { kind: 'file', title: 'Film.mkv', duration: 5400, size: 1000, hash: 'ab12' };
const mark = Array.from({ length: 16 }, (_, i) => i);
const again = (word: unknown) => readWord(JSON.stringify(word));

describe('a word about a shared file', () => {
  it('is read as it was said', () => {
    const words: ShareWord[] = [
      { t: 'share', id: 'a1', key: 'k-_9', mark, size: 1000, film },
      { t: 'join', id: 'a1', offer: { id: [1] } },
      { t: 'peer', id: 'a1', who: 'm2', offer: { id: [1] } },
      { t: 'stop', id: 'a1' },
      { t: 'state', id: 'a1', udp: 'stable', got: 0.5, down: 12, up: 3, link: 'linked', links: 2, fault: null },
    ];
    for (const word of words) expect(again(word)).toEqual(word);
  });

  it('is nothing when it is not one', () => {
    expect(readWord('{')).toBeNull();
    expect(readWord('null')).toBeNull();
    expect(again({ t: 'later', id: 'a1' })).toBeNull();
    expect(again({ t: 'stop' })).toBeNull();
    expect(again({ t: 'join', id: 'a1', offer: 'x' })).toBeNull();
    expect(again({ t: 'share', id: 'a1', key: 'k', mark: [1, 2], size: 1000, film })).toBeNull();
    expect(again({ t: 'share', id: 'a1', key: 'k', mark, size: 0, film })).toBeNull();
    expect(again({ t: 'share', id: 'a1', key: 'k', mark, size: 1000, film: { ...film, hash: '<b>' } })).toBeNull();
  });

  it('has its figures held to what they may be', () => {
    expect(again({ t: 'state', id: 'a1', udp: 'magic', got: 7, down: -1, up: 'x', link: 'x', links: 1e9, fault: 'x' })).toEqual({
      t: 'state', id: 'a1', udp: 'unsure', got: 1, down: 0, up: 0, link: null, links: 64, fault: null,
    });
  });
});

describe('the address of a film somebody sends', () => {
  const url = `http://127.0.0.1:50123/s/${'0a'.repeat(16)}/Film.mkv`;

  it('is known from any other, kept out of every store, and buffered as what is on disk', () => {
    expect(isShareSource(url)).toBe(true);
    expect(isShareSource('http://127.0.0.1:50123/s/short/Film.mkv')).toBe(false);
    expect(isShareSource(url.replace('127.0.0.1', '127.0.0.2'))).toBe(false);
    expect(isPrivatePath(url)).toBe(true);
    expect(backBufferFor(url)).toBe('50MiB');
  });

  it('is the room’s film exactly, and no other film of the same length', () => {
    noteShareSource(url, film);
    expect(compareLocal(film, { src: url, duration: 5400 })).toBe('exact');
    expect(compareLocal({ ...film, hash: 'cd34' }, { src: url, duration: 5400 })).toBe('mismatch');
  });
});
