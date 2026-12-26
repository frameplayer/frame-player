/**
 * How far this machine's clock is from the relay's. A shared timeline is stated in relay time, so
 * an error here is silent: the drift correction holds the viewer at the wrong place.
 *
 * A round trip gives `offset = s + rtt/2 - now` only if its two legs took the same time. So several
 * samples are kept and the fastest half used, a slow trip being asymmetric far more often, and of
 * those the median, which one retransmission cannot drag.
 */

/** One completed round trip. */
export interface Sample {
  /** Milliseconds there and back, by our own clock. */
  rtt: number;
  /** Relay clock minus ours, in milliseconds, as this sample saw it. */
  offset: number;
}

/**
 * How many round trips are kept: enough for the median of the fastest half to mean something, and
 * few enough that the window follows a change of network.
 */
export const SAMPLE_WINDOW = 8;

/**
 * Turn one ping/pong into a sample. `sentAt` is our own reading, echoed in the pong. Null for a
 * negative round trip, which a clock stepped mid-flight produces.
 */
export function sampleOf(sentAt: number, serverAt: number, now: number): Sample | null {
  const rtt = now - sentAt;
  if (!Number.isFinite(rtt) || rtt < 0) return null;
  return { rtt, offset: serverAt + rtt / 2 - now };
}

/** Add a sample, dropping the oldest past the window. */
export function pushSample(samples: readonly Sample[], next: Sample): Sample[] {
  const out = [...samples, next];
  return out.length > SAMPLE_WINDOW ? out.slice(out.length - SAMPLE_WINDOW) : out;
}

/**
 * The offset to use: the median of the fastest half of the samples. Zero for an empty window; until
 * then the caller uses the relay's own `now` from the handshake.
 */
export function estimateOffset(samples: readonly Sample[]): number {
  if (samples.length === 0) return 0;
  const byRtt = [...samples].sort((a, b) => a.rtt - b.rtt);
  const best = byRtt.slice(0, Math.max(1, Math.floor(byRtt.length / 2)));
  const offsets = best.map((s) => s.offset).sort((a, b) => a - b);
  return median(offsets);
}

/**
 * How far the estimate can be wrong: half the fastest round trip. Sets the correction band
 * (`deadbandFor`) and is shown to the viewer.
 */
export function offsetUncertainty(samples: readonly Sample[]): number {
  if (samples.length === 0) return Infinity;
  return Math.min(...samples.map((s) => s.rtt)) / 2;
}

/**
 * The relay's clock as this machine sees it, in **whole** milliseconds: `at` is an `int64` on the
 * relay, and Go refuses to decode a message with a fraction in it (`bad_message`). The offset is a
 * median of halves, so it is fractional almost always, except on loopback.
 */
export function relayClock(localNow: number, offset: number): number {
  return Math.round(localNow + offset);
}

function median(sorted: readonly number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  // Picking either middle element would make the estimate jump when a sample ages out.
  return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
