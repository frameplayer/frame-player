import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ guest: false, focused: true, seen: vi.fn(), allow: vi.fn(), focus: [] as ((f: boolean) => void)[] }));
vi.mock('$host/app', () => ({ getVersion: async () => '2.0.0-beta.116' }));
vi.mock('$host/new-window', () => ({
  get isGuestWindow() {
    return host.guest;
  },
}));
vi.mock('$host/catalog', () => ({ activitySeen: host.seen, activityAllow: async (arg: unknown) => host.allow(arg), activityLast: async () => null }));
vi.mock('$host/window', () => ({
  mainWindow: {
    isFocused: async () => host.focused,
    onFocusChanged: (f: (on: boolean) => void) => {
      host.focus.push(f);
      return () => {};
    },
  },
}));

import { activity, loadActivity, readStored, setActivity, STORE_KEY, watchActivity } from './activity.svelte';

const settle = () => vi.advanceTimersByTimeAsync(0);

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  activity.on = true;
  host.guest = false;
  host.focused = true;
  host.focus.length = 0;
  host.allow.mockReset();
  host.seen.mockReset().mockResolvedValue({ v: 1 });
});

describe('what was kept', () => {
  it('a first start is on, and is new only when no earlier version ran', () => {
    expect(readStored(null, false)).toEqual({ on: true, fresh: true });
    expect(readStored(null, true)).toEqual({ on: true, fresh: false });
  });
  it('off stays off; a broken record is read as none, and is not a new installation', () => {
    expect(readStored('{"on":false,"told":"yes","fresh":false}', true).on).toBe(false);
    expect(readStored('{"on":true,"told":"no","fresh":true}', true)).toEqual({ on: true, fresh: true });
    for (const raw of ['{', 'null', '7']) expect(readStored(raw, false)).toEqual({ on: true, fresh: false });
  });
});

describe('the report', () => {
  it('is made at the first start, once the window is in front', async () => {
    loadActivity();
    expect(host.allow).toHaveBeenLastCalledWith({ on: true, fresh: true });
    const off = watchActivity();
    await settle();
    expect(host.seen).toHaveBeenCalledExactlyOnceWith({ version: '2.0.0-beta.116' });
    expect(activity.last).toEqual({ v: 1 });
    off();
  });

  it('is never made once turned off, at this start or the next', async () => {
    loadActivity();
    setActivity(false);
    expect(host.allow).toHaveBeenLastCalledWith({ on: false, fresh: true });
    loadActivity();
    const off = watchActivity();
    host.focus[0](true);
    await settle();
    expect(activity.on).toBe(false);
    expect(host.seen).not.toHaveBeenCalled();
    off();
  });

  it('turned off while the window is asked about its focus is not made', async () => {
    localStorage.setItem(STORE_KEY, '{"on":false,"fresh":false}');
    loadActivity();
    setActivity(true);
    expect(host.allow).toHaveBeenLastCalledWith({ on: true, fresh: false });
    setActivity(false);
    await settle();
    expect(host.seen).not.toHaveBeenCalled();
  });

  it('is not made by a window in the background, and is when it comes to the front', async () => {
    host.focused = false;
    loadActivity();
    const off = watchActivity();
    await settle();
    expect(host.seen).not.toHaveBeenCalled();
    host.focused = true;
    host.focus[0](true);
    await settle();
    expect(host.seen).toHaveBeenCalledOnce();
    off();
  });

  it('is made again at the hourly look', async () => {
    loadActivity();
    const off = watchActivity();
    await settle();
    await vi.advanceTimersByTimeAsync(3600 * 1000);
    expect(host.seen).toHaveBeenCalledTimes(2);
    off();
  });

  it('is neither allowed nor made by a window another player opened', async () => {
    host.guest = true;
    loadActivity();
    watchActivity();
    setActivity(false);
    setActivity(true);
    await settle();
    expect(host.seen).not.toHaveBeenCalled();
    expect(host.allow).not.toHaveBeenCalled();
  });
});
