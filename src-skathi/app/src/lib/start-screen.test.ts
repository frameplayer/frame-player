/// When the start screen's parts may be drawn: with their lists read, or after a bounded wait.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reads = vi.hoisted(() => ({ recent: vi.fn(), torrents: vi.fn(), plugins: vi.fn() }));
vi.mock('$host/mpv', () => ({ command: vi.fn() }));
vi.mock('./before-close', () => ({ beforeClose: vi.fn() }));
vi.mock('./curtain.svelte', () => ({ liftCurtain: vi.fn() }));
vi.mock('./demo.svelte', () => ({ demo: { on: false } }));
vi.mock('./history.svelte', () => ({ flushPosition: vi.fn(), loadRecent: reads.recent, PLUGINS_WAIT_MS: 800 }));
vi.mock('./plugins/sources', () => ({ pluginsKnown: reads.plugins }));
vi.mock('./open.svelte', () => ({ abandonOpening: vi.fn(), refreshTorrents: reads.torrents }));
vi.mock('./player.svelte', () => ({ player: {} }));
vi.mock('./title.svelte', () => ({ title: {} }));
vi.mock('./torrent.svelte', () => ({ releaseTorrent: vi.fn(), torrent: {} }));
vi.mock('./undo-log', () => ({ undoStartsOver: vi.fn() }));
vi.mock('./window-prefs.svelte', () => ({ exitMini: vi.fn() }));

import { readLists, startScreen } from './start-screen.svelte';

beforeEach(() => {
  vi.useFakeTimers();
  startScreen.listed = false;
  reads.recent.mockReset().mockResolvedValue(undefined);
  reads.torrents.mockReset().mockResolvedValue(undefined);
  reads.plugins.mockReset().mockResolvedValue(undefined);
});
afterEach(() => void vi.useRealTimers());

describe('readLists', () => {
  it('lets the screen be drawn once both lists are read', async () => {
    let done = () => {};
    reads.torrents.mockReturnValue(new Promise<void>((r) => (done = r)));
    const all = readLists();
    await vi.advanceTimersByTimeAsync(100);
    expect(startScreen.listed).toBe(false);
    done();
    await all;
    expect(startScreen.listed).toBe(true);
  });

  it('waits for the plugins, whose sections are buttons, the first time only', async () => {
    let known = () => {};
    reads.plugins.mockReturnValue(new Promise<void>((r) => (known = r)));
    const all = readLists();
    await vi.advanceTimersByTimeAsync(100);
    expect(startScreen.listed).toBe(false);
    known();
    await all;
    expect(startScreen.listed).toBe(true);
    await readLists();
    expect(reads.plugins).toHaveBeenCalledTimes(1);
  });

  it('does not keep the buttons away for a disk that does not answer', async () => {
    reads.recent.mockReturnValue(new Promise(() => {}));
    const all = readLists();
    await vi.advanceTimersByTimeAsync(1000);
    // The window is shown after it: it has to end, not only let the parts be drawn.
    await all;
    expect(startScreen.listed).toBe(true);
  });

  it('takes a list that failed for an empty one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    reads.torrents.mockRejectedValue(new Error('no'));
    await readLists();
    expect(startScreen.listed).toBe(true);
  });
});
