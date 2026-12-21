/**
 * The corners and the window buttons as the viewer has them: the state of window-look.ts, and the
 * custom properties the stylesheets read (`--win-r`, `--isl-r`, `--bar-r`).
 */
import { tick } from 'svelte';
import { windowCorners } from '$host/window';
import { appearance } from './appearance.svelte';
import { BAR_MOVED_EVENT } from './bar-place';
import { chrome } from './chrome.svelte';
import { mini } from './window-prefs.svelte';
import {
  ROUNDING,
  corners,
  parseRounding,
  parseWindowButtons,
  withAll,
  withCorner,
  type CornerKey,
  type Corners,
  type Rounding,
  type WindowButtons,
} from './window-look';

/// The mini player's bar stands 6px in with corners of 12.
const MINI_CORNER = 18;

const ROUNDING_KEY = 'frameplayer.rounding';
const BUTTONS_KEY = 'frameplayer.windowButtons';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // it simply will not survive a restart
  }
}

class WindowLook {
  rounding = $state.raw<Rounding>(parseRounding(read(ROUNDING_KEY)));
  buttons = $state<WindowButtons>(parseWindowButtons(read(BUTTONS_KEY)));
  corners = $derived<Corners>(corners(this.rounding));
}

export const windowLook = new WindowLook();

export function setRounding(r: Rounding) {
  windowLook.rounding = r;
  write(ROUNDING_KEY, JSON.stringify(r));
}

export function setRoundingAll(v: number) {
  setRounding(withAll(windowLook.rounding, v));
}

export function setCorner(key: CornerKey, v: number) {
  setRounding(withCorner(windowLook.rounding, key, v));
}

/** Each radius on its own, from where they are; or back to the one slider. */
export function setCornersApart(apart: boolean) {
  setRounding({ ...windowLook.rounding, own: apart ? { ...windowLook.corners } : null });
}

export function resetRounding() {
  setRounding(ROUNDING);
}

export function setWindowButtons(v: WindowButtons) {
  windowLook.buttons = v;
  write(BUTTONS_KEY, v);
}

/** Start the standing effect. **Must be called from a component's initialization.** */
export function initWindowLook() {
  $effect(() => {
    const c = windowLook.corners;
    const style = document.documentElement.style;
    style.setProperty('--win-r', `${c.window}px`);
    style.setProperty('--isl-r', `${c.islands}px`);
    style.setProperty('--bar-r', `${c.bar}px`);
  });
  // Other buttons are other islands: the glass is told where they stand (shell/glass-content.ts).
  $effect(() => {
    void windowLook.buttons;
    void tick().then(() => window.dispatchEvent(new Event(BAR_MOVED_EVENT)));
  });
  // The window's own: square in fullscreen, and in the mini player as far round as its small bar
  // (Overrides.svelte: 6px in, 12px of its own) asks for. The classic bar has no islands to be concentric
  // with, and keeps the system's corners.
  $effect(() => {
    const own = appearance.panel ? windowLook.corners.window : 0;
    void windowCorners(chrome.fullscreen ? 0 : mini.on ? Math.min(own, MINI_CORNER) : own);
  });
}
