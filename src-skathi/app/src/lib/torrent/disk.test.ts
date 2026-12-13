/**
 * Reading the torrent list again after the history is cleared (`relistTorrents`): a failed read of
 * the disk keeps the rows rather than emptying the list, and does not bring back what the cleared
 * record said of them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentList: vi.fn(),
}));
vi.mock('./remembered', async (orig) => ({
  ...(await orig<typeof import('./remembered')>()),
  rememberedTorrent: vi.fn(() => null),
}));

import { torrentList } from '$host/torrents';

import { relistTorrents, type TorrentRow } from './disk';

const HASH = 'a'.repeat(40);
const cleared: TorrentRow = {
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

describe('the torrent list read again after a clear', () => {
  beforeEach(() => {
    vi.mocked(torrentList).mockReset();
  });

  it('keeps its rows when the disk cannot be read, without the cleared record', async () => {
    vi.mocked(torrentList).mockRejectedValue(new Error('io'));
    const [row] = await relistTorrents([cleared]);
    expect(row.folder).toBe(HASH);
    expect(row.known).toBeNull();
    expect(row.magnet).not.toBe(cleared.magnet);
    expect(row.magnet).toContain(HASH);
  });

  it('is what the disk says when it can be read', async () => {
    vi.mocked(torrentList).mockResolvedValue([]);
    expect(await relistTorrents([cleared])).toEqual([]);
  });
});
