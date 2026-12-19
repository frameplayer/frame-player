import { describe, expect, it } from 'vitest';
import { Ahead, AT_ONCE, LOST, QUIET } from './ahead';

/** A queue on a clock of its own: `tick(ms)` runs what is due. */
function queue() {
  let now = 0;
  let timers: { at: number; run: () => void; live: boolean }[] = [];
  const held = new Set<string>();
  const ends: { address: string; end: () => void }[] = [];
  const ahead = new Ahead(
    (ms, run) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => (timer.live = false);
    },
    (address, end) => {
      ends.push({ address, end });
      held.add(address);
      return () => void held.delete(address);
    },
  );
  const tick = (ms: number) => {
    now += ms;
    const due = timers.filter((t) => t.live && t.at <= now);
    timers = timers.filter((t) => !due.includes(t));
    for (const t of due) t.run();
  };
  const running = () => [...ahead.running];
  /** The last fetch of this address loads, or fails. */
  const done = (address: string) => ends.findLast((e) => e.address === address)?.end();
  return { ahead, tick, running, done, ends, held };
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
    const { ahead, tick, running, done } = queue();
    ahead.want({}, ['a', 'b', 'c']);
    tick(QUIET);
    expect(running()).toEqual(['a', 'b']);
    done('a');
    expect(running()).toEqual(['b', 'c']);
    done('b');
    done('c');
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
    const { ahead, tick, running, done } = queue();
    const first = {};
    const second = {};
    ahead.want(first, ['a', 'b']);
    const leave = ahead.want(second, ['c', 'b', 'd']);
    tick(QUIET);
    expect(running()).toEqual(['a', 'b']);
    leave();
    expect(ahead.waiting).toEqual([]);
    done('a');
    done('b');
    expect(running()).toEqual([]);
  });

  it('let what was begun go on to its end when its card leaves, so that no more than two are ever under way', () => {
    const { ahead, tick, running, done } = queue();
    const leave = ahead.want({}, ['a', 'b', 'c']);
    tick(QUIET);
    expect(running()).toEqual(['a', 'b']);
    leave();
    ahead.want({}, ['d']);
    tick(QUIET);
    // The card's waiting one is gone; its two go on, and the new card waits for a place.
    expect(running()).toEqual(['a', 'b']);
    expect(ahead.waiting).toEqual(['d']);
    done('a');
    expect(running()).toEqual(['b', 'd']);
  });

  it('take a picture\'s end once, however late it comes', () => {
    const { ahead, tick, running, done } = queue();
    ahead.want({}, ['a', 'b', 'c']);
    tick(QUIET);
    done('a');
    done('a');
    expect(running()).toEqual(['b', 'c']);
  });

  it('give up a picture that never ends, and take nothing from its late end once it is fetched again', () => {
    const { ahead, tick, running, ends, held } = queue();
    const leave = ahead.want({}, ['a', 'b']);
    tick(QUIET);
    leave();
    tick(LOST);
    expect(running()).toEqual([]);
    expect(held.size).toBe(0);
    ahead.want({}, ['a', 'c', 'd']);
    tick(QUIET);
    expect(running()).toEqual(['a', 'c']);
    ends[0].end();
    expect(running()).toEqual(['a', 'c']);
  });

  it('change nothing when a card says the same list again, as on a change of its other props', () => {
    const { ahead, tick, running, ends } = queue();
    const card = {};
    ahead.want(card, ['a', 'b', 'c']);
    tick(QUIET - 10);
    ahead.want(card, ['a', 'b', 'c']);
    tick(10);
    expect(running()).toEqual(['a', 'b']);
    const before = ends.length;
    ahead.want(card, ['a', 'b', 'c']);
    expect(ends).toHaveLength(before);
    expect(ahead.waiting).toEqual(['c']);
  });

  it('keep nothing of a picture once it is done: wanted again, it is fetched again, from the gate', () => {
    const { ahead, tick, running, done } = queue();
    const leave = ahead.want({}, ['a']);
    tick(QUIET);
    done('a');
    leave();
    ahead.want({}, ['a']);
    tick(QUIET);
    expect(running()).toEqual(['a']);
  });
});
