/**
 * The A–B loop's marks have to be mpv's own position. B written from the
 * `time-pos` mirror, which is always a little behind, lands before the position
 * mpv is at, and mpv then leaves the loop off: playback runs on past B.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const commands: string[][] = [];

vi.mock('tauri-plugin-libmpv-api', () => ({
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async () => undefined),
  command: vi.fn(async (name: string, args: string[]) => {
    commands.push([name, ...args]);
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));

import { cycleAbLoop, player } from './player.svelte';

beforeEach(() => {
  commands.length = 0;
  player.filename = 'film.mkv';
  player.loopA = null;
  player.loopB = null;
  player.timePos = 10;
});

describe('cycleAbLoop', () => {
  it('lets mpv place both marks at its own position', () => {
    cycleAbLoop();
    player.timePos = 15;
    cycleAbLoop();
    expect(commands).toEqual([['ab-loop'], ['ab-loop']]);
    expect([player.loopA, player.loopB]).toEqual([10, 15]);
  });

  it('clears both marks on the third press', () => {
    player.loopA = 10;
    player.loopB = 15;
    cycleAbLoop();
    expect(commands).toEqual([['set', 'ab-loop-a', 'no'], ['set', 'ab-loop-b', 'no']]);
    expect([player.loopA, player.loopB]).toEqual([null, null]);
  });

  it.each([9, 10, 10.0000004])('refuses B at %f with A at 10', (at) => {
    player.loopA = 10;
    player.timePos = at;
    cycleAbLoop();
    expect(commands).toEqual([]);
    expect(player.loopB).toBeNull();
  });
});
