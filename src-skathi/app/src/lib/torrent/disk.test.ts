/**
 * The torrent rows after the history is cleared (`withoutRecords`): the same rows, without what the
 * cleared record said of them, and nothing read again.
 */
import { describe, expect, it } from 'vitest';

import { type TorrentRow, withoutRecords } from './disk';

const HASH = 'a'.repeat(40);
const remembered: TorrentRow = {
  folder: HASH,
  path: `/cache/${HASH}`,
  info_hash: HASH,
  size: 1,
  name: 'A.Film.2026.1080p',
  known: {
    infoHash: HASH,
    magnet: 'magnet:?xt=urn:btih:remembered',
    name: 'A.Film.2026.1080p',
    videos: 1,
    at: 0,
    feed: { url: 'https://feed.example/rss', item: 'x' },
  },
  magnet: 'magnet:?xt=urn:btih:remembered',
};
const loose: TorrentRow = { folder: 'loose', path: '/cache/loose', info_hash: null, size: 2, name: 'loose', known: null, magnet: null };

describe('the torrent rows after the history is cleared', () => {
  it('are the same rows, without the record and its saved magnet', () => {
    const [row, other] = withoutRecords([remembered, loose]);
    expect(row).toEqual({ ...remembered, known: null, magnet: `magnet:?xt=urn:btih:${HASH}&dn=A.Film.2026.1080p` });
    expect(other).toEqual(loose);
  });

  it('leave the list they came from as it was', () => {
    const rows = [remembered];
    withoutRecords(rows);
    expect(rows[0].known).not.toBeNull();
  });
});
