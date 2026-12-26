/**
 * The tooltips: one delegated mechanism for every `[data-tip]`, instead of the
 * native `title` (which neither engine lets us place or style). The listeners
 * are the window's; `Tooltip.svelte` only draws what is in `tips`.
 *
 * Out of the page's script, where the listeners were registered in `onMount`
 * and the state sat beside it. `initTooltips` is still called at that same
 * point of the start-up (see boot.ts).
 */

import { OWN_WINDOW_ROOTS } from './dom';

class Tips {
  // Custom tooltips: one delegated mechanism for every [data-tip]. `below` is
  // the side it would rather stand on; the engine puts it on the other when
  // that one has no room (Tooltip.svelte).
  tooltip = $state<{ text: string; below: boolean } | null>(null);
  /// The window the anchor is drawn in when that is not the player's: the root
  /// of a window of the page's own (the settings', `SettingsHost`; a level of
  /// the right-click menu, `PopupContextMenu`). The tip is drawn there, by that
  /// window's own `Tooltip`: a CSS anchor is found in the window that draws
  /// both, and `innerWidth` is the player's whoever asks.
  host = $state<Element | null>(null);
  /// The widest the tip may be in `host`, or null in the player's window,
  /// where the style's own limit holds. A window of the page's own can be
  /// narrower than a tip (a menu level is 256px), and what does not fit in it
  /// is not drawn at all.
  maxWidth = $state<number | null>(null);
}

export const tips = new Tips();

/// The room kept between a tip and the edges of a window of the page's own: the
/// tip's inline margin (Tooltip.svelte), which the engine keeps inside the window.
const TIP_EDGE = 8;

/// The attribute that makes an element the tip's anchor (`anchor-name: --tip`,
/// app.css). An attribute and not a class or a style: Svelte writes `class` and
/// `style` whole when a component's expression changes, and would take the
/// name off an anchor whose tip is up. One element carries it at a time.
const ANCHOR_ATTR = 'data-tip-anchor';
let anchored: Element | null = null;

function anchorOn(el: Element | null) {
  if (anchored === el) return;
  anchored?.removeAttribute(ANCHOR_ATTR);
  anchored = el;
  el?.setAttribute(ANCHOR_ATTR, '');
}

let tipTimer: ReturnType<typeof setTimeout> | undefined;
/// The window of the page's own whose anchor the pending timer is for (null:
/// the player's window, or nothing pending).
let waitingIn: Element | null = null;
/// The anchor whose tip is waiting for its delay or is up. The pointer moving
/// about inside it — from a menu row's name to the line under it — is neither
/// a leaving nor a new hover: taken for both, it took the tip down and brought
/// it back 450 ms later, a blink at every such step.
let hovered: Element | null = null;

/// The anchor a press took the tip down on, which stays quiet until the
/// pointer is over something else. A button that swaps its icon on click
/// (mute, play) removes the node under a stationary cursor, and the browser
/// re-dispatches `pointerover` for the one that replaces it — which used to
/// read as a fresh hover and bring the tip back 450 ms after the click took
/// it away.
let pressed: Element | null = null;

/// The anchor of the tip on screen, watched for its `data-tip` changing under
/// it. A tip read its text once, when it appeared, so one that names a value —
/// the volume slider's "Volume: 30" — went on saying 30 while the wheel took
/// the volume to 80 under a stationary cursor. Watching the attribute rather
/// than the value keeps this file knowing nothing about what a tip says.
let shown: HTMLElement | null = null;
let watcher: MutationObserver | null = null;
/// A new text for the watcher is waiting for the next frame.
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

/// The anchor a drag holds up: a slider whose tip names its value. Its tip is
/// on screen from the press to the release wherever the pointer goes — the
/// value is changing, and the tip is where it is read — and comes down at the
/// release only if the pointer is off the anchor by then. Before, the pointer
/// leaving the slider mid-drag took the tip with it (`pointerout`).
let held: HTMLElement | null = null;

/// Whether a press on this anchor starts a drag whose value its tip shows: a
/// range input, or an element marked `data-tip-drag` (the volume's popup,
/// whose slider is the page's own).
function dragsValue(el: Element): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    ((el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range') || el.hasAttribute('data-tip-drag'))
  );
}

/// Takes a tooltip down at once — for a press anywhere, which comes before
/// the pointer has moved off the anchor. Given the press's target, the
/// anchor under it stays quiet until the pointer leaves it — unless the press
/// starts a slider's drag, whose tip comes up at once and stays (`held`).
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

/// The volume: its slider in the bar, or the popup it is in a narrow one.
export const VOLUME_CONTROL = '.volumebar, .volpop';

/// Shows at once the tip that names the value of the control under `target`, which is being changed there without a
/// press (the wheel).
export function raiseTip(target: EventTarget | null) {
  const el = target instanceof Element ? target.closest('[data-tip]') : null;
  if (held || !el || !dragsValue(el) || (el === shown && tips.tooltip)) return;
  pressed = null;
  clearTimeout(tipTimer);
  waitingIn = null;
  hovered = el;
  place(el);
}

/// The volume's own tip is on screen, and says every change of it: the OSD would say it twice.
export const volumeTipUp = (): boolean => !!tips.tooltip && !!shown?.closest(VOLUME_CONTROL);

/// The drag that held a tip ended at this point: down unless the pointer is
/// still over its anchor, where an ordinary hover keeps it.
function releaseHeld(x: number, y: number) {
  const el = held;
  if (!el) return;
  held = null;
  const over = document.elementFromPoint(x, y)?.closest('[data-tip]');
  if (over !== el) clearTip();
}

/// Shows `el`'s tip, anchored to it. Run when the hover delay is over, and
/// again whenever the anchor's text changes while its tip is up.
///
/// Where it stands is the engine's, by CSS anchor positioning (Tooltip.svelte):
/// over its anchor, or under it where that is the preference, on the other side
/// when the first has no room, slid along to stay inside the window, and moved
/// with its anchor in the same frame. That replaced a measure-then-place pass
/// in script, whose every failure was a size read in the wrong frame: a window
/// of the page's own lays its page out at its own pace, so a long tip after a
/// short one was centered as if short and cut off by a menu level's edge, a box
/// not laid out yet read 0×0, and a row that moved under its tip (a choice that
/// adds a row above it) left the tip where the row had been until the pointer
/// moved on. None of those has a frame to be wrong in any more.
function place(el: HTMLElement) {
  const text = el.getAttribute('data-tip');
  // The anchor may have been removed during the wait: an element that is not
  // in the document is no anchor, and the tip would stand where its own
  // properties put it, with no anchor left to send a pointerout.
  if (!el.isConnected || !text) {
    clearTip();
    return;
  }
  // Every root of a window of the page's own, not the settings' alone: the tip
  // of a menu level is drawn in that level.
  const host = el.closest(OWN_WINDOW_ROOTS);
  tips.host = host;
  tips.maxWidth = host ? Math.max(120, host.clientWidth - 2 * TIP_EDGE) : null;
  anchorOn(el);
  // Above by default, which is right for anything in a bar: the tip appears
  // over the picture rather than over the next control. An element opts out
  // with `data-tip-below` when the thing it names is *above* it and would be
  // covered — a recents card, where the tip belongs to the poster it would
  // otherwise hide. In a menu level it is below: a row's neighbors above it
  // are the title and the choice it belongs to, and under it there is nearly
  // always room. Only the preference: the engine flips it when there is none.
  tips.tooltip = { text, below: !!host?.matches('.popmenu') || el.hasAttribute('data-tip-below') };
  if (shown !== el) {
    watcher?.disconnect();
    shown = el;
    watcher?.observe(el, { attributes: true, attributeFilter: ['data-tip'] });
  }
}

/// The pointer has left the window `root` is the root of, or that window is
/// closing: a tip drawn there comes down. Such a window hears no `pointerout`
/// when the pointer goes from an anchor straight past its edge, and the tip of
/// a menu level's cell stayed up over a menu the pointer had left.
export function leaveTipHost(root: Element) {
  if (held) return;
  // Also a tip still waiting for its delay: `tips.host` is not this window
  // yet, and the timer drew the tip in a menu the pointer had already left.
  if (waitingIn === root) {
    clearTimeout(tipTimer);
    waitingIn = null;
    hovered = null;
  }
  // Only what is drawn there: `tips.host` outlives its tip, and a tip waiting
  // in the player's window is not this window's to cancel.
  if (tips.host === root && tips.tooltip) {
    hovered = null;
    takeDown();
  }
}

/// The window `root` is the root of is being resized by hand: its tip comes
/// down and one waiting there is dropped, so neither is laid out again at every
/// step of the resize. The pointer is on the window's edge by then, off
/// any anchor, and such a window sends no `pointerout` for it.
export function resizeTipHost(root: Element) {
  leaveTipHost(root);
}

/// Registers the window's listeners and returns their removal.
export function initTooltips(): () => void {
  // **A tooltip is cleared by the pointer not being over an anchor, never by
  // being told it left one.** `pointerout` is not delivered when the hovered
  // node is *removed* (measured, both engines), and the transition from the
  // start screen into playback removes anchors under a stationary cursor by
  // the handful — the torrent file picker being the one that gets noticed.
  // Relying on that event alone left a tooltip nothing could dismiss: moving
  // the mouse over the video hit the early return below, so only a click
  // (which clears it in the pointerdown capture handler) or landing on
  // another anchor would take it away.
  const onTipOver = (e: PointerEvent) => {
    // A drag holds its own tip, wherever the pointer goes meanwhile.
    if (held) return;
    const el = (e.target as HTMLElement | null)?.closest('[data-tip]') as HTMLElement | null;
    const text = el?.getAttribute('data-tip');
    if (el !== pressed) pressed = null;
    else if (el) {
      clearTimeout(tipTimer);
      return;
    }
    if (!el || !text) {
      // The pointer is over something that has no tooltip, which is the
      // authoritative "nothing to show" — including the pointerover the
      // browser re-dispatches for whatever is revealed when an element under
      // the cursor disappears.
      clearTip();
      return;
    }
    if (hovered === el) return;
    // Another anchor than the one whose tip is up: that tip goes now, not when
    // this one's delay is over. A window of the page's own sends no
    // `pointerout` from one cell to the next, and a menu level's tip stayed up
    // over the neighbor the pointer had moved to — or, the row having moved
    // under a still pointer, under a row it was not about.
    if (shown && shown !== el) clearTip();
    clearTimeout(tipTimer);
    hovered = el;
    waitingIn = el.closest(OWN_WINDOW_ROOTS);
    tipTimer = setTimeout(() => place(el), 450);
  };
  const onTipOut = (e: PointerEvent) => {
    const from = (e.target as Element | null)?.closest('[data-tip]');
    if (held || !from) return;
    // On to another part of the same anchor: still over it.
    if ((e.relatedTarget as Element | null)?.closest('[data-tip]') === from) return;
    clearTip();
  };
  // The end of a held drag. Capture, because a slider's own handlers stop
  // their events; `pointercancel` too, which is how a drag lost to the system
  // ends.
  const onRelease = (e: PointerEvent) => releaseHeld(e.clientX, e.clientY);

  // Only while a tip is up, and only its own anchor: one observer, created
  // here and re-pointed by `place`. An attribute set to the same string does
  // not reach Svelte's DOM — nor, in Skathi, a mutation record — so this
  // fires on a real change only.
  // At most once a frame: a dragged slider renames its anchor on every move,
  // and only the text of the frame that is painted is ever read.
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
