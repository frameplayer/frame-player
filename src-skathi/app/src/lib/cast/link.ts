/**
 * Whether a television keeps up with the film, and which stretch of the way holds it back; pure. Read
 * from the LAN server's traffic (`cast/link.rs`) beside what the television says of itself, twice a
 * second. The live half is `link.svelte.ts`.
 *
 * A low rate alone means nothing: a television with a full buffer asks for no more than it plays.
 * What tells is what the connection waits for while the film stands still.
 */

import type { LinkReading, NearLink } from '$host/cast';

/** What holds the film back. */
export type LinkCause =
  /// The network to the television.
  | 'network'
  /// This machine's own link to the router.
  | 'computer'
  /// Our side: the swarm, the encoder, the disk.
  | 'swarm'
  | 'convert'
  | 'disk'
  /// The data is there, and the television stops all the same.
  | 'tv';

export type LinkSource = Extract<LinkCause, 'swarm' | 'convert' | 'disk'>;

export interface LinkPoint {
  /// The page's clock, ms.
  wall: number;
  state: string;
  /// As the television last reported it.
  time: number;
  /// When it did, on the page's clock; null before its first report.
  heard: number | null;
  duration: number;
  reading: LinkReading;
}

export interface LinkTotals {
  /// Bits a second over the window.
  rate: number;
  /// Shares of the window, 0..1: held by the network, by our side, or nothing asked for.
  net: number;
  source: number;
  easy: number;
  rtt: number | null;
  /// Bytes sent again, of all sent.
  resent: number;
}

/// What the rate and the shares are read over: a television fetches in bursts of a few seconds.
const WINDOW_MS = 15_000;
/// After a start, a seek or a pause a television fills its buffer: that is not falling behind.
const GRACE_MS = 10_000;
/// A renderer that says "playing" while its clock stands.
const FROZEN_MS = 4_000;
const SHORT_STALL_MS = 1_500;
/// Enough to read a cause from: the shortest stall that counts, less what two polls may drift.
const MIN_SPAN_MS = SHORT_STALL_MS - 200;
/// One stall this long is enough; shorter ones have to repeat within `REPEAT_MS`.
const LONG_STALL_MS = 8_000;
const REPEAT_MS = 180_000;
/// The word stays this long after the last stall.
const CALM_MS = 90_000;
/// The last seconds of a film: a television has it all and drains its buffer.
const TAIL_S = 15;

/// A television short of data may never say so: "playing", with stops too short to be seen one by one.
/// Its clock shows it, this far behind in `LAG_WINDOW_MS`, and by more than its longest stop alone.
/// Reports are in whole seconds, so a second is not a loss.
const LAG_MS = 4_000;
const LAG_REST_MS = 1_500;
const LAG_WINDOW_MS = 60_000;

interface Stall {
  from: number;
  to: number;
}

export class LinkWatch {
  private points: LinkPoint[] = [];
  private stalls: Stall[] = [];
  private stall: Stall | null = null;
  /// The stretch over which the clock falls behind, while it does.
  private lag: Stall | null = null;
  /// The television's own reports since it last started, was paused or moved.
  private reports: { heard: number; time: number }[] = [];
  private calmUntil = 0;
  /// When the television was last heard to have moved, and whether it ever has for this file.
  private movedAt = 0;
  private moved = false;
  /// A seek made here, since the last point.
  sought = false;
  /// What held the film back the last time it stood still; null when that stall says nothing.
  cause: LinkCause | null = null;
  /// What that was read from.
  evidence: LinkTotals | null = null;

  reset(): void {
    this.points = [];
    this.stalls = [];
    this.stall = null;
    this.lag = null;
    this.reports = [];
    this.calmUntil = 0;
    this.moved = false;
    this.sought = false;
    this.cause = null;
    this.evidence = null;
  }

  note(point: LinkPoint, need: number | null, source: LinkSource): void {
    // An old report says nothing of now: a clock stands only when a later one gives the same place.
    const heard = point.heard ?? this.movedAt;
    const last = this.points.at(-1);
    if (last && last.reading.id !== point.reading.id) {
      this.reset();
      return this.note(point, need, source);
    }
    if (!last) {
      this.calmUntil = point.wall + GRACE_MS;
      this.movedAt = point.wall;
    } else {
      const step = point.time - last.time;
      // Away from where the clock would have gone: a seek, from here or from the remote.
      const jumped = this.sought || step < -2 || step > (heard - this.movedAt) / 1000 + 3;
      if (jumped || (last.state === 'paused' && point.state !== 'paused')) {
        this.stall = null;
        this.calmUntil = point.wall + GRACE_MS;
        this.movedAt = point.wall;
      } else if (step > 0.05) {
        this.movedAt = heard;
        if (point.state === 'playing') this.moved = true;
      }
    }
    this.sought = false;
    this.points.push(point);
    while (this.points.length > 2 && point.wall - this.points[1].wall >= WINDOW_MS) this.points.shift();

    const stands =
      point.state === 'buffering' || (point.state === 'playing' && heard - this.movedAt >= FROZEN_MS);
    const tail = point.duration > 0 && point.time > point.duration - TAIL_S;
    if (!this.moved || !stands || tail || point.wall < this.calmUntil) {
      this.stall = null;
    } else if (this.stall) {
      this.stall.to = point.wall;
    } else {
      this.stall = { from: point.wall, to: point.wall };
      this.stalls.push(this.stall);
    }
    this.noteLag(point, heard, tail);
    this.stalls = this.stalls.filter((s) => s === this.stall || s === this.lag || point.wall - s.to < REPEAT_MS);
    // Over the stall alone: before it the buffer may have been full.
    const held = this.stall ? this.totals(this.stall.from) : this.lag?.to === point.wall ? this.totals(this.lag.from) : null;
    if (held) {
      this.cause = blame(held, need, source);
      this.evidence = this.cause && held;
    }
  }

  private noteLag(point: LinkPoint, heard: number, tail: boolean): void {
    // A stop long enough to count has been counted.
    const counted = this.stall && this.stall.to - this.stall.from >= SHORT_STALL_MS;
    if (!this.moved || counted || tail || point.state === 'paused' || point.wall < this.calmUntil) {
      this.reports = [];
      this.lag = null;
      return;
    }
    const reports = this.reports;
    // Without a new report nothing more is known, and the stretch does not grow.
    if (heard <= (reports.at(-1)?.heard ?? 0)) return;
    reports.push({ heard, time: point.time });
    while (reports.length > 2 && heard - reports[1].heard >= LAG_WINDOW_MS) reports.shift();
    const first = reports[0];
    const last = reports[reports.length - 1];
    const lostSince = (r: { heard: number; time: number }) => last.heard - r.heard - (last.time - r.time) * 1000;
    const lost = lostSince(first);
    // Still losing, over the window a cause is read from: after that there is nothing to read it from.
    const lately = lostSince(reports.find((r) => heard - r.heard <= WINDOW_MS) ?? last);
    // What one stop took: between the reports on either side of a place, since it began and ended
    // somewhere between two of them.
    let stop = 0;
    for (let from = 0, to = 0; from < reports.length; from = ++to) {
      while (to + 1 < reports.length && reports[to + 1].time - reports[from].time <= 0.05) to++;
      const before = reports[Math.max(0, from - 1)];
      const after = reports[Math.min(reports.length - 1, to + 1)];
      stop = Math.max(stop, after.heard - before.heard - (after.time - before.time) * 1000);
    }
    if (lost < LAG_MS || lost - stop < LAG_REST_MS || lately < LAG_REST_MS) {
      this.lag = null;
    } else if (this.lag) {
      this.lag.to = point.wall;
    } else {
      this.lag = { from: first.heard, to: point.wall };
      this.stalls.push(this.lag);
    }
  }

  /// Enough stalls to speak of, the last of them recent.
  behind(wall: number): boolean {
    const felt = this.stalls.filter((s) => s.to - s.from >= SHORT_STALL_MS);
    const last = felt.at(-1);
    if (!last || wall - last.to > CALM_MS) return false;
    return felt.length >= 2 || felt.some((s) => s.to - s.from >= LONG_STALL_MS);
  }

  /// Over the window, or the part of it after `since`.
  totals(since = 0): LinkTotals | null {
    const points = this.points.filter((p) => p.wall >= since);
    const first = points[0];
    const last = points.at(-1);
    if (!first || !last) return null;
    const span = last.reading.at - first.reading.at;
    if (span < MIN_SPAN_MS) return null;
    const over = points.slice(1);
    const share = (...now: LinkReading['now'][]) => over.filter((p) => now.includes(p.reading.now)).length / over.length;
    const sent = last.reading.sent - first.reading.sent;
    return {
      rate: (sent * 8000) / span,
      net: share('net'),
      source: Math.min(1, Math.max(0, last.reading.source_ms - first.reading.source_ms) / span),
      easy: share('full', 'idle'),
      rtt: last.reading.rtt,
      resent: sent > 0 ? Math.min(1, Math.max(0, last.reading.resent - first.reading.resent) / sent) : 0,
    };
  }
}

function blame(t: LinkTotals, need: number | null, source: LinkSource): LinkCause | null {
  if (t.source > 0.5) return source;
  // Well over what the film takes, and still a stall: a buffer being filled, or a dense scene.
  if (t.net > 0.5) return need && t.rate > need * 1.5 ? null : 'network';
  return t.easy > 0.6 ? 'tv' : null;
}

/** Bits a second the film takes on average, or null. */
export function filmRate(size: number, duration: number): number | null {
  return size > 0 && duration > 0 ? (size * 8) / duration : null;
}

export type LinkLevel = 'ok' | 'warn' | 'bad' | 'unknown';

/// A Wi-Fi link carries about half of the rate it was made at, and can carry more: 131 of 216 Mbit/s
/// measured. Blamed only when the film is over the most of it.
const WIFI_SHARE = 0.5;
const WIFI_MOST = 0.65;
const CABLE_SHARE = 0.94;

/** This machine's stretch: by the signal, and by whether the link is wide enough for the film. */
export function nearLevel(near: NearLink | null, need: number | null): LinkLevel {
  if (!near || near.wifi === null) return 'unknown';
  const room = near.mbps === null ? null : near.mbps * 1e6 * (near.wifi ? WIFI_SHARE : CABLE_SHARE);
  const most = near.mbps === null ? null : near.mbps * 1e6 * (near.wifi ? WIFI_MOST : CABLE_SHARE);
  const weak = near.rssi !== null && near.rssi < -75;
  if (weak || (need && most !== null && most < need)) return 'bad';
  const faint = near.rssi !== null && near.rssi < -67;
  if (faint || (need && room !== null && room < need * 1.5) || (near.router_ms ?? 0) > 50) return 'warn';
  return near.mbps === null && near.rssi === null && near.router_ms === null ? 'unknown' : 'ok';
}

/** The stretch to the television. `behind`: it has been stalling for want of the network. */
export function tvLevel(t: LinkTotals | null, need: number | null, behind: boolean): LinkLevel {
  if (!t) return 'unknown';
  if (behind) return 'bad';
  // Something else sets the pace, so the rate says nothing of this stretch.
  if (t.source > 0.5) return 'unknown';
  if (t.easy >= 0.5) return 'ok';
  if (!need) return 'unknown';
  return t.rate >= need * 1.15 ? 'ok' : 'warn';
}

/** The internet, for a torrent still downloading: bits a second against what the film takes. */
export function swarmLevel(rate: number, need: number | null): LinkLevel {
  if (!need) return 'unknown';
  return rate >= need * 1.15 ? 'ok' : rate >= need * 0.8 ? 'warn' : 'bad';
}
