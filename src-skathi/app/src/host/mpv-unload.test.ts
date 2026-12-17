/**
 * mpv ended and made again behind the page (`unload`, `init`): the order in which an open that
 * arrives during the end, and a setting changed meanwhile, reach the next mpv.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const log: string[] = [];
let begins = true;
vi.mock('./native', async (orig) => ({
  ...(await orig<typeof import('./native')>()),
  mpv: {
    init: () => void log.push('init'),
    command: (name: string) => void log.push(`command ${name}`),
    setProperty: (name: string, value: unknown) => void log.push(`set ${name}=${value}`),
    unload: (context: boolean) => {
      log.push(`unload ${context}`);
      return begins;
    },
  },
}));

import { command, createOnOpen, init, mpvEvents, setProperty, unload } from './mpv';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('unload', () => {
  beforeEach(async () => {
    mpvEvents.emit({ event: 'unloaded' });
    begins = true;
    await init();
    log.length = 0;
  });

  it('holds an open until the old mpv is gone, then writes what was set meanwhile first', async () => {
    createOnOpen(() => init());
    expect(unload(false)).toBe(true);
    void setProperty('volume', 40);
    void command('loadfile', ['/a.mkv']);
    await settle();
    expect(log).toEqual(['unload false']);
    mpvEvents.emit({ event: 'unloaded' });
    await settle();
    expect(log).toEqual(['unload false', 'init', 'set volume=40', 'command loadfile']);
  });

  it('leaves mpv in place when the host did not begin', async () => {
    begins = false;
    expect(unload(false)).toBe(false);
    await setProperty('volume', 40);
    expect(log).toEqual(['unload false', 'set volume=40']);
  });

  it('leaves mpv in place when only its render context goes', async () => {
    expect(unload(true)).toBe(true);
    await command('loadfile', ['/a.mkv']);
    expect(log).toEqual(['unload true', 'command loadfile']);
  });
});
