/**
 * A page of a plugin's that comes back scrolled to where it was left (`PluginSection.svelte`).
 *
 * How far is noted as the page scrolls: at the moment of leaving there is no box left to ask. A page whose
 * plugin started again meanwhile is not as long yet as it was, so the place is asked for again as the
 * page grows, until it is reached or the viewer scrolls it themselves.
 */

import { tick } from 'svelte';
import { deferWhileResizing, forgetDeferred } from '../chrome.svelte';
import { scrolledTo } from '../scrolled';

/** What only the viewer does to a box that scrolls. Its scrollbar is pressed like the rest of it. */
const BY_HAND = ['wheel', 'pointerdown', 'keydown'] as const;

/** Scrolls `box`, which holds `page`, to `back`, and answers what ends it and says how far the page was left. */
export function keepScroll(box: HTMLElement, page: HTMLElement, back: number): () => number {
  let top = back;
  let pending = true;
  const note = (e: Event) => {
    if (!pending) top = scrolledTo(e, box);
  };
  const byHand = () => {
    // As far as it got is where it is from here on: a press scrolls nothing and says nothing of it.
    if (pending) top = box.scrollTop;
    pending = false;
  };
  const reach = () => {
    // A box is not read while the window is resized by hand: once, at the release.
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
