/** Which wheel events reach the player's own gesture (`onWheel`); what it makes of them is `wheel.test.ts`. */

import { beforeEach, expect, it, vi } from 'vitest';

const host = { source: null as string | null };
vi.mock('$host/input', async (orig) => ({
  ...(await orig<typeof import('$host/input')>()),
  scrollSource: () => host.source,
}));
// It imports the engine's own module, which only the built page has.
vi.mock('$host/settings-window', () => ({
  canHostWindow: () => false,
  forcedSettingsPlace: () => null,
  onPlayerMinimized: () => () => {},
  playerMinimized: () => false,
}));
const pan = vi.fn();
vi.mock('./zoom.svelte', async (orig) => ({
  ...(await orig<typeof import('./zoom.svelte')>()),
  isZoomed: () => true,
  panBy: (x: number, y: number) => pan(x, y),
}));

import { chrome } from './chrome.svelte';
import { onWheel } from './input.svelte';
import { onboarding } from './onboarding.svelte';
import { player } from './player.svelte';

const video = { closest: () => null };
const menu = { closest: (s: string) => (s.includes('.ctxmenu') ? {} : null) };
function wheel(source: string, target: object) {
  host.source = source;
  onWheel({ deltaX: 4, deltaY: 6, deltaMode: 0, clientX: 0, clientY: 0, target, preventDefault() {} } as unknown as WheelEvent);
}

beforeEach(() => {
  pan.mockClear();
  onboarding.active = false;
  chrome.startScreen = false;
  player.filePath = '/films/a.mkv';
  player.filename = 'a.mkv';
  player.videoW = 1920;
  player.videoH = 1080;
  player.duration = 3600;
});

it('pans with the momentum of a swipe that began on the video', () => {
  wheel('began', video);
  wheel('momentum', menu);
  wheel('momentum', video);
  expect(pan).toHaveBeenCalledTimes(2);
});

it('takes no momentum of a swipe that began over a menu, after one on the video', () => {
  wheel('began', video);
  wheel('began', menu);
  pan.mockClear();
  wheel('momentum', video);
  expect(pan).not.toHaveBeenCalled();
});

it('takes nothing on the start screen, wherever the pointer is', () => {
  chrome.startScreen = true;
  wheel('began', video);
  expect(pan).not.toHaveBeenCalled();
});
