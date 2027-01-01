/**
 * Window geometry, the window's shape ("match video aspect ratio"), the mini player and always-on-top, kept in
 * localStorage. The window is created hidden and shown from here, so its size and place land before it is seen.
 */

import { DEFAULT_CLICKS, readClicks, type VideoClicks } from './video-click';
import { primaryButtonDown } from '$host/input';
import { command, getProperty } from '$host/mpv';
import { guestIndex } from '$host/new-window';
import { popupClosedAgo } from '$host/popup-menu';
import { syncWindowMenu, windowBorder, windowFitLocked, windowFloatOverFullscreen, windowFrameGlide, windowMorph, windowOpenEdges, windowPinchMode, windowPlace, windowPlayerKeys, windowRole, windowShapeLock } from '$host/window';
import { LogicalSize, PhysicalPosition, PhysicalSize } from '$host/window';
import { currentMonitor, mainWindow, type MainWindow } from '$host/window';
import { fsOwnsSize, transitionSettled } from '$host/fullscreen';
import { MINI_MAX_SHARE, MINI_MIN_H, MINI_MIN_W, TAB_BOX, backFrom, fitFrame, insideArea, miniAtShape, miniSize, stashSide, tabFrame, toLogical, toPhysical, type Frame as MiniFrame, type Side } from './mini-geometry';

import { DEFAULT_CHROME_FADE, DEFAULT_MINI_FADE, readFade, type ChromeFade } from './chrome-fade';
import { parseRect } from './crop-geometry';
import { t } from './i18n.svelte';
import { latest, type Attempt } from './latest';
import { showOsd } from './osd.svelte';
import { IS_MAC } from './platform';
import { windowTransition } from './window-transition';
import { player } from './player.svelte';
import {
  decodedShape,
  fitWindow,
  floorForShape,
  minForShape,
  PINCH_CHOICES,
  pictureShape,
  pinchResizes,
  placeAround,
  shapeFits,
  shapeKey,
  shapeToggled,
  videoPixel,
  type PinchAction,
  type Rect,
  type Size,
} from './window-fit';
import { openingFrame } from './onboarding-size';
import { WINDOW_PREFS_KEY, guestStep } from './window-stored';

export { PINCH_CHOICES, type PinchAction };

/// Minimum window size in LOGICAL pixels, the same as `minWidth` and `minHeight` in app/sk.config.json: they cannot
/// be read back from the window, and fitting to the video has to respect them itself. Changed together.
const MIN_WINDOW_W = 480;
const MIN_WINDOW_H = 320;
/// The minimum width for an upright picture on a screen too low for it at `MIN_WINDOW_W` (`minForShape`).
const NARROW_WINDOW_W = 320;

/// Margin between a fitted window and the edge of the work area, in logical pixels.
const SCREEN_PADDING = 24;

/// Bumped when a default changes in a way that must reach existing installs: every payload carries every field, so
/// a value written under an older version may be the default of its day and not a choice. `remember` is read from 2
/// on, `fitToVideo` from 3.
const PREFS_VERSION = 3;

/**
 * When the controls hide themselves after the pointer stops. `never` means never, fullscreen included.
 *
 * The mini player counts as fullscreen here: it has no bar to leave in place, only controls drawn over a small
 * picture that is watched while the pointer is busy elsewhere.
 */
export type AutoHide = 'always' | 'fullscreen' | 'never';
export const AUTO_HIDE_CHOICES: AutoHide[] = ['always', 'fullscreen', 'never'];

/**
 * How long the pointer has to rest before the controls (and, with them, the cursor) go, in milliseconds. `0` is "at
 * once", but not a zero timer: `pokeUi` floors it (`STOP_MS`).
 */
export const HIDE_DELAY_CHOICES = [0, 800, 1200, 2000, 3000, 5000] as const;
export type HideDelay = (typeof HIDE_DELAY_CHOICES)[number];

/**
 * When the cursor hides, asked separately from the controls:
 *
 * - `controls`: exactly when the chrome does, so it follows `autoHide`.
 * - `always`: on the same idle timer whether or not the chrome may fade, but never while the pointer rests on a
 *   bar, a dialog is open or the seekbar is held.
 * - `never`: the cursor stays.
 */
export type CursorHide = 'controls' | 'always' | 'never';
export const CURSOR_HIDE_CHOICES: CursorHide[] = ['controls', 'always', 'never'];

/**
 * What the window does when a picture arrives: left as it is, given the picture's shape at its own area, or given
 * the picture's own size. One choice over two stored fields; the hold follows `fitToVideo` alone.
 */
export type WindowFit = 'free' | 'shape' | 'size';
export const WINDOW_FIT_CHOICES: WindowFit[] = ['free', 'shape', 'size'];


class WindowPrefs {
  /// Remember the geometry between runs.
  remember = $state(false);
  /// The window takes the picture's shape when a file opens and keeps it while it is resized by hand
  /// (`initWindowShape`).
  fitToVideo = $state(true);
  /// A new picture opens the window at its own size (100 %, shrunk into the screen) rather than at the window's
  /// area. Only ever true with `fitToVideo` (`WindowFit`).
  videoSize = $state(false);
  alwaysOnTop = $state(false);
  /// Magnetic edges for the mini window.
  snapMini = $state(true);
  autoHide = $state<AutoHide>('always');
  hideDelay = $state<HideDelay>(1200);
  fade = $state<ChromeFade>(DEFAULT_CHROME_FADE);
  miniFade = $state<ChromeFade>(DEFAULT_MINI_FADE);
  cursorHide = $state<CursorHide>('controls');
  /// macOS only.
  pinch = $state<PinchAction>('resize');
  clicks = $state<VideoClicks>({ ...DEFAULT_CLICKS });
  /// Windows: whether going in and out of fullscreen goes through black (the veil in chrome.svelte.ts),
  /// which hides a stretched frame and the controls jumping for a moment.
  fsMask = $state(true);
  /// macOS, a host that offers the choice (`windowTransition.fsSpace`): whether fullscreen is a Space of the
  /// window's own. Off by default: entering one freezes the picture for a moment, and nothing in the app can
  /// prevent that.
  fsSpace = $state(false);
  /// Whether the pause key raises the controls.
  pauseShowsBar = $state(true);
  /// Whether a file opened (at launch, from the start screen, a drop, the Open dialog) brings the controls up for
  /// the hide delay (`OpenQuiet` in hide-countdown.ts).
  barOnOpen = $state(false);
  geometry = $state<{ x: number; y: number; w: number; h: number } | null>(null);
  /// The mini player's own size when it was last left, CSS px.
  miniSize = $state<{ w: number; h: number } | null>(null);
}

export const windowPrefs = new WindowPrefs();

// ---- Mini player ----------------------------------------------------------
//
// A small always-on-top window with the chrome out of the way: the player's own window, not a system
// picture-in-picture.

/// Where the window came from, to put it back on the way out: the frame (`outerPosition` and `outerSize`) and the
/// content inside it. In CSS px, or a mini player moved to a display of another scale would come back elsewhere.
let beforeMini: {
  frame: MiniFrame;
  inner: Size;
  onTop: boolean;
} | null = null;

class MiniState {
  on = $state(false);
  /// The edge of the screen it is put away past: the window is the small tab then (`MiniTab.svelte`).
  stashed = $state<Side | null>(null);

  /// Over: the window is its own again.
  end() {
    this.on = false;
    this.stashed = null;
    clearInterval(stashWatch);
    backAfterRestore = snapAhead = shapeAfterSnap = false;
  }
}
export const mini = new MiniState();

/**
 * What the interface does while the window changes into the mini player and back, filled in by chrome.svelte.ts,
 * which imports this module. `entering` and `leaving` come before the window moves (`entering` before `mini.on`
 * flips, in the turn the frame is asked for); `left` with the full layout, in the turn its frame is asked for;
 * `settled` once the window has its frame, either way.
 */
export const miniUi = {
  entering: () => {},
  leaving: () => {},
  left: () => {},
  settled: () => {},
};

/// A way in or out of the mini player, until it ends: what it sets is not a viewer's move (no snap to an edge).
let miniSwitch: Promise<void> | null = null;

/**
 * Float over *other applications'* fullscreen Spaces (macOS only): a floating level only puts the window above the
 * others on its own Space. The window becomes a panel for the duration. A failure is not fatal to the mode.
 */
async function floatOverFullscreen(on: boolean) {
  if (!IS_MAC) return;
  try {
    await windowFloatOverFullscreen({ on });
  } catch (e) {
    console.warn('float over fullscreen failed:', e);
  }
}

/**
 * Shrink to a corner, or come back, in the same four steps:
 *
 * 1. The limits that would refit the window go first, at the size it has: the shape let go (`windowShapeLock` 0),
 *    and on the way in the minimum lowered. Skathi fits a window to a limit when the limit changes (KNOWN-ISSUES
 *    76).
 * 2. The frame, in one call, and in the same turn the layout of the mode it lands in (`mini.on`): the first page
 *    frame at the new size is that mode's (KNOWN-ISSUES 78).
 * 3. Only once the window has that frame, the level and the Spaces. On a Mac they swap the window for a panel of
 *    Skathi's and back, which takes the frame the other one has at that moment. From the context menu the swap goes
 *    first (`POPUP_GONE_MS`).
 * 4. The window's own minimum, and the picture's shape held again (the shape's effect, which waits for `leaving`).
 *
 * A rejected window call leaves the mode as it was, or on the way out leaves it anyway: a full window is better
 * than a stuck mini one.
 */
export async function toggleMini() {
  // A second press while one way runs waits for that way, and does not start the other.
  if (miniSwitch) return miniSwitch;
  const win = mainWindow;
  // This supersedes a snap in flight.
  glideSeq++;
  clearTimeout(snapTimer);
  // The minimum is about to be written from here, whichever way this goes.
  holding = '';
  // Whether this application has the keyboard, read before anything moves; given to the window the player ends in
  // once the way's swap has landed (macOS).
  const keys = windowPlayerKeys('begin');
  // Being put away, or on its way back: that ends first.
  const go = () => (mini.on ? leaveMini(win) : enterMini(win));
  const way = stashWay ? stashWay.then(go) : go();
  const over = (keys ? way.then(swapLanded).then(() => void windowPlayerKeys('end')) : way).finally(() => {
    miniSwitch = null;
    if (leaving === over) leaving = null;
    windowRole(mini.on ? 'mini' : 'window');
  });
  miniSwitch = over;
  leaving = over;
  return over;
}

/// The way into or out of the mini player now under way, settled once its window swap has landed; null at rest. For
/// what has to act on the window the player ends in.
export function miniWay(): Promise<void> | null {
  return miniSwitch;
}

/// How long a menu's window is still being taken away after it closes. Until it is, the window it belonged to shows
/// no change of its own frame (macOS, measured: 400 ms), while a window ordered in shows at once: a way started
/// from the menu swaps the window first and sets the frame on the one ordered in.
const POPUP_GONE_MS = 600;

/// Until the window has the size `to` (physical px, the frame's, within 2), up to 30 frames, and one frame more for
/// the page's first frame at that size to be presented. Read from the page's viewport: the window's bounds answer
/// the size asked for before the window has it. `chrome` is what the frame has outside the viewport, measured
/// before the change.
async function frameLanded(win: MainWindow, to: { w: number; h: number }, chrome: { w: number; h: number }) {
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  for (let i = 0; i < 30; i++) {
    const now = await win.innerSize();
    if (Math.abs(now.width + chrome.w - to.w) <= 2 && Math.abs(now.height + chrome.h - to.h) <= 2) break;
    await frame();
  }
  await frame();
}

/// The rest of a way at once, where something cut it short: the host answers with the frame asked for all the same,
/// and the window would stay small at the screen's edge.
async function finishWay(win: MainWindow, to: { x: number; y: number; w: number; h: number }) {
  const now = await win.outerSize();
  if (Math.abs(now.width - to.w) <= 2 && Math.abs(now.height - to.h) <= 2) return;
  if ((await win.isFullscreen()) || (await win.isMaximized())) return;
  await windowFrameGlide({ x: to.x, y: to.y, width: to.w, height: to.h, ms: 0 }).catch(() => false);
}

/// Two page frames: Skathi swaps its panel in or out at its next commit, not in the call, and a way animated
/// meanwhile runs in the window the page has just left (the picture black for all of it).
async function swapLanded() {
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
}

/// How long the window takes to go into the corner and back where the host animates it (`windowMorph`).
const MINI_MORPH_MS = 220;

/// What the frame has outside the page's viewport: Windows' invisible border, as the host reads it (`windowBorder`)
/// or outer less inner, which rounding can put a pixel off (KNOWN-ISSUES 109). Nothing on a Mac, where the viewport
/// can lag a change of size and read as a negative border; `always` measures it there too (`measure`).
function chromeOf(outer: PhysicalSize, inner: PhysicalSize, always = false): { w: number; h: number } {
  if (IS_MAC && !always) return { w: 0, h: 0 };
  return windowBorder() ?? { w: outer.width - inner.width, h: outer.height - inner.height };
}

/// The window was fitted under `NARROW_WINDOW_W` and may still be narrower than `MIN_WINDOW_W`. The platform grows a
/// window that is under a new minimum, from its corner, so the narrow one stands between files, without a hold and
/// through the mini player, until a fit to a wider shape has landed or the start screen has the window (`widen`).
let narrow = false;

/// The window's minimum with no shape held, in logical pixels.
function freeMin(): Size {
  return { w: narrow ? NARROW_WINDOW_W : MIN_WINDOW_W, h: MIN_WINDOW_H };
}

/// The window's minimum for a picture of `shape`, in physical pixels as `room` is.
function minIn(shape: Size, dpr: number, room: Size | null): Size {
  return minForShape(shape, { w: MIN_WINDOW_W * dpr, h: MIN_WINDOW_H * dpr }, NARROW_WINDOW_W * dpr, room);
}

/**
 * The frame the way out goes to, at the picture's shape when that is held and changed in the mini player: the same
 * area as `fitToShape` would keep, around the frame's center, inside the work area. Marked as fitted, so the
 * shape's effect has nothing to do after. Physical px; `chrome` is the frame around the content (`chromeOf`).
 */
function backAtShape(back: MiniFrame, dpr: number, area: Rect | null, chrome: { w: number; h: number }): MiniFrame {
  const shape = windowPrefs.fitToVideo && !windowPrefs.videoSize ? currentShape() : null;
  if (!shape || fitKey(shape) === fittedFor) return back;
  const pad = SCREEN_PADDING * dpr;
  const room = area ? { w: area.w - pad * 2 - chrome.w, h: area.h - pad * 2 - chrome.h } : null;
  const inner = { w: back.w - chrome.w, h: back.h - chrome.h };
  const untouched = lastFit !== null && Math.abs(inner.w - lastFit.w) <= 2 && Math.abs(inner.h - lastFit.h) <= 2;
  const wanted = untouched && lastFit ? lastFit.area : inner.w * inner.h;
  const fit = fitWindow({ shape, area: wanted, min: minIn(shape, dpr, room), room, heldRounding: windowFitLocked() });
  narrow = fit.held && fit.w < MIN_WINDOW_W * dpr;
  const to = placeAround({ x: back.x, y: back.y, w: back.w, h: back.h }, { w: fit.w + chrome.w, h: fit.h + chrome.h }, area, pad);
  lastFit = { w: fit.w, h: fit.h, area: wanted };
  fittedFor = fitKey(shape);
  return to;
}

async function leaveMini(win: MainWindow) {
  const back = beforeMini;
  const fromTab = mini.stashed !== null;
  // A drag of the mini player still held ends here, or it would go on with the full window (mini_drag.m).
  if (IS_MAC) windowRole('window');
  miniUi.leaving();
  try {
    const [dpr, now, outer] = await Promise.all([win.scaleFactor(), win.innerSize(), win.outerSize()]);
    const chrome = chromeOf(outer, now);
    // The mini player's own size, for the next time: the content's, as it is opened at. The outer one has Windows'
    // invisible border too and would grow at every round trip.
    windowPrefs.miniSize = mini.stashed && stashedFrom ? stashedFrom : { w: now.width / dpr, h: now.height / dpr };
    saveWindowPrefs();
    await pictureFills(false);
    if (back) {
      // The frame it left, as one change: the content's size is read in whole CSS pixels, and the frame's set as
      // the content's grows by the invisible border. Whole on the screen it comes back to (`fitFrame`).
      const mon = await currentMonitor().catch(() => null);
      const wa = mon?.workArea;
      const area = wa ? { x: wa.position.x, y: wa.position.y, w: wa.size.width, h: wa.size.height } : null;
      const kept = toPhysical(back.frame, dpr);
      const to = backAtShape(area ? fitFrame(kept, area) : kept, dpr, area, chrome);
      const fromMenu = popupClosedAgo() < POPUP_GONE_MS;
      await windowShapeLock({ width: 0, height: 0 });
      if (fromMenu) {
        await fromPanel(win, back.onTop);
        await swapLanded();
      }
      const out = () => {
        beforeMini = null;
        mini.end();
        miniUi.left();
      };
      // The picture is held and the page hidden meanwhile (`windowMorph`); the full layout is laid out out of sight
      // and shown with the frame it is for.
      const morphed = await windowMorph({
        x: to.x, y: to.y, width: to.w, height: to.h, ms: calm() ? 0 : MINI_MORPH_MS, grow: true, started: out,
        // From the tab the picture grows out of its narrow shape.
        ...(fromTab ? { ease: 'back' as const } : {}),
      }).catch(() => null);
      if (morphed) {
        const end = { x: morphed.x, y: morphed.y, w: morphed.width, h: morphed.height };
        await frameLanded(win, end, chrome);
        await finishWay(win, end);
      } else {
        const landed = await windowFrameGlide({ x: to.x, y: to.y, width: to.w, height: to.h, ms: 0 }).catch(() => false);
        out();
        if (!landed) {
          await win.setSize(new PhysicalSize(Math.round(back.inner.w * dpr), Math.round(back.inner.h * dpr)));
          await win.setPosition(new PhysicalPosition(to.x, to.y));
        }
        await frameLanded(win, to, chrome);
      }
      if (!fromMenu) await fromPanel(win, back.onTop);
    } else {
      mini.end();
      miniUi.left();
      await floatOverFullscreen(false);
    }
    // Logical, as sk.config.json states it: physical would be half of it on a Retina screen.
    await win.setMinSize(new LogicalSize(freeMin().w, freeMin().h));
  } catch (e) {
    // Leave the mode anyway: a small window with the full chrome can be resized by hand.
    console.warn('leaving mini failed:', e);
    mini.end();
    miniUi.left();
  }
  beforeMini = null;
  miniUi.settled();
}

/// Off other apps' Spaces, then the level the window had: the first swaps the panel back.
async function fromPanel(win: MainWindow, onTop: boolean) {
  await floatOverFullscreen(false);
  await win.setAlwaysOnTop(onTop);
}

/// Always on top, then over other apps' Spaces, which only decides where a window already on top may appear.
async function toPanel(win: MainWindow) {
  await win.setAlwaysOnTop(true);
  await floatOverFullscreen(true);
}

async function enterMini(win: MainWindow) {
  miniUi.entering();
  try {
    // A fullscreen window that "shrinks" stays fullscreen. The frame kept is read once the way out is over: read at
    // once, it is the screen's.
    if (await win.isFullscreen()) {
      await win.setFullscreen(false);
      await windowOwnAgain(win);
    }

    const [pos, size, inner, dpr, mon] = await Promise.all([
      win.outerPosition(),
      win.outerSize(),
      win.innerSize(),
      win.scaleFactor(),
      currentMonitor(),
    ]);
    const shape = currentShape();
    const aspect =
      shape && shape.w > 0 && shape.h > 0
        ? shape.w / shape.h
        : player.videoW > 0 && player.videoH > 0
          ? player.videoW / player.videoH
          : 16 / 9;
    const work = mon?.workArea
      ? { w: mon.workArea.size.width / dpr, h: mon.workArea.size.height / dpr }
      : { w: Infinity, h: Infinity };
    const box = miniSize(windowPrefs.miniSize, aspect, work);
    // At the picture's shape exactly when it is held, so that holding it again in the mini player finds nothing to
    // fit: a pixel of rounding would grow the window after it landed.
    const w = Math.round(box.w * dpr);
    const h = windowPrefs.fitToVideo && shape ? Math.round((box.w / aspect) * dpr) : Math.round(box.h * dpr);
    // `w` and `h` are the content's; the frame asked for has what is outside the content too.
    const chrome = chromeOf(size, inner);
    // Bottom-right of the work area, counted by the frame, as the edge snap counts it (`settleMini`), or the snap
    // would glide it the invisible border's width right after.
    const pad = Math.round(SCREEN_PADDING * dpr);
    const area = mon?.workArea;
    const x = area ? area.position.x + area.size.width - w - chrome.w - pad : pos.x;
    const y = area ? area.position.y + area.size.height - h - chrome.h - pad : pos.y;

    const fromMenu = popupClosedAgo() < POPUP_GONE_MS;
    await windowShapeLock({ width: 0, height: 0 });
    await win.setMinSize(new LogicalSize(MINI_MIN_W, MINI_MIN_H));
    if (fromMenu) {
      await toPanel(win);
      await swapLanded();
    }
    beforeMini = {
      frame: toLogical({ x: pos.x, y: pos.y, w: size.width, h: size.height }, dpr),
      inner: { w: inner.width / dpr, h: inner.height / dpr },
      onTop: windowPrefs.alwaysOnTop,
    };
    // The corner of the screen it is on, which the host finds in its own coordinates (`corner`).
    const morphed = await windowMorph({
      x, y, width: w + chrome.w, height: h + chrome.h, ms: calm() ? 0 : MINI_MORPH_MS, corner: true, pad: SCREEN_PADDING,
      started: () => {
        mini.on = true;
      },
    }).catch(() => null);
    if (morphed) {
      await frameLanded(win, { w: morphed.width, h: morphed.height }, chrome);
    } else {
      const landed = await windowFrameGlide({ x, y, width: w + chrome.w, height: h + chrome.h, ms: 0 }).catch(() => false);
      mini.on = true;
      if (!landed) {
        await win.setSize(new PhysicalSize(w, h));
        await win.setPosition(new PhysicalPosition(x, y));
      }
      await frameLanded(win, { w: w + chrome.w, h: h + chrome.h }, chrome);
      // Whole inside the work area, whatever the frame call made of it.
      await keepMiniInside(win);
    }
    if (!fromMenu) await toPanel(win);
  } catch (e) {
    console.warn('entering mini failed:', e);
    if (!mini.on) {
      // Undo what may already have landed, so an ordinary window is not left resizable down to nothing.
      try {
        await win.setMinSize(new LogicalSize(freeMin().w, freeMin().h));
      } catch {
        // nothing further to do
      }
      miniUi.left();
    }
  }
  miniUi.settled();
}

/// The mini player moved whole into the work area of its screen, at once, if any of it is past an edge.
async function keepMiniInside(win: MainWindow) {
  const [mon, pos, size] = await Promise.all([currentMonitor().catch(() => null), win.outerPosition(), win.outerSize()]);
  const wa = mon?.workArea;
  if (!wa) return;
  const area = { x: wa.position.x, y: wa.position.y, w: wa.size.width, h: wa.size.height };
  const to = insideArea({ x: pos.x, y: pos.y, w: size.width, h: size.height }, area);
  if (to.x === pos.x && to.y === pos.y && to.w === size.width && to.h === size.height) return;
  await windowFrameGlide({ x: to.x, y: to.y, width: to.w, height: to.h, ms: 0 }).catch(() => false);
}

/// How close to a resting place, in logical pixels, the window is taken the rest of the way.
const SNAP_DIST = 56;

/// How often the mouse button is asked about once the window stops moving. A native drag runs the system's own loop
/// and never tells the page it has ended, and a hand may pause mid-drag: so the snap waits until the button is up.
/// A move with no button behind it finds it up on the first ask.
const SNAP_POLL_MS = 60;

/// How long the glide to a resting place takes.
const GLIDE_MS = 190;

let snapTimer: ReturnType<typeof setTimeout> | undefined;
/// From a move of the mini player to the look at where it was let go. The next film's shape waits for that look
/// (`holdShape`): its way clamps into the work area, and would take the place of a drop past the edge.
let snapAhead = false;
let shapeAfterSnap = false;
/// Bumped by anything that takes over the window's position: a glide in flight then gives up.
let glideSeq = 0;

/**
 * Move the window over time: one placement per frame, driven by elapsed time, so a slow round trip stretches the
 * steps and not the animation.
 */
async function glideTo(place: (to: PhysicalPosition) => Promise<void>, fromX: number, fromY: number, x: number, y: number) {
  const dx = x - fromX;
  const dy = y - fromY;
  // Under a few pixels the animation is invisible while the round trips are not.
  if (Math.hypot(dx, dy) < 3) {
    await place(new PhysicalPosition(x, y));
    return;
  }
  const seq = ++glideSeq;
  const start = performance.now();
  for (;;) {
    await new Promise((r) => requestAnimationFrame(r));
    if (seq !== glideSeq) return;
    const t = Math.min(1, (performance.now() - start) / GLIDE_MS);
    const k = 1 - (1 - t) ** 3;
    await place(
      new PhysicalPosition(Math.round(fromX + dx * k), Math.round(fromY + dy * k)),
    );
    if (t >= 1) return;
  }
}

/// A live resize (an edge, a pinch) under way, as the host reports it (boot.ts).
let liveResize = false;

/// The host's report of a live resize. A pinch holds no mouse button, so the snap would take its first pause for
/// the end and fight the gesture: it waits for the end, and then looks once, as after a drag.
export function miniLiveResize(on: boolean) {
  liveResize = on;
  if (on) {
    // A snap waiting to look, and a glide already under way: the gesture has the window now.
    clearTimeout(snapTimer);
    glideSeq++;
  } else scheduleMiniSnap();
}

/// Called for every move event; the work happens once the window has been let go.
export function scheduleMiniSnap() {
  if (!mini.on || miniSwitch || liveResize) return;
  snapAhead = true;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => void snapOnRelease(), SNAP_POLL_MS);
}

async function snapOnRelease() {
  // A failed ask counts as released.
  const held = await primaryButtonDown().catch(() => false);
  if (held) {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => void snapOnRelease(), SNAP_POLL_MS);
    return;
  }
  await settleMini();
  snapAhead = false;
  if (shapeAfterSnap) {
    shapeAfterSnap = false;
    scheduleShape();
  }
}

/// The mini player, its screen and its resting places, in physical pixels; `border` is the invisible one Windows
/// has around the picture (`size` and `pos` are the frame's). Null without a screen to settle on.
async function miniPlace(win: MainWindow) {
  const [mon, dpr, pos, size, inner] = await Promise.all([currentMonitor(), win.scaleFactor(), win.outerPosition(), win.outerSize(), win.innerSize()]);
  if (!mon?.workArea) return null;
  const { position, size: work } = mon.workArea;
  const border = chromeOf(size, inner);
  const area: MiniFrame = { x: position.x, y: position.y, w: work.width, h: work.height };
  /// The picture's own frame, and the screen, in CSS px.
  const picture = toLogical({ x: pos.x + border.w / 2, y: pos.y, w: size.width - border.w, h: size.height - border.h }, dpr);
  const screen = toLogical(area, dpr);
  /// The window's frame for a picture's, physical.
  const frameOf = (f: MiniFrame): MiniFrame => {
    const p = toPhysical(f, dpr);
    return { x: p.x - Math.round(border.w / 2), y: p.y, w: p.w + border.w, h: p.h + border.h };
  };
  return { dpr, pos, size, area, border, picture, screen, frameOf };
}

/**
 * Where the mini player stays once it is let go of: put away past the edge it was dragged over (`stashSide`), or
 * pulled to the nearest edge, and never left hanging off one: it has no title bar to grab it back by. The axes are
 * independent. With "snap to edges" off it is only ever put away.
 */
async function settleMini() {
  // Not while a way in or out moves the window, nor while it is being put away or comes back: the full-size window
  // would be taken for the mini player.
  if (!mini.on || miniSwitch || stashWay || liveResize) return;
  try {
    const win = mainWindow;
    // Nor while minimized: Windows moves a minimized window to (-32000, -32000), which the clamp below would turn
    // into the work area's top-left corner. The restore is a move too, and snaps from where the window really is.
    if (await win.isMinimized()) return;
    const at = await miniPlace(win);
    // A live resize or a way may have begun while the window was read.
    if (!at || !mini.on || miniSwitch || stashWay || liveResize) return;
    const { pos, size, area } = at;
    const was = mini.stashed;
    const side = stashSide(at.picture, at.screen, windowOpenEdges(), was);
    if (was && backAfterRestore) return void (await unstashMini());
    if (side) {
      if (await stashMini(win, side, at)) return;
    } else if (was) return void (await unstashMini());
    if (!mini.on || miniSwitch || !windowPrefs.snapMini) return;

    const pad = Math.round(SCREEN_PADDING * at.dpr);
    const snap = SNAP_DIST * at.dpr;
    const rest = {
      left: area.x + pad,
      right: area.x + area.w - size.width - pad,
      top: area.y + pad,
      bottom: area.y + area.h - size.height - pad,
    };
    let { x, y } = pos;
    if (Math.abs(x - rest.left) < snap) x = rest.left;
    else if (Math.abs(x - rest.right) < snap) x = rest.right;
    if (Math.abs(y - rest.top) < snap) y = rest.top;
    else if (Math.abs(y - rest.bottom) < snap) y = rest.bottom;

    // Fully inside the work area, with no margin of its own: one here would put every position near an edge out of
    // reach.
    ({ x, y } = insideArea({ x, y, w: size.width, h: size.height }, area));

    // Each step of the glide schedules another pass; the last one finds nothing to do. Not if a live resize began
    // while the window was read.
    if ((x !== pos.x || y !== pos.y) && !liveResize) await glideTo((to) => win.setPosition(to), pos.x, pos.y, x, y);
  } catch (e) {
    console.warn('mini snap failed:', e);
  }
}

// ---- Put away past an edge ----

/// The mini player being put away or on its way back; null at rest. The ways in and out wait for it.
let stashWay: Promise<void> | null = null;
/// The size it had, CSS px, for the way back.
let stashedFrom: Size | null = null;
/// The size the window took as the tab, physical px, the frame's.
let tabSize: { width: number; height: number } | null = null;
let tabMissed = false;
/// mpv's `keepaspect` from before the tab; null while there is none.
let aspectBefore: string | null = null;
const STASH_MS = 200;
/// How often a tab at rest looks whether its edge is still there: a screen connected beside it, or a smaller
/// resolution, moves no window and tells the page nothing.
const STASH_WATCH_MS = 2000;
let stashWatch: ReturnType<typeof setInterval> | undefined;
/// Asked back while minimized, where it has no place to come back from (Windows): `settleMini` does it on the restore.
let backAfterRestore = false;

type MiniPlace = NonNullable<Awaited<ReturnType<typeof miniPlace>>>;

/** The whole frame over the tab's window, for the tab to show the colors of all of it, and back. */
async function pictureFills(on: boolean) {
  if (on === (aspectBefore !== null)) return;
  const set = on ? 'no' : aspectBefore!;
  aspectBefore = on ? (await getProperty('keepaspect', 'string').catch(() => null)) || 'yes' : null;
  await command('set', ['keepaspect', set]).catch(() => {});
}

function stashRun(work: () => Promise<void>): Promise<void> {
  const way = work()
    .catch((e) => console.warn('mini stash failed:', e))
    .finally(() => {
      stashWay = null;
      if (mini.on) miniUi.settled();
      clearInterval(stashWatch);
      if (mini.stashed) stashWatch = setInterval(scheduleMiniSnap, STASH_WATCH_MS);
      // The minimum and the shape's hold belong to the mini player at its own size (`holdShape`).
      else if (mini.on) scheduleShape();
    });
  stashWay = way;
  return way;
}

/**
 * Put away past `side`: the window shrinks into the tab there as one change of its frame (`windowMorph`, which
 * alone may end past the screen's edge), or the tab, moved along the edge, goes back to it. False where the host
 * cannot: the mini player is then kept on the screen.
 */
async function stashMini(win: MainWindow, side: Side, at: MiniPlace): Promise<boolean> {
  const to = at.frameOf(tabFrame(at.picture.y + at.picture.h / 2, at.screen, side));
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
    // By the size the window took as the tab, whatever was asked: one the system keeps wider would shrink again at
    // every look.
  if (mini.stashed && tabSize && near(at.size.width, tabSize.width) && near(at.size.height, tabSize.height)) {
    mini.stashed = side;
    if (near(at.pos.x, to.x) && near(at.pos.y, to.y)) return true;
    await stashRun(() => glideTo(async (p) => windowPlace(p), at.pos.x, at.pos.y, to.x, to.y));
    return true;
  }
  let done = false;
  // A miss counts against this tab's next try, not another's.
  if (!mini.stashed) tabMissed = false;
  await stashRun(async () => {
    miniUi.entering();
    // Anything the shape still had under way would hold the tab to the picture's shape.
    shapeRuns.begin();
    holding = '';
    await windowShapeLock({ width: 0, height: 0 });
    shapeLocked = false;
    await win.setMinSize(new LogicalSize(TAB_BOX.w, TAB_BOX.h));
    const from = { w: at.picture.w, h: at.picture.h };
    windowRole('tab');
    // Before the way, or the bars of a narrow window are seen: over a window of the film's own shape it changes
    // nothing.
    await pictureFills(true);
    await swapLanded();
    const morphed = await windowMorph({
      x: to.x, y: to.y, width: to.w, height: to.h, ms: calm() ? 1 : STASH_MS, ease: 'past',
      started: () => {
        if (!mini.stashed) stashedFrom = from;
        mini.stashed = side;
      },
    }).catch(() => null);
    if (!morphed) {
      windowRole('mini');
      return void (await pictureFills(false));
    }
    done = true;
    await frameLanded(win, { w: morphed.width, h: morphed.height }, at.border);
    const landed = await win.outerSize();
    const hit = near(landed.width, morphed.width) && near(landed.height, morphed.height);
    // Missed once, the way may have been cut short, and the next look takes it again; twice, it is the size the
    // system lets it have.
    tabSize = hit || tabMissed ? landed : null;
    tabMissed = !hit;
  });
  return done;
}

/**
 * The mini player back from past the edge, beside it or where its tab was pulled to: the tab clicked or pulled off,
 * its edge gone, or something to show in it.
 */
export async function unstashMini() {
  // Being put away just now: once it is.
  if (stashWay) await stashWay;
  const side = mini.stashed;
  if (!side || !mini.on || miniSwitch || stashWay) return;
  backAfterRestore = await mainWindow.isMinimized().catch(() => false);
  if (backAfterRestore || mini.stashed !== side || miniSwitch || stashWay) return;
  await stashRun(async () => {
    // Back with its controls away, as at every change of the window's mode: the click on the tab, or the drag,
    // raised them.
    miniUi.entering();
    const win = mainWindow;
    const at = await miniPlace(win);
    if (!at) return;
    let size = stashedFrom ?? { w: at.picture.w, h: at.picture.h };
    // The film may have changed its shape meanwhile.
    const shape = windowPrefs.fitToVideo ? currentShape() : null;
    if (shape && Math.abs(shape.w / shape.h / (size.w / size.h) - 1) > 0.015) size = miniSize(size, shape.w / shape.h, at.screen);
    // Its place by the whole frame, the invisible border of Windows included, as the edge snap has it.
    const px = at.frameOf({ x: 0, y: 0, ...size });
    const outer = toLogical({ x: at.pos.x, y: at.pos.y, w: at.size.width, h: at.size.height }, at.dpr);
    const spot = toPhysical(backFrom(outer, { w: px.w / at.dpr, h: px.h / at.dpr }, at.screen, side, SCREEN_PADDING), at.dpr);
    const to = { x: spot.x, y: spot.y, w: px.w, h: px.h };
    const started = () => {
      mini.stashed = null;
    };
    const morphed = await windowMorph({ x: to.x, y: to.y, width: to.w, height: to.h, ms: calm() ? 1 : STASH_MS, ease: 'back', grow: true, started }).catch(() => null);
    if (!morphed) {
      started();
      await windowFrameGlide({ x: to.x, y: to.y, width: to.w, height: to.h, ms: 0 }).catch(() => false);
    }
    await frameLanded(win, to, at.border);
    await finishWay(win, to);
    await swapLanded();
    await pictureFills(false);
    windowRole('mini');
  });
}

/// Until the window is its own again after a way out of fullscreen, or 3 s.
async function windowOwnAgain(win: MainWindow) {
  await transitionSettled();
  for (let i = 0; i < 180 && ((await win.isFullscreen()) || fsOwnsSize()); i++) {
    await new Promise((r) => requestAnimationFrame(r));
  }
}

/// Leave mini if it is on: when the player goes back to the start screen (not between two files of a queue), where
/// the button that leaves it is not drawn.
export async function exitMini() {
  // One on its way in is not on yet.
  if (miniSwitch) await miniSwitch;
  if (mini.on) await toggleMini();
}

export function loadWindowPrefs() {
  try {
    const raw = localStorage.getItem(WINDOW_PREFS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Partial<WindowPrefs> & { v?: number };
    const v = typeof saved.v === 'number' ? saved.v : 0;
    // Each only from a payload written while its default was the one it has now (`PREFS_VERSION`).
    if (v >= 2 && typeof saved.remember === 'boolean') windowPrefs.remember = saved.remember;
    if (v >= 3 && typeof saved.fitToVideo === 'boolean') windowPrefs.fitToVideo = saved.fitToVideo;
    if (typeof saved.videoSize === 'boolean') {
      windowPrefs.videoSize = saved.videoSize && windowPrefs.fitToVideo;
    }
    if (typeof saved.alwaysOnTop === 'boolean') windowPrefs.alwaysOnTop = saved.alwaysOnTop;
    if (typeof saved.snapMini === 'boolean') windowPrefs.snapMini = saved.snapMini;
    if (saved.autoHide && AUTO_HIDE_CHOICES.includes(saved.autoHide)) windowPrefs.autoHide = saved.autoHide;
    const delay = HIDE_DELAY_CHOICES.find((d) => d === saved.hideDelay);
    // `!== undefined`, not truthiness: 0 is one of the choices.
    if (delay !== undefined) windowPrefs.hideDelay = delay;
    windowPrefs.fade = readFade(saved.fade, DEFAULT_CHROME_FADE);
    windowPrefs.miniFade = readFade(saved.miniFade, DEFAULT_MINI_FADE);
    if (saved.cursorHide && CURSOR_HIDE_CHOICES.includes(saved.cursorHide)) {
      windowPrefs.cursorHide = saved.cursorHide;
    }
    if (saved.pinch && PINCH_CHOICES.includes(saved.pinch)) windowPrefs.pinch = saved.pinch;
    // An older payload has a single `videoClick`, which `readClicks` reads as the two.
    windowPrefs.clicks = readClicks(saved as Record<string, unknown>);
    if (typeof saved.fsMask === 'boolean') windowPrefs.fsMask = saved.fsMask;
    if (typeof saved.fsSpace === 'boolean') windowPrefs.fsSpace = saved.fsSpace;
    windowTransition.fsSpace?.(windowPrefs.fsSpace);
    if (typeof saved.pauseShowsBar === 'boolean') windowPrefs.pauseShowsBar = saved.pauseShowsBar;
    if (typeof saved.barOnOpen === 'boolean') windowPrefs.barOnOpen = saved.barOnOpen;
    if (saved.geometry) windowPrefs.geometry = saved.geometry;
    const m = saved.miniSize;
    if (m && Number.isFinite(m.w) && Number.isFinite(m.h) && m.w > 0 && m.h > 0) windowPrefs.miniSize = { w: m.w, h: m.h };
  } catch {
    // corrupt entry — the defaults stay
  }
}

function saveWindowPrefs() {
  try {
    localStorage.setItem(
      WINDOW_PREFS_KEY,
      JSON.stringify({
        v: PREFS_VERSION,
        remember: windowPrefs.remember,
        fitToVideo: windowPrefs.fitToVideo,
        videoSize: windowPrefs.videoSize,
        alwaysOnTop: windowPrefs.alwaysOnTop,
        snapMini: windowPrefs.snapMini,
        autoHide: windowPrefs.autoHide,
        hideDelay: windowPrefs.hideDelay,
        fade: windowPrefs.fade,
        miniFade: windowPrefs.miniFade,
        cursorHide: windowPrefs.cursorHide,
        pinch: windowPrefs.pinch,
        clickOne: windowPrefs.clicks.one,
        clickTwo: windowPrefs.clicks.two,
        fsMask: windowPrefs.fsMask,
        fsSpace: windowPrefs.fsSpace,
        pauseShowsBar: windowPrefs.pauseShowsBar,
        barOnOpen: windowPrefs.barOnOpen,
        geometry: windowPrefs.geometry,
        miniSize: windowPrefs.miniSize,
      }),
    );
  } catch {
    // localStorage unavailable — not critical
  }
  syncMenuChecks();
}

/// The macOS menu bar check marks: the menu only displays this state.
export function syncMenuChecks() {
  if (!IS_MAC) return;
  void syncWindowMenu({
    remember: windowPrefs.remember,
    fitToVideo: windowPrefs.fitToVideo,
    videoSize: windowPrefs.videoSize,
    alwaysOnTop: windowPrefs.alwaysOnTop,
    snapMini: windowPrefs.snapMini,
  }).catch(() => {});
}

/// Save the current geometry, debounced from resize and move.
let geometrySaveTimer: ReturnType<typeof setTimeout> | undefined;

export function scheduleGeometrySave() {
  clearTimeout(geometrySaveTimer);
  geometrySaveTimer = setTimeout(() => void captureGeometry(), 400);
}

async function captureGeometry() {
  if (!windowPrefs.remember) return;
  try {
    const win = mainWindow;
    // Not a fullscreen or maximized window, which would come back monitor-sized with no maximized flag, nor a mini
    // one.
    if (mini.on || (await win.isFullscreen()) || (await win.isMaximized())) return;
    const pos = await win.outerPosition();
    const size = await win.outerSize();
    if (size.width < 100 || size.height < 100) return;
    // A height lent for onboarding's panel is not a size anybody chose.
    if (lent && sameSize({ w: size.width, h: size.height }, lent.to, 4)) return;
    windowPrefs.geometry = { x: pos.x, y: pos.y, w: size.width, h: size.height };
    saveWindowPrefs();
  } catch {
    // the window may be gone — not critical
  }
}

/// Restore the geometry before showing the window. Skathi keeps a frame inside the work area of the monitor nearest
/// it, so one stored on a monitor that is gone comes back on the nearest one.
export async function restoreGeometry() {
  // A window opened by another stands a step down and to the right of where the settings would put it (`guestStep`;
  // on Windows the shell did that already when a frame is stored, `placeAtStoredFrame`).
  const step = guestStep(guestIndex, window.devicePixelRatio);
  const stored = windowPrefs.remember ? windowPrefs.geometry : null;
  if (!stored) {
    if (guestIndex > 0) {
      try {
        const at = await mainWindow.outerPosition();
        await mainWindow.setPosition(new PhysicalPosition(at.x + step, at.y + step));
      } catch {
        // the window stays where it opened
      }
    }
    return;
  }
  const g = guestIndex > 0 ? { ...stored, x: stored.x + step, y: stored.y + step } : stored;
  try {
    const win = mainWindow;
    const [outer, inner, at] = await Promise.all([win.outerSize(), win.innerSize(), win.outerPosition()]);
    // What is remembered is the outer size and what is set is the content's. On Windows they differ by the
    // invisible border, or the window would grow by it at every start.
    const w = g.w - Math.max(0, outer.width - inner.width);
    const h = g.h - Math.max(0, outer.height - inner.height);
    // Windows: the shell put the window at this frame before the page's first frame (`placeAtStoredFrame`), so
    // nothing is written. The page's viewport may still be on its way to that size, and is waited for all the same.
    const near = (a: number, b: number) => Math.abs(a - b) <= 2;
    if (near(outer.width, g.w) && near(outer.height, g.h) && near(at.x, g.x) && near(at.y, g.y)) {
      await settleLayout(w, h);
      return;
    }
    await win.setSize(new PhysicalSize(w, h));
    await win.setPosition(new PhysicalPosition(g.x, g.y));
    await settleLayout(w, h);
  } catch {
    // did not work out — the window stays at its default position
  }
}

/**
 * Waits for the page to be laid out at the new window size: the resize reaches it asynchronously, and the window
 * would be shown with the layout of the size before.
 *
 * **Waited on with the `resize` event, never with animation frames**: a hidden window renders none, and the wait
 * would never end. A timer bounds it for a size that was already right or never comes.
 */
async function settleLayout(targetW: number, targetH: number, slackH = 48) {
  if (typeof window === 'undefined') return;
  const dpr = window.devicePixelRatio || 1;
  // With a tolerance: CSS pixels are rounded, and the outer size includes the frame.
  const settled = () =>
    Math.abs(window.innerWidth * dpr - targetW) <= 4 * dpr &&
    Math.abs(window.innerHeight * dpr - targetH) <= slackH * dpr;
  if (settled()) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
      resolve();
    };
    const onResize = () => {
      if (settled()) done();
    };
    const timer = setTimeout(done, 400);
    window.addEventListener('resize', onResize);
  });
}

// ---- The window's shape ---------------------------------------------------
// "Match video aspect ratio" is a standing constraint, not an event. `adoptShape` is the one place that keeps it,
// in an order that matters:
//
//   1. the window is **fitted** once per new shape (`fitToShape`), around its own center;
//   2. its **minimum** becomes the smallest size *of that shape*;
//   3. the platform is told to **hold** the shape while an edge is dragged (`windowShapeLock`).
//
// Maximizing, fullscreen and the system's snap layouts are left alone: each is a shape asked for by name.

/// The shape the picture had last, and for which file. `dwidth`/`dheight` are *unavailable* whenever the VO
/// reconfigures (on a torrent, every time playback stalls), so a shape only moves to a real value while the file is
/// the same; a new file starts with none, or an audio track would inherit the film's window.
let known: { path: string | null; shape: Size } | null = null;

function currentShape(): Size | null {
  // A size is not yet a picture: `force-window` gives the VO a 960×540 field of its own before the first frame and
  // for a file with no picture, and `dwidth`/`dheight` report that field, also while a resumed file decodes up to
  // its position. So the shape is the decoder's, with the crop applied here (`decodedShape`). A crop this cannot
  // read (a percentage from mpv.conf) leaves the VO's word, once the decoder has a frame.
  const crop = player.videoCrop ? parseRect(player.videoCrop) : null;
  const now =
    player.videoCrop && !crop
      ? player.sourceTransfer !== null
        ? pictureShape(player.videoW, player.videoH, player.voRotate)
        : null
      : decodedShape(player.decoded, crop);
  if (now) {
    known = { path: player.filePath, shape: now };
    return now;
  }
  return known && player.hasFile && known.path === player.filePath ? known.shape : null;
}

/// The shape the window was last fitted to. Fitting is once per shape: the next episode must not undo a size chosen
/// during the previous one. Written once a fit is past standing down and about to move the window: earlier, a fit
/// that stood down in fullscreen would count; later, a look while the window moves would start a second.
let fittedFor = '';

/// What `fittedFor` holds for a shape: the shape itself, which is the picture's size too, and which of the two fits
/// it got, so that turning "open at video size" on or off fits the picture on screen again.
function fitKey(shape: Size): string {
  return `${windowPrefs.videoSize ? 'native ' : ''}${shapeKey(shape)}`;
}

/// What the last fit left the window at, and the area it was aiming for. If the window is still that size the next
/// fit aims for the same area again: read from the window each time, one upright clip on a small screen would take
/// the area down for every film after it.
let lastFit: { w: number; h: number; area: number } | null = null;

class ShapeState {
  /// The window is on its way to a new frame, moved from here: the bars cannot follow it (`chrome.unsteady`).
  gliding = $state(false);
}

export const shapeState = new ShapeState();

/// How many fits are on their way to the size in `lastFit`. A fit that starts meanwhile aims for the same area as
/// the one it interrupts.
let fitsInFlight = 0;

/// The fit that moves the window now, until it has landed. Nothing else touches the frame, the minimum or the hold
/// before then: the platform fits the window to a hold the moment it is told one, from its top-left corner
/// (KNOWN-ISSUES 123), and the host ends a way at once when another is asked for.
let landing: Promise<void> | null = null;

async function fitLanded() {
  while (landing) await landing;
}

/// How long the window takes to get from one shape to the next.
const MORPH_MS = 240;

/// What the page knows and this module may not import.
export interface ShapeHooks {
  /// Fullscreen or maximized.
  sizeOwned: () => boolean;
  /// The start screen is up (the page's debounced flag, not `!hasFile`, which blinks between two entries of a
  /// playlist).
  resting: () => boolean;
  /// Fullscreen alone, for the pinch: `sizeOwned` also counts a maximized window (see `PinchMoment`).
  fullscreen?: () => boolean;
  /// Something fills the window that cannot be taken away for a resize: a dialog with its backdrop, the casting
  /// screen. Read by the pinch alone; a fit happens under those too.
  covered?: () => boolean;
  /// The picture is in its window, or will be in `ms`: a fit is about to move the window, or none was needed and it
  /// is zero. Said whatever the setting is; it lifts the dark between two files.
  settled?: (ms: number) => void;
  /// The shape `path`'s picture is expected to have before mpv has said (`rememberedShape` in history.svelte.ts). A
  /// guess: the window is taken to it while the dark is down, and the decoder's word corrects it.
  expected?: (path: string) => Size | null;
  /// `path`'s picture is shown at `shape`: kept for the next time it, or its neighbor, is opened.
  seen?: (path: string, shape: Size) => void;
}

let hooks: ShapeHooks = { sizeOwned: () => false, resting: () => true };

/// What the platform was last told, the shape held and the minimum, so that a run that changes neither costs no
/// round trip. Starts as the window is created. Emptied by anything else that writes the minimum.
let holding = holdKey(null, { w: MIN_WINDOW_W, h: MIN_WINDOW_H });

/// Whether the platform holds a shape now, whether or not the run that told it lived to write `holding`.
let shapeLocked = false;

function holdKey(held: Size | null, floor: Size): string {
  return `${held ? shapeKey(held) : 'free'} over ${shapeKey(floor)}`;
}

const shapeRuns = latest();

/// A margin before a look at the shape: a fit started on part of its values would be for a shape that never
/// existed. The decoder's `video-params/{dw,dh,rotate}` come as one batch (within 0.1 ms, measured on macOS), and
/// between files they go null first; what is left is events the page takes in more than one turn. Short, because
/// the new picture is already on screen in the old one's window (KNOWN-ISSUES 111). `FPUI_GLASS_SHAPE_SETTLE=<ms>`
/// (dev/open-timing.ts) sets it for a run.
let shapeSettleMs = 8;

export function setShapeSettle(ms: number) {
  shapeSettleMs = ms;
}

/// A fit may find the window still fullscreen while it is on its way out. Asked again this often, this many times:
/// the macOS animation is about 0.7 s.
const FIT_RETRY_MS = 250;
const FIT_RETRIES = 12;

let shapeTimer: ReturnType<typeof setTimeout> | undefined;

/// The way out of fullscreen (or of the mini player) while it lasts. A host with a queue of its own answers
/// `isFullscreen` with the state it is heading to, so a fit would measure the monitor-sized window on the first
/// frames of the exit.
let leaving: Promise<void> | null = null;
let wasFullscreen = false;

function noteFullscreen(on: boolean) {
  if (wasFullscreen && !on && windowTransition.settled) {
    const rest = windowTransition.settled().then(() => {
      if (leaving === rest) leaving = null;
    });
    leaving = rest;
  }
  wasFullscreen = on;
}

/**
 * Keep the window in the picture's shape for as long as the setting is on. A standing effect rather than a call on
 * `dwidth`: the 1 s sweep repairs a mirror without telling anyone (`resyncState` skips the `property` hook).
 */
export function initWindowShape(page: ShapeHooks) {
  hooks = page;
  $effect(() => {
    // Read for the dependency, all of them. Leaving a mode is when a fit that stood down gets its turn, and the
    // minimum is the mode's while mini is on.
    void windowPrefs.fitToVideo;
    void windowPrefs.videoSize;
    void currentShape();
    void page.resting();
    void page.sizeOwned();
    noteFullscreen(page.fullscreen?.() ?? false);
    void mini.on;
    scheduleShape();
    return () => clearTimeout(shapeTimer);
  });
  // What a pinch does, told to the native side whenever the answer changes (macOS): this half of the answer is the
  // shell's, and ⌥ on the event is read there.
  $effect(() => {
    if (!IS_MAC) return;
    const resize = pinchResizes({
      setting: windowPrefs.pinch,
      fullscreen: page.fullscreen?.() ?? page.sizeOwned(),
      resting: page.resting(),
      mini: mini.on,
      // Put away past an edge it has no size to change.
      covered: (page.covered?.() ?? false) || mini.stashed !== null,
    });
    // The mini player grows no larger by a pinch than `MINI_MAX_SHARE` of the screen each way, and one at an edge
    // keeps it, so a corner player stays in its corner.
    void windowPinchMode({ resize, maxShare: mini.on ? MINI_MAX_SHARE : 0, holdEdges: mini.on }).catch(() => {});
  });
}

/**
 * Something the window's shape depends on has changed; look again shortly. The state is read when the timer fires,
 * so the events of one file change are one look. Exported for the tests, which are compiled as a server build is
 * and have no effects.
 */
export function scheduleShape() {
  clearTimeout(shapeTimer);
  shapeTimer = setTimeout(() => {
    const resting = hooks.resting();
    // On the start screen the window is free: the next file is fitted even at the shape of the last one.
    if (resting) {
      fittedFor = '';
      aheadUntil = 0;
    }
    // A loan that could not be given back in fullscreen.
    if (lentDue && !hooks.sizeOwned()) void ungrowWindow();
    const picture = resting ? null : currentShape();
    if (picture && player.filePath) noteSeen(player.filePath, picture);
    // A file is open and its picture not known yet: a shape it is expected to have is fitted to now, under the
    // dark, rather than once the first frame has come (seconds, for a torrent).
    const guess = !picture && !resting && player.hasFile && player.filePath ? expectedFor(player.filePath) : null;
    if (guess) {
      void fitAhead(guess);
      return;
    }
    const fit = windowPrefs.fitToVideo ? picture : null;
    void adoptShape(fit, fit, picture !== null);
  }, shapeSettleMs);
}

/// The last shape told to `hooks.seen`, so that a look that finds the same picture again writes nothing.
let seenKey = '';

function noteSeen(path: string, shape: Size) {
  const key = `${path}\n${shapeKey(shape)}`;
  if (key === seenKey) return;
  seenKey = key;
  hooks.seen?.(path, shape);
}

/// The shape `path` is expected to have, where a fit to it would do something.
function expectedFor(path: string): Size | null {
  if (!windowPrefs.fitToVideo || mini.on || hooks.sizeOwned()) return null;
  const shape = hooks.expected?.(path) ?? null;
  return shape && fitKey(shape) !== fittedFor ? shape : null;
}

/// When a fit to an expected shape (`fitAhead`) is over. A picture that arrives sooner waits for it in the dark, or
/// the window would be seen on its way.
let aheadUntil = 0;

/**
 * Take the window to the shape its file is expected to have, before the decoder has said. Nothing is held and the
 * dark is not told: the picture does both when it comes (`adoptShape`).
 */
async function fitAhead(shape: Size) {
  const run = shapeRuns.begin();
  try {
    if (leaving) await leaving;
    if (run.stale) return;
    aheadUntil = performance.now() + (calm() ? 0 : MORPH_MS);
    const outcome = await fitToShape(shape, windowPrefs.videoSize ? 1 : null, run);
    if (outcome !== 'done') aheadUntil = 0;
  } catch (e) {
    console.warn('fitAhead failed:', e);
  }
}

/**
 * Open the window at the shape of what it was launched with: called before the window is first shown (`boot.ts`),
 * so that it appears at that shape. The shape comes from the file's header or from what was remembered. Answers
 * whether the window was changed.
 */
export async function openAtShape(shape: Size | null): Promise<boolean> {
  if (!shape || !windowPrefs.fitToVideo || mini.on || hooks.sizeOwned()) return false;
  const run = shapeRuns.begin();
  return (await fitToShape(shape, windowPrefs.videoSize ? 1 : null, run, false, true)) === 'done';
}

async function adoptShape(shape: Size | null, hold: Size | null, picture: boolean, tries = 0) {
  const run = shapeRuns.begin();
  try {
    if (leaving) await leaving;
    if (run.stale) return;
    let moving = false;
    let owed = false;
    if (shape && fitKey(shape) !== fittedFor) {
      const outcome = await fitToShape(shape, windowPrefs.videoSize ? 1 : null, run, true);
      if (run.stale) return;
      moving = outcome === 'done';
      owed = outcome === 'away' && !mini.on;
      // Stood down with nothing of ours owning the size: a transition is in flight. Anything else that stood it
      // down ends with this effect running again.
      if (outcome === 'away' && !mini.on && !hooks.sizeOwned() && tries < FIT_RETRIES) {
        shapeTimer = setTimeout(() => void adoptShape(shape, hold, picture, tries + 1), FIT_RETRY_MS);
      }
    }
    // A fit that moved the window has said so itself. A fit to the expected shape (`fitAhead`) may still be on its
    // way.
    if (picture && !moving) {
      hooks.settled?.(Math.max(0, Math.round(aheadUntil - performance.now())));
      aheadUntil = 0;
    }
    // Not over a window whose fit is still owed (fullscreen, maximized): the system would squeeze the window into
    // the shape on its way out, and the fit would keep that smaller area.
    if (owed) return;
    await holdShape(hold, run);
  } catch (e) {
    console.warn('adoptShape failed:', e);
  }
}

/// The window, its screen and what is left of one around the other, all in physical pixels.
async function measure(win: MainWindow) {
  // Together: the new picture waits in the old one's shape for as long as these reads take.
  const [mon, dpr, outer, inner, at] = await Promise.all([
    currentMonitor(),
    win.scaleFactor(),
    win.outerSize(),
    win.innerSize(),
    win.outerPosition(),
  ]);
  // Our chrome is drawn over the video and takes no height, but the window frame does.
  const frame = chromeOf(outer, inner, true);
  const now: Rect = { x: at.x, y: at.y, w: outer.width, h: outer.height };
  // workArea excludes the Dock and the taskbar.
  const pad = SCREEN_PADDING * dpr;
  const work = mon?.workArea;
  const area: Rect | null = work
    ? { x: work.position.x, y: work.position.y, w: work.size.width, h: work.size.height }
    : null;
  const room = area ? { w: area.w - pad * 2 - frame.w, h: area.h - pad * 2 - frame.h } : null;
  return { dpr, inner, now, frame, pad, area, room };
}

/**
 * Take the window to a frame, position and size as one change, over time. Where the host cannot, the two calls of
 * the window API are what is left: a jump, to the right place. A glide that something newer took over answers
 * `true`: the window is that one's to finish.
 */
/// The viewer asked the system for less motion.
function calm(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}

async function moveFrame(win: MainWindow, to: Rect, run: Attempt, ms = calm() ? 0 : MORPH_MS, ease?: 'out') {
  // The host steps the frame at the display's rate with the picture held, scaled with it and filling the window,
  // and the page hidden meanwhile (`windowMorph`); Skathi's glide costs a full layout per step. A fit eases out
  // (`ease`): its new film already stands beside bars in the old window, and an ease in would hold it there for its
  // first frames (KNOWN-ISSUES 112).
  if (ms > 0 && (await windowMorph({ x: to.x, y: to.y, width: to.w, height: to.h, ms, ease }).catch(() => null))) return;
  if (run.stale) return;
  const landed = await windowFrameGlide({
    x: to.x,
    y: to.y,
    width: to.w,
    height: to.h,
    ms,
  }).catch(() => false);
  if (landed || run.stale) return;
  await win.setSize(new PhysicalSize(to.w, to.h));
  await win.setPosition(new PhysicalPosition(to.x, to.y));
}

/** A frame of another height at once, and the page laid out at it (`inner`: its height there, physical px). */
async function setHeight(win: MainWindow, to: Rect, inner: number) {
  await moveFrame(win, to, { stale: false }, 0);
  await settleLayout(window.innerWidth * (window.devicePixelRatio || 1), inner, 2);
}

/**
 * The start screen needs the whole `MIN_WINDOW_W`: a narrower window is grown to it around its center. The next film
 * still aims for the area from before, the last fit's or the viewer's own: this size is nobody's choice.
 */
async function widen(win: MainWindow, run: Attempt) {
  const { dpr, now, inner, frame, pad, area } = await measure(win);
  if (run.stale) return;
  const w = Math.round(MIN_WINDOW_W * dpr);
  if (inner.width < w) {
    const ours = lastFit !== null && Math.abs(inner.width - lastFit.w) <= 2 && Math.abs(inner.height - lastFit.h) <= 2;
    if (shapeLocked) {
      await windowShapeLock({ width: 0, height: 0 });
      shapeLocked = false;
      holding = '';
      if (run.stale) return;
    }
    await moveFrame(win, placeAround(now, { w: w + frame.w, h: now.h }, area, pad), run, 0);
    lastFit = { w, h: inner.height, area: ours && lastFit ? lastFit.area : inner.width * inner.height };
    if (run.stale) return;
  }
  narrow = false;
}

/**
 * The minimum size and the resize constraint that go with a shape, or with none. In the mini player the minimum
 * stays the mode's: a window under a new minimum is grown to it, and the floor of an upright clip's shape would
 * stretch a corner window on the spot.
 */
async function holdShape(shape: Size | null, run: Attempt) {
  if (landing) {
    await fitLanded();
    if (run.stale) return;
  }
  // The tab of one put away is no picture: held again on its way back (`stashRun`).
  if (mini.on && (mini.stashed || stashWay)) return;
  if (mini.on && snapAhead) {
    shapeAfterSnap = true;
    return;
  }
  const win = mainWindow;
  let held = shape;
  if (!shape && narrow && !mini.on && hooks.resting() && !hooks.sizeOwned()) {
    await widen(win, run);
    if (run.stale) return;
  }
  let floor: Size = mini.on ? { w: MINI_MIN_W, h: MINI_MIN_H } : freeMin();
  if (shape && !mini.on) {
    const { dpr, room } = await measure(win);
    if (run.stale) return;
    const space = room && { w: room.w / dpr, h: room.h / dpr };
    const wanted = floorForShape(shape, minForShape(shape, { w: MIN_WINDOW_W, h: MIN_WINDOW_H }, NARROW_WINDOW_W, space));
    if (shapeFits(wanted, space)) floor = wanted;
    // The shape cannot be had on this screen at a size the controls fit in.
    else held = null;
  }
  const key = holdKey(held, floor);
  if (key === holding) return;
  // Unknown until both have landed: a run that goes stale between the two has told the platform half of it.
  holding = '';
  if (mini.on && held) {
    await reformMini(win, held, run);
    if (run.stale) return;
  }
  await win.setMinSize(new LogicalSize(floor.w, floor.h));
  if (run.stale) return;
  await windowShapeLock({ width: held?.w ?? 0, height: held?.h ?? 0 });
  shapeLocked = held !== null;
  if (!run.stale) holding = key;
}

/**
 * The mini player takes a new shape of the picture (a crop, the next file) as one change of its frame, in the
 * corner it is in and whole inside the work area (`miniAtShape`). Held to the shape instead, the system would fit
 * it from its top-left corner. The hold of the old shape goes first: a frame asked for is fitted to it.
 */
async function reformMini(win: MainWindow, shape: Size, run: Attempt) {
  const [dpr, inner, pos, outer, mon] = await Promise.all([
    win.scaleFactor(),
    win.innerSize(),
    win.outerPosition(),
    win.outerSize(),
    currentMonitor().catch(() => null),
  ]);
  const aspect = shape.w / shape.h;
  if (run.stale || !mon?.workArea || inner.height <= 0 || Math.abs(inner.width / inner.height / aspect - 1) < 0.015) return;
  const wa = mon.workArea;
  // The shape is the content's: the frame's own size is the content's at the frame's corner, the area less the
  // border (Windows), and the border is added back.
  const chrome = chromeOf(outer, inner);
  const area = toLogical({ x: wa.position.x, y: wa.position.y, w: wa.size.width - chrome.w, h: wa.size.height - chrome.h }, dpr);
  const content = toPhysical(miniAtShape(toLogical({ x: pos.x, y: pos.y, w: outer.width - chrome.w, h: outer.height - chrome.h }, dpr), aspect, area), dpr);
  const to = { ...content, w: content.w + chrome.w, h: content.h + chrome.h };
  if (shapeLocked) {
    await windowShapeLock({ width: 0, height: 0 });
    shapeLocked = false;
    if (run.stale) return;
  }
  const morphed = await windowMorph({ x: to.x, y: to.y, width: to.w, height: to.h, ms: calm() ? 0 : MINI_REFORM_MS }).catch(() => null);
  if (!morphed) await windowFrameGlide({ x: to.x, y: to.y, width: to.w, height: to.h, ms: 0 }).catch(() => false);
  await frameLanded(win, morphed ? { w: morphed.width, h: morphed.height } : to, chromeOf(outer, inner));
}

/// The mini player's change of shape (`reformMini`) where the host animates it.
const MINI_REFORM_MS = 180;

/// `still`: the window had the frame already and was not moved; the dark is the caller's to tell.
type FitOutcome = 'done' | 'still' | 'away' | 'stale' | 'failed';

/**
 * Give the window the picture's shape. `scale` is a fraction of the video's natural size (1 = 100 %, see
 * `videoPixel`), or null to keep the window's area and change only the shape.
 */
async function fitToShape(
  shape: Size,
  scale: number | null,
  run: Attempt,
  announce = false,
  instant = false,
): Promise<FitOutcome> {
  if (landing) {
    await fitLanded();
    if (run.stale) return 'stale';
  }
  // Mini is a size the viewer asked for.
  if (mini.on) return 'away';
  const win = mainWindow;
  try {
    if ((await win.isFullscreen()) || (await win.isMaximized())) return 'away';
    const seen = await measure(win);
    if (run.stale) return 'stale';
    const { dpr, frame, pad, area, room } = seen;
    const min = minIn(shape, dpr, room);
    // A loan just given back (`ungrowWindow`) reaches the window some frames after it was asked for (over 130 ms,
    // measured): the fit starts from the frame the window is on its way to, or a film opened over onboarding would
    // keep the panel's area.
    const now = heading && performance.now() < heading.until ? heading.to : seen.now;
    const inner =
      now === seen.now ? seen.inner : { width: now.w - frame.w, height: now.h - frame.h };
    heading = null;

    let wanted: number;
    if (scale === null) {
      const untouched =
        lastFit !== null &&
        (fitsInFlight > 0 ||
          (Math.abs(inner.width - lastFit.w) <= 2 && Math.abs(inner.height - lastFit.h) <= 2));
      wanted = untouched && lastFit ? lastFit.area : inner.width * inner.height;
    } else {
      const px = videoPixel(dpr, IS_MAC);
      wanted = shape.w * scale * px * (shape.h * scale * px);
    }
    const fit = fitWindow({ shape, area: wanted, min, room, heldRounding: windowFitLocked() });
    // Around the window's own center: told only a size, a window grows from its top-left corner.
    const to = placeAround(now, { w: fit.w + frame.w, h: fit.h + frame.h }, area, pad);

    // The window is that frame already: opened at this shape (`openAtShape`), or taken to it ahead of the picture
    // (`fitAhead`).
    const there = (a: number, b: number) => Math.abs(a - b) <= 1;
    if (there(to.x, now.x) && there(to.y, now.y) && there(to.w, now.w) && there(to.h, now.h)) {
      lastFit = { w: fit.w, h: fit.h, area: scale === null ? wanted : fit.w * fit.h };
      fittedFor = fitKey(shape);
      return 'still';
    }

    // The minimum is still the previous shape's (480×853 after an upright clip), and Windows silently clamps a size
    // to it. So it goes down first and up to the new shape's once the size has landed (`holdShape`): raised before,
    // the window would be grown to meet it and then shrunk again.
    holding = '';
    // The lower of the two shapes' minimums: a narrow window would be grown before its way begins.
    const slim = min.w < MIN_WINDOW_W * dpr;
    if (slim) narrow = true;
    await win.setMinSize(new LogicalSize(freeMin().w, freeMin().h));
    if (run.stale) return 'stale';
    // The hold of the shape before goes down with its minimum: the platform answers a move at the ratio it holds
    // (measured on macOS).
    if (shapeLocked) {
      await windowShapeLock({ width: 0, height: 0 });
      shapeLocked = false;
      if (run.stale) return 'stale';
    }
    // Written before the window moves: a fit that starts meanwhile has to know what it was aiming for. A size asked
    // for by scale is what the window got: the next fit by area keeps that window, not the one the screen refused.
    lastFit = { w: fit.w, h: fit.h, area: scale === null ? wanted : fit.w * fit.h };
    fittedFor = fitKey(shape);
    fitsInFlight++;
    shapeState.gliding = true;
    // Now, not once it has landed: whatever waits for the picture to have its window takes its time from the way
    // there.
    if (announce) hooks.settled?.(calm() ? 0 : MORPH_MS);
    let landed = () => {};
    const way = new Promise<void>((done) => (landed = done));
    landing = way;
    try {
      if (instant) {
        // Hidden: the page is laid out at the new size before it is shown.
        await moveFrame(win, to, run, 0);
        await settleLayout(to.w - frame.w, to.h - frame.h, 2);
      } else await moveFrame(win, to, run, undefined, 'out');
    } finally {
      fitsInFlight--;
      if (fitsInFlight === 0) shapeState.gliding = false;
      if (landing === way) landing = null;
      landed();
    }
    if (run.stale) return 'stale';
    narrow = slim;
    void captureGeometry();
    return 'done';
  } catch (e) {
    console.warn('fitToShape failed:', e);
    return 'failed';
  }
}

// ---- Room for something that has to be seen whole --------------------------
//
// Onboarding's panel is as tall as its choices, in the language it is shown in. A window too low for it is lent the
// height while the panel is up, and goes back afterwards unless its size was changed by hand in between.

/// The height the window was lent: the frame it had and the frame it was taken to. While it is still the lent size
/// it is not remembered as the viewer's (`captureGeometry`).
let lent: { from: Rect; to: Rect } | null = null;
/// The loan was to be given back while fullscreen had the window: it is, once the window is its own again.
let lentDue = false;
/// The frame a loan given back at once is on its way to, and for how long that is worth believing over the window's
/// own word (`fitToShape`).
let heading: { to: Rect; until: number } | null = null;

function sameSize(a: Size, b: Size, slack: number): boolean {
  return Math.abs(a.w - b.w) <= slack && Math.abs(a.h - b.h) <= slack;
}

/**
 * Make the window `by` CSS pixels taller, as far as its screen has the room; answers whether it grew. The top-left
 * corner stays while the bottom edge fits the work area; past that the window moves up, never above the area's top.
 * The width is not touched, nor anything in a mode that owns the size. Asked again while the window is still what
 * the last call left, it adds to the same loan. Not gliding: the page is laid out at the new size when this
 * answers.
 */
export async function growWindow(by: number, glide = true): Promise<boolean> {
  if (by <= 0 || mini.on || hooks.sizeOwned()) return false;
  const win = mainWindow;
  try {
    if ((await win.isFullscreen()) || (await win.isMaximized())) return false;
    const { dpr, now, inner, area } = await measure(win);
    const want = now.h + Math.ceil(by * dpr);
    const h = area ? Math.min(want, area.h) : want;
    if (h <= now.h) return false;
    let y = now.y;
    if (area) y = Math.max(area.y, Math.min(y, area.y + area.h - h));
    const to: Rect = { x: now.x, y, w: now.w, h };
    // The frame to go back to is the one before the first loan, as long as only these calls have sized the window
    // since.
    const from = lent && sameSize(now, lent.to, 2 * dpr) ? lent.from : now;
    lent = { from, to };
    if (glide) await moveFrame(win, to, { stale: false });
    else await setHeight(win, to, inner.height + to.h - now.h);
    return true;
  } catch (e) {
    console.warn('growWindow failed:', e);
    return false;
  }
}

/**
 * Give the window the height onboarding wants, at once and before it is first shown (onboarding-size.ts has the
 * numbers). A size the viewer keeps between starts is lent the height, as in `growWindow`; the size a window has by
 * itself is nobody's, and stays.
 */
export async function openTall(innerCss: number): Promise<boolean> {
  if (mini.on || hooks.sizeOwned()) return false;
  const win = mainWindow;
  try {
    if ((await win.isFullscreen()) || (await win.isMaximized())) return false;
    const { dpr, now, inner, area } = await measure(win);
    // Up, not to the nearest: a fraction of a pixel short would be made up for in view.
    const to = openingFrame(now, inner.height, Math.ceil(innerCss * dpr - 0.01), area);
    if (!to) return false;
    if (windowPrefs.remember && windowPrefs.geometry) lent = { from: now, to };
    await setHeight(win, to, inner.height + to.h - now.h);
    return true;
  } catch (e) {
    console.warn('openTall failed:', e);
    return false;
  }
}

/**
 * Give back what `growWindow` lent, if the window is still the size that left it at. A window that was only moved
 * keeps its place. Not gliding is for a caller whose next step reads the window.
 */
export async function ungrowWindow(glide = true): Promise<boolean> {
  const was = lent;
  lent = null;
  lentDue = false;
  if (!was || mini.on) return false;
  const win = mainWindow;
  try {
    if (hooks.sizeOwned() || (await win.isFullscreen()) || (await win.isMaximized())) {
      // The loan stands until the window is its own (`scheduleShape` looks again when the mode ends, and the system
      // says so a little after the page).
      lent = was;
      lentDue = true;
      if (!hooks.sizeOwned()) setTimeout(() => lentDue && void ungrowWindow(glide), FIT_RETRY_MS);
      return false;
    }
    const { dpr, now } = await measure(win);
    const slack = 2 * dpr;
    if (!sameSize(now, was.to, slack)) return false;
    const moved = Math.abs(now.x - was.to.x) > slack || Math.abs(now.y - was.to.y) > slack;
    const to: Rect = moved ? { x: now.x, y: now.y, w: was.from.w, h: was.from.h } : { ...was.from };
    if (glide) await moveFrame(win, to, { stale: false });
    else {
      heading = { to, until: performance.now() + 600 };
      const landed = await windowFrameGlide({
        x: to.x,
        y: to.y,
        width: to.w,
        height: to.h,
        ms: 0,
      }).catch(() => false);
      if (!landed) {
        await win.setSize(new PhysicalSize(to.w, to.h));
        await win.setPosition(new PhysicalPosition(to.x, to.y));
      }
    }
    void captureGeometry();
    return true;
  } catch (e) {
    console.warn('ungrowWindow failed:', e);
    return false;
  }
}

/// The sizes in the window menu: 50 %, 100 %, 200 % of the picture.
export async function fitWindowToVideo(scale: number) {
  // Before this takes its turn: a look at the picture that came while it waited would make it the older run, and
  // the size asked for would be dropped.
  await fitLanded();
  const shape = currentShape();
  if (!shape) return;
  // The mini player owns its size, so a size picked there is a way out of it. The look that leaving schedules would
  // only cut this fit short.
  if (mini.on) {
    await exitMini();
    clearTimeout(shapeTimer);
  }
  const run = shapeRuns.begin();
  const outcome = await fitToShape(shape, scale, run);
  // The fit left the minimum at the window's own.
  if (outcome === 'done') {
    await holdShape(windowPrefs.fitToVideo ? shape : null, run).catch((e) =>
      console.warn('holdShape failed:', e),
    );
  }
}

export async function applyAlwaysOnTop() {
  // Mini owns this while it is on; the pref is restored on the way out.
  if (mini.on) return;
  try {
    await mainWindow.setAlwaysOnTop(windowPrefs.alwaysOnTop);
  } catch {
    // not critical
  }
}

export function setAutoHide(v: AutoHide) {
  windowPrefs.autoHide = v;
  saveWindowPrefs();
}

export function setHideDelay(v: HideDelay) {
  windowPrefs.hideDelay = v;
  saveWindowPrefs();
}

export function setChromeFade(which: 'fade' | 'miniFade', v: ChromeFade) {
  windowPrefs[which] = v;
  saveWindowPrefs();
}

export function setCursorHide(v: CursorHide) {
  windowPrefs.cursorHide = v;
  saveWindowPrefs();
}

export function setPinch(v: PinchAction) {
  windowPrefs.pinch = v;
  saveWindowPrefs();
}

export function setVideoClicks(v: Partial<VideoClicks>) {
  windowPrefs.clicks = { ...windowPrefs.clicks, ...v };
  saveWindowPrefs();
}

export type WindowSwitch = 'remember' | 'alwaysOnTop' | 'snapMini' | 'fsMask' | 'fsSpace' | 'pauseShowsBar' | 'barOnOpen';

export function windowFit(): WindowFit {
  if (!windowPrefs.fitToVideo) return 'free';
  return windowPrefs.videoSize ? 'size' : 'shape';
}

export function setWindowFit(v: WindowFit) {
  // "Video size" picked in the mini player leaves the mode, which will not give up its size; the fit follows from
  // leaving, `fittedFor` being cleared below. The other two only change a setting.
  if (v === 'size' && mini.on) void exitMini();
  if (v === windowFit()) {
    // Choosing "video size" again is the way back to it after the window was resized by hand: nothing that watches
    // the setting would look again. The other two have nothing to go back to.
    if (v !== 'size') return;
    fittedFor = '';
    scheduleShape();
    showOsd(t(`osd.window_fit_${v}`));
    return;
  }
  windowPrefs.fitToVideo = v !== 'free';
  windowPrefs.videoSize = v === 'size';
  saveWindowPrefs();
  // The window has been anybody's since the last fit. The fit and the constraint follow from the setting
  // (`initWindowShape`).
  fittedFor = '';
  showOsd(t(`osd.window_fit_${v}`));
}

/// "The window keeps the video's shape" as one switch (`shapeToggled`).
export function toggleWindowShape() {
  setWindowFit(shapeToggled(windowFit()));
}

export function toggleWindowPref(key: WindowSwitch) {
  windowPrefs[key] = !windowPrefs[key];
  saveWindowPrefs();
  if (key === 'snapMini') {
    // The window may already be near an edge: take it there now.
    if (windowPrefs.snapMini) void settleMini();
    showOsd(t(windowPrefs.snapMini ? 'osd.snap_on' : 'osd.snap_off'));
  } else if (key === 'alwaysOnTop') {
    void applyAlwaysOnTop();
    showOsd(t(windowPrefs.alwaysOnTop ? 'osd.ontop_on' : 'osd.ontop_off'));
  } else if (key === 'remember') {
    // Capture the current placement right away, so the setting takes effect on the next launch and not only after a
    // resize.
    if (windowPrefs.remember) void captureGeometry();
    showOsd(t(windowPrefs.remember ? 'osd.remember_on' : 'osd.remember_off'));
  } else if (key === 'fsSpace') {
    windowTransition.fsSpace?.(windowPrefs.fsSpace);
  }
}
