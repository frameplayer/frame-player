/**
 * The window shell: fullscreen and its veil, the custom title bar, the window buttons, the resize
 * edges, and the idle rules that decide when all of it fades away. One concern: the bars'
 * visibility *is* the idle state, `pokeUi` drives the macOS traffic lights, and hiding the cursor
 * trails the native buttons' (`CURSOR_SETTLE_MS`).
 *
 * It does not know which dialog is open: whoever owns the dialogs sets `chrome.overlayOpen`.
 */

import { beforeQuit } from './before-quit';
import {
  currentMonitor,
  mainWindow,
  PhysicalPosition,
  PhysicalSize,
  setVeilColor,
  veilWindow,
  windowButtons,
  windowCursorRest,
  windowEnterFullscreen,
  windowFullscreenMask,
  windowPictureFollows,
} from '$host/window';
import { pointerPlace } from '$host/input';
import { tick, untrack } from 'svelte';

import { PointerMoves } from './pointer-moves';
import { playback } from './playback.svelte';
import { IS_MAC } from './platform';
import { curtain } from './curtain.svelte';
import { inOwnWindow, observedSize, OWN_WINDOW_ROOTS } from './dom';
import { flushPosition } from './history.svelte';
import { player } from './player.svelte';
import { seek } from './seek.svelte';
import { mini, miniUi, shapeState, toggleMini, windowPrefs } from './window-prefs.svelte';
import { holdWindowSize } from './window-size';
import { barsReturn, windowTransition } from './window-transition';
import { FullscreenRequests } from './fullscreen-request';
import { fadeFor } from './chrome-fade';
import { HideCountdown, OpenQuiet } from './hide-countdown';
import { PointerAway, type Frame } from './pointer-leave';
import { holdUntilRelease } from './slider-hold';

// Title bar height, and below the width of the macOS traffic lights in it. The cursor is kept
// visible over that corner: hovering the system buttons stops the page from receiving mousemove,
// and hiding the cursor there would be wrong. The box is only an opening guess from the last
// mousemove; `syncWindowButtons` corrects it by the buttons' real frames.
const TITLEBAR_STRIP = 48;

/// The shortest rest that counts as the pointer having stopped, which is what the "at once" hide
/// delay (`0`) means. With a literal zero the bars would hide between two mousemoves, take no
/// pointer events while hidden, and be unreachable.
const STOP_MS = 200;
const MAC_BUTTONS_WIDTH = 110;

class Chrome {
  fullscreen = $state(false);
  isMaximized = $state(false);
  fsTransition = $state(false);

  /// The pointer has moved recently, so the bars are up.
  uiVisible = $state(true);
  oscHover = $state(false);
  barHover = $state(false);
  /// The pointer is on the room chip: a control that fades out from under a resting cursor cannot
  /// be clicked.
  chipHover = $state(false);
  /// How many sliders on the bars are held (`holdBars`): a held slider keeps the bars wherever the
  /// pointer goes, outside the window included, where no hover flag can follow it.
  slidersHeld = $state(0);
  pointerInTitlebar = $state(false);
  cursorHidden = $state(false);
  /// The pointer itself moved within the hide delay (`pointerMoved`). The cursor's own word: what
  /// sends the bars away at once keeps a moving pointer's cursor on screen, and a move brings a
  /// hidden one back even while the bars do not answer to it.
  pointerMoving = $state(false);

  /// Something is on top of the video (a dialog, a menu, the file picker), so the chrome must not
  /// fade out from under it. Set by the page.
  overlayOpen = $state(false);
  /// A *dimming* overlay, one of the dialogs: only this case has to hide the macOS traffic lights
  /// (`windowButtonsEffect`).
  sheetOpen = $state(false);
  /// The OS file dialog, which dims the window the same way.
  fileDialogOpen = $state(false);

  /// The start screen is showing. Set by the page, which debounces it (a playlist transition blanks
  /// the filename for a moment), so it is deliberately not `!player.hasFile`. The veil's and the
  /// shutter's color depend on it and have to agree.
  startScreen = $state(true);

  /// Room for the centered title, measured from whichever side cluster is wider.
  barSide = $state(0);
  /// The right cluster alone: a title that starts at the left has only that one to clear.
  rightSide = $state(0);
  /// In CSS pixels, as laid out (the mini player's is shorter). The second subtitle is drawn under
  /// it while it is up.
  topBarPx = $state(0);
  /// What the control bar takes from the window's bottom (`bars.floor`, written there: this module
  /// is under that one).
  barFloorPx = $state(0);
  brandEl = $state<HTMLElement | null>(null);
  chromeEl = $state<HTMLElement | null>(null);

  /// The viewer's "hide the controls" setting allows it here at all. Part of `idle` itself, because
  /// everything that fades reads `idle`. Mini counts as fullscreen; `AutoHide` says why.
  mayHide = $derived(
    windowPrefs.autoHide === 'always' ||
      (windowPrefs.autoHide === 'fullscreen' && (this.fullscreen || mini.on)),
  );

  /// What `idle` is before the "hide the controls" setting has its say. The cursor reads this
  /// directly when it is set to hide on its own (`CursorHide` `always`).
  pointerIdle = $derived(
    player.hasFile &&
      !seek.dragging &&
      this.slidersHeld === 0 &&
      !this.oscHover &&
      !this.barHover &&
      !this.chipHover &&
      !this.uiVisible &&
      !this.overlayOpen &&
      // While casting the window is a remote control: there is no picture under it to uncover.
      !playback.session,
  );

  /// A picture slider is in use: every move of it would raise the bars over the frame being judged.
  /// From the first touch of a slider until the surface holding it closes; hides the bars **and
  /// nothing else**, for the cursor is what drags the slider.
  tuning = $state(false);

  /// The window is being resized by hand, by the host's report: a live resize runs in the system's
  /// own loop.
  resizing = $state(false);

  /// The window's frame is changing under the bars (a resize by hand, or a fit taking the window to
  /// a new shape), and they cannot follow it: the page is pinned to the window's top-left corner
  /// and drawn a frame or two behind it. So they are away for as long as it lasts, whatever the
  /// "hide the controls" setting says; the cursor stays, for it does the dragging.
  ///
  /// It also covers the moment *before* such a move, when one is certain (`curtain.bare`): the bars
  /// then come in once, after it.
  unsteady = $derived(this.resizing || shapeState.gliding || curtain.bare);

  /// The window has just come to rest. What left for `unsteady` comes back over these `SETTLE_MS`,
  /// also the surfaces that have no transition of their own, or those would be there ahead of the
  /// bars.
  settling = $state(false);

  /// The bars were sent away for a fullscreen change and stay away until the viewer does something
  /// that raises them (`pokeUi`), whatever the "hide the controls" setting says. Only set when the
  /// host asks for it (`windowTransition.hushChrome`).
  hushed = $state(false);

  /// The window is changing into the mini player or back (`miniUi`): what the interface shows
  /// changes in the frame the window does. A fade begun at one size would go on at the other.
  instant = $state(false);

  /// How long the bars take to fade now, in ms (`chrome-fade.ts`). `--chrome-fade` is written from
  /// it, with `instant` and `unsteady` over it, and `faded` waits for it.
  fadeMs = $derived(fadeFor(mini.on, windowPrefs.fade, windowPrefs.miniFade));

  /// The control bar alone is away, covered by the settings' sheet (`SettingsDialog`). Not part of
  /// `idle`: the title bar stays.
  oscAway = $state(false);

  /// The bars are what is being looked at (onboarding's preview): a fullscreen change brings them
  /// back by itself in both directions (`barsReturn`).
  showcase = $state(false);

  /// The glass bar's effect has not been drawn yet in this process. Its first draw waits for the
  /// effect's pipeline, on Windows up to about 2 s after the start (KNOWN-ISSUES 100), and as the
  /// bar's own first frame it would freeze the fade.
  glassCold = $state(true);

  /// The bars wait for the glass's first draw, done in a 4 px element of its own (`warmupEffect`):
  /// a frame or two after the window settles.
  warming = $derived(this.glassCold && player.hasFile);

  /// The bars are away. Everything that fades reads this.
  idle = $derived(
    this.tuning || this.unsteady || this.warming || this.hushed || mini.stashed !== null || (this.mayHide && this.pointerIdle),
  );
}

export const chrome = new Chrome();

/// Measurements put off until a live resize ends, each once (KNOWN-ISSUES 75). A script that reads
/// a box (`getBoundingClientRect`, `offsetTop`, …) from a resize handler makes the engine lay the
/// page out and draw it once more inside the window's step. What is measured that way stands under
/// the bars, which are away for the whole of a resize.
const afterResize = new Set<() => void>();

/// True when `measure` has been put off; it then runs once when the resize ends, and the caller
/// returns.
export function deferWhileResizing(measure: () => void): boolean {
  if (!chrome.resizing) return false;
  afterResize.add(measure);
  return true;
}

/// For an element that went away (an effect's cleanup).
export function forgetDeferred(measure: () => void) {
  afterResize.delete(measure);
}

/// A slider on the bars is pressed: the bars stay up until it is let go, on a release anywhere, a
/// `pointercancel` or the window's blur (`slider-hold.ts`). The hide delay starts from the release.
/// Returns the way to let go by hand; calling it again does nothing.
export function holdBars(): () => void {
  chrome.slidersHeld++;
  return holdUntilRelease(window, () => {
    chrome.slidersHeld = Math.max(0, chrome.slidersHeld - 1);
    pokeUi();
  });
}

/** The same hold, ended by its caller: for a drag that must outlast another pointer's press and
 *  release. The release is idempotent. */
export function holdBarsUntilReleased(): () => void {
  chrome.slidersHeld++;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    chrome.slidersHeld = Math.max(0, chrome.slidersHeld - 1);
    pokeUi();
  };
}

export function setResizing(on: boolean) {
  chrome.resizing = on;
  holdWindowSize(on);
  if (on) return;
  const due = [...afterResize];
  afterResize.clear();
  for (const measure of due) measure();
}

/// Counted from when the bars are on screen (`hide-countdown.ts`).
const hideCountdown = new HideCountdown(
  {
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    afterFrame: (fn) => requestAnimationFrame(() => fn()),
  },
  () => (chrome.uiVisible = false),
);
/// A file being opened owns the bars until it is on screen (`hide-countdown.ts` `OpenQuiet`).
const openQuiet = new OpenQuiet({
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
});
/// The pointer left the window, or is pushed against a side of the screen: the bars do not wait out
/// the rest (`pointer-leave.ts`).
const pointerAway = new PointerAway(
  {
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
  () => {
    clearHover();
    hideCountdown.stop();
    chrome.uiVisible = false;
  },
);
let fsTransitionTimer: ReturnType<typeof setTimeout> | undefined;


// macOS: the system window buttons live outside the DOM and are dimmed by a call of their own, in
// step with the bars' fade.
let winButtonsShown = true;
/// Settles when the last instruction to the traffic lights has been carried out, which the cursor
/// waits for (`CURSOR_SETTLE_MS`): it must always settle, also when the instruction is superseded.
let winButtonsSettled: Promise<void> = Promise.resolve();
let winButtonsSeq = 0;
// Early in the bars' fade (0.25 s by default): a change in the native buttons reads as late if it
// lands with the fade's end. Not 0, or they would lead.
const WIN_BUTTONS_HIDE_MS = 40;

/**
 * Run something behind the system file dialog, which dims the window while it is up. Every picker
 * in the player goes through here.
 */
export async function withFileDialog<T>(fn: () => Promise<T>): Promise<T> {
  chrome.fileDialogOpen = true;
  try {
    return await fn();
  } finally {
    chrome.fileDialogOpen = false;
  }
}

export function syncWindowButtons(hidden: boolean, immediate = false) {
  if (!IS_MAC) return;
  const seq = ++winButtonsSeq;
  const apply = async (visible: boolean) => {
    if (winButtonsShown === visible) return;
    winButtonsShown = visible;
    // The answer is the authority on whether the pointer is on the traffic lights *now*:
    // `pointerInTitlebar` is a latch on the last mousemove, which the page stops receiving there.
    const onButtons = await windowButtons({ visible }).catch(() => null);
    if (typeof onButtons === 'boolean' && onButtons !== chrome.pointerInTitlebar) {
      chrome.pointerInTitlebar = onButtons;
    }
  };
  if (!hidden) {
    winButtonsSettled = apply(true);
  } else if (immediate) {
    winButtonsSettled = apply(false);
  } else {
    winButtonsSettled = (async () => {
      await new Promise<void>((r) => setTimeout(r, WIN_BUTTONS_HIDE_MS));
      if (seq !== winButtonsSeq) return;
      await apply(false);
    })();
  }
}

/// Hiding the cursor trails the native button hide: AppKit's relayout of the title bar resets the
/// window's cursor rectangles and would put the arrow back. The wait is on `winButtonsSettled`;
/// this constant covers the layout pass after it. `cursor: none` hides the cursor whether the mouse
/// moves or not, so it has to go with the first move (`chrome.pointerMoving`).
const CURSOR_SETTLE_MS = 120;
/// The ceiling on that wait: a lost reply must not leave a cursor that never hides.
const CURSOR_WAIT_CEILING_MS = 600;
let cursorTimer: ReturnType<typeof setTimeout> | undefined;
/// Only the newest attempt may hide the cursor.
let cursorRun = 0;

function cursorEffect() {
  $effect(() => {
    clearTimeout(cursorTimer);
    const run = ++cursorRun;
    // `always` hides on the pointer's own idle, so the cursor can go while the bars stay; the
    // default follows the chrome.
    const mode = windowPrefs.cursorHide;
    // `tuning` and `unsteady` hide the bars under a pointer that is busy dragging, and `hushed`
    // where the setting would never hide them is no rest of the pointer either: that cursor stays.
    const rested =
      mode === 'always'
        ? chrome.pointerIdle
        : mode === 'controls' &&
          chrome.idle &&
          !chrome.tuning &&
          !chrome.unsteady &&
          !chrome.warming &&
          !(chrome.hushed && !chrome.mayHide);
    if (!rested || chrome.pointerMoving || mini.stashed !== null || chrome.pointerInTitlebar) {
      // Never delayed: any lag here is felt immediately.
      chrome.cursorHidden = false;
      return;
    }
    // Windows has no native buttons to wait for.
    if (!IS_MAC) {
      chrome.cursorHidden = true;
      return;
    }
    // Read a microtask late: the effect that writes `winButtonsSettled` runs in this same flush,
    // and the order of the two must not matter.
    void Promise.resolve()
      .then(() =>
        Promise.race([
          winButtonsSettled,
          new Promise<void>((r) => setTimeout(r, CURSOR_WAIT_CEILING_MS)),
        ]),
      )
      .then(() => {
        if (run !== cursorRun) return;
        cursorTimer = setTimeout(() => {
          if (run !== cursorRun) return;
          chrome.cursorHidden = true;
          // `cursor: none` alone may be undone by AppKit on a Mac (`windowCursorRest`).
          windowCursorRest();
        }, CURSOR_SETTLE_MS);
      });
  });
}

function windowButtonsEffect() {
  $effect(() => {
    // The traffic lights are native views ABOVE the page and stay bright on top of an overlay's
    // dimming: hidden explicitly, at once.
    const overlay = chrome.sheetOpen || chrome.fileDialogOpen;
    // Fullscreen is deliberately *not* excluded, though macOS owns the buttons there: this call is
    // the only record of whether they are meant to be on screen, and leaving fullscreen while idle
    // would flash them. The mini player hides them outright: they would sit on top of a small
    // picture.
    syncWindowButtons(overlay || chrome.idle || mini.on, overlay || mini.on);
  });
}

// The veil hides the interface and a picture that lags behind the window while a fullscreen change
// resizes it. Only on a host that does not run the transition itself (`windowTransition.queued`).
// Release order: the shutter hides first, over the veil already standing in the window, then the
// veil dissolves, so the seam is invisible.
export function releaseVeil() {
  clearTimeout(fsTransitionTimer);
  void hideShutter();
  chrome.fsTransition = false;
}

/// Re-arm the release: the resize listener calls this on every event, and the 500 ms armed by
/// `fsVeil` is only a ceiling for a transition that produces no resize. It has to be the *same*
/// timer, or a long resize has its veil taken away by the ceiling.
export function scheduleVeilRelease(ms: number) {
  clearTimeout(fsTransitionTimer);
  fsTransitionTimer = setTimeout(releaseVeil, ms);
}

function fsVeil() {
  chrome.fsTransition = true;
  scheduleVeilRelease(500);
}

// Wait until the veil's frame is ACTUALLY on screen before resizing the window, or Windows
// stretches a buffer with the old layout.
async function presentVeil() {
  fsVeil();
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  await new Promise<void>((r) => setTimeout(r, 30));
}

// Monitor-sized shutter window: the last 1-2 DWM composition frames cannot be hidden from inside
// the window at all.
async function showShutter() {
  try {
    const shutter = await veilWindow();
    if (!shutter) return;
    const mon = await currentMonitor();
    // The veil may have been released while the monitor was fetched. `releaseVeil` will not come
    // again, and the shutter would hang there forever.
    if (!chrome.fsTransition) return;
    if (mon) {
      await shutter.setPosition(new PhysicalPosition(mon.position.x, mon.position.y));
      await shutter.setSize(new PhysicalSize(mon.size.width, mon.size.height));
    }
    await shutter.show();
    if (!chrome.fsTransition) {
      await shutter.hide();
      return;
    }
    await shutter.setAlwaysOnTop(true);
  } catch (e) {
    console.warn('shutter show failed:', e);
  }
}

async function hideShutter() {
  try {
    const shutter = await veilWindow();
    await shutter?.hide();
  } catch {
    // not critical
  }
}

async function maskFullscreenTransition() {
  if (IS_MAC) {
    await windowFullscreenMask().catch(() => {});
    return;
  }
  // The viewer turned the dark off (Windows only).
  if (!windowPrefs.fsMask) return;
  // The shutter's color must match the veil's: announce it before show().
  await setVeilColor(chrome.startScreen ? '#101016' : '#000').catch(() => {});
  await presentVeil();
  await showShutter();
}

export async function toggleFullscreen() {
  // Without it fullscreen would restore to a thumbnail in the corner.
  if (mini.on) await toggleMini();
  if (fullscreenRequests.current()) {
    await exitFullscreen();
    return;
  }
  hushForTransition(false);
  await fullscreenRequests.request(true);
}

/// Into fullscreen and never out of it (the command line's `-f`).
export async function enterFullscreen() {
  if (!fullscreenRequests.current()) await toggleFullscreen();
}

export async function exitFullscreen() {
  if (!fullscreenRequests.current()) return;
  hushForTransition(true);
  await fullscreenRequests.request(false);
}

/// The fullscreen state asked for last (fullscreen-request.ts): a second press during the
/// transition is decided against it rather than the mirror.
const fullscreenRequests = new FullscreenRequests({
  mirror: () => chrome.fullscreen,
  setMirror: (on) => (chrome.fullscreen = on),
  // A host that queues the requests itself gets them in the same tick, without the page's veil.
  prepare: () => (windowTransition.queued ? null : maskFullscreenTransition()),
  send: async (on) => {
    if (on && IS_MAC && (await windowEnterFullscreen().catch(() => false))) return;
    await mainWindow.setFullscreen(on);
  },
});

/// While a request has not been answered, the window's own state is not news: `boot.ts` leaves the
/// mirror alone on a resize then.
export function fullscreenPending(): boolean {
  return fullscreenRequests.pending();
}

/// The state a toggle is decided against (the title bar's double click).
export function fullscreenWanted(): boolean {
  return fullscreenRequests.current();
}

/// The surfaces the pointer may rest on without the chrome fading out from under it, and the flag
/// each one raises. The flags are set on `mouseenter` and cleared on `mouseleave`, and a lost
/// `mouseleave` (a native drag, a change of space, an element leaving the DOM) would pin the chrome
/// on screen for good, so they are reconciled on every move. One `closest` for all: they do not
/// nest. `.mini-corner`, the mini player's way back, is its title bar.
const HOVER_SURFACES = '.osc, .topbar, .roomchip, .mini-corner';

function reconcileHover(e: MouseEvent) {
  const el = e.target instanceof Element ? e.target.closest(HOVER_SURFACES) : null;
  const osc = el?.classList.contains('osc') ?? false;
  const bar = el?.matches('.topbar, .mini-corner') ?? false;
  const chip = el?.classList.contains('roomchip') ?? false;
  if (osc !== chrome.oscHover) chrome.oscHover = osc;
  if (bar !== chrome.barHover) chrome.barHover = bar;
  if (chip !== chrome.chipHover) chrome.chipHover = chip;
}

/// For a pointer that is in another window of ours.
function clearHover() {
  if (chrome.oscHover) chrome.oscHover = false;
  if (chrome.barHover) chrome.barHover = false;
  if (chrome.chipHover) chrome.chipHover = false;
  if (chrome.pointerInTitlebar) chrome.pointerInTitlebar = false;
}

/// A menu inside the window too: at the edge of the screen it is still a menu.
const EDGE_SURFACES = `${HOVER_SURFACES}, .ctxmenu`;

function pointerFrame(): Frame {
  return {
    w: window.innerWidth,
    h: window.innerHeight,
    top: chrome.topBarPx,
    bottom: chrome.barFloorPx,
    fullscreen: chrome.fullscreen,
    buttons: IS_MAC && !chrome.fullscreen && !mini.on,
  };
}

/// A move along the side of a fullscreen screen hides the bars instead of raising them.
function alongEdge(e: MouseEvent): boolean {
  const free = !chrome.overlayOpen && !(e.target instanceof Element && e.target.closest(EDGE_SURFACES));
  return pointerAway.moved({ x: e.clientX, y: e.clientY }, pointerFrame(), free);
}

let movingTimer: ReturnType<typeof setTimeout> | undefined;
const pointerMoves = new PointerMoves();

function movingFor(ms: number) {
  chrome.pointerMoving = true;
  clearTimeout(movingTimer);
  movingTimer = setTimeout(() => (chrome.pointerMoving = false), ms);
}

/**
 * Every report of the pointer over the player, before anything else reads it. The cursor is there
 * from the first real move, whatever the bars are held to (`hushUntil`, `miniQuietUntil`), and goes
 * only once the pointer has rested for the hide delay. A report is no move by itself
 * (`PointerMoves`).
 */
function pointerMoved(e: PointerEvent) {
  if (e.pointerType === 'touch' || inOwnWindow(e.target)) return;
  // A move that reaches the page with no button down: the release was missed.
  if (!(e.buttons & 1)) pointerFreed();
  if (pointerMoves.moved(pointerPlace(), e) && !held) movingFor(Math.max(windowPrefs.hideDelay, STOP_MS));
}

/// The mini player is being dragged by the host (`startDragging`): its moves do not reach the page,
/// and the cursor stays until the release does.
export function pointerHeld() {
  held = true;
  clearTimeout(movingTimer);
  chrome.pointerMoving = true;
}
let held = false;

/// Let go, or the window lost the keyboard and the release may not come.
function pointerFreed() {
  if (!held) return;
  held = false;
  movingFor(Math.max(windowPrefs.hideDelay, STOP_MS));
}

/// Along the edge of the screen the pointer is out of the way: its cursor goes as soon as it stops.
function restAtEdge() {
  if (chrome.pointerMoving && !held) movingFor(STOP_MS);
}

/**
 * The pointer leaving the window, from the root's `mouseleave`: Skathi sends it there only as the
 * pointer leaves the window itself, where `<main>` also gets one whenever the interface stops being
 * hit.
 */
function leaveEffect() {
  $effect(() => {
    const root = document.documentElement;
    const seen = (e: PointerEvent) => pointerAway.seen(e);
    const leave = (e: MouseEvent) => {
      // The context menu's window opens under the pointer and takes it with no move, and the
      // settings' may: with one of them up the bars keep to the ordinary delay.
      if (document.querySelector(OWN_WINDOW_ROOTS)) return pointerAway.cancel();
      pointerAway.left({ x: e.clientX, y: e.clientY }, pointerFrame());
    };
    const enter = () => pointerAway.entered();
    window.addEventListener('pointermove', pointerMoved, true);
    const freed = ['pointerup', 'pointercancel'] as const;
    for (const type of freed) window.addEventListener(type, pointerFreed, true);
    // Not in the capture phase: an element's own blur is not the window's.
    window.addEventListener('blur', pointerFreed);
    const types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;
    for (const type of types) window.addEventListener(type, seen, true);
    root.addEventListener('mouseleave', leave);
    root.addEventListener('mouseenter', enter);
    return () => {
      for (const type of types) window.removeEventListener(type, seen, true);
      root.removeEventListener('mouseleave', leave);
      root.removeEventListener('mouseenter', enter);
      window.removeEventListener('pointermove', pointerMoved, true);
      for (const type of freed) window.removeEventListener(type, pointerFreed, true);
      window.removeEventListener('blur', pointerFreed);
      held = false;
      pointerAway.cancel();
      clearTimeout(movingTimer);
      chrome.pointerMoving = false;
    };
  });
}

/// Until when a poke is not activity, in `performance.now()` ms (`hushForTransition`).
let hushUntil = 0;
/// Only the newest fullscreen change may bring the bars back.
let hushRun = 0;

/**
 * The bars go before a fullscreen change and stay away after it, when the host asks for that
 * (`windowTransition`). Synchronous, so that it is in before the key or click that started the
 * change raises the bars itself: that poke, and the pointer report of a window moving under a
 * resting pointer, fall inside `graceMs`.
 *
 * **With a film they stay away in both directions until the viewer does something** (`pokeUi`).
 * Where `barsReturn` brings them back, it is not before the transition is over
 * (`windowTransition.settled`), or they would ride the shrinking window.
 */
function hushForTransition(leaving: boolean) {
  if (!windowTransition.hushChrome) return;
  windowTransition.begin?.();
  chrome.hushed = true;
  chrome.uiVisible = false;
  hideCountdown.stop();
  hushUntil = performance.now() + windowTransition.graceMs;
  const run = ++hushRun;
  const never = windowPrefs.autoHide === 'never';
  const rest = windowTransition.settled
    ? windowTransition.settled()
    : new Promise<void>((r) => setTimeout(r, windowTransition.graceMs));
  // On a Mac a hide made during the transition does not survive it, and the resting pointer gives
  // the page no new idle cycle: a cursor the page still wants hidden is hidden once more, after the
  // margin `cursorEffect` leaves.
  if (IS_MAC) {
    void rest.then(() => {
      setTimeout(() => {
        if (run === hushRun && chrome.cursorHidden) windowCursorRest();
      }, CURSOR_SETTLE_MS);
    });
  }
  if (!barsReturn(leaving, { showcase: chrome.showcase, startScreen: chrome.startScreen, never })) return;
  void rest.then(() => {
    if (run !== hushRun || !chrome.hushed) return;
    chrome.hushed = false;
    pokeUi();
  });
}

/// The bars stand only by a wake (the window's focus, the page made visible).
let wokeOnly = false;

export function pokeUi(e?: MouseEvent) {
  // The pointer in the settings' window or a menu's is not over the player, though the event comes
  // to `<main>`, and its coordinates are that window's.
  if (e && inOwnWindow(e.target)) {
    // Also the way back for a hover flag whose `mouseleave` was lost.
    clearHover();
    pointerAway.cancel();
    return;
  }
  if (e && alongEdge(e)) return restAtEdge();
  // The viewer's own act: a file being opened no longer keeps a wake from raising the bars.
  openQuiet.input();
  wokeOnly = false;
  raiseUi(e);
}

/// For whatever raised them (`pokeUi`, a wake, a file opened).
function raiseUi(e?: MouseEvent) {
  // A key, a wake or a file wants the bars up for the whole delay, wherever the pointer is.
  if (!e) pointerAway.cancel();
  // What the window's change of mode does under a resting pointer is not the viewer's.
  if (performance.now() < miniQuietUntil) return;
  if (chrome.hushed) {
    if (performance.now() < hushUntil) return;
    chrome.hushed = false;
  }
  if (e) {
    // A boolean, not a coordinate, or reactivity would churn on every mouse move.
    const inTop =
      IS_MAC && e.clientY <= TITLEBAR_STRIP && e.clientX <= MAC_BUTTONS_WIDTH;
    if (inTop !== chrome.pointerInTitlebar) chrome.pointerInTitlebar = inTop;
    reconcileHover(e);
  }
  // On screen already, the time counts from here; coming up, from their first frame; held away,
  // from the end of the hold.
  const up = !chrome.idle;
  chrome.uiVisible = true;
  // Read per poke, so a change in the settings applies from the next mouse move.
  hideCountdown.poke(Math.max(windowPrefs.hideDelay, STOP_MS), { held: chrome.unsteady || chrome.warming, up });
}

// ---- The mini player's way in and out ------------------------------------

/// How long after the mini player has its frame a poke is still taken for the change's own: the
/// reports of the window's swap reach the page tens of milliseconds after the frame.
const MINI_QUIET_MS = 400;
/// Until when a poke is not activity because of that change (`Infinity` while it runs).
let miniQuietUntil = 0;
/// The mini player's controls were sent away on the way in, and nothing has raised them since.
let miniHush = false;

function instantFor(frames: number) {
  chrome.instant = true;
  const run = ++instantRun;
  const step = (n: number) => {
    if (run !== instantRun) return;
    if (n <= 0) chrome.instant = false;
    else requestAnimationFrame(() => step(n - 1));
  };
  step(frames);
}
let instantRun = 0;

/**
 * The mini player opens with its controls away, whatever was up in the window, and they come with
 * the next thing the viewer does over it (`pokeUi`), as after a fullscreen change. A viewer who set
 * the controls never to hide keeps them.
 */
miniUi.entering = () => {
  miniQuietUntil = Infinity;
  clearHover();
  chrome.instant = true;
  instantRun++;
  if (windowPrefs.autoHide === 'never') return;
  miniHush = true;
  hushRun++;
  hushUntil = 0;
  chrome.hushed = true;
  chrome.uiVisible = false;
  hideCountdown.stop();
};
miniUi.leaving = () => {
  miniQuietUntil = Infinity;
  chrome.instant = true;
  instantRun++;
};
// Back in the window the same. The swap's own pointer reports are swallowed by `miniQuietUntil`.
miniUi.left = () => {
  // The button that left went from under the pointer, and says nothing of it.
  clearHover();
  hideCountdown.stop();
  miniHush = false;
  if (windowPrefs.autoHide === 'never') {
    chrome.hushed = false;
    chrome.uiVisible = true;
    return;
  }
  hushRun++;
  hushUntil = 0;
  chrome.hushed = true;
  chrome.uiVisible = false;
};
miniUi.settled = () => {
  miniQuietUntil = performance.now() + MINI_QUIET_MS;
  // Two frames: the first at the new size may still be laid out at the old.
  instantFor(2);
};

/**
 * A file opened from nothing (the start screen, or a launch with a file): the bars start away, so
 * that their fade-in does not land on the file's load, and come with the first thing the viewer
 * does.
 */
export function quietUi() {
  hideCountdown.stop();
  chrome.uiVisible = false;
}

/// One of the open verbs is opening a file: until it is on screen a wake is the open's and not the
/// viewer's, and whether the bars come up for it is the setting's (`windowPrefs.barOnOpen`). The
/// queue moving on does not come here.
export function fileOpening() {
  openQuiet.opening(windowPrefs.barOnOpen);
}

/// The file is there (`filename`, after `quietUi` when it came over nothing). With the setting on
/// and an open behind it, the bars come up now, for the whole delay from their first frame.
export function fileArrived() {
  const what = openQuiet.arrived(chrome.unsteady || chrome.warming);
  if (what === 'show') raiseUi();
  else if (what === 'quiet' && wokeOnly) quietUi();
}

export function fileOpenFailed() {
  openQuiet.failed();
}

/**
 * Coming back to the window counts as a poke: macOS redraws the window then and puts the arrow back
 * without a mousemove, and only a new idle cycle hides the cursor again.
 */
function wakeEffect() {
  $effect(() => {
    const wake = () => {
      if (document.visibilityState === 'hidden') return;
      // The window's activation is the open's then, not the viewer's (KNOWN-ISSUES 100): whether
      // the bars come up is `fileArrived`'s.
      if (openQuiet.quiet) return;
      raiseUi();
      wokeOnly = true;
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  });
}

// ---- Custom title bar (window without system decorations) ----

// Windows: the title bar's drag and double click are ours. With a file open the double click is
// fullscreen, the same as on the picture, and a window already maximized (Snap, Win+Up, the button)
// is restored, so a double click always leads back. A fullscreen window is not dragged.
export function onTitlebarMouseDown(e: MouseEvent) {
  if (IS_MAC || e.button !== 0 || e.target !== e.currentTarget) return;
  if (e.detail !== 1 && e.detail !== 2) return;
  e.preventDefault();
  if (e.detail === 2) {
    if (fullscreenWanted()) void exitFullscreen();
    else if (player.hasFile && !chrome.isMaximized) void toggleFullscreen();
    else void mainWindow.toggleMaximize();
  } else if (!chrome.fullscreen) {
    void mainWindow.startDragging();
  }
}

/**
 * A press on a dialog's backdrop where the title bar is drags the window rather than closing the
 * dialog. Returns whether it took the press, so the backdrop can let the click that follows go.
 */
export function dragFromTitleStrip(e: MouseEvent): boolean {
  if (e.button !== 0 || e.target !== e.currentTarget || e.clientY > TITLEBAR_STRIP) return false;
  if (chrome.fullscreen || mini.on) return false;
  e.preventDefault();
  void mainWindow.startDragging();
  return true;
}

export function minimizeWindow() {
  void mainWindow.minimize();
}

const closing: (() => void)[] = [];

/** Runs as the window is closed by its own button, which raises no close request (`closeWindow`). */
export function beforeWindowCloses(hook: () => void): () => void {
  closing.push(hook);
  return () => {
    const at = closing.indexOf(hook);
    if (at >= 0) closing.splice(at, 1);
  };
}

export function closeWindow() {
  // destroy(), not close(), which would only raise a close request.
  flushPosition();
  for (const hook of closing) hook();
  // After what must be said first (before-quit.ts: a bounded wait).
  void beforeQuit().then(() => mainWindow.destroy());
}

export function startResize(
  dir: 'East' | 'North' | 'NorthEast' | 'NorthWest' | 'South' | 'SouthEast' | 'SouthWest' | 'West',
) {
  void mainWindow.startResizeDragging(dir);
}

/// Breathing space between the title and whichever cluster it reaches first.
const BAR_TITLE_GAP = 16;


function barSideEffect() {
  $effect(() => {
    const sides = [chrome.brandEl, chrome.chromeEl].filter((el): el is HTMLElement => !!el);
    if (!sides.length) return;
    const widths = new Map<Element, number>();
    const publish = () => {
      chrome.barSide = Math.max(...widths.values()) + BAR_TITLE_GAP;
      chrome.rightSide = (chrome.chromeEl && widths.get(chrome.chromeEl)) ?? 0;
    };
    const measure = () => {
      for (const el of sides) widths.set(el, el.getBoundingClientRect().width);
      publish();
    };
    measure();
    // The observer's own sizes: reading a box here lays the page out once more
    // (`deferWhileResizing`).
    const observer = new ResizeObserver((entries) => {
      if (deferWhileResizing(measure)) return;
      for (const e of entries) widths.set(e.target, observedSize(e).width);
      publish();
    });
    for (const el of sides) observer.observe(el);
    return () => {
      observer.disconnect();
      forgetDeferred(measure);
    };
  });
}

/** As long as the bars take to fade in. */
const SETTLE_MS = 250;

let settleTimer: ReturnType<typeof setTimeout> | undefined;
let wasUnsteady = false;

function settleEffect() {
  $effect(() => {
    const now = chrome.unsteady;
    if (now) {
      clearTimeout(settleTimer);
      chrome.settling = false;
    } else if (wasUnsteady) {
      chrome.settling = true;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => (chrome.settling = false), SETTLE_MS);
    }
    wasUnsteady = now;
  });
}

/// A hold over the bars pauses the rest that hides them (`hide-countdown.ts`).
function holdEffect() {
  $effect(() => {
    const held = chrome.unsteady || chrome.warming;
    untrack(() => {
      if (held) {
        hideCountdown.hold();
        openQuiet.hold();
      } else {
        hideCountdown.release();
        openQuiet.release();
      }
    });
  });
}

/// The glass bar's effect drawn once ahead of the bar (`chrome.warming`): a 4 px element with the
/// bar's `--shading` (Overrides.svelte `.start-glass`) in the window's bottom-left corner, under
/// its rounding, for two frames, once in a process. Not before the window has stopped moving
/// (`chrome.unsteady`): a frame held by the build during the host's size jump keeps the window
/// black on Windows.
let warmEl: HTMLElement | null = null;
let warmTimer: ReturnType<typeof setTimeout> | undefined;

function glassWarmed() {
  clearTimeout(warmTimer);
  warmEl?.remove();
  warmEl = null;
  chrome.glassCold = false;
}

function warmupEffect() {
  $effect(() => {
    if (!chrome.warming || chrome.unsteady || warmEl) return;
    if (!document.documentElement.matches("[data-glass='slang']")) return glassWarmed();
    warmEl = document.createElement('div');
    warmEl.className = 'start-glass';
    warmEl.setAttribute('style', 'position:fixed;left:0;bottom:0;width:4px;height:4px;pointer-events:none');
    (document.body ?? document.documentElement).append(warmEl);
    // The frame that draws it, then the one after it, which comes only once that one is done.
    requestAnimationFrame(() => requestAnimationFrame(glassWarmed));
    // Frames that never come do not keep the bars away.
    warmTimer = setTimeout(glassWarmed, 3000);
  });
}

/**
 * Start the shell's standing effects. **Must be called from a component's initialization**: a bare
 * `$effect` at a module's top level throws `effect_orphan` on import, and `svelte-check` says
 * nothing about it (`scripts/check-runes.mjs` is the gate).
 */
export function initChrome() {
  cursorEffect();
  windowButtonsEffect();
  wakeEffect();
  leaveEffect();
  barSideEffect();
  settleEffect();
  holdEffect();
  warmupEffect();
  followEffect();
}

/// The host sizes a film's picture with the window through a live resize by itself; the mini
/// player's stays where the page places it (KNOWN-ISSUES 75).
function followEffect() {
  $effect(() => {
    void windowPictureFollows({ on: !mini.on }).catch(() => {});
  });
}
