// Menus in windows of their own: Skathi's menu levels (`createMenuLevel`). A level is an element of the page
// that Skathi paints in a borderless window of the player's: it may pass the player's edges, never takes the
// keyboard, and is placed, flipped and clamped to the work area by Skathi.
import { bindSubmenuTrigger, createMenuLevel, type SkMenuAim, type SkMenuBackdrop, type SkMenuCloseReason } from '@skathi-native/runtime';

import { count } from './calls';
import { hostCall, optional } from './native';

export type PopupBackdrop = Extract<SkMenuBackdrop, 'acrylic' | 'transparent' | 'none'>;

export interface PopupLevel {
  /** CSS px of the player's window, hung from `anchor`'s window. */
  openAt(anchor: Element, x: number, y: number): void;
  /** Or above it, when it does not fit under. */
  openUnder(anchor: Element): void;
  /** `keyboard`: its first row is made the active one. */
  openBeside(trigger: Element, keyboard: boolean): void;
  close(): void;
  /** The element Skathi paints as this level, null when it leaves. */
  attach(root: HTMLElement | null): void;
}

/** `close` and `reopen` are the page's doing, the rest the engine's. */
export type PopupCloseReason = SkMenuCloseReason;

let closedAt = -Infinity;

/** For a run (dev/menu-drive.ts `trace`): each step of a level's life. Null in a viewer's run. */
export const popupTrace: { sink: ((line: string) => void) | null } = { sink: null };

/**
 * How a crossed row decides about an open submenu (KNOWN-ISSUES 87): `motion` holds it only while the pointer
 * moves toward it, and gives the row under a resting pointer its turn after 75 ms; `wedge` is the engine's
 * default, a fixed zone with no time in it. A submenu takes its parent's.
 */
export type PopupAim = Extract<SkMenuAim, 'motion' | 'wedge'>;

/** For a run (dev/menu-drive.ts, FPUI_GLASS_MENU_AIM): `trace` has Skathi draw the pointer's path and the wedge's zone. */
export const popupAim: { trace: boolean; policy: PopupAim } = { trace: false, policy: 'motion' };

/**
 * In ms. Until a closed level's window is taken away, a change of the player's window to Skathi's panel or
 * back (always on top, the mini player) holds the main thread for about half a second (macOS).
 */
export function popupClosedAgo(): number {
  return performance.now() - closedAt;
}

export function canPopupMenu(): boolean {
  return typeof (globalThis as Record<string, unknown>).__sk_context_menu_open === 'function';
}

/** `shown` is told when the level opens (null) and when it closes, with the reason. */
export function popupLevel(
  backdrop: () => PopupBackdrop,
  shown: (open: boolean, reason: PopupCloseReason | null) => void,
  name = 'top',
): PopupLevel {
  const level = createMenuLevel({
    // The corner and the shadow stay Skathi's defaults.
    appearance: () => ({ backdrop: backdrop() }),
    aim: () => popupAim.policy,
    debugAim: () => popupAim.trace,
    onopen() {
      popupTrace.sink?.(`${name} shown`);
      shown(true, null);
    },
    onclose(reason) {
      closedAt = performance.now();
      popupTrace.sink?.(`${name} gone (${reason})`);
      shown(false, reason);
    },
  });
  return {
    openAt(anchor, x, y) {
      count('menu.openAt');
      // Over an open level the engine moves it to the new point, in this call; PopupContextMenu's `moving`
      // relies on it.
      level.open({ x, y, owner: anchor });
    },
    openUnder(anchor) {
      count('menu.openUnder');
      level.open(anchor);
    },
    openBeside(trigger, keyboard) {
      count('menu.openBeside');
      popupTrace.sink?.(`${name} openBeside${keyboard ? ' keyboard' : ''}`);
      level.openSubmenu(trigger, { keyboard });
    },
    close() {
      count('menu.close');
      level.close();
    },
    attach(root) {
      popupTrace.sink?.(`${name} attach ${root ? 'element' : 'none'}`);
      level.attach(root);
    },
  };
}

/**
 * Skathi opens it on a resting hover, on the right arrow and on Enter, and keeps it open while the pointer
 * travels to it. Returns the undoing.
 */
export function popupSubmenuTrigger(trigger: HTMLElement, open: (keyboard: boolean) => void): () => void {
  return bindSubmenuTrigger(trigger, ({ keyboard }) => open(keyboard));
}

/**
 * The engine takes a window's backdrop when it makes it, so the levels that go see-through while a picture
 * slider is dragged ask the host. macOS only; elsewhere the material stays.
 */
export function popupMaterialShown(shown: boolean): void {
  count('menu.material');
  hostCall(() => optional.popupMaterial?.(shown), undefined);
}

/** For the verbose log (macOS, `menu_watch.m`): `true` as the first level opens, `false` as the last closes. */
export function popupWatch(open: boolean): void {
  count('menu.watch');
  hostCall(() => optional.menuWatch?.(open), undefined);
}
