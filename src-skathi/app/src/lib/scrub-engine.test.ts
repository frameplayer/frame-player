import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ scrubOpen: vi.fn(), scrubGo: vi.fn(), scrubEnd: vi.fn() }));
vi.mock('$host/scrub', () => host);

import { ScrubEngine } from './scrub-engine';

beforeEach(() => vi.clearAllMocks());

describe('the scrub engine under a gesture', () => {
  it('leaves the gesture to mpv until it has answered', async () => {
    host.scrubOpen.mockResolvedValue(true);
    const e = new ScrubEngine();
    e.arm('/films/a.mkv');
    expect(e.go('/films/a.mkv', 1)).toBe(false);
    await Promise.resolve();
    expect(e.go('/films/a.mkv', 2)).toBe(true);
    expect(host.scrubGo.mock.calls).toEqual([[2, null, false]]);
  });

  it('says where a gesture begins once, with its first place', async () => {
    host.scrubOpen.mockResolvedValue(true);
    const e = new ScrubEngine();
    await e.arm('/films/a.mkv', 5);
    e.go('/films/a.mkv', 6);
    e.go('/films/a.mkv', 7);
    expect(host.scrubGo.mock.calls).toEqual([[6, 5, false], [7, null, false]]);
  });

  it('is ready while the host has the film open', async () => {
    vi.useFakeTimers();
    host.scrubOpen.mockResolvedValue(true);
    const e = new ScrubEngine();
    expect(e.ready('/films/a.mkv')).toBe(false);
    expect(await e.arm('/films/a.mkv')).toBe(true);
    expect(e.ready('/films/a.mkv')).toBe(true);
    vi.advanceTimersByTime(16_000);
    expect(e.ready('/films/a.mkv')).toBe(false);
    vi.useRealTimers();
  });

  it('keeps its answer from one gesture to the next, until it changes', async () => {
    host.scrubOpen.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const e = new ScrubEngine();
    e.arm('/films/a.mkv');
    await Promise.resolve();
    e.arm('/films/a.mkv');
    expect(e.go('/films/a.mkv', 1)).toBe(true);
    await Promise.resolve();
    expect(e.go('/films/a.mkv', 1)).toBe(false);
  });

  it('is of one film', async () => {
    host.scrubOpen.mockResolvedValue(true);
    const e = new ScrubEngine();
    e.arm('/films/a.mkv');
    await Promise.resolve();
    expect(e.go('/films/b.mkv', 1)).toBe(false);
    e.arm('');
    expect(e.go('', 1)).toBe(false);
    expect(host.scrubOpen).toHaveBeenCalledTimes(1);
  });

  it('ends once, and only what it showed', async () => {
    host.scrubOpen.mockResolvedValue(true);
    const e = new ScrubEngine();
    e.arm('/films/a.mkv');
    await Promise.resolve();
    e.end(true);
    expect(host.scrubEnd).not.toHaveBeenCalled();
    e.go('/films/a.mkv', 1);
    e.end(true);
    e.end(false);
    expect(host.scrubEnd.mock.calls).toEqual([[true]]);
  });
});
