/**
 * Where the two bars are: the one source for everything placed against them, for script here and
 * for CSS as custom properties on the root (`publishEffect`; each is absent while its bar is not
 * rendered, so every `var()` carries a fallback).
 *
 * What is measured is the bar **as laid out**, whether or not it is on screen: `offsetTop` and
 * `offsetHeight`, which the 10px slide of a hiding bar does not move. Whether a thing gives way
 * while the bar is away is its own decision, from `chrome.idle`.
 *
 * A floating bar need not stand at the bottom, so there are two distances: `reach`, to the bar's
 * top edge wherever it is, for what hangs on the bar, and `floor`, what the bar takes from the
 * bottom of the picture. A text subtitle keeps off the band between `below` and `reach`
 * (bar-clear.ts).
 */

import { onBarLaidOut } from './bar-motion';
import { isLow } from './bar-place';
import { chrome } from './chrome.svelte';

class Bars {
  /// Bound by the bar; null whenever it is not rendered at all, which is the start screen.
  oscEl = $state<HTMLElement | null>(null);

  /// From the window's bottom edge to the bar's top edge, in CSS pixels; 0 while there is no bar.
  reach = $state(0);

  /// From the window's side edge to the bar's, the larger of the two sides.
  insetX = $state(0);
  /// From the window's right edge to the bar's.
  insetR = $state(0);
  /// From the window's bottom edge to the bar's bottom edge.
  below = $state(0);
  height = $state(0);
  /// Whether the bar stands in the window's lower part (always, but for a floating bar dragged up).
  low = $state(true);
  /// A floating bar was put somewhere new (bar-place.svelte.ts): measure again. No event says so.
  moved = $state(0);

  /// `reach` while the bar is in the window's lower part, 0 once the viewer has dragged it higher.
  get floor(): number {
    return this.low ? this.reach : 0;
  }

  /// State, so what is placed as a share of the window (`sub-pos` is one) recomputes with it.
  windowPx = $state(0);
  windowW = $state(0);

  /// What the room's panel takes from the window's right side, its margins included; 0 while it is
  /// not beside the picture. Written by the panel.
  side = $state(0);
  /// The same just over the control bar, where the skip button stands.
  sideLow = $state(0);
}

export const bars = new Bars();

function setVar(name: string, px: number | null) {
  const style = document.documentElement.style;
  if (px === null) style.removeProperty(name);
  else style.setProperty(name, `${px}px`);
}

function measureEffect() {
  $effect(() => {
    const el = bars.oscEl;
    const resizing = chrome.resizing;
    void bars.moved;
    const size = () => {
      bars.windowPx = window.innerHeight;
      bars.windowW = window.innerWidth;
    };
    const measure = () => {
      size();
      if (!el) {
        bars.reach = 0;
        bars.insetX = 0;
        bars.insetR = 0;
        bars.below = 0;
        bars.low = true;
        return;
      }
      // Not while the window is resized by hand: the window's height and the bar's layout belong to
      // different moments then, `reach` swings at every step, and each `--bar-reach` on the root
      // restyles the whole page. It is measured once the resize ends. A pixel of difference is not
      // news: both numbers are rounded on their own.
      if (resizing) return;
      const reach = Math.max(0, window.innerHeight - el.offsetTop);
      const insetR = Math.max(0, window.innerWidth - el.offsetLeft - el.offsetWidth);
      const insetX = Math.max(0, el.offsetLeft, insetR);
      const below = Math.max(0, window.innerHeight - el.offsetTop - el.offsetHeight);
      if (Math.abs(reach - bars.reach) > 1) bars.reach = reach;
      if (Math.abs(insetX - bars.insetX) > 1) bars.insetX = insetX;
      if (Math.abs(insetR - bars.insetR) > 1) bars.insetR = insetR;
      if (Math.abs(below - bars.below) > 1) bars.below = below;
      if (Math.abs(el.offsetHeight - bars.height) > 1) bars.height = el.offsetHeight;
      bars.low = isLow(below, window.innerHeight);
    };
    measure();
    window.addEventListener('resize', size);
    // The bar's box changes with the mode, not only with the window; the root's box is read once
    // the window's change has been laid out.
    const resized = new ResizeObserver(measure);
    if (el) resized.observe(el);
    resized.observe(document.documentElement);
    // A theme or a layout is an attribute on the root and may move the bar without resizing it:
    // read at the next frame, after the layout for it. Not the root's `style`, where the numbers
    // measured here are written: that would be a loop.
    let frame = 0;
    const restyled = new MutationObserver((list) => {
      if (!list.some((m) => m.attributeName !== 'style')) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    restyled.observe(document.documentElement, { attributes: true });
    // A floating bar is placed by its height, which has to be the new one before the places the
    // parts travel to are read (bar-motion.ts).
    const unread = onBarLaidOut(measure);
    return () => {
      unread();
      window.removeEventListener('resize', size);
      cancelAnimationFrame(frame);
      resized.disconnect();
      restyled.disconnect();
    };
  });
}

function publishEffect() {
  $effect(() => {
    const shown = bars.oscEl !== null && bars.reach > 0;
    setVar('--bar-reach', shown ? bars.reach : null);
    setVar('--bar-floor', shown ? bars.floor : null);
    chrome.barFloorPx = shown ? bars.floor : 0;
    setVar('--bar-inset-x', shown ? bars.insetX : null);
    setVar('--bar-inset-r', shown ? bars.insetR : null);
    setVar('--bar-below', shown ? bars.below : null);
  });
  $effect(() => {
    setVar('--top-reach', chrome.topBarPx > 0 ? chrome.topBarPx : null);
  });
  $effect(() => {
    setVar('--side-reach', bars.side > 0 ? bars.side : null);
    setVar('--side-low', bars.sideLow > 0 ? bars.sideLow : null);
  });
}

/** **Must be called from a component's initialization**: see the note on `initChrome`. */
export function initBars() {
  measureEffect();
  publishEffect();
}
