/**
 * Calling off a torrent that is being looked for: the host is told, the plate goes, nobody is shown
 * a reason, and what was playing plays on.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  init: vi.fn(async () => undefined),
  libmpvLoadError: vi.fn(async () => null),
  mpvLogPath: vi.fn(async () => null),
  mpvShaderCacheDir: vi.fn(async () => null),
  mpvWid: vi.fn(async () => null),
  userMpvConf: vi.fn(async () => ({ path: '', options: [] })),
  observeProperties: vi.fn(() => () => {}),
  listenEvents: vi.fn(() => () => {}),
  command: vi.fn(async (name: string) => void sent.push(name)),
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async () => undefined),
}));
vi.mock('$host/settings-window', () => ({
  HostWindow: null,
  FULLSCREEN_TAKES_SETTINGS: true,
  canHostWindow: () => false,
  forcedSettingsPlace: () => null,
  onPlayerMinimized: () => () => {},
  playerMinimized: () => false,
  restorePlayer: () => {},
  windowRaise: () => false,
  windowToFront: () => false,
}));
/// A host that looks for ever, until it is told to stop.
const canceled = vi.fn();
vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  netInterfaces: vi.fn(async () => []),
  torrentAdd: vi.fn(
    ({ onStarted }: { onStarted?: (cancel: () => void) => void }) =>
      new Promise((_, reject) => {
        onStarted?.(() => {
          canceled();
          reject('resolve_canceled');
        });
      }),
  ),
}));

import { torrentAdd } from '$host/torrents';

import { playerHooks } from './bridge.svelte';
import { catalog, hasNoTrackers, playRelease, type Release } from './catalog.svelte';
import { t } from './i18n.svelte';
import { cancelOpening, closeLinkBox, opening, openTorrent } from './open.svelte';
import { closeTopmost } from './overlays.svelte';
import { beginOpen, initPlayer, player } from './player.svelte';
import { addTorrent, torrent } from './torrent.svelte';

initPlayer(playerHooks);

const MAGNET = `magnet:?xt=urn:btih:${'a'.repeat(40)}`;
const release = { magnet: MAGNET, url: 'https://tracker.example/1', title: 'A film', quality: 2160 } as unknown as Release;
const looking = () => vi.waitFor(() => expect(torrentAdd).toHaveBeenCalledTimes(1));

beforeEach(() => {
  sent.length = 0;
  canceled.mockClear();
  vi.mocked(torrentAdd).mockClear();
  opening.linkOpen = false;
  opening.busy = false;
  opening.box.torrentError = null;
  player.filename = null;
  player.filePath = null;
});

describe('calling off a torrent being looked for', () => {
  it('stops the lookup and the plate, and gives no reason for it', async () => {
    const play = playRelease(release, () => {});
    await looking();
    expect(opening.busy).toBe(true);
    expect(torrent.resolvingOpen).toBe(true);
    expect(cancelOpening()).toBe(true);
    await play;
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(torrent.resolving).toBe(false);
    expect(opening.busy).toBe(false);
    // Another release can be chosen at once.
    expect(catalog.starting).toBeNull();
    expect(opening.linkOpen).toBe(false);
    expect(opening.box.torrentError).toBeNull();
    expect(cancelOpening()).toBe(false);
  });

  it('leaves the film playing meanwhile alone', async () => {
    player.filename = 'a.mkv';
    player.filePath = '/films/a.mkv';
    const play = playRelease(release, () => {});
    await looking();
    sent.length = 0;
    cancelOpening();
    await play;
    expect(opening.busy).toBe(false);
    expect(sent).not.toContain('stop');
    expect(sent).not.toContain('loadfile');
  });

  it('is what Escape does once nothing is open over the plate', async () => {
    const play = playRelease(release, () => {});
    await looking();
    closeTopmost();
    await play;
    expect(canceled).toHaveBeenCalledTimes(1);
  });

  it('goes with the link box it was started from, and not with one opened over another wait', async () => {
    opening.linkOpen = true;
    const fromBox = openTorrent(MAGNET);
    await looking();
    closeLinkBox();
    await fromBox;
    expect(canceled).toHaveBeenCalledTimes(1);

    vi.mocked(torrentAdd).mockClear();
    const play = playRelease(release, () => {});
    await looking();
    opening.linkOpen = true;
    closeLinkBox();
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(torrent.resolving).toBe(true);
    cancelOpening();
    await play;
  });

  it('leaves a newer open its claim, and only stops looking', async () => {
    const play = playRelease(release, () => {});
    await looking();
    const newer = beginOpen();
    expect(cancelOpening()).toBe(true);
    await play;
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(newer.stale).toBe(false);
  });

  it('goes with the box even before the lookup has begun', async () => {
    opening.linkOpen = true;
    const fromBox = openTorrent(MAGNET);
    expect(torrent.resolvingOpen).toBe(false);
    closeLinkBox();
    await fromBox;
    expect(torrentAdd).not.toHaveBeenCalled();
    expect(opening.linkOpen).toBe(false);
  });

  it("is not offered for a resolve that is not an open of the viewer's", async () => {
    // A room's film, a torrent's replacement: no claim.
    void addTorrent(MAGNET).catch(() => {});
    await looking();
    expect(torrent.resolving).toBe(true);
    expect(torrent.resolvingOpen).toBe(false);
    expect(cancelOpening()).toBe(false);
    expect(canceled).not.toHaveBeenCalled();
  });
});

describe('a torrent replaced while an open is being looked for', () => {
  it('leaves the open its cancel, and is not stopped by it', async () => {
    opening.linkOpen = true;
    void openTorrent(MAGNET);
    await looking();
    // `updateTorrent`: a record-only add, the newer resolve of the two.
    let replaced!: (info: never) => void;
    vi.mocked(torrentAdd).mockImplementationOnce(() => new Promise((done) => (replaced = done)));
    const replacing = addTorrent(MAGNET, { player: false });
    await vi.waitFor(() => expect(torrentAdd).toHaveBeenCalledTimes(2));
    expect(torrent.resolvingOpen).toBe(true);
    closeLinkBox();
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(torrent.resolvingOpen).toBe(false);
    expect(torrent.resolving).toBe(true);
    replaced({ info_hash: 'b'.repeat(40), name: 'b', files: [] } as never);
    await replacing;
    expect(torrent.resolving).toBe(false);
  });

  it('leaves it even after the replacement is done', async () => {
    void openTorrent(MAGNET);
    await looking();
    vi.mocked(torrentAdd).mockResolvedValueOnce({ info_hash: 'b'.repeat(40), name: 'b', files: [] } as never);
    await addTorrent(MAGNET, { player: false });
    expect(torrent.resolving).toBe(true);
    expect(cancelOpening()).toBe(true);
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(torrent.resolving).toBe(false);
  });
});

describe('a lookup that failed over a film', () => {
  it('takes its plate down', async () => {
    player.filename = 'a.mkv';
    player.filePath = '/films/a.mkv';
    vi.mocked(torrentAdd).mockRejectedValueOnce('resolve_timeout');
    await playRelease(release, () => {});
    expect(opening.linkOpen).toBe(true);
    expect(opening.busy).toBe(false);
  });
});

describe('a catalog lookup overtaken by another open', () => {
  it("leaves the newer open's plate up when it fails", async () => {
    player.filename = 'a.mkv';
    player.filePath = '/films/a.mkv';
    let fail!: (reason: string) => void;
    vi.mocked(torrentAdd).mockImplementationOnce(() => new Promise((_, no) => (fail = no)));
    const first = playRelease(release, () => {});
    await looking();
    // The newer open, with a plate of its own.
    void openTorrent(MAGNET);
    opening.busy = true;
    await vi.waitFor(() => expect(torrentAdd).toHaveBeenCalledTimes(2));
    fail('resolve_timeout');
    await first;
    expect(opening.busy).toBe(true);
    expect(opening.box.torrentError).toBeNull();
    cancelOpening();
  });

  it('has its plate taken down by the newer one, failing without a plate of its own', async () => {
    void playRelease(release, () => {});
    await looking();
    expect(opening.busy).toBe(true);
    vi.mocked(torrentAdd).mockRejectedValueOnce('resolve_timeout');
    await openTorrent(MAGNET);
    expect(opening.linkOpen).toBe(true);
    expect(opening.busy).toBe(false);
    catalog.starting = null;
  });
});

describe('a magnet that names no trackers', () => {
  const tracked = `${MAGNET}&dn=a&tr=udp%3A%2F%2Ftracker.example%3A1337`;

  it('is marked in the list, unless the server gives the .torrent itself', () => {
    const row = (magnet: string, torrent = '') => ({ ...release, magnet, torrent }) as Release;
    expect(hasNoTrackers(row(MAGNET))).toBe(true);
    expect(hasNoTrackers(row(tracked))).toBe(false);
    expect(hasNoTrackers(row(MAGNET, 'https://indexer.example/1.torrent'))).toBe(false);
    expect(hasNoTrackers(row('', 'https://indexer.example/1.torrent'))).toBe(false);
  });

  it("is told apart when nobody answers, with the release's page beside it", async () => {
    vi.mocked(torrentAdd).mockRejectedValue('resolve_timeout');
    await playRelease(release, () => {});
    expect(opening.box.torrentError).toBe(t('torrent.timeout_bare'));
    expect(opening.box.torrentPage).toBe(release.url);
    // Not a web address: an indexer wrote it, and it is not handed to the system.
    await playRelease({ ...release, magnet: tracked, url: 'file:///etc/hosts' }, () => {});
    expect(opening.box.torrentError).toBe(t('torrent.timeout'));
    expect(opening.box.torrentPage).toBeNull();
  });
});
