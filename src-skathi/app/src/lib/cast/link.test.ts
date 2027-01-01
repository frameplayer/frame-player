/** When a television is said to fall behind, and what is blamed for it. */

import { describe, expect, it } from 'vitest';

import type { LinkReading, NearLink } from '$host/cast';

import { filmRate, LinkWatch, nearLevel, swarmLevel, tvLevel, type LinkSource } from './link';

const NEED = 20e6;

/** A television polled twice a second. */
function run(source: LinkSource = 'disk') {
  const watch = new LinkWatch();
  let wall = 1_000_000;
  let time = 100;
  /// The television's last report, renewed every `every` seconds or at each poll.
  let told = { time, heard: wall };
  const r: LinkReading = { id: 1, at: 0, sent: 0, size: 1e9, source_ms: 0, now: 'full', rtt: 3, resent: 0 };
  const go = (seconds: number, o: { state?: string; now?: LinkReading['now']; mbit?: number; runs?: boolean; every?: number; speed?: number; silent?: boolean } = {}) => {
    const state = o.state ?? 'playing';
    for (let i = 0; i < seconds * 2; i++) {
      wall += 500;
      r.at += 500;
      r.now = o.now ?? 'full';
      const bytes = ((o.mbit ?? 20) * 1e6) / 16;
      r.sent += bytes;
      if (r.now === 'source') r.source_ms += 500;
      if (o.runs ?? state === 'playing') time += 0.5 * (o.speed ?? 1);
      if (!o.silent && (!o.every || i % (o.every * 2) === 0)) told = { time, heard: wall };
      watch.note({ wall, state, ...told, duration: 6000, reading: { ...r } }, NEED, source);
    }
    return watch;
  };
  return { watch, go, behind: () => watch.behind(wall), seek: (to: number) => (time = to), next: () => r.id++ };
}

const slow = { state: 'buffering', now: 'net', mbit: 12 } as const;

describe('a television falling behind', () => {
  it('is quiet over a film that plays', () => {
    const tv = run();
    tv.go(120);
    expect(tv.behind()).toBe(false);
    expect(tv.watch.cause).toBeNull();
  });

  it('is not the first fill of the buffer', () => {
    const tv = run();
    tv.go(9, slow);
    tv.go(30);
    expect(tv.behind()).toBe(false);
  });

  it('speaks on the second short stall, and blames the network', () => {
    const tv = run();
    tv.go(30);
    tv.go(3, slow);
    tv.go(20, { now: 'net', mbit: 15 });
    expect(tv.behind()).toBe(false);
    tv.go(3, slow);
    expect(tv.behind()).toBe(true);
    expect(tv.watch.cause).toBe('network');
    expect(tv.watch.evidence?.rate).toBeLessThan(NEED);
    // Kept as they were: the calm after it is no evidence.
    tv.go(60, { mbit: 40 });
    expect(tv.behind()).toBe(true);
    expect(tv.watch.evidence?.rate).toBeLessThan(NEED);
    expect(tv.watch.evidence?.net).toBe(1);
  });

  it('speaks on one long stall, and falls silent after a calm stretch', () => {
    const tv = run();
    tv.go(30);
    tv.go(12, slow);
    expect(tv.behind()).toBe(true);
    tv.go(80);
    expect(tv.behind()).toBe(true);
    tv.go(20);
    expect(tv.behind()).toBe(false);
  });

  it('takes a seek for a seek, and the wait after a pause for that', () => {
    const tv = run();
    tv.go(30);
    tv.seek(3000);
    tv.go(9, slow);
    tv.go(30);
    tv.go(20, { state: 'paused' });
    tv.go(9, slow);
    expect(tv.behind()).toBe(false);
  });

  it('sees a clock that stands while the renderer says it plays', () => {
    const tv = run();
    tv.go(30);
    tv.go(14, { now: 'net', mbit: 10, runs: false });
    expect(tv.behind()).toBe(true);
    expect(tv.watch.cause).toBe('network');
  });

  // Measured on an LG (webOS, DLNA): 79 Mbit/s over a link that carried 70, always "playing".
  it('sees a television that says it plays and falls behind the clock', () => {
    const tv = run();
    tv.go(30);
    tv.go(45, { now: 'net', mbit: 17, speed: 0.87 });
    expect(tv.behind()).toBe(true);
    expect(tv.watch.cause).toBe('network');
    tv.go(150);
    expect(tv.behind()).toBe(false);
  });

  it('does not take one short stop for a clock that falls behind', () => {
    const tv = run();
    tv.go(30);
    tv.go(5, { runs: false });
    tv.go(60);
    expect(tv.behind()).toBe(false);
  });

  it('does not take one short stop for that between slow answers either', () => {
    for (const offset of [0, 1, 2]) {
      const tv = run();
      tv.go(30);
      tv.go(30 + offset, { every: 3 });
      tv.go(5, { every: 3, runs: false });
      tv.go(60, { every: 3 });
      expect(tv.behind()).toBe(false);
    }
  });

  it('lets the word expire when the television stops telling its place', () => {
    const tv = run();
    tv.go(30);
    tv.go(45, { now: 'net', mbit: 17, speed: 0.87 });
    expect(tv.behind()).toBe(true);
    tv.go(85, { silent: true });
    expect(tv.watch.cause).toBe('network');
    tv.go(10, { silent: true });
    expect(tv.behind()).toBe(false);
  });

  it('does not take slow answers for a clock that stands', () => {
    const tv = run();
    tv.go(30);
    tv.go(60, { every: 6 });
    expect(tv.behind()).toBe(false);
    expect(tv.watch.cause).toBeNull();
    tv.go(30, { every: 6, runs: false });
    expect(tv.behind()).toBe(true);
  });

  it('does not judge a renderer that never tells its position', () => {
    const tv = run();
    tv.go(60, { runs: false });
    expect(tv.behind()).toBe(false);
  });

  it.each(['swarm', 'convert', 'disk'] as const)('blames our side: %s', (source) => {
    const tv = run(source);
    tv.go(30);
    tv.go(14, { state: 'buffering', now: 'source', mbit: 2 });
    expect(tv.watch.cause).toBe(source);
  });

  it('blames the television when its buffer is full and it stands', () => {
    const tv = run();
    tv.go(30);
    tv.go(14, { state: 'buffering', now: 'full', mbit: 0 });
    expect(tv.watch.cause).toBe('tv');
  });

  it('has a cause for the shortest stalls that count', () => {
    const tv = run();
    tv.go(30);
    tv.go(2, slow);
    tv.go(20);
    tv.go(2, slow);
    expect(tv.behind()).toBe(true);
    expect(tv.watch.cause).toBe('network');
  });

  it('does not explain a stall by the one before it', () => {
    const tv = run();
    tv.go(30);
    tv.go(3, slow);
    tv.go(100);
    tv.go(12, { state: 'buffering', now: 'net', mbit: 200 });
    expect(tv.behind()).toBe(true);
    expect(tv.watch.cause).toBeNull();
    expect(tv.watch.evidence).toBeNull();
  });

  it('waits after a one-second step made here', () => {
    const tv = run();
    tv.go(30);
    tv.go(6, slow);
    tv.watch.sought = true;
    tv.go(9, slow);
    expect(tv.behind()).toBe(false);
  });

  it('blames nothing while data arrives well over what the film takes', () => {
    const tv = run();
    tv.go(30);
    tv.go(14, { state: 'buffering', now: 'net', mbit: 200 });
    expect(tv.watch.cause).toBeNull();
  });

  it('begins again with the next file', () => {
    const tv = run();
    tv.go(30);
    tv.go(12, slow);
    tv.next();
    tv.go(1);
    expect(tv.behind()).toBe(false);
  });
});

describe('the levels', () => {
  const near = (o: Partial<NearLink>): NearLink => ({ wifi: true, mbps: 866, rssi: -50, router_ms: 4, ...o });

  it('judges this machine’s own link by its signal and its width', () => {
    expect(nearLevel(null, NEED)).toBe('unknown');
    expect(nearLevel(near({}), NEED)).toBe('ok');
    expect(nearLevel(near({ rssi: -80 }), NEED)).toBe('bad');
    expect(nearLevel(near({ rssi: -70 }), NEED)).toBe('warn');
    expect(nearLevel(near({ mbps: 30 }), NEED)).toBe('bad');
    expect(nearLevel(near({ mbps: 216 }), 109e6)).toBe('warn');
    expect(nearLevel(near({ wifi: false, mbps: 100, rssi: null }), 60e6)).toBe('ok');
    expect(nearLevel(near({ wifi: false, mbps: 100, rssi: null }), 110e6)).toBe('bad');
    // A router may leave the question unanswered.
    expect(nearLevel(near({ router_ms: null }), NEED)).toBe('ok');
  });

  it('judges the way to the television', () => {
    const t = { rate: NEED, net: 0, source: 0, easy: 1, rtt: 3, resent: 0 };
    expect(tvLevel(null, NEED, false)).toBe('unknown');
    expect(tvLevel(t, NEED, false)).toBe('ok');
    expect(tvLevel(t, NEED, true)).toBe('bad');
    expect(tvLevel({ ...t, easy: 0, net: 1 }, NEED, false)).toBe('warn');
    expect(tvLevel({ ...t, easy: 0, net: 1, rate: NEED * 3 }, NEED, false)).toBe('ok');
    expect(tvLevel({ ...t, easy: 0, source: 0.9 }, NEED, false)).toBe('unknown');
  });

  it('judges a torrent against the film', () => {
    expect([30e6, 18e6, 5e6].map((r) => swarmLevel(r, NEED))).toEqual(['ok', 'warn', 'bad']);
    expect(filmRate(0, 100)).toBeNull();
    expect(filmRate(1e9, 400)).toBe(20e6);
  });
});
