/**
 * A page of a plugin's that comes back scrolled to where it was left (`PluginSection.svelte`).
 *
 * Noted as the page scrolls: at the moment of leaving there is no box left to ask. A page whose plugin
 * started again is not as long yet as it was, so the place is asked for again as it grows, until it is
 * reached or the viewer scrolls.
 */

import { tick } from 'svelte';
import { deferWhileResizing, forgetDeferred } from '../chrome.svelte';
import { scrolledTo } from '../scrolled';

/** What only the viewer does to a box that scrolls; a press on its scrollbar counts. */
const BY_HAND = ['wheel', 'pointerdown', 'keydown'] as const;

/** Scrolls `box`, which holds `page`, to `back`, and answers what ends it and says how far the page was left. */
export function keepScroll(box: HTMLElement, page: HTMLElement, back: number): () => number {
  let top = back;
  let pending = true;
  const note = (e: Event) => {
    if (!pending) top = scrolledTo(e, box);
  };
  const byHand = () => {
    // A press scrolls nothing and sends no scroll event, so the place is read here.
    if (pending) top = box.scrollTop;
    pending = false;
  };
  const reach = () => {
    // Not read while the window is resized by hand: once, at the release.
    if (!pending || deferWhileResizing(reach)) return;
    box.scrollTop = back;
    if (box.scrollTop >= back - 1) pending = false;
  };
  void tick().then(reach);
  const grown = new ResizeObserver(reach);
  grown.observe(page);
  box.addEventListener('scroll', note, { passive: true });
  for (const name of BY_HAND) box.addEventListener(name, byHand, { passive: true });
  return () => {
    pending = false;
    forgetDeferred(reach);
    grown.disconnect();
    box.removeEventListener('scroll', note);
    for (const name of BY_HAND) box.removeEventListener(name, byHand);
    return top;
  };
}
