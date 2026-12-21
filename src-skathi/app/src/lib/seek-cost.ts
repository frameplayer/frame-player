/**
 * What an exact seek costs on the file that plays, and how fast a drag runs: the two things that say
 * whether a preview is exact or a keyframe. Pure; `seek.svelte.ts` feeds both.
 */

/// How long an exact seek is watched. One not there by then is slow whatever else is known.
export const PROBE_LIMIT_MS = 500;
/// A landing past this counts against the file. Two are needed: a cold disk or a busy moment makes one.
export const SLOW_LANDING_MS = 250;

/**
 * The verdict on one file. Measured to the frame, never to the command's return: mpv takes a seek in
 * well under a millisecond and lands it later (0.1 to 0.6 ms against 2.3 to 2.8 s on 2160p HEVC with a
 * keyframe every 12 s), so a clock stopped at the return called every file fast.
 */
export class SeekCost {
  slow = false;
  private late = 0;
  private last = 0;

  reset(): void {
    this.slow = false;
    this.late = 0;
    // A seek of the file before this one is nobody's any more.
    this.last++;
  }

  /// A seek goes out, of any kind: the answer to an earlier one can no longer be told from this one's.
  sent(): number {
    return ++this.last;
  }

  /// The exact seek `id` landed after `ms`, or was not there after `PROBE_LIMIT_MS`. A file proven slow
  /// stays slow: a landing right after a keyframe is quick on any file.
  landed(id: number, ms: number): void {
    if (id !== this.last) return;
    if (ms >= PROBE_LIMIT_MS || (ms > SLOW_LANDING_MS && ++this.late >= 2)) this.slow = true;
  }
}

/// Seconds of film per second of drag past which the previews are keyframes, and the pace they are exact
/// again under. An exact seek shows 8 to 10 pictures a second and a keyframe 27 to 29 (1080p H.264 and
/// 2160p HEVC, a keyframe about every 3 s), so past some 30 s a second the keyframes show more different
/// pictures; slower than that they would show the same one again. Two bounds, because a mode that
/// flickered would step the picture back to a keyframe behind the exact frame just shown.
export const FAST_DRAG = 30;
export const CALM_DRAG = 15;
/// The stretch the pace is taken over.
const PACE_MS = 100;

/// How fast the held playhead moves through the film.
export class DragPace {
  fast = false;
  private seen: { at: number; now: number }[] = [];

  reset(): void {
    this.fast = false;
    this.seen = [];
  }

  /// The playhead is at `at` seconds, at the clock's `now` milliseconds.
  move(at: number, now: number): void {
    this.seen.push({ at, now });
    while (this.seen.length > 2 && now - this.seen[1].now >= PACE_MS) this.seen.shift();
    const first = this.seen[0];
    const ms = now - first.now;
    // Two moves in one frame say nothing about a pace yet.
    if (ms < 16) return;
    const pace = (Math.abs(at - first.at) * 1000) / ms;
    this.fast = pace > (this.fast ? CALM_DRAG : FAST_DRAG);
  }
}
