import { describe, expect, it } from 'vitest';
import { Ahead, AT_ONCE, QUIET } from './ahead';

/** A queue on a clock of its own: `tick(ms)` runs what is due. */
function queue() {
  let now = 0;
  let timers: { at: number; run: () => void; live: boolean }[] = [];
  let changes = 0;
  const ahead = new Ahead(
    (ms, run) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => (timer.live = false);
    },
    () => changes++,
  );
  const tick = (ms: number) => {
    now += ms;
    const due = timers.filter((t) => t.live && t.at <= now);
    timers = timers.filter((t) => !due.includes(t));
    for (const t of due) t.run();
  };
  const running = () => [...ahead.running.keys()];
  return { ahead, tick, running, changes: () => changes };
}

describe('the pictures fetched ahead of the pages cards open', () => {
  it('fetch an address once, however many times it is named', () => {
    const { ahead, tick, running } = queue();
    const a = {};
    const b = {};
    ahead.want(a, ['x', 'x', 'y']);
    ahead.want(b, ['y', 'x']);
    tick(QUIET);
    expect(running()).toEqual(['x', 'y']);
    expect(ahead.waiting).toEqual([]);
  });

  it(`fetch ${AT_ONCE} at a time, in the order they were wanted`, () => {
    const { ahead, tick, running } = queue();
    ahead.want({}, ['a', 'b', 'c']);
    tick(QUIET);
    expect(running()).toEqual(['a', 'b']);
    ahead.done('a');
    expect(running()).toEqual(['b', 'c']);
    ahead.done('b');
    ahead.done('c');
    expect(running()).toEqual([]);
  });

  it('begin nothing while a picture on screen is loading, nor until it has been quiet a while', () => {
    const { ahead, tick, running } = queue();
    ahead.busy(1);
    ahead.want({}, ['a']);
    tick(QUIET * 4);
    expect(running()).toEqual([]);
    ahead.busy(-1);
    tick(QUIET - 1);
    expect(running()).toEqual([]);
    tick(1);
    expect(running()).toEqual(['a']);
  });

  it('wait again for a card that has just come into sight, whose own picture may not have begun', () => {
    const { ahead, tick, running } = queue();
    ahead.want({}, ['a']);
    tick(QUIET - 10);
    ahead.want({}, ['b']);
    tick(10);
    expect(running()).toEqual([]);
    tick(QUIET);
    expect(running()).toEqual(['a', 'b']);
  });

  it('drop what a card wanted when it leaves before its turn, and keep what another card still wants', () => {
    const { ahead, tick, running } = queue();
    const first = {};
    const second = {};
    ahead.want(first, ['a', 'b']);
    const leave = ahead.want(second, ['c', 'b', 'd']);
    tick(QUIET);
    expect(running()).toEqual(['a', 'b']);
    leave();
    expect(ahead.waiting).toEqual([]);
    ahead.done('a');
    ahead.done('b');
    expect(running()).toEqual([]);
  });

  it('stop what was begun in a card that leaves, and give it to another card that wants it', () => {
    const { ahead, tick, running } = queue();
    const first = {};
    const second = {};
    const leave = ahead.want(first, ['a']);
    ahead.want(second, ['a', 'b']);
    tick(QUIET);
    expect(ahead.running.get('a')).toBe(first);
    leave();
    expect(running().sort()).toEqual(['a', 'b']);
    expect(ahead.running.get('a')).toBe(second);
  });

  it('change nothing when a card says the same list again, as on a change of its other props', () => {
    const { ahead, tick, running, changes } = queue();
    const card = {};
    ahead.want(card, ['a', 'b', 'c']);
    tick(QUIET - 10);
    ahead.want(card, ['a', 'b', 'c']);
    tick(10);
    expect(running()).toEqual(['a', 'b']);
    const before = changes();
    ahead.want(card, ['a', 'b', 'c']);
    expect(changes()).toBe(before);
    expect(ahead.waiting).toEqual(['c']);
  });

  it('keep nothing of a picture once it is done: wanted again, it is fetched again, from the gate', () => {
    const { ahead, tick, running } = queue();
    const leave = ahead.want({}, ['a']);
    tick(QUIET);
    ahead.done('a');
    leave();
    ahead.want({}, ['a']);
    tick(QUIET);
    expect(running()).toEqual(['a']);
  });
});
