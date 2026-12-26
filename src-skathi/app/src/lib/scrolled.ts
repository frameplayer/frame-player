/**
 * How far a box is scrolled, read once for a `scroll` event by whoever hears it first. Skathi lays the page
 * out at a read of `scrollTop` when anything has changed since the last frame, which a list that draws what
 * is in view does at that very event (5 ms a line of cards, of a frame's 8.3 at 120 Hz).
 */
const read = new WeakMap<Event, number>();

export function scrolledTo(e: Event, box: HTMLElement): number {
  let top = read.get(e);
  if (top === undefined) read.set(e, (top = box.scrollTop));
  return top;
}
