import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeIsolator, type FakePlugin } from './fake-isolator';
import { AT_ONCE, IDLE_MS, PluginManager, RESTART_WINDOW_MS, type State } from './manager';
import { BEAT_MS, BEAT_WAIT_MS, CALL_MS, GONE_MS, HELD_BEAT_MS, START_MS } from './session';
import type { Level } from './types';

const ID = 'org.example.shelf';
const never = () => new Promise(() => {});

let isolator: FakeIsolator;
let on: Set<string>;
let states: (State | null)[];
let lines: string[];
let messages: unknown[];
let readied: number;
let launchDelay: number;
let level: Level;
let manager: PluginManager;

const plugin = (over: FakePlugin = {}): FakePlugin => ({ fpStart: () => ({}), fpMount: () => undefined, fpPlayback: () => undefined, ...over });
const phases = () => states.map((s) => (s === null ? 'off' : s.phase === 'failed' ? `failed ${s.end.reason}${s.again ? ' again' : ''}` : s.phase));
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  isolator = new FakeIsolator(() => plugin());
  on = new Set([ID]);
  states = [];
  lines = [];
  messages = [];
  readied = 0;
  launchDelay = 0;
  level = 'vm';
  manager = new PluginManager({
    isolator: () => isolator,
    mayRun: (id) => on.has(id),
    launch: async (id, apart) => {
      if (launchDelay) await new Promise((resolve) => setTimeout(resolve, launchDelay));
      return {
        options: { level: apart ? 'process' : level, name: id, partition: id, modules: [], limits: { memory: 1, taskTime: 1 }, wasm: false, expose: { player: {} } },
        code: 'code',
        init: { locale: 'en' },
      };
    },
    message: (_, data) => messages.push(data),
    log: (_, level, text) => lines.push(`${level} ${text}`),
    changed: (_, state) => states.push(state),
    ready: () => readied++,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a start', () => {
  it('is made when it is wanted, once for everybody who asks', async () => {
    const [a, b] = [manager.ensure(ID), manager.ensure(ID)];
    await tick();
    expect(await a).toBe(await b);
    expect(isolator.made).toHaveLength(1);
    expect(isolator.made[0].calls).toEqual([['fpStart', [{ locale: 'en' }]]]);
    expect(phases()).toEqual(['starting', 'ready']);
    expect(await manager.ensure(ID)).toBe(await a);
  });

  it('is not made for a plugin that is off', async () => {
    on.clear();
    await expect(manager.ensure(ID)).rejects.toThrow('off');
    expect(isolator.made).toHaveLength(0);
    expect(states).toEqual([]);
  });

  it.each([
    ['refused grants', () => (isolator.refuse = Object.assign(new Error('no'), { code: 'denied' })), 'failed denied'],
    ['a level this machine lacks', () => (isolator.available = false), 'failed unsupported'],
    ['code that is not a plugin', () => (isolator.plugin = () => ({})), 'failed start'],
    ['a start that throws', () => (isolator.plugin = () => plugin({ fpStart: () => { throw new Error('bad'); } })), 'failed start'],
    ['a start that never ends', () => (isolator.plugin = () => plugin({ fpStart: never })), 'failed start'],
    ['one that is slow at every step', () => {
      isolator.createDelay = START_MS * 0.6;
      isolator.plugin = () => plugin({ fpStart: () => new Promise((done) => setTimeout(() => done({}), START_MS * 0.6)) });
    }, 'failed start'],
    ['an isolate that is never made', () => (isolator.createDelay = START_MS * 2), 'failed start'],
  ])('fails for %s, says so, is not tried again by itself and leaves nothing running', async (_, arrange, phase) => {
    arrange();
    manager.hold(ID, 'surface');
    const start = manager.ensure(ID);
    const failed = expect(start).rejects.toThrow();
    await tick(START_MS * 3);
    await failed;
    expect(phases()).toEqual(['starting', phase]);
    expect(isolator.alive).toHaveLength(0);
    expect(lines.some((l) => l.startsWith('error'))).toBe(true);
    expect(manager.live(ID)).toBeNull();
  });

  it('is tried again when it is wanted again', async () => {
    isolator.refuse = new Error('not now');
    await expect(manager.ensure(ID)).rejects.toThrow();
    isolator.refuse = null;
    await manager.ensure(ID);
    expect(phases().at(-1)).toBe('ready');
  });
});

describe('switching it off', () => {
  it.each([0, 5, 10, 15, 19])('ends a start under way, %i ms into it', async (at) => {
    launchDelay = 10;
    isolator.createDelay = 10;
    const start = manager.ensure(ID);
    const failed = expect(start).rejects.toThrow();
    await tick(at);
    on.clear();
    void manager.stop(ID);
    expect(manager.live(ID)).toBeNull();
    await tick(100);
    await failed;
    expect(isolator.alive).toHaveLength(0);
    expect(phases().at(-1)).toBe('off');
    expect(readied).toBe(0);
  });

  it('rejects the call that waits, and nothing said afterwards is heard', async () => {
    isolator.plugin = () => plugin({ fpMount: never });
    const session = await manager.ensure(ID);
    const call = expect(session.call('fpMount', [1])).rejects.toThrow('ended (terminated)');
    // Stopped once the call has reached the isolate: the rejection is the end's, not the check before sending.
    for (let i = 0; i < 50 && !isolator.made[0].calls.some(([name]) => name === 'fpMount'); i++) await Promise.resolve();
    expect(isolator.made[0].calls.some(([name]) => name === 'fpMount')).toBe(true);
    on.clear();
    void manager.stop(ID);
    await call;
    isolator.made[0].send({ t: 'title' });
    session.post({ t: 'ev' });
    expect(messages).toEqual([]);
    expect(isolator.made[0].posted).toEqual([]);
    await expect(session.call('fpMount', [1])).rejects.toThrow();
  });

  it('also ends one that waits to be started again', async () => {
    manager.hold(ID, 'surface');
    for (let i = 0; i < 2; i++) {
      await manager.ensure(ID);
      isolator.alive[0].finish({ reason: 'crashed' });
      await tick(i === 0 ? 1 : 0);
    }
    expect(phases().at(-1)).toBe('failed crashed again');
    on.clear();
    void manager.stop(ID);
    await tick(60_000);
    expect(isolator.alive).toHaveLength(0);
  });

  it('and on again waits until the last isolate is gone', async () => {
    isolator.exitDelay = 500;
    await manager.ensure(ID);
    void manager.stop(ID);
    const next = manager.ensure(ID);
    await tick(499);
    expect(isolator.made).toHaveLength(1);
    await tick(1);
    await next;
    expect(isolator.made).toHaveLength(2);
  });

  it('is over for all of them when the player closes', async () => {
    on.add('org.example.other');
    await Promise.all([manager.ensure(ID), manager.ensure('org.example.other')]);
    expect(manager.ids()).toHaveLength(2);
    await manager.stopAll();
    expect(isolator.alive).toHaveLength(0);
    expect(manager.ids()).toEqual([]);
  });
});

describe('an end nobody asked for', () => {
  const REASONS = ['timeout', 'memory', 'crashed'] as const;

  it.each(REASONS)('%s is followed by a start while something holds it', async (reason) => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    isolator.made[0].finish({ reason, exitCode: -11 });
    await tick(1);
    expect(phases()).toEqual(['starting', 'ready', `failed ${reason} again`, 'starting', 'ready']);
    expect(lines[0]).toBe(`error ended: ${reason} (exit code -11)`);
    expect(lines).toHaveLength(reason === 'crashed' ? 1 : 2);
    expect(readied).toBe(2);
  });

  it.each(REASONS)('%s is left at that when nothing does', async (reason) => {
    await manager.ensure(ID);
    isolator.made[0].finish({ reason });
    await tick(60_000);
    expect(phases().at(-1)).toBe(`failed ${reason}`);
    expect(isolator.made).toHaveLength(1);
  });

  it('closed is the code’s own word: it stays closed', async () => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    isolator.made[0].finish({ reason: 'closed' });
    await tick(60_000);
    expect(phases().at(-1)).toBe('failed closed');
    expect(isolator.made).toHaveLength(1);
  });

  it('is followed by three starts in ten minutes and no more, until the viewer says so', async () => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    for (let i = 0; i < 4; i++) {
      isolator.alive[0].finish({ reason: 'crashed' });
      await tick(10_000);
    }
    expect(isolator.made).toHaveLength(4);
    expect(phases().at(-1)).toBe('failed crashed');
    await manager.restart(ID);
    expect(isolator.alive).toHaveLength(1);
    isolator.alive[0].finish({ reason: 'crashed' });
    await tick(10);
    expect(isolator.alive).toHaveLength(1);
  });

  it('counts a start that was let go of before its time as none', async () => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    isolator.alive[0].finish({ reason: 'crashed' });
    await tick(1);
    await manager.ensure(ID);
    isolator.alive[0].finish({ reason: 'crashed' });
    await tick(0);
    expect(phases().at(-1)).toBe('failed crashed again');
    // Closed while the next start waits: it does not start, and does not count.
    manager.release(ID, 'surface');
    await tick(10_000);
    expect(isolator.made).toHaveLength(2);
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    for (let i = 0; i < 2; i++) {
      isolator.alive[0].finish({ reason: 'crashed' });
      await tick(10_000);
    }
    expect(isolator.made).toHaveLength(5);
    expect(isolator.alive).toHaveLength(1);
  });

  it('counts afresh when the ten minutes are over', async () => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    for (let i = 0; i < 6; i++) {
      isolator.alive[0].finish({ reason: 'memory' });
      await tick(RESTART_WINDOW_MS / 3 + 1000);
    }
    expect(isolator.alive).toHaveLength(1);
  });

  it('is a plugin that answers nothing, three times in a row', async () => {
    isolator.plugin = () => plugin({ fpMount: never });
    const session = await manager.ensure(ID);
    manager.hold(ID, 'surface');
    for (let i = 0; i < 2; i++) {
      const late = expect(session.call('fpMount', [1])).rejects.toThrow('in time');
      await tick(CALL_MS);
      await late;
    }
    // One answer, a refusal included, and the count begins again.
    await session.call('fpPlayback', []);
    for (let i = 0; i < 3; i++) {
      expect(session.end).toBeNull();
      const late = expect(session.call('fpMount', [1])).rejects.toThrow();
      await tick(CALL_MS);
      await late;
    }
    expect(session.end?.reason).toBe('silent');
    expect(isolator.made[0].dead).toBe(true);
    await tick(1);
    expect(isolator.alive).toHaveLength(1);
  });

  it.each([true, 'refuses'] as const)('is a plugin whose thread spins where the isolate’s own limit does not stop it (%s)', async (spins) => {
    isolator.plugin = () => plugin({ fpMount: never });
    const session = await manager.ensure(ID);
    manager.hold(ID, 'surface');
    // Slow, and turning: that is a server's answer being waited for.
    session.call('fpMount', [1]).catch(() => {});
    await tick(BEAT_MS + 2 * BEAT_WAIT_MS);
    expect(session.end).toBeNull();
    isolator.made[0].spins = spins;
    session.post({ t: 'ev' });
    await tick(BEAT_MS + 2 * BEAT_WAIT_MS);
    expect(session.end?.reason).toBe('timeout');
    await tick(1000);
    expect(isolator.made[1].options.level).toBe('process');
  });

  it('is one that begins to spin by itself while its page is on screen, with nothing asked of it', async () => {
    const session = await manager.ensure(ID);
    manager.hold(ID, 'surface');
    await tick(BEAT_MS + HELD_BEAT_MS);
    expect(session.end).toBeNull();
    isolator.made[0].spins = true;
    await tick(HELD_BEAT_MS + 2 * BEAT_WAIT_MS);
    expect(session.end?.reason).toBe('timeout');
  });

  it('is one that had long been left alone when its page came up', async () => {
    const session = await manager.ensure(ID);
    await tick(2 * 60_000);
    isolator.made[0].spins = true;
    manager.hold(ID, 'surface');
    await tick(HELD_BEAT_MS + 2 * BEAT_WAIT_MS);
    expect(session.end?.reason).toBe('timeout');
  });

  it('is not looked for where nothing uses the plugin', async () => {
    const session = await manager.ensure(ID);
    const asked = vi.spyOn(isolator.made[0], 'import');
    await tick(2 * 60_000);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(session.end).toBeNull();
    // Something asked of it again is answered for as soon as ever.
    manager.hold(ID, 'surface');
    await session.call('fpMount', [1]);
    await tick(BEAT_MS);
    expect(asked).toHaveBeenCalledTimes(2);
    await session.call('fpMount', [1]);
    await tick(BEAT_MS);
    expect(asked).toHaveBeenCalledTimes(3);
  });

  it('is a plugin that sends without end', async () => {
    await manager.ensure(ID);
    for (let i = 0; i < 5000; i++) isolator.made[0].send({ t: 'title' });
    expect(messages.length).toBeLessThanOrEqual(3000);
    expect(phases().at(-1)).toBe('failed flood');
    await tick();
    expect(isolator.alive).toHaveLength(0);
  });
});

describe('a start whose refusal does not say why', () => {
  it('waits for the isolate’s own word, and is an end like any other', async () => {
    isolator.plugin = () => plugin({ fpStart: () => Promise.reject(new Error('stopped')) });
    const started = manager.ensure(ID).catch(() => {});
    await tick();
    expect(phases()).toEqual(['starting']);
    isolator.made[0].finish({ reason: 'timeout' });
    await tick();
    await started;
    expect(phases()[1]).toBe('failed timeout');
  });

  it('is the plugin’s own failure when the isolate says nothing', async () => {
    isolator.plugin = () => plugin({ fpStart: () => Promise.reject(new Error('no')) });
    const started = manager.ensure(ID).catch(() => {});
    await tick(600);
    await started;
    expect(phases()[1]).toBe('failed start');
    expect(isolator.alive).toHaveLength(0);
  });
});

describe('one that nothing uses', () => {
  it('is stopped after a while, and not while it is held', async () => {
    await manager.ensure(ID);
    manager.hold(ID, 'film');
    manager.hold(ID, 'surface');
    manager.release(ID, 'surface');
    await tick(IDLE_MS * 2);
    expect(isolator.alive).toHaveLength(1);
    manager.release(ID, 'film');
    await tick(IDLE_MS - 1);
    expect(isolator.alive).toHaveLength(1);
    await tick(1);
    expect(isolator.alive).toHaveLength(0);
    expect(phases().at(-1)).toBe('off');
  });

  it('is counted from the last time it was wanted', async () => {
    await manager.ensure(ID);
    await tick(IDLE_MS - 1);
    await manager.ensure(ID);
    await tick(IDLE_MS - 1);
    expect(isolator.alive).toHaveLength(1);
  });
});

describe('one that ran out of time or memory', () => {
  const levels = () => isolator.made.map((i) => i.options.level);

  it.each(['timeout', 'memory'] as const)('%s at vm: a process of its own from then on, also for the viewer’s Restart', async (reason) => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    isolator.alive[0].finish({ reason });
    await tick(1);
    await manager.restart(ID);
    expect(levels()).toEqual(['vm', 'process', 'process']);
  });

  it('a crash changes nothing, nor does a machine without processes', async () => {
    manager.hold(ID, 'surface');
    await manager.ensure(ID);
    isolator.alive[0].finish({ reason: 'crashed' });
    await tick(1);
    isolator.supports = (l?: Level) => ({ available: l !== 'process' });
    isolator.alive[0].finish({ reason: 'timeout' });
    await tick(1000);
    expect(levels()).toEqual(['vm', 'vm', 'vm']);
  });

  it('and one whose isolate does not go is not started while it runs, its partition being held', async () => {
    isolator.exitDelay = 3 * GONE_MS;
    await manager.ensure(ID);
    void manager.stop(ID);
    const next = expect(manager.ensure(ID)).rejects.toThrow('still runs');
    await tick(GONE_MS - 1);
    expect(phases().at(-1)).toBe('starting');
    await tick(1);
    await next;
    expect(phases().at(-1)).toBe('failed stuck');
    expect(lines).toContain('warn it was ended and still runs');
    expect(manager.stuck(ID)).toBe(true);
    expect(isolator.made).toHaveLength(1);
    await tick(2 * GONE_MS);
    await manager.ensure(ID);
    expect(isolator.made).toHaveLength(2);
  });
});

describe('more than there is room for', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `org.example.n${i}`);
  beforeEach(() => ids.forEach((id) => on.add(id)));

  it.each(['vm', 'process'] as const)('ends the one unheld longest, at %s', async (at) => {
    level = at;
    const room = AT_ONCE[at];
    for (const id of ids.slice(0, room)) await manager.ensure(id);
    manager.hold(ids[0], 'surface');
    await manager.ensure(ids[1]);
    await manager.ensure(ids[room]);
    expect(isolator.alive).toHaveLength(room);
    expect(manager.live(ids[0])).not.toBeNull();
    expect(manager.live(ids[1])).not.toBeNull();
    expect(manager.live(ids[2])).toBeNull();
    expect(manager.live(ids[room])).not.toBeNull();
  });

  it('counts one that was ended until it is gone', async () => {
    level = 'process';
    const room = AT_ONCE.process;
    for (const id of ids.slice(0, room)) await manager.ensure(id);
    for (const isolate of isolator.made) Object.assign(isolate, { exitDelay: 500 });
    const both = [manager.ensure(ids[room]), manager.ensure(ids[room + 1])];
    await tick(400);
    expect(isolator.made).toHaveLength(room);
    await tick(2000);
    await Promise.all(both);
    expect(isolator.alive).toHaveLength(room);
  });

  it('holds when all of them are asked for at once', async () => {
    level = 'process';
    isolator.createDelay = 50;
    const started = ids.map((id) => manager.ensure(id).then(() => {}, (e) => e as Error));
    await tick(10_000);
    const answers = await Promise.all(started);
    expect(answers.filter((a) => a instanceof Error)).toEqual([]);
    // As each was made, not after: one more made and ended before an answer would not be seen then.
    expect(isolator.most).toBe(AT_ONCE.process);
    expect(isolator.alive).toHaveLength(AT_ONCE.process);
  });
});
