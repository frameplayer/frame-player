/**
 * A link's previews: cells where playback has loaded it, the preview core's frame elsewhere, and a word
 * instead of an empty frame where neither came.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TRANSIENT } from './exact-mode';

const gets: number[] = [];
const asked: number[] = [];
let cells: number[] = [];
let ticks = 0;
let more = false;
const openings: number[] = [];
const ended: number[] = [];
let thumbAnswer: ((buf: ArrayBuffer) => Promise<ArrayBuffer>) | null = null;
let torrentFile: { path: string; complete: boolean } | null = null;

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentLocalPath: () => Promise.resolve(torrentFile),
}));
let previewAnswer: () => Promise<number> = () => Promise.resolve(0);

vi.mock('$host/thumbs', async (orig) => ({
  ...(await orig<typeof import('$host/thumbs')>()),
  hasPreviewCore: () => true,
  thumbLayered: () => false,
  previewAsked: () => undefined,
  streamCells: (arg: { opening: number }) => (ticks++, openings.push(arg.opening), { step: 10, more, cells }),
  streamCellsEnd: (opening: number) => void ended.push(opening),
  thumbGet: vi.fn((arg: { pos: number; exact: boolean }) => {
    expect(arg.exact).toBe(false);
    gets.push(arg.pos);
    const buf = new ArrayBuffer(16);
    new DataView(buf).setFloat64(0, Math.floor(arg.pos / 10 + 0.5), true);
    return thumbAnswer ? thumbAnswer(buf) : Promise.resolve(buf);
  }),
  previewFrame: vi.fn((arg: { pos: number }) => {
    asked.push(arg.pos);
    return previewAnswer();
  }),
}));

import { player } from './player.svelte';
import { maybeStartThumbs, requestThumb, resetThumbCache, thumbs, thumbsFileLoaded } from './thumbs.svelte';

let n = 0;

async function hover(pos: number) {
  requestThumb(pos, () => pos);
  await vi.advanceTimersByTimeAsync(300);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal('window', { devicePixelRatio: 2 });
  gets.length = asked.length = 0;
  ticks = 0;
  more = false;
  thumbAnswer = null;
  torrentFile = null;
  openings.length = ended.length = 0;
  cells = [0, 1, 2, 3];
  previewAnswer = () => Promise.resolve(0);
  thumbs.mode = 'auto';
  player.filePath = `https://example.com/f${++n}.mp4`;
  player.duration = 100;
  resetThumbCache();
  maybeStartThumbs();
  // The first answer of what is loaded, and past the moving cursor's throttle.
  await vi.advanceTimersByTimeAsync(2000 * n);
});

afterEach(() => {
  resetThumbCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a link', () => {
  it('shows a cell where playback has loaded it, and asks its server for nothing', async () => {
    await hover(21);
    expect(gets).toEqual([21]);
    expect(asked).toEqual([]);
    expect(thumbs.src).not.toBeNull();
  });

  it('asks the exact frame there too when that is always wanted', async () => {
    thumbs.mode = 'always';
    await hover(21);
    expect(asked).toEqual([21]);
    expect(thumbs.live).toBe(21);
  });

  it("asks the preview core elsewhere, and takes the last cell's picture away", async () => {
    await hover(21);
    await hover(80);
    expect(gets).toEqual([21]);
    expect(thumbs.src).toBeNull();
    expect(asked).toEqual([80]);
    expect(thumbs.live).toBe(80);
  });

  it('asks a second time, then says that nothing came', async () => {
    previewAnswer = () => Promise.reject(new Error(TRANSIENT));
    await hover(80);
    expect(asked).toEqual([80, 80]);
    expect(thumbs.missed).toBe(true);
    expect(thumbs.loading).toBe(false);
    previewAnswer = () => Promise.resolve(0);
    await hover(90);
    expect(thumbs.missed).toBe(false);
    expect(thumbs.live).toBe(90);
  });

  it('keeps its cells when the preview core cannot open it', async () => {
    previewAnswer = () => Promise.reject(new Error('no such stream'));
    await hover(80);
    expect(thumbs.missed).toBe(true);
    expect(thumbs.available).toBe(true);
    await hover(21);
    expect(thumbs.src).not.toBeNull();
  });

  it('stops asking the host while nothing changes', async () => {
    await vi.advanceTimersByTimeAsync(20_000);
    const at = ticks;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ticks).toBe(at);
    player.cacheTime = 50;
    await vi.advanceTimersByTimeAsync(2000);
    expect(ticks).toBe(at + 1);
    player.cacheTime = null;
  });

  it('goes on asking while the host has more to make, though nothing moves', async () => {
    more = true;
    // Something moved: the page asks again after the pause `beforeEach` left it in.
    player.cacheTime = 60;
    await vi.advanceTimersByTimeAsync(2000);
    const at = ticks;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ticks).toBe(at + 10);
    cells = [0, 1, 2, 3, 8];
    more = false;
    await vi.advanceTimersByTimeAsync(2000);
    await hover(80);
    expect(gets).toEqual([80]);
    expect(asked).toEqual([]);
    player.cacheTime = null;
  });

  it("drops a cell still on its way when the cursor has left for a place without one", async () => {
    let land: () => void = () => undefined;
    thumbAnswer = (buf) => new Promise((done) => (land = () => done(buf)));
    thumbs.mode = 'off';
    requestThumb(20, () => 20);
    requestThumb(80, () => 80);
    land();
    await vi.advanceTimersByTimeAsync(300);
    expect(thumbs.src).toBeNull();
  });

  it('does not ask for an exact frame where a cell answers, for a rest that had to wait', async () => {
    thumbs.mode = 'off';
    let land: () => void = () => undefined;
    previewAnswer = () => new Promise((done) => (land = () => done(0)));
    await hover(80);
    await hover(90);
    await hover(20);
    land();
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toEqual([80]);
  });

  it('shows a cell made while the cursor was already over its place', async () => {
    thumbs.mode = 'off';
    let land: () => void = () => undefined;
    previewAnswer = () => new Promise((done) => (land = () => done(0)));
    await hover(80);
    await hover(90);
    cells = [0, 1, 2, 3, 9];
    player.cacheTime = 95;
    await vi.advanceTimersByTimeAsync(2000);
    land();
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toEqual([80]);
    expect(gets).toEqual([90]);
    player.cacheTime = null;
  });

  it('replaces the missed mark under a resting cursor once its cell is made', async () => {
    previewAnswer = () => Promise.reject(new Error(TRANSIENT));
    await hover(80);
    expect(thumbs.missed).toBe(true);
    cells = [0, 1, 2, 3, 8];
    player.cacheTime = 85;
    await vi.advanceTimersByTimeAsync(2000);
    expect(thumbs.missed).toBe(false);
    expect(gets).toEqual([80]);
    expect(thumbs.src).not.toBeNull();
    player.cacheTime = null;
  });

  it('does not hold a failure of the last opening against the same address', async () => {
    let fail: () => void = () => undefined;
    previewAnswer = () => new Promise((_, no) => (fail = () => no(new Error('no such stream'))));
    await hover(80);
    thumbsFileLoaded();
    fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(thumbs.available).toBe(true);
    previewAnswer = () => Promise.resolve(0);
    await hover(90);
    expect(thumbs.live).toBe(90);
  });

  it("does not file the last film's cell under the next one's", async () => {
    let land: () => void = () => undefined;
    thumbAnswer = (buf) => new Promise((done) => (land = () => done(buf)));
    requestThumb(20, () => 20);
    thumbAnswer = null;
    player.filePath = 'https://example.com/next.mp4';
    maybeStartThumbs();
    land();
    await vi.advanceTimersByTimeAsync(300);
    expect(thumbs.src).toBeNull();
    expect(thumbs.kept).toEqual([]);
  });

  it('starts over when the same address is loaded again, and lets go of it when it is closed', async () => {
    const first = openings.at(-1)!;
    thumbsFileLoaded();
    expect(ended).toEqual([first]);
    await vi.advanceTimersByTimeAsync(2000);
    const second = openings.at(-1)!;
    expect(second).toBeGreaterThan(first);
    player.filePath = null;
    maybeStartThumbs();
    expect(ended).toEqual([first, second]);
    expect(thumbs.stream).toBe(false);
    expect(thumbs.available).toBe(false);
  });

  it('leaves nothing of itself to a torrent opened after it', async () => {
    await hover(21);
    torrentFile = { path: '/tmp/film.mkv', complete: false };
    player.filePath = `http://127.0.0.1:3030/t/${'a'.repeat(40)}/0/film.mkv`;
    maybeStartThumbs();
    expect(thumbs.stream).toBe(false);
    expect(thumbs.src).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(thumbs.partial).toBe(true);
    expect(thumbs.stream).toBe(false);
  });
});
