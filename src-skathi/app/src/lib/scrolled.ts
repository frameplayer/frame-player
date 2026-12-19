/**
 * How far a box is scrolled, as its `scroll` event is handled: read once for an event, by whoever hears it first.
 *
 * Skathi lays the page out at a read of `scrollTop` when anything in the page has changed since the last frame.
 * A list that draws what is in view changes it at that very event, so each listener after it, and each read put
 * off to the next frame, paid for a layout of its own (measured on a plugin's grid: 5 ms a line of cards, of a
 * frame's 8.3 at 120 Hz).
 */
const read = new WeakMap<Event, number>();

export function scrolledTo(e: Event, box: HTMLElement): number {
  let top = read.get(e);
  if (top === undefined) read.set(e, (top = box.scrollTop));
  return top;
}
