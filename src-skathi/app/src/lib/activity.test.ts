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

import { activity, activityNoteDue, loadActivity, noteDone, notePassed, NOTE_SEEN_MS, readStored, STORE_KEY, watchActivity, watchNote } from './activity.svelte';

const settle = () => vi.advanceTimersByTimeAsync(0);
/// The home screen up, in front, for so long.
async function home(ms = NOTE_SEEN_MS) {
  const off = watchNote();
  await vi.advanceTimersByTimeAsync(ms);
  return () => {
    off();
    notePassed();
  };
}

let front = true;
afterEach(() => vi.useRealTimers());

beforeEach(() => {
  vi.useFakeTimers();
  front = true;
  vi.stubGlobal('document', { hasFocus: () => front });
  localStorage.clear();
  activity.ready = false;
  activity.told = 'no';
  activity.on = true;
  host.guest = false;
  host.focused = true;
  host.focus.length = 0;
  host.allow.mockReset();
  host.seen.mockReset().mockResolvedValue({ v: 1 });
});

describe('what was kept', () => {
  it('a first start is told of nothing yet, and is new only when no earlier version ran', () => {
    expect(readStored(null, false)).toEqual({ on: true, told: 'no', fresh: true });
    expect(readStored(null, true)).toEqual({ on: true, told: 'no', fresh: false });
  });
  it('a note shown in an earlier run has been passed', () => {
    expect(readStored('{"on":true,"told":"shown","fresh":true}', true)).toEqual({ on: true, told: 'yes', fresh: true });
  });
  it('off stays off, and a broken record sends nothing and is not a new installation', () => {
    expect(readStored('{"on":false,"told":"yes","fresh":false}', true).on).toBe(false);
    for (const raw of ['{', 'null', '7']) expect(readStored(raw, false)).toEqual({ on: true, told: 'no', fresh: false });
  });
});

describe('the report', () => {
  it('waits for the note: not at the start, not while it is up, and then as it is passed', async () => {
    loadActivity();
    const off = watchActivity();
    expect(activityNoteDue()).toBe(true);
    expect(host.allow).toHaveBeenLastCalledWith({ on: false, fresh: true });
    const leave = await home();
    host.focus[0](true);
    await settle();
    expect(host.seen).not.toHaveBeenCalled();
    leave();
    await settle();
    expect(host.seen).toHaveBeenCalledExactlyOnceWith({ version: '2.0.0-beta.116' });
    expect(activity.last).toEqual({ v: 1 });
    off();
  });

  it('a home screen under a start that goes to onboarding or a film has told nobody', async () => {
    loadActivity();
    (await home(NOTE_SEEN_MS - 500))();
    await settle();
    expect(activityNoteDue()).toBe(true);
    expect(host.seen).not.toHaveBeenCalled();
  });

  it('a home screen mounted before the record was read writes nothing over it', async () => {
    activity.ready = false;
    (await home(60_000))();
    await settle();
    expect(localStorage.getItem(STORE_KEY)).toBeNull();
    expect(activityNoteDue()).toBe(false);
    expect(host.seen).not.toHaveBeenCalled();
  });

  it('a note behind other windows has told nobody', async () => {
    front = false;
    loadActivity();
    (await home(60_000))();
    await settle();
    expect(activityNoteDue()).toBe(true);
    expect(host.seen).not.toHaveBeenCalled();
  });

  it('is never made once turned off, at this start or the next', async () => {
    loadActivity();
    await home();
    noteDone(false);
    loadActivity();
    const off = watchActivity();
    host.focus[0](true);
    await settle();
    expect(activityNoteDue()).toBe(false);
    expect(host.seen).not.toHaveBeenCalled();
    off();
  });

  it('turned off while the window is asked about its focus is not made', async () => {
    loadActivity();
    noteDone(true);
    expect(host.allow).toHaveBeenLastCalledWith({ on: true, fresh: true });
    noteDone(false);
    expect(host.allow).toHaveBeenLastCalledWith({ on: false, fresh: true });
    await settle();
    expect(host.seen).not.toHaveBeenCalled();
  });

  it('is not made by a window in the background, and is when it comes to the front', async () => {
    localStorage.setItem(STORE_KEY, '{"on":true,"told":"yes","fresh":false}');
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

  it('is neither asked about nor made by a window another player opened', async () => {
    host.guest = true;
    loadActivity();
    watchActivity();
    noteDone(true);
    await settle();
    expect(activityNoteDue()).toBe(false);
    expect(host.seen).not.toHaveBeenCalled();
    expect(host.allow).not.toHaveBeenCalled();
  });
});
