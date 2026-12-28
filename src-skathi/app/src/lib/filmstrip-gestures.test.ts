/// The strip's marks: where a drag puts them, what it asks of mpv, and what is let go of at its end.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const commands: string[][] = [];
const props: [string, unknown][] = [];
let paused = false;

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: string[]) => {
    commands.push([name, ...args.map(String)]);
  }),
  getProperty: vi.fn(async () => paused),
  setProperty: vi.fn(async (name: string, value: unknown) => {
    props.push([name, value]);
  }),
}));

import { bars } from './bars.svelte';
import { chrome } from './chrome.svelte';
import { dragMark, dropMark, grabMark, nudgeMark, picturesOf, strip } from './filmstrip.svelte';
import { player } from './player.svelte';
import { thumbs } from './thumbs.svelte';

const seeks = () => commands.filter(([name]) => name === 'seek').map(([, to]) => Number(to));
const settled = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  commands.length = 0;
  props.length = 0;
  paused = false;
  Object.assign(player, { filename: 'film.mkv', duration: 100, timePos: 30, loopA: 20, loopB: 40 });
  Object.assign(strip, { view: { from: 10, span: 40 }, width: 1000, fps: 24, cuts: [22.5] });
});

describe('a pinch', () => {
  it('is the strip’s under the pointer, and the window’s once the strip is hidden or gone', () => {
    Object.assign(thumbs, { available: true });
    Object.assign(bars, { windowPx: 700 });
    Object.assign(chrome, { idle: false });
    expect(strip.pinched).toBe(false);
    strip.under = true;
    expect(strip.pinched).toBe(true);
    chrome.idle = true;
    expect(strip.pinched).toBe(false);
    chrome.idle = false;
    player.loopA = null;
    expect(strip.pinched).toBe(false);
    strip.under = false;
  });
});

it('a cell keeps the picture it was first drawn with, under the frame’s own', () => {
  Object.assign(strip, { view: { from: 20, span: 4 } });
  const n = strip.cells[2];
  strip.exact.set(n - strip.stride, 'before');
  expect(picturesOf(n)).toEqual([{ url: 'before', far: false }]);
  strip.exact.set(n + 1, 'nearer');
  expect(picturesOf(n)).toEqual([{ url: 'before', far: false }]);
  strip.exact.set(n, 'own');
  expect(picturesOf(n)).toEqual([{ url: 'before', far: false }, { url: 'own', far: false }]);
  const whole = strip.cells[4];
  strip.exact.set(whole, 'there already');
  expect(picturesOf(whole)).toEqual([{ url: 'there already', far: false }]);
  strip.exact.clear();
});

describe('a dragged mark', () => {
  it('takes hold of a cut, is mpv’s at once, and the film follows it', async () => {
    grabMark('a');
    await settled();
    dragMark(22.4);
    expect(player.loopA).toBe(22.5);
    expect(commands).toContainEqual(['set', 'ab-loop-a', '22.500000']);
    expect(seeks()).toEqual([22.5]);
    expect(props).toEqual([['pause', true]]);
    dropMark();
    expect(seeks().at(-1)).toBe(22.5);
    expect(props.at(-1)).toEqual(['pause', false]);
    expect(chrome.slidersHeld).toBe(0);
  });

  it('B is played up to, not from', async () => {
    paused = true;
    grabMark('b');
    await settled();
    dragMark(36);
    dropMark();
    expect(player.loopB).toBe(36);
    expect(seeks().at(-1)).toBe(34.5);
    expect(props).toEqual([]);
  });

  it('a press with no movement leaves mark and film alone', async () => {
    grabMark('b');
    await settled();
    dropMark();
    expect(commands).toEqual([]);
    expect(props).toEqual([['pause', true], ['pause', false]]);
  });
});

it('an arrow moves a mark by a frame', () => {
  nudgeMark('b', -1);
  expect(player.loopB).toBeCloseTo(40 - 1 / 24);
});
