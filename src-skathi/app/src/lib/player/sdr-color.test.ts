/**
 * "SDR as in the system" over an mpv that was ended and made again: the next one is given back the
 * filter and the options, so the page's record of them has to end in a decision sent whole.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: (name: string, args: unknown[] = []) => {
    sent.push([name, ...args].join(' '));
    return Promise.resolve();
  },
}));
vi.mock('../platform', async (orig) => ({ ...(await orig<typeof import('../platform')>()), IS_MAC: true }));

import { forgetSdrColor, setUserConfKeys, syncSdrColor } from './filters';
import { player } from './state.svelte';

describe('the SDR curve after an unload', () => {
  beforeEach(() => {
    player.ready = true;
    player.sourceTransfer = 'bt.1886';
    setUserConfKeys(new Set(['gamma-factor']));
    player.sdrColor = 'mpv';
    syncSdrColor();
    player.sdrColor = 'system';
    syncSdrColor();
    sent.length = 0;
  });

  it('sets what a line of mpv.conf held before and no longer does', () => {
    forgetSdrColor();
    setUserConfKeys(new Set());
    syncSdrColor();
    expect(sent.some((c) => c.startsWith('set gamma-factor 1.12'))).toBe(true);
  });

  it('takes the filter off when the mode changed while mpv was away', () => {
    forgetSdrColor();
    player.sdrColor = 'mpv';
    syncSdrColor();
    expect(sent).toContain('vf remove @fpsdr');
  });

  it('sends nothing again while the same mpv runs', () => {
    syncSdrColor();
    expect(sent).toEqual([]);
  });
});
