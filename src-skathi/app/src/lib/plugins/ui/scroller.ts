/** What of an element is in view, followed as the box around it scrolls. */
import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
import { observedSize } from '$lib/dom';
import { scrolledTo } from '$lib/scrolled';
import type { Place } from './way-back';

/** Where a pressed card stands, `down` its list's first line. */
export function standsAt(card: Element, down: number): Place {
  const top = card.getBoundingClientRect().top - scrollerOf(card).getBoundingClientRect().top;
  return { top, list: top - down, left: card.closest('.rail-view')?.scrollLeft ?? 0 };
}

/**
 * Scrolls the page to where a list stood: so that its card, `down` its first line now, is where it was on
 * screen, whatever has changed above it, or, with no card (`null`), the list itself.
 */
export function putBack(list: Element, down: number | null, place: Place): void {
  const box = scrollerOf(list);
  const top = list.getBoundingClientRect().top - box.getBoundingClientRect().top;
  box.scrollTop += down === null ? top - place.list : top + down - place.top;
  const rail = list.closest('.rail-view');
  if (rail) rail.scrollLeft = place.left;
}

/** Scrolls the page no more than it takes to have all of a card in view. Skathi moves the focus and leaves what scrolls where it was. */
export function reveal(list: Element, down: number, height: number): void {
  const box = scrollerOf(list);
  const top = list.getBoundingClientRect().top + down;
  const view = box.getBoundingClientRect();
  if (top < view.top + 8) box.scrollTop += top - view.top - 8;
  else if (top + height > view.bottom - 8) box.scrollTop += top + height - view.bottom + 8;
}

const BY_HAND = ['pointerdown', 'wheel', 'keydown'] as const;

/** Calls `then` at the viewer's next press, turn of the wheel or key, and not for the one being handled now. */
export function atNextHand(then: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const timer = setTimeout(() => {
    for (const name of BY_HAND) window.addEventListener(name, then, { capture: true, passive: true });
  }, 0);
  return () => {
    clearTimeout(timer);
    for (const name of BY_HAND) window.removeEventListener(name, then, { capture: true });
  };
}

/** The box that scrolls an element up and down, or the document's. */
export function scrollerOf(el: Element): HTMLElement {
  for (let box = el.parentElement; box; box = box.parentElement) {
    const y = getComputedStyle(box).overflowY;
    if (y === 'auto' || y === 'scroll') return box;
  }
  return document.documentElement;
}

export interface Seen {
  width: number;
  /** The stretch in view, from the element's own top. */
  from: number;
  to: number;
}

/**
 * Calls `set` now and whenever the element's width, or what of it is in view, changes. An element that came
 * into another box, or changed places with a neighbour, is watched anew (`Surface.place`).
 */
export function watchView(el: HTMLElement, set: (seen: Seen) => void): () => void {
  const box = scrollerOf(el);
  let last: Seen = { width: -1, from: 0, to: 0 };
  let top = 0;
  let height = -1;
  const measure = () => {
    top = box.scrollTop;
    const mine = el.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    put({ width: mine.width, from: view.top - mine.top, to: view.bottom - mine.top });
  };
  const put = (next: Seen) => {
    if (next.width === last.width && next.from === last.from && next.to === last.to) return;
    set((last = next));
  };
  // A scroll moves the view over the element and nothing else: no box is read for it.
  const scrolled = (e: Event) => {
    const by = scrolledTo(e, box) - top;
    top += by;
    put({ width: last.width, from: last.from + by, to: last.to + by });
  };
  // The observer's own sizes while the window is resized by hand: a box read from its callback lays the page
  // out once more. What stands above may have changed its height as well, which is measured at the release.
  const observer = new ResizeObserver((entries) => {
    const next = { ...last };
    let more = false;
    for (const e of entries) {
      const size = observedSize(e);
      if (e.target === el) {
        next.width = size.width;
        // Longer or shorter with the page as long as it was: cards went over to it from a list above.
        if (size.height !== height) more = true;
        height = size.height;
      }
      else if (e.target === box) next.to = next.from + size.height;
      else more = true;
    }
    if (next.to !== last.to) more = true;
    put(next);
    if (more && !deferWhileResizing(measure)) measure();
  });
  observer.observe(el);
  observer.observe(box);
  const root = el.closest('.plugin-ui');
  if (root && root !== box) observer.observe(root);
  box.addEventListener('scroll', scrolled, { passive: true });
  // Made anew mid-resize too (a plugin's change can move the grid): its first look waits for the release as well.
  if (!deferWhileResizing(measure)) measure();
  return () => {
    observer.disconnect();
    forgetDeferred(measure);
    box.removeEventListener('scroll', scrolled);
  };
}
