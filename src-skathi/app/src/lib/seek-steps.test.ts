import { beforeEach, expect, it } from 'vitest';

import { WHEEL_MODES, loadSeekSteps, seekSteps, setWheelMode } from './seek-steps.svelte';

beforeEach(() => localStorage.clear());

it('keeps every wheel mode over a restart, and the one in force for a value it has not got', () => {
  for (const mode of WHEEL_MODES) {
    setWheelMode(mode);
    seekSteps.wheel = 'volume';
    loadSeekSteps();
    expect(seekSteps.wheel).toBe(mode);
  }
  localStorage.setItem('frameplayer.seek', JSON.stringify({ wheel: 'bogus' }));
  seekSteps.wheel = 'volume';
  loadSeekSteps();
  expect(seekSteps.wheel).toBe('volume');
});
