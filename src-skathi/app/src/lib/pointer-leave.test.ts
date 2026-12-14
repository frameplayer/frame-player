import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LEAVE_GRACE_MS, PointerAway, atSideEdge, leaveCounts, type Frame } from './pointer-leave';

const windowed: Frame = { w: 1280, h: 720, top: 48, bottom: 96, fullscreen: false, buttons: false };
const full: Frame = { ...windowed, fullscreen: true };
const mouse = (buttons = 0) => ({ buttons, pointerType: 'mouse' });

describe('atSideEdge', () => {
  it('is the left and the right edge of a fullscreen window', () => {
    expect(atSideEdge({ x: 0, y: 300 }, full)).toBe(true);
    expect(atSideEdge({ x: 1279, y: 300 }, full)).toBe(true);
    // 150 %: the last device pixel.
    expect(atSideEdge({ x: 1279.33, y: 300 }, full)).toBe(true);
    expect(atSideEdge({ x: 5, y: 300 }, full)).toBe(false);
  });

  it('is never an edge of a window', () => {
    expect(atSideEdge({ x: 0, y: 300 }, windowed)).toBe(false);
  });

  it('leaves the corners to the title bar and the control bar', () => {
    expect(atSideEdge({ x: 0, y: 0 }, full)).toBe(false);
    expect(atSideEdge({ x: 0, y: 719 }, full)).toBe(false);
    expect(atSideEdge({ x: 0, y: 640 }, full)).toBe(false);
    // A floating bar standing higher takes nothing from the bottom.
    expect(atSideEdge({ x: 0, y: 640 }, { ...full, bottom: 0 })).toBe(true);
    expect(atSideEdge({ x: 0, y: 719 }, { ...full, bottom: 0 })).toBe(false);
  });
});

describe('leaveCounts', () => {
  it('counts over any edge of a window', () => {
    for (const p of [{ x: 2, y: 300 }, { x: 1270, y: 300 }, { x: 600, y: 3 }, { x: 600, y: 715 }]) {
      expect(leaveCounts(p, windowed)).toBe(true);
    }
  });

  it('is in doubt by the macOS window buttons', () => {
    const mac = { ...windowed, buttons: true };
    expect(leaveCounts({ x: 60, y: 20 }, mac)).toBe(false);
    expect(leaveCounts({ x: 600, y: 20 }, mac)).toBe(true);
    expect(leaveCounts({ x: 60, y: 20 }, windowed)).toBe(true);
  });

  it('in fullscreen counts over the sides only', () => {
    expect(leaveCounts({ x: 1270, y: 300 }, full)).toBe(true);
    expect(leaveCounts({ x: 1278, y: 700 }, full)).toBe(true);
    expect(leaveCounts({ x: 600, y: 2 }, full)).toBe(false);
    expect(leaveCounts({ x: 600, y: 718 }, full)).toBe(false);
  });
});

describe('PointerAway', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function rig() {
    const gone = vi.fn();
    const away = new PointerAway(
      { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
      gone,
    );
    return { gone, away, wait: (ms = LEAVE_GRACE_MS) => vi.advanceTimersByTime(ms) };
  }
  const out = { x: 2, y: 300 };
  const edge = { x: 0, y: 300 };
  const middle = { x: 600, y: 300 };

  it('goes after the grace, once', () => {
    const { gone, away, wait } = rig();
    away.left(out, windowed);
    wait(LEAVE_GRACE_MS - 1);
    expect(gone).not.toHaveBeenCalled();
    wait(1000);
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it('stays for a pointer that came back in time', () => {
    const { gone, away, wait } = rig();
    away.left(out, windowed);
    wait(100);
    away.entered();
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
  });

  it('is not called off by the move reported after the leave', () => {
    const { gone, away, wait } = rig();
    away.left(out, windowed);
    expect(away.moved(out, windowed, true)).toBe(false);
    wait();
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it('is called off by a key, or by a move in another window of ours', () => {
    const { gone, away, wait } = rig();
    away.left(out, windowed);
    away.cancel();
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
  });

  it('stays while a button is held, and counts again once a move says it is up', () => {
    const { gone, away, wait } = rig();
    away.seen(mouse(1));
    away.left(out, windowed);
    expect(away.moved(edge, full, true)).toBe(false);
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
    away.seen(mouse());
    away.left(out, windowed);
    wait();
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it('is called off by a press that comes while it waits', () => {
    const { gone, away, wait } = rig();
    expect(away.moved(edge, full, true)).toBe(true);
    wait(100);
    away.seen(mouse(1));
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
  });

  it('stays for a finger', () => {
    const { gone, away, wait } = rig();
    away.seen({ buttons: 0, pointerType: 'touch' });
    away.left(out, windowed);
    expect(away.moved(edge, full, true)).toBe(false);
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
  });

  it('at the edge: goes though the pointer keeps moving along it, and raises nothing', () => {
    const { gone, away, wait } = rig();
    for (let y = 200; y < 203; y++) {
      expect(away.moved({ x: 0, y }, full, true)).toBe(true);
      wait(50);
    }
    expect(gone).toHaveBeenCalledTimes(1);
    expect(away.moved(middle, full, true)).toBe(false);
  });

  it('at the edge: stays for a pointer that only touched it', () => {
    const { gone, away, wait } = rig();
    away.moved(edge, full, true);
    wait(100);
    away.moved(middle, full, true);
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
  });

  it('over a bar or a menu at the edge, a move is a move', () => {
    const { gone, away, wait } = rig();
    expect(away.moved(edge, full, false)).toBe(false);
    wait(1000);
    expect(gone).not.toHaveBeenCalled();
  });
});
