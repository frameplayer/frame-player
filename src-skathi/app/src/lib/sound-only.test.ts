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
const thumbStart = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('$host/thumbs', async (orig) => ({ ...(await orig<typeof import('$host/thumbs')>()), thumbStart }));

import { player, soundOnly } from './player.svelte';
import { endScrub, scrubBy } from './seek.svelte';
import { maybeStartThumbs, resetThumbCache, thumbs } from './thumbs.svelte';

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
