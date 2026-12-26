/** Faster while a key or the picture is held (`holdSpeed`, `armHold` and `onKeyup` in input.svelte.ts). */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// It imports the engine's own module, which only the built page has.
vi.mock('$host/settings-window', () => ({
  canHostWindow: () => false,
  forcedSettingsPlace: () => null,
  onPlayerMinimized: () => () => {},
  playerMinimized: () => false,
}));
vi.mock('$host/window', async (orig) => ({
  ...(await orig<typeof import('$host/window')>()),
  mainWindow: { startDragging: async () => {} },
}));
const set = vi.fn();
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  setProperty: async (name: string, value: unknown) => void set(name, value),
  command: async () => {},
}));

import { onKeydown, onKeyup, onVideoPointerDown, onVideoPointerMove, onVideoPointerUp, armClickSuppression, clickEndsDrag, clearClickSuppression, endHold } from './input.svelte';
import { assign, resetAction } from './keys.svelte';
import { osd } from './osd.svelte';
import { heldSpeed, playback, setSpeed } from './playback.svelte';
import { player } from './player.svelte';
import { wire } from './sync/wire.svelte';

const speeds = () => set.mock.calls.filter(([n]) => n === 'speed').map(([, v]) => v);
const surface = { setPointerCapture: vi.fn(), dataset: {} };
const pointer = (x = 100, y = 100) =>
  ({ button: 0, clientX: x, clientY: y, pointerId: 1, target: surface, currentTarget: surface }) as unknown as PointerEvent;
const key = (code: string, repeat = false) =>
  ({ code, repeat, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: null, preventDefault() {} }) as unknown as KeyboardEvent;

beforeEach(() => {
  vi.useFakeTimers();
  // The click that activates a Mac's window is told by this; it did not just happen.
  Object.assign(document, { hasFocus: () => true, activeElement: null });
  vi.stubGlobal('window', { getSelection: () => null });
  vi.spyOn(performance, 'now').mockReturnValue(1e9);
  player.filePath = '/films/a.mkv';
  player.filename = 'a.mkv';
  player.paused = false;
  player.speed = 1;
  clearClickSuppression();
  set.mockClear();
});
afterEach(() => {
  endHold();
  onKeyup(key('Backslash'));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('plays at 2× while the key is down, and goes back to the speed there was', () => {
  player.speed = 1.25;
  onKeydown(key('Backslash'));
  onKeydown(key('Backslash', true));
  expect(speeds()).toEqual([2]);
  vi.advanceTimersByTime(5000);
  expect(heldSpeed()).toBe(2);
  expect(osd()).toBeNull();
  onKeyup(key('KeyA'));
  expect(speeds()).toEqual([2]);
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2, 1.25]);
  expect(heldSpeed()).toBeNull();
  expect(osd()).toBeNull();
});

it('goes one rung up from 2×, never down', () => {
  player.speed = 2.5;
  onKeydown(key('Backslash'));
  expect(heldSpeed()).toBe(3);
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([3, 2.5]);
});

it('leaves a speed chosen during the hold alone', () => {
  onKeydown(key('Backslash'));
  setSpeed(1.5);
  expect(heldSpeed()).toBeNull();
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2, 1.5]);
});

it('is not said of a film that stands, though the key is still down', () => {
  onKeydown(key('Backslash'));
  player.paused = true;
  expect(heldSpeed()).toBeNull();
  player.paused = false;
  expect(heldSpeed()).toBe(2);
  player.eofReached = true;
  expect(heldSpeed()).toBeNull();
  player.eofReached = false;
  const shared = vi.spyOn(wire, 'shared', 'get').mockReturnValue(true);
  expect(heldSpeed()).toBeNull();
  shared.mockRestore();
  const cast = vi.spyOn(playback, 'can', 'get').mockReturnValue({ ...playback.can, speed: false });
  expect(heldSpeed()).toBeNull();
  cast.mockRestore();
  onKeyup(key('Backslash'));
  expect(heldSpeed()).toBeNull();
});

it('takes a press on the picture held for half a second, and the click after it is not a pause', () => {
  onVideoPointerDown(pointer());
  vi.advanceTimersByTime(499);
  expect(speeds()).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(speeds()).toEqual([2]);
  expect(heldSpeed()).toBe(2);
  onVideoPointerMove(pointer(300, 300));
  expect(speeds()).toEqual([2]);
  onVideoPointerUp(pointer(300, 300));
  expect(speeds()).toEqual([2, 1]);
  expect(clickEndsDrag()).toBe(true);
});

it('leaves a click, a drag, a press over a menu and a paused film as they were', () => {
  onVideoPointerDown(pointer());
  vi.advanceTimersByTime(200);
  onVideoPointerUp(pointer());
  vi.advanceTimersByTime(1000);
  expect(clickEndsDrag()).toBe(false);

  onVideoPointerDown(pointer());
  onVideoPointerMove(pointer(110, 100));
  vi.advanceTimersByTime(1000);
  onVideoPointerUp(pointer());

  // What boot.ts leaves when the press closed a menu.
  armClickSuppression();
  onVideoPointerDown(pointer());
  vi.advanceTimersByTime(1000);
  onVideoPointerUp(pointer());
  clearClickSuppression();

  player.paused = true;
  onVideoPointerDown(pointer());
  vi.advanceTimersByTime(1000);
  onVideoPointerUp(pointer());
  expect(clickEndsDrag()).toBe(false);
  expect(speeds()).toEqual([]);
});

it('goes back to the first speed when held again before mpv has reported it', () => {
  onKeydown(key('Backslash'));
  player.speed = 2;
  onKeyup(key('Backslash'));
  onKeydown(key('Backslash'));
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2, 1, 2, 1]);
});

it('takes 2× for the viewer’s own speed once the report had its time', () => {
  onKeydown(key('Backslash'));
  player.speed = 2;
  onKeyup(key('Backslash'));
  vi.spyOn(performance, 'now').mockReturnValue(1e9 + 5000);
  onKeydown(key('Backslash'));
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2, 1, 2.5, 2]);
});

it('is ended by what began it: the key does not end a held press', () => {
  onVideoPointerDown(pointer());
  vi.advanceTimersByTime(500);
  onKeydown(key('Backslash'));
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2]);
  onVideoPointerUp(pointer());
  expect(speeds()).toEqual([2, 1]);
});

it('does not end a later hold by the release of one a chosen speed had ended', () => {
  onKeydown(key('Backslash'));
  setSpeed(1.5);
  player.speed = 1.5;
  onVideoPointerDown(pointer());
  vi.advanceTimersByTime(500);
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2, 1.5, 2]);
  setSpeed(1.25);
  player.speed = 1.25;
  onKeydown(key('Backslash'));
  onVideoPointerUp(pointer());
  expect(speeds()).toEqual([2, 1.5, 2, 1.25, 2]);
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([2, 1.5, 2, 1.25, 2, 1.25]);
});

it('ends with a modifier of its own chord only', () => {
  assign('speed_hold', 'ctrl+Backslash');
  onKeydown({ ...key('Backslash'), ctrlKey: true } as KeyboardEvent);
  expect(speeds()).toEqual([2]);
  onKeyup(key('ShiftLeft'));
  expect(speeds()).toEqual([2]);
  onKeyup(key('ControlLeft'));
  expect(speeds()).toEqual([2, 1]);
  resetAction('speed_hold');
});

it('does not change the speed of a shared room', () => {
  const shared = vi.spyOn(wire, 'shared', 'get').mockReturnValue(true);
  onKeydown(key('Backslash'));
  onKeyup(key('Backslash'));
  expect(speeds()).toEqual([]);
  shared.mockRestore();
});
