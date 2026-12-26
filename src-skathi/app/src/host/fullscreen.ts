// Fullscreen, between the page's one request and the host that carries it out: through black when `fsAnimMs`
// is 0 (Skathi's `fade`; on Windows a plain switch under the page's own veil).
//
// Windows (`FPUI_FS_ANIM=0` turns it off): `html[data-fs-anim]` hides the interface for the transition
// (Root.svelte); the host animates the video's visual between its old box and the new one and resizes the
// swap chain once at the end (windows/mpv.rs `FsAnim`). On the way out the window stays fullscreen until the
// picture has shrunk back.
import { appWindow, hostCall, mpv, optional } from './native';
import { IS_WINDOWS } from './platform';

/** In ms; 0 when it has none. */
export const fsAnimMs: number = hostCall(() => (mpv as unknown as { fsAnimMs?: () => number }).fsAnimMs?.() ?? 0, 0);

let beginTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The page's word that no picture is under the interface (the start screen; lib/bridge.svelte.ts writes it).
 * Windows then switches the window at once and covers it in the start screen's color until the page is drawn
 * at the new size (KNOWN-ISSUES 106). macOS covers the video layer instead (`pictureCovered`).
 */
export const fsPicture = { none: false };

/**
 * A direct switch does not go through `fsAnimEnter`, where the Windows host notes the window's box for the
 * way out: an older note would have a film opened meanwhile animate back to where the window used to be. So
 * the host forgets it (windows/mpv.rs `fs_forget`), and arms its own deadline for the start screen's cover
 * (windows/app.rs `fs_direct`).
 */
function switchDirect(on: boolean): void {
  hostCall(() => optional.fsDirect?.(on), undefined);
  appWindow.setFullscreen(on);
}

/**
 * The interface off at once rather than over the bars' 250 ms fade; `setFullscreen` puts it back. A
 * transition that never reaches `setFullscreen` gives it back after 2 s.
 */
export function beginTransition(): void {
  const root = document.documentElement;
  root.toggleAttribute('data-fs-anim', true);
  clearTimeout(beginTimer);
  beginTimer = setTimeout(() => root.toggleAttribute('data-fs-anim', false), 2000);
}

/**
 * The fullscreen change is over: the host has nothing running or waiting, the page's last request has reached
 * it, and the interface's mask (`data-fs-anim`) is off, so that bars raised now fade in instead of appearing
 * with its removal. Never sooner than the mask's 150 ms after the request; given up on after 3 s, which no
 * way in or out is meant to reach.
 */
export function transitionSettled(): Promise<void> {
  return new Promise<void>((resolve) => {
    let t0 = performance.now();
    let last = t0;
    const look = () => {
      const now = performance.now();
      // A minimized window has no frames, and a way out waits for it to be back (`outOfMinimized`): that time
      // is not the give-up's.
      if (now - last > 1000) t0 += now - last;
      last = now;
      const at = now - t0;
      const terms = {
        mask: document.documentElement.hasAttribute('data-fs-anim'),
        pending: macTarget() !== null,
        // Not "the host has a target": at rest in fullscreen without a Space the macOS host's target is
        // `true` throughout. Windows' queue has no target when idle.
        host: hostCall(() => (optional.fsBusy ? optional.fsBusy() : (optional.fsTarget?.() ?? null) !== null), false),
        anim: hostCall(() => optional.fsAnimBusy?.() ?? false, false),
        run: fsRun !== null,
      };
      const busy = Object.values(terms).some(Boolean);
      // Under a test sequence it says which term held it.
      if (at > 3000 && hostCall(() => mpv.glassEnv('FPUI_GLASS_SEQ'), '')) console.log(`[glass] settled gave up t=${mpv.glassMs().toFixed(0)} ${JSON.stringify(terms)} target ${fsTarget()} window ${appWindow.isFullscreen()}`);
      if ((at >= 200 && !busy) || at > 3000) resolve();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

/** The interface as `beginTransition` left it is on screen before the window or the picture moves. */
const presented = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

/** Skathi makes the switch a moment later; half a second at most. */
async function windowIs(on: boolean): Promise<void> {
  const until = performance.now() + 500;
  while (appWindow.isFullscreen() !== on && performance.now() < until) await new Promise((r) => requestAnimationFrame(r));
}

/**
 * Until the window is not minimized. Windows: Skathi leaves fullscreen by writing the window's old style and
 * rect whole, over the minimized state too, and the window then lost its place or could not be brought back
 * (KNOWN-ISSUES 127).
 */
async function outOfMinimized(): Promise<void> {
  while (appWindow.isMinimized()) await new Promise((r) => setTimeout(r, 50));
}

/**
 * The host's fullscreen queue. The page asks for the state it wants, at once (chrome.svelte.ts,
 * `windowTransition.queued`); the host runs one transition at a time, goes on to the last request, and
 * reports the state it is heading to while anything runs or waits (`fsTarget`).
 */
export const fsQueued: boolean = hostCall(() => optional.fsQueued?.() ?? false, false);

/**
 * macOS: a Space of its own or the screen where the window is (fullscreen.rs `set_space`); null where the
 * host does not let the setting decide (`FPUI_FULLSCREEN`).
 */
export const setFullscreenSpace: ((on: boolean) => void) | null = hostCall(() => optional.fsSpaceSetting?.() ?? false, false)
  ? (on) => hostCall(() => optional.fsSpace?.(on), undefined)
  : null;

export const fsTarget = (): boolean | null => hostCall(() => optional.fsTarget?.() ?? null, null);

// Windows: the host decides (windows/mpv.rs `FsQueue`), this carries each step out.
let fsRun: Promise<void> | null = null;
let doneTimer: ReturnType<typeof setTimeout> | undefined;
function fsDone() {
  clearTimeout(doneTimer);
  doneTimer = setTimeout(() => document.documentElement.toggleAttribute('data-fs-anim', false), 150);
}
async function fsStep(on: boolean) {
  const root = document.documentElement;
  clearTimeout(beginTimer);
  clearTimeout(doneTimer);
  root.toggleAttribute('data-fs-anim', true);
  // Two frames, or the moving picture carries the interface at its old place.
  await presented();
  await outOfMinimized();
  if (!optional.fsWanted!(on)) return; // a toggle came back before anything moved
  if (fsPicture.none) {
    switchDirect(on);
    // The queue's next look (`fsNext`) reads the window's state: asked before the switch has reached it, the
    // queue takes the way as not done and runs it again.
    await windowIs(on);
  } else if (on) {
    mpv.fsAnimEnter(fsAnimMs);
    appWindow.setFullscreen(true);
    await new Promise((r) => setTimeout(r, fsAnimMs));
  } else if (mpv.fsAnimExit(fsAnimMs)) {
    await new Promise((r) => setTimeout(r, fsAnimMs));
    await outOfMinimized();
    appWindow.setFullscreen(false);
    // A request that came meanwhile would be taken for done on the window's old state.
    await windowIs(false);
  } else {
    appWindow.setFullscreen(false);
    await windowIs(false);
  }
  // The next step waits for the host as well.
  fsDone();
  const until = performance.now() + 1000;
  while (hostCall(() => optional.fsAnimBusy?.() ?? false, false) && performance.now() < until) {
    await new Promise((r) => requestAnimationFrame(r));
  }
}
async function fsSteps(first: 'enter' | 'exit'): Promise<void> {
  let step: string = first;
  try {
    while (step === 'enter' || step === 'exit') {
      await fsStep(step === 'enter');
      step = optional.fsNext!(appWindow.isFullscreen());
    }
  } catch (e) {
    // Back to idle on the window's real state.
    console.warn('fullscreen step failed:', e);
    const actual = appWindow.isFullscreen();
    hostCall(() => (optional.fsRequest?.(actual, actual), optional.fsNext?.(actual)), undefined);
  } finally {
    fsRun = null;
  }
  fsDone();
}
function setFullscreenQueued(on: boolean): Promise<void> | null {
  const step = optional.fsRequest!(on, appWindow.isFullscreen());
  if (step === 'queued') return fsRun;
  if (step === 'none') {
    fsDone();
    return null;
  }
  fsRun = fsSteps(step);
  return fsRun;
}

/**
 * macOS: the page's latest request until the host has it, two frames later (below). In between a resize makes
 * the page re-read `isFullscreen`, and the host's target alone would take the request back.
 */
let macPending: boolean | null = null;
export function macTarget(): boolean | null {
  if (macPending === null) return null;
  if (fsTarget() === macPending || (fsTarget() === null && appWindow.isFullscreen() === macPending)) macPending = null;
  return macPending;
}
/** For the window log only: without settling it. */
export const macPendingNow = (): boolean | null => macPending;

/** The promise, when there is one, ends with the transition. */
export function setFullscreen(on: boolean): Promise<void> | null {
  if (fsAnimMs <= 0) {
    appWindow.setFullscreen(on, { transition: 'fade' });
    return null;
  }
  const root = document.documentElement;
  clearTimeout(beginTimer);
  root.toggleAttribute('data-fs-anim', true);
  const done = () => setTimeout(() => root.toggleAttribute('data-fs-anim', false), 150);
  // macOS: AppKit animates snapshots taken when the transition starts, so the hidden interface has to be on
  // screen first, or the bars cross-fade against the picture. It comes back `fsAnimMs` later, after AppKit's
  // ~550 ms.
  if (!IS_WINDOWS) {
    macPending = on;
    // The state, not a toggle: the host queues a request that comes while a transition runs (fullscreen.m
    // `fpui_fs_want`); Skathi's `setFullscreen` compares with the window's style mask, already the target's
    // mid-transition, and loses quick requests. FPUI_GLASS_FS_LATE=<ms>: the request that much later, a
    // simulation of slow frames.
    const late = Number(hostCall(() => mpv.glassEnv('FPUI_GLASS_FS_LATE'), '')) || 0;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const go = () => {
          mpv.fsWant(on);
          setTimeout(done, fsAnimMs);
        };
        if (late > 0) setTimeout(go, late);
        else go();
      }),
    );
    return null;
  }
  if (optional.fsRequest && optional.fsNext && optional.fsWanted) return setFullscreenQueued(on);
  // A Windows host without the queue: one transition at a time is not enforced.
  return presented().then(() => {
    if (fsPicture.none) {
      switchDirect(on);
      done();
      return;
    }
    if (on) {
      mpv.fsAnimEnter(fsAnimMs);
      appWindow.setFullscreen(true);
      setTimeout(done, fsAnimMs);
      return;
    }
    if (!mpv.fsAnimExit(fsAnimMs)) {
      appWindow.setFullscreen(false);
      done();
      return;
    }
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        appWindow.setFullscreen(false);
        done();
        resolve();
      }, fsAnimMs),
    );
  });
}

/**
 * Whether the window is fullscreen, as the page should take it: while the host's queue runs or waits, the
 * state it is heading to; on macOS before that the page's own request on its way to the host.
 */
export function isFullscreen(): boolean {
  return (IS_WINDOWS ? null : macTarget()) ?? fsTarget() ?? appWindow.isFullscreen();
}

/** macOS: fullscreen owns the window's size, from the page's request to the end of the way out, either kind. */
export function fsOwnsSize(): boolean {
  return !IS_WINDOWS && (macPending === true || hostCall(() => optional.fsOwnsSize?.() ?? false, false));
}
