// A window of the page's own beside the player's: Skathi's `<SkWindow>` paints a part of the page's tree in a
// second system window. The settings open in one when the player is too small for their sheet
// (`lib/settings-place.ts`).
//
// CSS (`@media`, viewport units, `position: fixed`) answers for the window that paints the element;
// `window.innerWidth`, `matchMedia()`, `appWindow` and the `blur` and `focus` of `window` stay the player's.
import { SkWindow } from '@skathi-native/runtime/svelte';

import { count } from './calls';
import { appWindow, hostCall, mpv, optional } from './native';
import { IS_WINDOWS } from './platform';

/**
 * The settings' window does not belong to the player's (`taskbar={false}`) and floats over it by itself
 * (`alwaysOnTop`): an owned window takes the owner's always-on-top away on Windows, and on macOS lags behind
 * the pointer and moves with the player (KNOWN-ISSUES 103). `SettingsHost` does the rest: hidden while the
 * player is minimized (`onPlayerMinimized`), in front again when the mini player comes or goes
 * (`windowRaise`). It stays in its Space when the player is moved to another one.
 */
export const HostWindow = SkWindow;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const host = globalThis as unknown as {
  __sk_window_open?: unknown;
  __sk_window_popouts?: () => string;
  getScreenDetails?: () => Promise<{
    screens: readonly { availLeft: number; availTop: number; availWidth: number; availHeight: number; width: number; height: number; label: string }[];
  }>;
};

/** A stock workload and the unit tests cannot. */
export function canHostWindow(): boolean {
  return typeof host.__sk_window_open === 'function';
}

/**
 * The bounds to open a window with, for the content to stand at `content`. A live change of `bounds` places
 * the content, but on macOS the window is *opened* with its frame's corner there, the title bar's height
 * lower. `SettingsHost` corrects the place once if this is off.
 */
export function openingBounds(content: Rect, titleBar: number): Rect {
  return IS_WINDOWS ? content : { ...content, y: content.y - titleBar };
}

/** CSS px in the coordinates `bounds` takes. */
export function playerFrame(): Rect {
  count('settingsWindow.playerFrame');
  const b = appWindow.getBounds();
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

export interface HostDisplay {
  label: string;
  width: number;
  height: number;
  area: Rect;
}

/** In the coordinates of `playerFrame`. The screen the page knows of, where the host lists none. */
export async function displays(): Promise<HostDisplay[]> {
  count('settingsWindow.displays');
  try {
    const details = await host.getScreenDetails?.();
    if (details?.screens.length) {
      return details.screens.map((s) => ({
        label: s.label,
        width: s.width,
        height: s.height,
        area: { x: s.availLeft, y: s.availTop, width: s.availWidth, height: s.availHeight },
      }));
    }
  } catch {
  }
  const sc = window.screen as Screen & { availLeft?: number; availTop?: number };
  return [
    {
      label: '',
      width: sc.width,
      height: sc.height,
      area: { x: sc.availLeft ?? 0, y: sc.availTop ?? 0, width: sc.availWidth, height: sc.availHeight },
    },
  ];
}

/**
 * The frame of a window of ours, title bar included, and whether it is the key window. Null when it is not
 * open.
 * TODO(skathi-api): `<SkWindow>` reports neither its position nor a move. This reads the host's list of
 * pop-outs: on macOS points from the top left of the primary display, on Windows physical px, divided here by
 * the player's scale.
 */
export function windowFrame(root: Element | null): { frame: Rect; key: boolean; shown: boolean; child: boolean } | null {
  const node = (root as unknown as { __skId?: number } | null)?.__skId;
  if (node === undefined || typeof host.__sk_window_popouts !== 'function') return null;
  count('settingsWindow.frame');
  try {
    const list = JSON.parse(host.__sk_window_popouts()) as {
      node: number;
      rect: [number, number, number, number] | null;
      foreground: boolean;
      shown: boolean;
      ownedByMain: boolean;
    }[];
    const w = list.find((p) => p.node === node);
    if (!w?.rect) return null;
    const k = IS_WINDOWS ? 1 / appWindow.scaleFactor : 1;
    return {
      // Left, top, right, bottom on both systems.
      frame: { x: w.rect[0] * k, y: w.rect[1] * k, width: (w.rect[2] - w.rect[0]) * k, height: (w.rect[3] - w.rect[1]) * k },
      key: w.foreground,
      shown: w.shown,
      child: w.ownedByMain,
    };
  } catch {
    return null;
  }
}

/**
 * Where the window's content is, from its frame. On Windows the frame has also the invisible sizing border,
 * as wide at the left, the right and the bottom (7.3 CSS px at 150 %; KNOWN-ISSUES 62).
 */
export function contentOf(frame: Rect, size: { width: number; height: number }): Rect {
  const border = IS_WINDOWS ? Math.max(0, (frame.width - size.width) / 2) : 0;
  return { x: frame.x + border, y: frame.y + frame.height - size.height - border, width: size.width, height: size.height };
}

/**
 * With the keyboard. False where the host has no call for it: the caller then hides the window and shows it.
 * TODO(skathi-api): `<SkWindow>` has no `focus()`; hiding and showing leaves its picture up to 2 s behind on
 * macOS.
 */
export function windowToFront(): boolean {
  count('settingsWindow.front');
  return hostCall(() => optional.ownWindow?.('front') ?? false, false);
}

/**
 * macOS: in front of the windows of its level, without the keyboard. The mini player's panel, and the
 * player's window on the way back, are ordered in over it: called after either. Windows needs none.
 */
export function windowRaise(): boolean {
  count('settingsWindow.raise');
  return hostCall(() => optional.ownWindow?.('raise') ?? false, false);
}

/**
 * macOS: true as the player's window is minimized, false as it comes back. Nothing on Windows, where the
 * settings stay up beside a minimized player. Returns the unsubscribe.
 */
export function onPlayerMinimized(minimized: (on: boolean) => void): () => void {
  if (IS_WINDOWS) return () => {};
  const down = () => minimized(true);
  const up = () => minimized(false);
  appWindow.addEventListener('minimize', down);
  appWindow.addEventListener('restore', up);
  return () => {
    appWindow.removeEventListener('minimize', down);
    appWindow.removeEventListener('restore', up);
  };
}

/** macOS: for settings asked for from the app menu while the player is already in the Dock. False on Windows. */
export function playerMinimized(): boolean {
  if (IS_WINDOWS) return false;
  count('settingsWindow.playerMinimized');
  return hostCall(() => appWindow.isMinimized(), false);
}

/** macOS; answered with the `restore` event `onPlayerMinimized` hears. */
export function restorePlayer(): void {
  if (IS_WINDOWS) return;
  count('settingsWindow.restorePlayer');
  hostCall(() => appWindow.restore(), undefined);
}

/**
 * Whether fullscreen takes the settings into the sheet. macOS: a player that goes into a fullscreen Space of
 * its own leaves the window behind on its desktop.
 */
export const FULLSCREEN_TAKES_SETTINGS = !IS_WINDOWS;

/** `FPUI_GLASS_SETTINGS=sheet
 *  window`. */
export function forcedSettingsPlace(): 'sheet' | 'window' | null {
  try {
    const v = mpv.glassEnv('FPUI_GLASS_SETTINGS');
    return v === 'sheet' || v === 'window' ? v : null;
  } catch {
    return null;
  }
}
