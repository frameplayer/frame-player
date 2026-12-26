import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let tip = false;
vi.mock('./tooltip.svelte', () => ({ volumeTipUp: () => tip }));

import { osd, showOsd } from './osd.svelte';
import { showVolumeOsd } from './volume-osd';

beforeEach(() => {
  tip = false;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

it('takes its own popup down once the slider shows the number', () => {
  showVolumeOsd(50, 0.5);
  expect(osd()?.progress).toBe(0.5);
  tip = true;
  showVolumeOsd(55, 0.55);
  expect(osd()).toBeNull();
});

it('leaves a popup about something else alone', () => {
  showVolumeOsd(50, 0.5);
  showOsd('saved');
  tip = true;
  showVolumeOsd(55, 0.55);
  expect(osd()?.text).toBe('saved');
});
