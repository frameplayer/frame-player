import { expect, it } from 'vitest';

import { isOfTorrent } from './endscreen.svelte';
import { noteWhole, queuedRef } from './queue-ref';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const file = (hash: string) => `http://127.0.0.1:4000/t/${hash}/2/s01e01.mkv`;

it('knows a torrent queued whole by the file of it that came up', () => {
  expect(isOfTorrent(file(A), queuedRef(A, null))).toBe(true);
  expect(isOfTorrent(file(B), queuedRef(A, null))).toBe(false);
  // Of a `.torrent`, the hash is known once it is read.
  expect(isOfTorrent(file(B), queuedRef('f7', null))).toBe(false);
  noteWhole('f7', B, [2]);
  expect(isOfTorrent(file(B), queuedRef('f7', null))).toBe(true);
  // One file of a torrent is that file, and nothing is a torrent that is not one.
  expect(isOfTorrent(file(A), queuedRef(A, 5))).toBe(false);
  expect(isOfTorrent('/films/a.mkv', '/films/b.mkv')).toBe(false);
});
