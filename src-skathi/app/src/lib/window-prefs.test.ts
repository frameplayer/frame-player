/**
 * The window keeping the picture's shape, against a window with the stricter of the two platforms' manners: it
 * clamps a size under its minimum and says nothing (Win32), and grows to meet a minimum it is under. None of these
 * failures shows with one ordinary film on a large screen.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeWindow {
  w: number;
  h: number;
  x: number;
  y: number;
  min: { w: number; h: number };
  dpr: number;
  fullscreen: boolean;
  maximized: boolean;
  work: { w: number; h: number };
  /** What the frame has around the content (Windows: the invisible resize border); `w`, `h` are the content's. */
  border: { w: number; h: number };
}

const win: FakeWindow = {
  w: 1100,
  h: 660,
  x: 100,
  y: 100,
  min: { w: 480, h: 320 },
  dpr: 1,
  fullscreen: false,
  maximized: false,
  work: { w: 1728, h: 1000 },
  border: { w: 0, h: 0 },
};

/// What the platform was told, in the order it was told.
const calls: string[] = [];
let locked: { width: number; height: number } | null = null;

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async () => undefined),
}));

/// Whether the platform can move a frame as one thing. Off, the window API's two calls are what is left.
let canGlide = true;
/// How long the last glide was asked to take.
let glided: number | null = null;
/// What the shell was being told while the window was in the air.
let saidWhileMoving: boolean | null = null;
/// What the window does a moment after it is told to leave fullscreen: AppKit's animation ends after the call has
/// returned.
let fsExit: (() => void) | null = null;

vi.mock('$host/fullscreen', async (orig) => ({
  ...(await orig<typeof import('$host/fullscreen')>()),
  transitionSettled: vi.fn(async () => {
    fsExit?.();
    fsExit = null;
  }),
  fsOwnsSize: () => false,
}));

/// The sides of the screen with nothing beyond them.
let openEdges = { left: true, right: true };
/// Whether the host animates the frame, which is also its only way past the screen's edge.
let canMorph = false;
/// A width the system lets no window go under, whatever was asked (Windows).
let keptWide = 0;
let minimized = false;
/// The order the frame and the panel's swap were asked for in (the mini player's way in and out).
const order: string[] = [];
/// How long ago a menu's window closed (`popupClosedAgo`).
let menuClosedAgo = Infinity;
vi.mock('$host/popup-menu', async (orig) => ({
  ...(await orig<typeof import('$host/popup-menu')>()),
  popupClosedAgo: () => menuClosedAgo,
}));

vi.mock('$host/window', async (orig) => {
  const real = await orig<typeof import('$host/window')>();
  return {
    ...real,
    windowFrameGlide: vi.fn(async (args: { x: number; y: number; width: number; height: number; ms: number }) => {
      if (!canGlide) return false;
      // The refusal is silent: the size is clamped and the call succeeds.
      // A glide is the frame's.
      win.w = Math.max(args.width - win.border.w, win.min.w);
      win.h = Math.max(args.height - win.border.h, win.min.h);
      win.x = args.x;
      win.y = args.y;
      glided = args.ms;
      saidWhileMoving = shapeState.gliding;
      order.push('frame');
      calls.push(`size ${win.w}x${win.h}`);
      return true;
    }),
    windowShapeLock: vi.fn(async (args: { width: number; height: number }) => {
      locked = args.width > 0 && args.height > 0 ? { width: args.width, height: args.height } : null;
      calls.push(locked ? `lock ${args.width}x${args.height}` : 'unlock');
    }),
    windowFloatOverFullscreen: vi.fn(async (arg: { on: boolean }) => {
      order.push(`spaces ${arg.on ? 'on' : 'off'}`);
    }),
    windowOpenEdges: () => openEdges,
    windowPlace: (to: { x: number; y: number }) => Object.assign(win, { x: to.x, y: to.y }),
    windowMorph: vi.fn(async (to: { x: number; y: number; width: number; height: number; ease?: string; started?: () => void }) => {
      if (!canMorph) return null;
      to.started?.();
      // The host keeps every way but the one past the edge inside the work area.
      const x = to.ease === 'past' ? to.x : Math.min(Math.max(to.x, 0), win.work.w - to.width);
      Object.assign(win, { x, y: to.y, w: Math.max(to.width - win.border.w, win.min.w, keptWide), h: Math.max(to.height - win.border.h, win.min.h) });
      return { x: to.x, y: to.y, width: to.width, height: to.height };
    }),
    windowPinchMode: vi.fn(async () => undefined),
    syncWindowMenu: vi.fn(async () => undefined),
    mainWindow: {
      isFullscreen: async () => win.fullscreen,
      isMaximized: async () => win.maximized,
      isMinimized: async () => minimized,
      scaleFactor: async () => win.dpr,
      outerSize: async () => ({ width: win.w + win.border.w, height: win.h + win.border.h }),
      innerSize: async () => ({ width: win.w, height: win.h }),
      outerPosition: async () => ({ x: win.x, y: win.y }),
      setMinSize: async (s: { unit: string; width: number; height: number }) => {
        const k = s.unit === 'logical' ? win.dpr : 1;
        win.min = { w: s.width * k, h: s.height * k };
        // As the system does: a window under its new minimum is grown to it.
        win.w = Math.max(win.w, win.min.w);
        win.h = Math.max(win.h, win.min.h);
        calls.push(`min ${s.width}x${s.height}`);
      },
      setSize: async (s: { width: number; height: number }) => {
        win.w = Math.max(s.width, win.min.w);
        win.h = Math.max(s.height, win.min.h);
        calls.push(`size ${win.w}x${win.h}`);
      },
      setPosition: async (p: { x: number; y: number }) => {
        win.x = p.x;
        win.y = p.y;
      },
      setAlwaysOnTop: async (on: boolean) => {
        order.push(`top ${on ? 'on' : 'off'}`);
      },
      setFullscreen: async (on: boolean) => {
        win.fullscreen = on;
        if (on) fsExit = null;
      },
    },
    currentMonitor: async () => ({
      workArea: { position: { x: 0, y: 0 }, size: { width: win.work.w, height: win.work.h } },
    }),
  };
});

import { command, getProperty } from '$host/mpv';
import { windowMorph } from '$host/window';
import { player } from './player.svelte';
import {
  fitWindowToVideo,
  initWindowShape,
  loadWindowPrefs,
  mini,
  openAtShape,
  scheduleMiniSnap,
  scheduleShape,
  shapeState,
  setWindowFit,
  toggleMini,
  unstashMini,
  windowFit,
  windowPrefs,
} from './window-prefs.svelte';

const page = { owned: false, resting: false };
/// What the window said about the picture having its window, in order.
const settled: number[] = [];

/// What the standing effect does on any change: the tests are compiled as a server build is, without effects.
function changed() {
  scheduleShape();
}

/// A change, its debounce and the round trips behind it.
async function settle(ms = 200) {
  changed();
  await vi.advanceTimersByTimeAsync(ms);
}

/// A file whose picture has reached the VO: the decoder and the VO agree.
function show(path: string, w: number, h: number, rotate = 0) {
  player.filename = path.split('/').pop() ?? null;
  player.filePath = path;
  player.videoW = w;
  player.videoH = h;
  player.voRotate = rotate;
  decode(w, h, rotate);
}

/// The decoder's word alone, before the first frame has reached the VO, which goes on reporting what it painted last.
function decode(w: number, h: number, rotate = 0) {
  player.sourceTransfer = w > 0 ? 'bt.1886' : null;
  player.decoded = { w, h, dw: w, dh: h, rotate };
}

const ratio = () => win.w / win.h;
const center = () => ({ x: win.x + win.w / 2, y: win.y + win.h / 2 });

beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(win, {
    w: 1100,
    h: 660,
    x: 100,
    y: 100,
    min: { w: 480, h: 320 },
    dpr: 1,
    fullscreen: false,
    maximized: false,
    work: { w: 1728, h: 1000 },
    border: { w: 0, h: 0 },
  });
  page.owned = false;
  page.resting = false;
  canGlide = true;
  glided = null;
  windowPrefs.fitToVideo = true;
  windowPrefs.videoSize = false;
  show('/nothing', 0, 0);
  player.filename = null;
  player.filePath = null;
  initWindowShape({
    sizeOwned: () => page.owned,
    resting: () => page.resting,
    settled: (ms) => settled.push(ms),
  });
  // The start screen for a moment empties the record of the last fit, which is module state.
  page.resting = true;
  await settle();
  page.resting = false;
  await settle();
  calls.length = 0;
  settled.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('the window follows the picture', () => {
  it('takes its shape when a file opens and is held to it', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(locked).toEqual({ width: 1920, height: 1080 });
    // The minimum is a size of the shape, or the ratio takes the window under it.
    expect(win.min).toEqual({ w: 569, h: 320 });
  });

  it('keeps the area it had', async () => {
    show('/a.mkv', 1440, 1080);
    await settle();
    expect(Math.abs(win.w * win.h - 1100 * 660)).toBeLessThan(2000);
  });

  it('waits for the whole shape rather than fitting half of one', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    calls.length = 0;
    // The properties of the next file, one event each.
    player.decoded.dw = 1080;
    changed();
    await vi.advanceTimersByTimeAsync(5);
    player.decoded.dh = 1920;
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toHaveLength(1);
    expect(ratio()).toBeCloseTo(9 / 16, 2);
  });

  it('stands an upright clip up', async () => {
    // What mpv reports for a phone clip: the size before the turn.
    show('/phone.mov', 1920, 1080, 270);
    await settle();
    expect(ratio()).toBeCloseTo(9 / 16, 2);
    expect(locked).toEqual({ width: 1080, height: 1920 });
  });

  it('fits an upright clip on a laptop screen too low for it at the usual width', async () => {
    win.work = { w: 1470, h: 832 };
    show('/phone.mov', 1080, 1920);
    await settle();
    expect(ratio()).toBeCloseTo(9 / 16, 2);
    expect(win.w).toBeLessThan(480);
    expect(win.min).toEqual({ w: 320, h: 569 });
    expect(locked).toEqual({ width: 1080, height: 1920 });
    show('/film.mkv', 1920, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(win.min.w).toBeGreaterThanOrEqual(480);
  });

  describe('a window narrower than the usual minimum', () => {
    const size = () => ({ w: win.w, h: win.h });
    let fitted: { w: number; h: number };
    beforeEach(async () => {
      win.work = { w: 1470, h: 832 };
      show('/phone.mov', 1080, 1920);
      await settle();
      fitted = size();
      expect(fitted.w).toBeLessThan(480);
    });

    it('stays as it is between two clips of one shape', async () => {
      const x = win.x;
      show('/next.mov', 0, 0);
      await settle();
      expect(size()).toEqual(fitted);
      show('/next.mov', 1080, 1920);
      await settle();
      expect({ ...size(), x: win.x }).toEqual({ ...fitted, x });
      expect(locked).toEqual({ width: 1080, height: 1920 });
    });

    it('stays as it is when the hold is turned off', async () => {
      windowPrefs.fitToVideo = false;
      await settle();
      expect(size()).toEqual(fitted);
    });

    it('comes back from the mini player as it was', async () => {
      await toggleMini();
      await settle();
      await toggleMini();
      await settle();
      expect(size()).toEqual(fitted);
    });

    it('keeps the size the viewer gave it for the next film, past the start screen', async () => {
      Object.assign(win, { w: 360, h: 640 });
      page.resting = true;
      await settle();
      page.resting = false;
      show('/film.mkv', 1920, 1080);
      await settle();
      expect(win.w * win.h).toBeLessThan(360 * 640 * 1.03);
    });

    it('has the usual minimum again after a film of another shape in the mini player', async () => {
      await toggleMini();
      show('/film.mkv', 1920, 1080);
      await settle();
      await toggleMini();
      await settle();
      expect(ratio()).toBeCloseTo(16 / 9, 2);
      windowPrefs.fitToVideo = false;
      await settle();
      expect(win.min).toEqual({ w: 480, h: 320 });
    });

    it('is widened around its center on the start screen, and the next film has its area still', async () => {
      const mid = center().x;
      page.resting = true;
      await settle();
      expect(win.w).toBe(480);
      expect(Math.abs(center().x - mid)).toBeLessThanOrEqual(1);
      expect(win.min).toEqual({ w: 480, h: 320 });
      page.resting = false;
      show('/film.mkv', 1920, 1080);
      await settle();
      expect(win.w * win.h).toBeGreaterThan(1100 * 660 * 0.97);
    });
  });

  it('gives a film its shape back after an upright clip', async () => {
    show('/phone.mov', 1080, 1920);
    await settle();
    expect(win.min).toEqual({ w: 480, h: 853 });
    show('/film.mkv', 1920, 1080);
    await settle();
    // Under the clip's minimum this size is clamped, without a word.
    expect(ratio()).toBeCloseTo(16 / 9, 2);
  });

  it('lets go of the old shape before the window moves to the new one', async () => {
    show('/old.mkv', 1440, 1080);
    await settle();
    expect(locked).toEqual({ width: 1440, height: 1080 });
    calls.length = 0;
    show('/film.mkv', 1920, 804);
    await settle();
    // Held to 4:3 through the move, the window answers it at 4:3.
    const order = calls.filter((c) => c === 'unlock' || c.startsWith('size') || c.startsWith('lock'));
    expect(order[0]).toBe('unlock');
    expect(order[1]).toMatch(/^size /);
    expect(order[order.length - 1]).toBe('lock 1920x804');
    expect(order.filter((c) => c === 'unlock')).toHaveLength(1);
  });

  it('does not lose area to a clip the screen had to shrink', async () => {
    win.work = { w: 1440, h: 900 };
    show('/film.mkv', 1920, 1080);
    await settle();
    const before = win.w * win.h;
    show('/phone.mov', 1080, 1920);
    await settle();
    expect(win.w * win.h).toBeLessThan(before * 0.75);
    show('/film2.mkv', 1920, 1080);
    await settle();
    expect(Math.abs(win.w * win.h - before)).toBeLessThan(2000);
  });

  it('takes a size chosen by hand as the new one', async () => {
    show('/film.mkv', 1920, 1080);
    await settle();
    // Dragged, under the constraint.
    win.w = 800;
    win.h = 450;
    show('/old.avi', 1440, 1080);
    await settle();
    expect(Math.abs(win.w * win.h - 800 * 450)).toBeLessThan(2000);
  });

  it('leaves the next episode at the size the last one was given', async () => {
    show('/e01.mkv', 1920, 1080);
    await settle();
    win.w = 800;
    win.h = 450;
    calls.length = 0;
    show('/e02.mkv', 1920, 1080);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });

  it('keeps hold while the picture is momentarily unavailable', async () => {
    show('/torrent.mkv', 1920, 1080);
    await settle();
    calls.length = 0;
    // The VO reconfiguring: mpv reports both as unavailable.
    player.videoW = 0;
    player.videoH = 0;
    decode(0, 0);
    await settle();
    expect(calls).toEqual([]);
    expect(locked).toEqual({ width: 1920, height: 1080 });
  });

  it('does not hand a film`s window to the audio file after it', async () => {
    show('/film.mkv', 1920, 1080);
    await settle();
    show('/album.flac', 0, 0);
    await settle();
    expect(locked).toBeNull();
    expect(win.min).toEqual({ w: 480, h: 320 });
  });

  it('does not take the field the VO paints black for a picture', async () => {
    // What mpv reports for a file with no picture, and until the first frame of any: `force-window`'s own field.
    show('/album.flac', 960, 540);
    decode(0, 0);
    await settle();
    expect(calls).toEqual([]);
    expect(locked).toBeNull();
  });

  it('does not take that field for the film the decoder has already reported', async () => {
    // A file resumed mid-way: the decoder throws frames away up to the position and has reported the film, while
    // the VO still paints its field (measured: 160 ms apart at `start=30`).
    show('/album.flac', 960, 540);
    decode(0, 0);
    await settle();
    player.filePath = '/film.mp4';
    decode(1920, 1200);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 10, 2);
    calls.length = 0;
    // The VO catches up.
    player.videoW = 1920;
    player.videoH = 1200;
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });

  it('takes the shape of the crop, which only the VO applies', async () => {
    show('/film.mkv', 1920, 1080);
    player.videoCrop = '1920x800+0+140';
    await settle();
    expect(ratio()).toBeCloseTo(1920 / 800, 2);
    player.videoCrop = '';
  });

  it('crops an anamorphic frame in display units', async () => {
    show('/dvd.mkv', 720, 576);
    player.decoded = { w: 720, h: 576, dw: 1024, dh: 576, rotate: 0 };
    player.videoCrop = '720x432+0+72';
    await settle();
    expect(ratio()).toBeCloseTo(1024 / 432, 2);
    player.videoCrop = '';
  });

  it('takes the VO`s word for a crop it cannot read', async () => {
    // mpv.conf may say `video-crop=50%x50%`; mpv applies it, this cannot.
    show('/film.mkv', 1920, 1080);
    player.videoCrop = '50%x100%';
    player.videoW = 960;
    await settle();
    expect(ratio()).toBeCloseTo(960 / 1080, 2);
    player.videoCrop = '';
  });
});

describe('how the window gets there', () => {
  it('changes shape around its own center', async () => {
    Object.assign(win, { x: 300, y: 150, w: 1200, h: 600 });
    const before = center();
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(1, 2);
    expect(Math.abs(center().x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(center().y - before.y)).toBeLessThanOrEqual(1);
  });

  it('gives way to the screen`s edge', async () => {
    // Close to the top: the square would reach above the work area.
    Object.assign(win, { x: 300, y: 30, w: 1200, h: 600 });
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(win.y).toBe(24);
    expect(Math.abs(center().x - 900)).toBeLessThanOrEqual(1);
  });

  it('takes its time, as one frame', async () => {
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(glided).toBeGreaterThan(0);
    // One change, not a size and then a position.
    expect(calls.filter((c) => c.startsWith('size'))).toHaveLength(1);
  });

  it('says so for as long as the window is in the air, and no longer', async () => {
    expect(shapeState.gliding).toBe(false);
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(saidWhileMoving).toBe(true);
    expect(shapeState.gliding).toBe(false);
  });

  it('still arrives where the frame cannot be moved as one', async () => {
    canGlide = false;
    Object.assign(win, { x: 300, y: 150, w: 1200, h: 600 });
    const before = center();
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(1, 2);
    expect(Math.abs(center().x - before.x)).toBeLessThanOrEqual(1);
    expect(locked).toEqual({ width: 1080, height: 1080 });
  });
});

describe('saying when the picture has its window', () => {
  it('says how long the way there takes, when it starts', async () => {
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(settled).toHaveLength(1);
    expect(settled[0]).toBeGreaterThan(0);
  });

  it('says so at once where the window does not move', async () => {
    show('/e01.mkv', 1920, 1080);
    await settle();
    settled.length = 0;
    show('/e02.mkv', 1920, 1080);
    await settle();
    expect(settled).toEqual([0]);
  });

  it('says so with the setting off, where a picture is in its window by existing', async () => {
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    settled.length = 0;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(settled).toEqual([0]);
  });

  it('says so in fullscreen, where no fit is coming', async () => {
    page.owned = true;
    win.fullscreen = true;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(settled).toEqual([0]);
  });

  it('says nothing for a file with no picture', async () => {
    show('/album.flac', 960, 540);
    decode(0, 0);
    await settle();
    expect(settled).toEqual([]);
  });

  it('says nothing on the start screen', async () => {
    show('/a.mkv', 1920, 1080);
    page.resting = true;
    await settle();
    expect(settled).toEqual([]);
  });

  it('keeps the sizes in the menu to themselves', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    settled.length = 0;
    await fitWindowToVideo(0.5);
    expect(settled).toEqual([]);
  });
});

describe('modes that own the size', () => {
  it('fits on the way out of fullscreen what changed inside it', async () => {
    show('/e01.mkv', 1920, 1080);
    await settle();
    const windowed = { w: win.w, h: win.h };
    page.owned = true;
    win.fullscreen = true;
    await settle();
    show('/e02.mkv', 1440, 1080);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual(windowed);

    // The mirror flips first and the system's answer follows the animation.
    page.owned = false;
    await settle(300);
    expect({ w: win.w, h: win.h }).toEqual(windowed);
    win.fullscreen = false;
    await settle(600);
    expect(ratio()).toBeCloseTo(4 / 3, 2);
  });

  it('stands down while maximized', async () => {
    page.owned = true;
    win.maximized = true;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });
});

describe('a size picked in the mini player', () => {
  // The mode owns the size. It is module state: one left on would stand down every fit after it.
  afterEach(async () => {
    if (mini.on) await toggleMini();
  });

  it('leaves the mode for one of the sizes in the menu', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    await toggleMini();
    expect(mini.on).toBe(true);
    await fitWindowToVideo(1);
    expect(mini.on).toBe(false);
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('leaves the mode for "video size", picked again or for the first time', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    for (const from of ['size', 'shape'] as const) {
      setWindowFit(from);
      await settle();
      await toggleMini();
      setWindowFit('size');
      await settle();
      expect(mini.on).toBe(false);
      expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
    }
  });
});

describe('the way back from the mini player', () => {
  // Windows at 150 %: the frame is the content plus the invisible resize border, and `setSize` is the content's. By
  // the frame where it can be set, by the content where not.
  it.each([true, false])('comes back to the size it left, to the pixel, round trip after round trip (frame %s)', async (frame) => {
    canGlide = frame;
    win.dpr = 1.5;
    win.border = { w: 22, h: 12 };
    win.min = { w: 720, h: 480 };
    Object.assign(win, { w: 1920, h: 1080, x: 300, y: 200 });
    win.work = { w: 3840, h: 2080 };
    for (let i = 0; i < 10; i++) {
      await toggleMini();
      expect(mini.on).toBe(true);
      await toggleMini();
      expect(mini.on).toBe(false);
      expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1920, h: 1080, x: 300, y: 200 });
    }
  });
});

describe('where the shape cannot be had', () => {
  it('lets the window go rather than hold it to a size off the screen', async () => {
    // A strip 1:3 needs 960 even at the narrowest window, and 757 is what there is.
    win.work = { w: 1440, h: 805 };
    show('/strip.mov', 640, 1920);
    await settle();
    expect(locked).toBeNull();
    expect(win.min).toEqual({ w: 480, h: 320 });
    expect(win.h).toBeLessThanOrEqual(757);
  });

  it('counts the minimum in the screen`s own pixels', async () => {
    win.dpr = 2;
    Object.assign(win, { w: 2200, h: 1320, min: { w: 960, h: 640 }, work: { w: 3456, h: 2000 } });
    show('/a.mkv', 640, 360);
    await settle();
    await fitWindowToVideo(0.5);
    // 320x180 asked for; the floor of 16:9 is 569x320 logical.
    expect({ w: win.w, h: win.h }).toEqual({ w: 1138, h: 640 });
  });
});

describe('the setting and the start screen', () => {
  it('lets the window go when turned off, and fits it again when turned on', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    expect(locked).toBeNull();
    expect(win.min).toEqual({ w: 480, h: 320 });

    // Free now, and dragged into a shape the picture does not have.
    win.w = 700;
    win.h = 700;
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(locked).toEqual({ width: 1920, height: 1080 });
  });

  it('does nothing at all while off', async () => {
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    calls.length = 0;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(calls).toEqual([]);
  });

  it('still offers the sizes in the menu while off, in the picture`s shape', async () => {
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    show('/a.mkv', 1280, 720);
    await settle();
    await fitWindowToVideo(1);
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
    expect(locked).toBeNull();
  });

  it('fits the same shape again after the start screen', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    page.resting = true;
    player.filename = null;
    player.filePath = null;
    player.videoW = 0;
    player.videoH = 0;
    await settle();
    expect(locked).toBeNull();

    // Nobody's window there, and it was made tall for the list.
    win.w = 600;
    win.h = 900;
    page.resting = false;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
  });
});

describe('a shape known before the picture', () => {
  /// What the page remembers (`expected`) and what it was told was shown (`seen`).
  let known: Record<string, { w: number; h: number }> = {};
  let seen: string[] = [];

  beforeEach(() => {
    known = {};
    seen = [];
    initWindowShape({
      sizeOwned: () => page.owned,
      resting: () => page.resting,
      settled: (ms) => settled.push(ms),
      expected: (path) => known[path] ?? null,
      seen: (path, shape) => seen.push(`${path} ${shape.w}x${shape.h}`),
    });
  });

  /// A file mpv has opened whose picture it has not described yet.
  function opened(path: string) {
    show(path, 0, 0);
    player.filename = path.split('/').pop() ?? null;
    player.filePath = path;
  }

  it('takes the window to a remembered shape before the picture, and holds nothing yet', async () => {
    known['/clip.mp4'] = { w: 1080, h: 1920 };
    opened('/clip.mp4');
    await settle();
    expect(ratio()).toBeCloseTo(9 / 16, 2);
    // The dark is the picture's to lift, and the shape the picture's to hold.
    expect(settled).toEqual([]);
    expect(locked).toBeNull();
  });

  it('does not move again when the picture turns out that shape', async () => {
    known['/clip.mp4'] = { w: 1080, h: 1920 };
    opened('/clip.mp4');
    await settle(400);
    calls.length = 0;
    show('/clip.mp4', 1080, 1920);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
    expect(settled).toEqual([0]);
    expect(locked).toEqual({ width: 1080, height: 1920 });
  });

  it('corrects a guess the picture disagrees with', async () => {
    known['/film.mkv'] = { w: 1080, h: 1920 };
    opened('/film.mkv');
    await settle(400);
    show('/film.mkv', 1920, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
  });

  /// A way of the host's that takes its time: `land` puts the window where it was going.
  function slowWay() {
    let land = () => {};
    vi.mocked(windowMorph).mockImplementationOnce(
      (to) =>
        new Promise((done) => {
          calls.push('way');
          land = () => {
            calls.push('landed');
            Object.assign(win, { x: to.x, y: to.y, w: to.width, h: to.height });
            done({ x: to.x, y: to.y, width: to.width, height: to.height });
          };
        }),
    );
    return () => land();
  }

  it('holds the shape only once the window is there, when the picture comes on the way', async () => {
    known['/clip.mp4'] = { w: 1920, h: 804 };
    const land = slowWay();
    opened('/clip.mp4');
    await settle(40);
    show('/clip.mp4', 1920, 804);
    await settle(60);
    // Told on the way, the platform fits the window to it at once, and the way's next step takes it back.
    expect(calls.at(-1)).toBe('way');
    expect(locked).toBeNull();
    land();
    await settle();
    expect(calls.slice(calls.indexOf('landed') + 1)).toEqual(['min 765x320', 'lock 1920x804']);
  });

  it('lets a way to a wrong guess end before the next one starts', async () => {
    known['/film.mkv'] = { w: 1080, h: 1920 };
    const land = slowWay();
    opened('/film.mkv');
    await settle(40);
    show('/film.mkv', 1920, 1080);
    await settle(60);
    expect(calls.at(-1)).toBe('way');
    land();
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(locked).toEqual({ width: 1920, height: 1080 });
  });

  it('takes a size picked from the menu on the way, though a look at the picture comes after it', async () => {
    known['/clip.mp4'] = { w: 1200, h: 800 };
    const land = slowWay();
    opened('/clip.mp4');
    await settle(40);
    show('/clip.mp4', 1200, 800);
    const picked = fitWindowToVideo(0.5);
    await settle(60);
    land();
    await settle();
    await picked;
    expect([win.w, win.h]).toEqual([600, 400]);
    expect(locked).toEqual({ width: 1200, height: 800 });
  });

  it('keeps the shape a picture was shown at, once', async () => {
    show('/clip.mp4', 1080, 1920);
    await settle();
    await settle();
    expect(seen).toEqual(['/clip.mp4 1080x1920']);
  });

  it('guesses nothing on the start screen, with the setting off, or in fullscreen', async () => {
    known['/clip.mp4'] = { w: 1080, h: 1920 };
    page.resting = true;
    opened('/clip.mp4');
    await settle();
    page.resting = false;
    setWindowFit('free');
    await settle();
    setWindowFit('shape');
    page.owned = true;
    win.fullscreen = true;
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });

  it('opens the window at a shape at once, before it is shown, and leaves nothing for the picture to do', async () => {
    expect(await openAtShape({ w: 1080, h: 1920 })).toBe(true);
    expect(glided).toBe(0);
    expect(ratio()).toBeCloseTo(9 / 16, 2);
    calls.length = 0;
    show('/clip.mp4', 1080, 1920);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
    expect(settled).toEqual([0]);
  });

  it('opens the window as it is with the setting off', async () => {
    setWindowFit('free');
    expect(await openAtShape({ w: 1080, h: 1920 })).toBe(false);
    expect(win.w).toBe(1100);
    expect(win.h).toBe(660);
  });

  it('does not move a window already at the shape when a look comes after the start screen', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    page.resting = true;
    player.filename = null;
    player.filePath = null;
    await settle();
    page.resting = false;
    calls.length = 0;
    settled.length = 0;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
    expect(settled).toEqual([0]);
  });
});

describe('open at video size', () => {
  beforeEach(() => {
    windowPrefs.videoSize = true;
  });

  it('opens a picture at its own size', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('shrinks a picture larger than the screen into it, in its shape', async () => {
    show('/4k.mkv', 3840, 2160);
    await settle();
    // The work area less the margin on each side: 1680 across is the limit.
    expect(win.w).toBe(1680);
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(win.x).toBeGreaterThanOrEqual(24);
  });

  it('follows the size from one file to the next, not only the shape', async () => {
    show('/4k.mkv', 3840, 2160);
    await settle();
    show('/small.mkv', 960, 540);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 960, h: 540 });
  });

  it('leaves a size chosen during one episode to the next one of the same size', async () => {
    show('/e1.mkv', 1280, 720);
    await settle();
    win.w = 1600;
    win.h = 900;
    show('/e2.mkv', 1280, 720);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1600, h: 900 });
  });

  it('gives a video pixel one device pixel on Windows, whatever the scaling', async () => {
    // A 4K screen at 175 %.
    win.dpr = 1.75;
    Object.assign(win, { w: 2200, h: 1320, min: { w: 840, h: 560 }, work: { w: 3840, h: 2088 } });
    show('/a.mkv', 1280, 688);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 688 });
  });

  it('holds the picture`s shape at its own size, as the aspect choice does', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    expect(locked).toEqual({ width: 1280, height: 720 });
  });

  it('fits the picture on screen when chosen, and keeps that window going back to the shape', async () => {
    setWindowFit('shape');
    show('/a.mkv', 1280, 720);
    await settle();
    expect(win.w).not.toBe(1280);
    setWindowFit('size');
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
    setWindowFit('shape');
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('goes back to the picture`s size when chosen again after a resize by hand', async () => {
    setWindowFit('size');
    show('/a.mkv', 1280, 720);
    await settle();
    win.w = 1600;
    win.h = 900;
    setWindowFit('size');
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('is one choice of three, never sized and then let go', () => {
    setWindowFit('free');
    expect(windowPrefs.videoSize).toBe(false);
    expect(windowFit()).toBe('free');
  });

  it('writes the choice so that it is read back', async () => {
    setWindowFit('shape');
    setWindowFit('size');
    windowPrefs.videoSize = false;
    loadWindowPrefs();
    expect(windowFit()).toBe('size');
  });

  it('does not read a size without the shape under it', () => {
    localStorage.setItem('frameplayer.window', JSON.stringify({ v: 3, fitToVideo: false, videoSize: true }));
    loadWindowPrefs();
    expect(windowFit()).toBe('free');
  });
});

describe('what is read from a saved payload', () => {
  const KEY = 'frameplayer.window';

  it('is on where nothing was saved', () => {
    windowPrefs.fitToVideo = true;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(true);
  });

  it('does not take an "off" that was only the default of its day', () => {
    localStorage.setItem(KEY, JSON.stringify({ v: 2, remember: true, fitToVideo: false, autoHide: 'never' }));
    windowPrefs.fitToVideo = true;
    windowPrefs.remember = false;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(true);
    // The rest of that payload is still somebody's choice.
    expect(windowPrefs.remember).toBe(true);
    expect(windowPrefs.autoHide).toBe('never');
  });

  it('takes one that was chosen', () => {
    localStorage.setItem(KEY, JSON.stringify({ v: 3, fitToVideo: false }));
    windowPrefs.fitToVideo = true;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(false);
  });

  it('writes the choice so that it is read back', async () => {
    windowPrefs.fitToVideo = true;
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    windowPrefs.fitToVideo = true;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(false);
  });
});

describe('the mini player and the window it came from', () => {
  afterEach(async () => {
    if (mini.on) await toggleMini();
    windowPrefs.miniSize = null;
  });

  it('comes back to the window that was there before fullscreen, not to the screen', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1728, h: 1000, x: 0, y: 0, fullscreen: true });
    // The way out lands on the window's own frame only after the call.
    fsExit = () => Object.assign(win, { w: 1100, h: 660, x: 300, y: 150 });
    await toggleMini();
    expect(mini.on).toBe(true);
    await toggleMini();
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 300, y: 150 });
  });

  it('comes back to its frame after the mini player went to a display of another scale', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { dpr: 2, w: 2200, h: 1320, x: 600, y: 300, min: { w: 960, h: 640 }, work: { w: 3456, h: 2000 } });
    await toggleMini();
    // Dragged to a display at 1x: the same points are half the pixels there.
    win.dpr = 1;
    win.min = { w: win.min.w / 2, h: win.min.h / 2 };
    await toggleMini();
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 300, y: 150 });
  });

  it('opens at the size it was left at, whatever was done to it, and the window stays its own', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    await toggleMini();
    expect({ w: win.w, h: win.h }).toEqual({ w: 420, h: 236 });
    // Resized by hand while mini.
    Object.assign(win, { w: 560, h: 315 });
    await toggleMini();
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
    for (let i = 0; i < 5; i++) {
      await toggleMini();
      expect({ w: win.w, h: win.h }).toEqual({ w: 560, h: 315 });
      await toggleMini();
      expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
    }
  });

  // Windows at 150 %: the frame's invisible border counts in the place, or the edge snap glides the rest of the way.
  it('opens in one change, at the place the edge snap rests it', async () => {
    const was = { dpr: win.dpr, border: win.border, min: win.min, work: win.work };
    try {
      windowPrefs.fitToVideo = false;
      show('/a.mkv', 1920, 1080);
      Object.assign(win, { dpr: 1.5, w: 1650, h: 990, x: 300, y: 200, border: { w: 22, h: 12 }, min: { w: 720, h: 480 }, work: { w: 3840, h: 2088 } });
      calls.length = 0;
      await toggleMini();
      expect(calls.filter((c) => c.startsWith('size'))).toEqual([`size ${win.w}x${win.h}`]);
      const pad = Math.round(24 * 1.5);
      expect({ x: win.x, y: win.y }).toEqual({ x: 3840 - (win.w + 22) - pad, y: 2088 - (win.h + 12) - pad });
    } finally {
      if (mini.on) await toggleMini();
      Object.assign(win, was);
    }
  });

  it('is never more than half the screen, a tall picture included', async () => {
    windowPrefs.fitToVideo = false;
    show('/phone.mov', 1080, 1920);
    await toggleMini();
    expect(win.h).toBeLessThanOrEqual(500);
    expect(win.w).toBeGreaterThanOrEqual(240);
    expect(win.w / win.h).toBeCloseTo(9 / 16, 1);
  });
});

describe('the order of the mini player\'s way in and out', () => {
  // The way waits for the page's frame at the new size; frames here are a microtask (the timers are fake).
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => queueMicrotask(cb));
  });
  afterEach(async () => {
    if (mini.on) await toggleMini();
    menuClosedAgo = Infinity;
    order.length = 0;
    vi.unstubAllGlobals();
  });

  // Not a Mac here (`floatOverFullscreen` is a Mac's only), so the level stands for both. On a Mac they swap the
  // window for Skathi's panel and back, which takes the frame the other one has at that moment.
  it('takes the frame in one step, and only then the level and the Spaces', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['frame', 'top on']);
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['frame', 'top off']);
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
  });

  // A menu's window still being taken away holds the window it belonged to: its frame shows late, a window ordered
  // in at once.
  it('swaps first when it was asked for from the context menu', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    menuClosedAgo = 10;
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['top on', 'frame']);
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['top off', 'frame']);
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
  });

  it('takes a second press while one way runs as the same press', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    order.length = 0;
    await Promise.all([toggleMini(), toggleMini()]);
    expect(mini.on).toBe(true);
    expect(order.filter((c) => c === 'frame')).toHaveLength(1);
  });
});

describe('the mini player put away past an edge', () => {
  beforeEach(async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 8));
    openEdges = { left: true, right: true };
    canMorph = true;
    vi.mocked(command).mockClear();
    vi.mocked(getProperty).mockResolvedValue('yes');
    windowPrefs.fitToVideo = false;
    windowPrefs.snapMini = true;
    windowPrefs.miniSize = null;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    await toggle();
  });
  afterEach(async () => {
    if (mini.on) await toggle();
    canMorph = false;
    vi.mocked(getProperty).mockResolvedValue(null);
    vi.unstubAllGlobals();
  });

  async function toggle() {
    const way = toggleMini();
    await vi.advanceTimersByTimeAsync(1000);
    await way;
  }
  /// Let go of at a place by a drag.
  async function drop(x: number, y = win.y) {
    win.x = x;
    win.y = y;
    scheduleMiniSnap();
    await vi.advanceTimersByTimeAsync(600);
  }
  const frame = () => ({ x: win.x, y: win.y, w: win.w, h: win.h });
  const aspects = () => vi.mocked(command).mock.calls.filter(([, a]) => a?.[0] === 'keepaspect').map(([, a]) => a?.[1]);

  it('becomes a tab over the whole frame, moves along the edge and comes back by a click', async () => {
    await drop(1528, 400);
    expect(mini.stashed).toBe('right');
    expect(frame()).toEqual({ x: 1698, y: 472, w: 56, h: 92 });
    expect(aspects()).toEqual(['no']);
    await drop(1690, 572);
    expect(mini.stashed).toBe('right');
    expect(frame()).toEqual({ x: 1698, y: 572, w: 56, h: 92 });
    void unstashMini();
    await vi.advanceTimersByTimeAsync(600);
    expect(mini.stashed).toBeNull();
    expect(frame()).toEqual({ x: 1284, y: 500, w: 420, h: 236 });
    expect(aspects()).toEqual(['no', 'yes']);
    expect(win.min).toEqual({ w: 240, h: 135 });
    // At rest, and it stays there.
    await drop(win.x);
    expect(mini.stashed).toBeNull();
  });

  it('comes out when pulled off the edge', async () => {
    await drop(-300, 400);
    expect(mini.stashed).toBe('left');
    expect(win.x).toBe(30 - 56);
    await drop(30, 472);
    expect(mini.stashed).toBeNull();
    expect(frame()).toEqual({ x: 24, y: 400, w: 420, h: 236 });
  });

  it('is put away with snapping off too, and is otherwise left where it was dropped', async () => {
    windowPrefs.snapMini = false;
    await drop(1728 - 400, 400);
    expect({ stashed: mini.stashed, x: win.x }).toEqual({ stashed: null, x: 1328 });
    await drop(1728 - 100, 400);
    expect({ stashed: mini.stashed, x: win.x }).toEqual({ stashed: 'right', x: 1698 });
  });

  it('stays whole beside another screen, and where the host cannot take it past the edge', async () => {
    openEdges = { left: true, right: false };
    await drop(1600, 400);
    expect({ stashed: mini.stashed, x: win.x }).toEqual({ stashed: null, x: 1728 - 420 });
    openEdges = { left: true, right: true };
    canMorph = false;
    await drop(1600, 400);
    expect({ stashed: mini.stashed, x: win.x, w: win.w }).toEqual({ stashed: null, x: 1728 - 420, w: 420 });
    expect(win.min).toEqual({ w: 240, h: 135 });
  });

  it('comes back by itself when a screen is connected beside its edge', async () => {
    await drop(1600, 400);
    expect(mini.stashed).toBe('right');
    openEdges = { left: true, right: false };
    await vi.advanceTimersByTimeAsync(3000);
    expect({ stashed: mini.stashed, x: win.x, w: win.w }).toEqual({ stashed: null, x: 1284, w: 420 });
  });

  it('leaves for the shape of the picture, not of the frame with its invisible border', async () => {
    const was = { dpr: win.dpr, border: win.border, min: win.min, work: win.work };
    try {
      if (mini.on) await toggle();
      windowPrefs.fitToVideo = true;
      Object.assign(win, { dpr: 1.5, w: 1650, h: 990, x: 300, y: 200, border: { w: 22, h: 12 }, min: { w: 720, h: 480 }, work: { w: 1920, h: 1080 } });
      await toggle();
      show('/phone.mov', 1080, 1920);
      await settle();
      await toggle();
      expect(win.w / win.h).toBeCloseTo(9 / 16, 2);
    } finally {
      if (mini.on) await toggle();
      Object.assign(win, was);
    }
  });

  it('counts the picture, not the invisible border of Windows, at any scale', async () => {
    const was = { dpr: win.dpr, border: win.border, min: win.min, work: win.work };
    try {
      await toggle();
      Object.assign(win, { dpr: 1.5, w: 1650, h: 990, x: 300, y: 200, border: { w: 22, h: 12 }, min: { w: 720, h: 480 }, work: { w: 3840, h: 2088 } });
      await toggle();
      await drop(3840 - 200, 600);
      expect({ x: win.x, w: win.w, h: win.h }).toEqual({ x: 3840 - 45 - 11, w: 84, h: 138 });
      void unstashMini();
      await vi.advanceTimersByTimeAsync(600);
      await drop(-400, 600);
      expect(win.x).toBe(45 - 84 - 11);
    } finally {
      if (mini.on) await toggle();
      Object.assign(win, was);
    }
  });

  it('asked back while minimized, comes back beside its edge with the restore', async () => {
    await drop(1600, 400);
    minimized = true;
    Object.assign(win, { x: -32000, y: -32000 });
    void unstashMini();
    await vi.advanceTimersByTimeAsync(600);
    expect({ stashed: mini.stashed, x: win.x }).toEqual({ stashed: 'right', x: -32000 });
    minimized = false;
    await drop(1698, 472);
    expect({ stashed: mini.stashed, ...frame() }).toEqual({ stashed: null, x: 1284, y: 400, w: 420, h: 236 });
  });

  it('is put away by a drop that the next film came in the middle of', async () => {
    windowPrefs.fitToVideo = true;
    await settle();
    Object.assign(win, { x: 1600, y: 400 });
    scheduleMiniSnap();
    show('/b.mkv', 1440, 1080);
    await settle(700);
    expect({ stashed: mini.stashed, x: win.x, w: win.w }).toEqual({ stashed: 'right', x: 1698, w: 56 });
  });

  it('stays the tab it became where the system keeps it larger than asked', async () => {
    keptWide = 70;
    const ways = vi.mocked(windowMorph).mock.calls.length;
    await drop(1600, 400);
    await vi.advanceTimersByTimeAsync(7000);
    keptWide = 0;
    expect({ stashed: mini.stashed, w: win.w, ways: vi.mocked(windowMorph).mock.calls.length - ways }).toEqual({ stashed: 'right', w: 70, ways: 2 });
  });

  it('goes back to its window from there, and opens at its own size the next time', async () => {
    await drop(1600, 400);
    await toggle();
    expect({ on: mini.on, stashed: mini.stashed }).toEqual({ on: false, stashed: null });
    expect(frame()).toEqual({ x: 200, y: 120, w: 1100, h: 660 });
    expect(aspects()).toEqual(['no', 'yes']);
    await toggle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 420, h: 236 });
  });

  it('is held to no shape as a tab, and comes back at the shape of the film that came on meanwhile', async () => {
    windowPrefs.fitToVideo = true;
    await settle();
    await drop(1600, 400);
    expect(locked).toBeNull();
    show('/b.mkv', 1440, 1080);
    await settle(600);
    expect({ stashed: mini.stashed, w: win.w, h: win.h, locked }).toEqual({ stashed: 'right', w: 56, h: 92, locked: null });
    void unstashMini();
    await vi.advanceTimersByTimeAsync(600);
    expect(win.w / win.h).toBeCloseTo(4 / 3, 1);
    expect(locked).not.toBeNull();
  });
});
