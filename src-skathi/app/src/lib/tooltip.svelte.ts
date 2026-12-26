/**
 * The tooltips: one delegated mechanism for every `[data-tip]`, instead of the native `title`, which cannot be placed
 * or styled. The listeners are the window's; `Tooltip.svelte` only draws what is in `tips`.
 */

import { OWN_WINDOW_ROOTS } from './dom';

class Tips {
  /// `below` is the side it would rather stand on; the engine flips it where there is no room (Tooltip.svelte).
  tooltip = $state<{ text: string; below: boolean } | null>(null);
  /// The root of the window the anchor is drawn in when that is one of the page's own (`SettingsHost`,
  /// `PopupContextMenu`): the tip is drawn there, since a CSS anchor is found only in the window that draws both.
  host = $state<Element | null>(null);
  /// The widest the tip may be in `host`, or null in the player's window. What does not fit in such a window (a
  /// menu level is 256px) is not drawn at all.
  maxWidth = $state<number | null>(null);
}

export const tips = new Tips();

/// The tip's inline margin (Tooltip.svelte), which the engine keeps inside the window.
const TIP_EDGE = 8;

/// The attribute that makes an element the tip's anchor (`anchor-name: --tip`, app.css). Not a class or a style:
/// Svelte writes those whole when a component's expression changes, and would take the name off.
const ANCHOR_ATTR = 'data-tip-anchor';
let anchored: Element | null = null;

function anchorOn(el: Element | null) {
  if (anchored === el) return;
  anchored?.removeAttribute(ANCHOR_ATTR);
  anchored = el;
  el?.setAttribute(ANCHOR_ATTR, '');
}

let tipTimer: ReturnType<typeof setTimeout> | undefined;
/// The window of the page's own whose anchor the pending timer is for.
let waitingIn: Element | null = null;
/// The anchor whose tip is waiting for its delay or is up. The pointer moving about inside it is neither a leaving
/// nor a new hover.
let hovered: Element | null = null;

/// The anchor a press took the tip down on, quiet until the pointer is over something else. A button that swaps its
/// icon on click removes the node under a still cursor, and the browser sends `pointerover` for the new one.
let pressed: Element | null = null;

/// The anchor of the tip on screen, watched for its `data-tip` changing under it: the wheel moves the volume under
/// a still cursor.
let shown: HTMLElement | null = null;
let watcher: MutationObserver | null = null;
let replaceQueued = false;

function clearTip() {
  clearTimeout(tipTimer);
  waitingIn = null;
  hovered = null;
  takeDown();
}

/// The tip on screen comes down; one still waiting for its delay is left alone.
function takeDown() {
  tips.tooltip = null;
  watcher?.disconnect();
  shown = null;
  anchorOn(null);
}

/// The slider being dragged, whose tip names its value: on screen from the press to the release wherever the
/// pointer goes.
let held: HTMLElement | null = null;

/// Whether a press on this anchor starts a drag whose value its tip shows: a range input, or an element marked
/// `data-tip-drag`.
function dragsValue(el: Element): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    ((el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range') || el.hasAttribute('data-tip-drag'))
  );
}

/// Takes a tooltip down at once, for a press anywhere. The anchor under the press's target stays quiet until the
/// pointer leaves it, unless the press starts a slider's drag (`held`).
export function hideTooltip(target?: EventTarget | null) {
  const anchor = target instanceof Element ? target.closest('[data-tip]') : null;
  if (anchor && dragsValue(anchor) && !anchor.hasAttribute('disabled')) {
    pressed = null;
    held = anchor;
    hovered = anchor;
    clearTimeout(tipTimer);
    place(anchor);
    return;
  }
  held = null;
  clearTip();
  pressed = anchor;
}

export const VOLUME_CONTROL = '.volumebar, .volpop';

/// Shows at once the tip of the control under `target`, whose value is being changed there without a press (the
/// wheel).
export function raiseTip(target: EventTarget | null) {
  const el = target instanceof Element ? target.closest('[data-tip]') : null;
  if (held || !el || !dragsValue(el) || (el === shown && tips.tooltip)) return;
  pressed = null;
  clearTimeout(tipTimer);
  waitingIn = null;
  hovered = el;
  place(el);
}

/// The volume's own tip is on screen and says every change of it, so the OSD need not.
export const volumeTipUp = (): boolean => !!tips.tooltip && !!shown?.closest(VOLUME_CONTROL);

/// The drag that held a tip ended at this point: down unless the pointer is still over its anchor.
function releaseHeld(x: number, y: number) {
  const el = held;
  if (!el) return;
  held = null;
  const over = document.elementFromPoint(x, y)?.closest('[data-tip]');
  if (over !== el) clearTip();
}

/// Shows `el`'s tip, anchored to it: when the hover delay is over, and whenever the anchor's text changes
/// meanwhile. Where it stands is the engine's, by CSS anchor positioning (Tooltip.svelte), so nothing here is
/// measured.
function place(el: HTMLElement) {
  const text = el.getAttribute('data-tip');
  // The anchor may have been removed during the wait, and would send no pointerout.
  if (!el.isConnected || !text) {
    clearTip();
    return;
  }
  const host = el.closest(OWN_WINDOW_ROOTS);
  tips.host = host;
  tips.maxWidth = host ? Math.max(120, host.clientWidth - 2 * TIP_EDGE) : null;
  anchorOn(el);
  // Above by default: over the picture rather than the next control. An element opts out with `data-tip-below`
  // where it would cover the very thing it names (a recents card's poster). In a menu level it is below: above are
  // the row's title and choice.
  tips.tooltip = { text, below: !!host?.matches('.popmenu') || el.hasAttribute('data-tip-below') };
  if (shown !== el) {
    watcher?.disconnect();
    shown = el;
    watcher?.observe(el, { attributes: true, attributeFilter: ['data-tip'] });
  }
}

/// The pointer has left the window `root` is the root of, or that window is closing: such a window hears no
/// `pointerout` when the pointer goes from an anchor straight past its edge.
export function leaveTipHost(root: Element) {
  if (held) return;
  // Also a tip still waiting for its delay: `tips.host` is not this window yet.
  if (waitingIn === root) {
    clearTimeout(tipTimer);
    waitingIn = null;
    hovered = null;
  }
  // Only what is drawn there: `tips.host` outlives its tip.
  if (tips.host === root && tips.tooltip) {
    hovered = null;
    takeDown();
  }
}

/// The window `root` is the root of is being resized by hand: its tip is not to be laid out again at every step.
export function resizeTipHost(root: Element) {
  leaveTipHost(root);
}

/// Registers the window's listeners and returns their removal.
export function initTooltips(): () => void {
  // **A tooltip is cleared by the pointer not being over an anchor, never by being told it left one**: `pointerout`
  // is not delivered when the hovered node is *removed* (both engines), as when the start screen gives way to
  // playback.
  const onTipOver = (e: PointerEvent) => {
    if (held) return;
    const el = (e.target as HTMLElement | null)?.closest('[data-tip]') as HTMLElement | null;
    const text = el?.getAttribute('data-tip');
    if (el !== pressed) pressed = null;
    else if (el) {
      clearTimeout(tipTimer);
      return;
    }
    if (!el || !text) {
      // Also the pointerover the browser sends for what is revealed when an element under the cursor disappears.
      clearTip();
      return;
    }
    if (hovered === el) return;
    // Another anchor than the one whose tip is up: a window of the page's own sends no `pointerout` from one cell
    // to the next.
    if (shown && shown !== el) clearTip();
    clearTimeout(tipTimer);
    hovered = el;
    waitingIn = el.closest(OWN_WINDOW_ROOTS);
    tipTimer = setTimeout(() => place(el), 450);
  };
  const onTipOut = (e: PointerEvent) => {
    const from = (e.target as Element | null)?.closest('[data-tip]');
    if (held || !from) return;
    if ((e.relatedTarget as Element | null)?.closest('[data-tip]') === from) return;
    clearTip();
  };
  // Capture, because a slider's own handlers stop their events; `pointercancel` is how a drag lost to the system
  // ends.
  const onRelease = (e: PointerEvent) => releaseHeld(e.clientX, e.clientY);

  // One observer, re-pointed by `place`. At most once a frame: a dragged slider renames its anchor on every move.
  watcher = new MutationObserver(() => {
    if (replaceQueued) return;
    replaceQueued = true;
    requestAnimationFrame(() => {
      replaceQueued = false;
      if (shown && tips.tooltip) place(shown);
    });
  });

  window.addEventListener('pointerover', onTipOver);
  window.addEventListener('pointerout', onTipOut);
  window.addEventListener('pointerup', onRelease, true);
  window.addEventListener('pointercancel', onRelease, true);
  return () => {
    window.removeEventListener('pointerover', onTipOver);
    window.removeEventListener('pointerout', onTipOut);
    window.removeEventListener('pointerup', onRelease, true);
    window.removeEventListener('pointercancel', onRelease, true);
    held = null;
    clearTip();
    watcher = null;
  };
}
