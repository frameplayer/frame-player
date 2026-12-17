/**
 * What a song does differently from a film at the seekbar: no previews, and a scrub by gesture that is heard.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const writes: [string, unknown][] = [];
const seeks: string[] = [];

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: unknown[] = []) => {
    if (name === 'seek') seeks.push(args.join(' '));
  }),
  getProperty: vi.fn(async () => false),
  setProperty: vi.fn(async (name: string, value: unknown) => void writes.push([name, value])),
}));
const { thumbStart, thumbStop, localPath } = vi.hoisted(() => ({
  thumbStart: vi.fn(async () => undefined),
  thumbStop: vi.fn(async () => undefined),
  localPath: vi.fn(),
}));
vi.mock('$host/thumbs', async (orig) => ({ ...(await orig<typeof import('$host/thumbs')>()), thumbStart, thumbStop }));
vi.mock('$host/torrents', async (orig) => ({ ...(await orig<typeof import('$host/torrents')>()), torrentLocalPath: localPath }));

import { player, soundOnly } from './player.svelte';
import { endScrub, scrubBy, seekPercent } from './seek.svelte';
import { dropStoryboard, maybeStartThumbs, resetThumbCache, thumbs } from './thumbs.svelte';

/// `pictures` null: the tracks are not read yet.
function open(path: string, pictures: number | null) {
  player.filePath = path;
  player.filename = path;
  player.duration = 200;
  player.timePos = 50;
  player.tracksOf = pictures === null ? null : path;
  player.audioTracks = [{} as never];
  player.pictureTracks = pictures ?? 0;
}

beforeEach(() => {
  vi.useFakeTimers();
  writes.length = seeks.length = 0;
  thumbStart.mockClear();
  thumbStop.mockClear();
  resetThumbCache();
});

afterEach(async () => {
  endScrub();
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
});

describe('soundOnly', () => {
  it('goes by the extension until the tracks are read, then by them', () => {
    open('/music/a.flac', null);
    expect(soundOnly(player)).toBe(true);
    open('/films/a.mkv', null);
    expect(soundOnly(player)).toBe(false);
    open('/films/a.mkv', 0);
    expect(soundOnly(player)).toBe(true);
    open('/music/a.m4a', 1);
    expect(soundOnly(player)).toBe(false);
  });
});

describe('previews', () => {
  it('are not made for a song', () => {
    open('/music/b.flac', 0);
    maybeStartThumbs();
    expect(thumbs.available).toBe(false);
    expect(thumbStart).not.toHaveBeenCalled();
  });

  it('are made for a film', () => {
    open('/films/b.mkv', 1);
    maybeStartThumbs();
    expect(thumbs.available).toBe(true);
    expect(thumbStart).toHaveBeenCalledOnce();
  });

  it('stop being made when the file turns out to be a song, but not a newer file\'s', async () => {
    open('/films/d.mkv', null);
    maybeStartThumbs();
    dropStoryboard();
    await vi.advanceTimersByTimeAsync(1);
    expect(thumbs.available).toBe(false);
    expect(thumbStop).toHaveBeenCalledOnce();

    open('/films/e.mkv', null);
    maybeStartThumbs();
    dropStoryboard();
    open('/films/f.mkv', 1);
    maybeStartThumbs();
    await vi.advanceTimersByTimeAsync(1);
    expect(thumbStop).toHaveBeenCalledOnce();
  });

  it('come back for a film opened again after a song', async () => {
    open('/films/g.mkv', 1);
    maybeStartThumbs();
    open('/music/g.flac', null);
    maybeStartThumbs();
    expect(thumbs.available).toBe(false);
    open('/films/g.mkv', 1);
    maybeStartThumbs();
    expect(thumbs.available).toBe(true);
    expect(thumbStart).toHaveBeenCalledTimes(2);
  });

  it('are not started by a torrent lookup that answers after the tracks say it is a song', async () => {
    const url = `http://127.0.0.1:1234/t/${'a'.repeat(40)}/0/x.mkv`;
    let answer = (_: unknown) => {};
    localPath.mockImplementation(() => new Promise((r) => (answer = r)));
    open(url, null);
    maybeStartThumbs();
    expect(localPath).toHaveBeenCalledOnce();
    open(url, 0);
    answer({ path: '/downloads/x.mkv', complete: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(thumbs.available).toBe(false);
  });
});

describe('the scrub by gesture', () => {
  it('mutes a film, and gives the sound back', async () => {
    open('/films/c.mkv', 1);
    scrubBy(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toContainEqual(['mute', true]);
    endScrub();
    expect(writes).toContainEqual(['mute', false]);
  });

  it('does not carry its target into the next song', async () => {
    open('/music/d.flac', 0);
    scrubBy(1);
    scrubBy(30);
    await vi.advanceTimersByTimeAsync(10);
    open('/music/e.flac', 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks).toHaveLength(1);
  });

  it('seeks the next song to a place the last one was sought to', async () => {
    open('/music/h.flac', 0);
    scrubBy(1);
    await vi.advanceTimersByTimeAsync(170);
    scrubBy(0);
    open('/music/i.flac', 0);
    scrubBy(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks.filter((s) => s.startsWith('51 '))).toHaveLength(2);
  });

  it('does not play a landing twice when the gesture ends on it', async () => {
    open('/music/k.flac', 0);
    scrubBy(1);
    await vi.advanceTimersByTimeAsync(10);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks).toHaveLength(1);
    // The next gesture may go to the same place.
    scrubBy(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks).toHaveLength(2);
  });

  it('gives way to a jump made after it', async () => {
    open('/music/j.flac', 0);
    scrubBy(1);
    scrubBy(5);
    endScrub();
    seekPercent(50);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks.at(-1)).toMatch(/^100 /);
  });

  it('leaves a song its sound, and ends where the fingers stopped', async () => {
    open('/music/c.flac', 0);
    for (let i = 0; i < 10; i++) {
      scrubBy(1);
      await vi.advanceTimersByTimeAsync(10);
    }
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes.filter(([name]) => name === 'mute')).toEqual([]);
    expect(seeks.at(-1)).toMatch(/^60 /);
  });
});
