import { expect, it } from 'vitest';

import { RAIL_GESTURE_GAP_MS, RailWheel } from './wheel';

it('a swipe across that begins with a little more up than across is across, and keeps what it travelled', () => {
  const w = new RailWheel<string>();
  expect(w.route('a', 0, 0, 0)).toEqual({ way: null, by: 0, rail: 'a' });
  // The driven swipe of FPUI_GLASS_SEQ's `hptr:swipe2`: up first, then across.
  expect(w.route('a', -4, 6, 8)).toEqual({ way: null, by: 0, rail: 'a' });
  expect(w.route('a', -12, 11, 16)).toEqual({ way: null, by: 0, rail: 'a' });
  // A clear event: decided across, and the 44 travelled across handed over.
  expect(w.route('a', -28, 3, 24)).toEqual({ way: 'across', by: -44, rail: 'a' });
  // Up-and-down later on, the momentum's tail included, moves nothing.
  expect(w.route('a', 0, 2, 32)).toEqual({ way: 'across', by: 0, rail: 'a' });
  expect(w.route('a', -1, 3, 40)).toEqual({ way: 'across', by: -1, rail: 'a' });
});

it('a mouse wheel notch is down at once, a small one too', () => {
  expect(new RailWheel<string>().route('a', 0, 100, 0)).toEqual({ way: 'down', by: 100, rail: 'a' });
  expect(new RailWheel<string>().route('a', 0, -4, 0)).toEqual({ way: 'down', by: -4, rail: 'a' });
});

it('a gesture without a clear event is decided by what it travelled', () => {
  const w = new RailWheel<string>();
  expect(w.route('a', -10, 8, 0).way).toBe(null);
  expect(w.route('a', -10, 8, 8).way).toBe(null);
  expect(w.route('a', -5, 3, 16)).toEqual({ way: 'across', by: -25, rail: 'a' });
});

it('a pause longer than the gap starts another gesture', () => {
  const w = new RailWheel<string>();
  expect(w.route('a', -30, 0, 0).way).toBe('across');
  expect(w.route('a', 0, 30, RAIL_GESTURE_GAP_MS + 1)).toEqual({ way: 'down', by: 30, rail: 'a' });
  expect(w.route('a', -12, 0, RAIL_GESTURE_GAP_MS + 9)).toEqual({ way: 'down', by: 0, rail: 'a' });
});

/// A steady pace over the page, then over a rail the page brought under the pointer: what each event over the
/// rail asked of the page.
function pageThenRail(dy: number, w = new RailWheel<string>()) {
  let now = 0;
  for (let i = 0; i < 20; i++) w.elsewhere((now += 8));
  const over = Array.from({ length: 20 }, () => w.route('a', 0, dy, (now += 8)));
  return { w, now, over };
}

it('a page scrolled in small steps does not stand when a rail comes under the pointer', () => {
  for (const dy of [3, -3, 1]) {
    expect(pageThenRail(dy).over).toEqual(Array(20).fill({ way: 'down', by: dy, rail: 'a' }));
  }
  // A gesture that begins over a rail is still undecided at first: 13 events of 3 px, then all 42 of them.
  const fresh = new RailWheel<string>();
  const ways = Array.from({ length: 14 }, (_, i) => fresh.route('a', 0, 3, i * 8));
  expect(ways.slice(0, 13).every((r) => r.way === null)).toBe(true);
  expect(ways[13]).toEqual({ way: 'down', by: 42, rail: 'a' });
});

it('the page keeps its gesture over one rail after another, and what leans sideways in it', () => {
  const { w, now } = pageThenRail(3);
  expect(w.route('b', 0, 3, now + 8)).toEqual({ way: 'down', by: 3, rail: 'b' });
  w.elsewhere(now + 16);
  expect(w.route('b', 9, 1, now + 24)).toEqual({ way: 'down', by: 1, rail: 'b' });
});

it('a gesture decided down over one rail is down over the next, without a page between', () => {
  const w = new RailWheel<string>();
  w.route('a', 0, 30, 0);
  expect(w.route('b', 0, 1, 8)).toEqual({ way: 'down', by: 1, rail: 'b' });
});

it("a gesture a rail took across stays that rail's, over the page and over another rail", () => {
  const w = new RailWheel<string>();
  w.route('a', 20, 0, 0);
  expect(w.route('b', 12, 1, 8)).toEqual({ way: 'across', by: 12, rail: 'a' });
  w.elsewhere(16);
  expect(w.route('a', 5, 2, 24)).toEqual({ way: 'across', by: 5, rail: 'a' });
});

it('a rail that left the page has no more of the swipe, and one that did not keeps its own', () => {
  const w = new RailWheel<string>();
  w.route('a', 20, 0, 0);
  w.leave('b');
  expect(w.route('b', 12, 1, 8)).toEqual({ way: 'across', by: 12, rail: 'a' });
  w.leave('a');
  expect(w.route('b', 12, 1, 16)).toEqual({ way: 'across', by: 12, rail: 'b' });
});

it("a swipe across after the page stopped is the rail's: after the gap, or at once where the system says it began", () => {
  const paused = pageThenRail(3);
  expect(paused.w.route('a', 12, 0, paused.now + RAIL_GESTURE_GAP_MS + 1)).toEqual({ way: 'across', by: 12, rail: 'a' });
  const caught = pageThenRail(3);
  expect(caught.w.route('a', 0, 0, caught.now + 40, true).way).toBe(null);
  expect(caught.w.route('a', 12, 0, caught.now + 48)).toEqual({ way: 'across', by: 12, rail: 'a' });
});

it('a page gesture that stops outside a rail ends by the same gap', () => {
  const w = new RailWheel<string>();
  w.elsewhere(0);
  expect(w.route('a', -8, 0, RAIL_GESTURE_GAP_MS).way).toBe('down');
  expect(w.route('a', -8, 0, 2 * RAIL_GESTURE_GAP_MS + 1).way).toBe('across');
});
