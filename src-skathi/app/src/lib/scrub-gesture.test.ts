/** The wheel's scrub and a drag under the scrub engine's pictures: what mpv is sent, and when it plays. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
const props: Record<string, unknown> = {};
const host = vi.hoisted(() => ({ scrubOpen: vi.fn(async () => true), scrubGo: vi.fn(), scrubEnd: vi.fn() }));
vi.mock('$host/scrub', () => host);
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: unknown[] = []) => void sent.push(`${name} ${args.join(' ')}`)),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async (name: string, value: unknown) => void (props[name] = value)),
}));
vi.mock('$host/settings-window', () => ({
  HostWindow: null,
  FULLSCREEN_TAKES_SETTINGS: true,
  canHostWindow: () => false,
  forcedSettingsPlace: () => null,
  onPlayerMinimized: () => () => {},
  playerMinimized: () => false,
  windowRaise: () => false,
  windowToFront: () => false,
}));

import { player } from './player.svelte';
import { endScrub, onSeekCancel, onSeekDown, onSeekMove, scrubBy, seek } from './seek.svelte';

const bar = {
  matches: () => false,
  querySelector: () => null,
  style: { setProperty: () => {} },
  setPointerCapture: () => {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 10, right: 100, bottom: 10 }),
};
const at = (x: number) => ({ clientX: x, clientY: 5, pointerId: 1, button: 0, currentTarget: bar }) as unknown as PointerEvent;
const seeks = () => sent.filter((s) => s.startsWith('seek '));

let film = 0;
beforeEach(async () => {
  vi.useFakeTimers();
  // The last test's seek has its answer.
  await vi.advanceTimersByTimeAsync(5000);
  Object.assign(player, { filename: 'film', filePath: `/films/${++film}.mkv`, duration: 1000, timePos: 100, paused: false });
  Object.assign(props, { pause: false, mute: true });
  seek.wrapEl = bar as unknown as HTMLElement;
  seek.value = 100;
  sent.length = 0;
  vi.clearAllMocks();
});

/** The engine has answered for this film. */
async function answered() {
  onSeekDown(at(10));
  await vi.advanceTimersByTimeAsync(0);
  onSeekCancel();
  await vi.advanceTimersByTimeAsync(0);
  sent.length = 0;
  vi.clearAllMocks();
}

describe('under the engine', () => {
  it('the wheel sends mpv one seek, and holds it until that has landed', async () => {
    await answered();
    scrubBy(10);
    scrubBy(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(seeks()).toEqual([]);
    expect(props.pause).toBe(true);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks()).toEqual(['seek 120 absolute+exact']);
    expect(host.scrubEnd.mock.calls).toEqual([[true]]);
    expect(props.pause).toBe(false);
  });

  it('a paused film stays paused', async () => {
    props.pause = true;
    await answered();
    scrubBy(10);
    await vi.advanceTimersByTimeAsync(0);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(props.pause).toBe(true);
  });

  it('the wheel comes back to the one place mpv was sent', async () => {
    // Fingers on the trackpad: the gesture does not end by itself.
    seek.fingersDown = true;
    scrubBy(-200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seeks()[0]).toMatch(/^seek 0 /);
    scrubBy(3);
    scrubBy(-3);
    seek.fingersDown = false;
    expect(host.scrubGo.mock.calls.at(-1)).toEqual([0]);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
  });

  it('a cancelled drag puts the knob back where mpv is', async () => {
    await answered();
    onSeekDown(at(10));
    onSeekMove(at(60));
    expect(seek.value).toBeGreaterThan(500);
    onSeekCancel();
    expect(seek.value).toBe(100);
  });
});
