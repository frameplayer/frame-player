import { describe, expect, it } from 'vitest';

import { LinkLimit, PER_MINUTE, QUIET_MS } from './link-limit';

describe('LinkLimit', () => {
  it('puts one question at a time, and drops what comes meanwhile', () => {
    let now = 0;
    const limit = new LinkLimit(() => now);
    expect(limit.take()).toBe(true);
    expect(limit.take()).toBe(false);
    now += 1000;
    limit.done(false);
    expect(limit.take()).toBe(true);
  });

  it('is quiet for a while after a no', () => {
    let now = 0;
    const limit = new LinkLimit(() => now);
    limit.take();
    limit.done(true);
    now += QUIET_MS - 1;
    expect(limit.take()).toBe(false);
    now += 1;
    expect(limit.take()).toBe(true);
  });

  it('asks so many times a minute and no more', () => {
    let now = 0;
    const limit = new LinkLimit(() => now);
    for (let i = 0; i < PER_MINUTE; i++) {
      expect(limit.take()).toBe(true);
      limit.done(false);
      now += 1000;
    }
    expect(limit.take()).toBe(false);
    now = 60_000;
    expect(limit.take()).toBe(true);
  });

  it('does not count an attempt that was put off, so its retry is not refused', () => {
    let now = 0;
    const limit = new LinkLimit(() => now);
    for (let i = 0; i < PER_MINUTE - 1; i++) {
      expect(limit.take()).toBe(true);
      limit.done(false);
      now += 1000;
    }
    // The third of the minute waits for a file being picked, and is offered again.
    expect(limit.take()).toBe(true);
    limit.deferred();
    now += 1000;
    expect(limit.take()).toBe(true);
    limit.done(false);
    // The retry counted, once: the minute is full.
    expect(limit.take()).toBe(false);
  });
});
