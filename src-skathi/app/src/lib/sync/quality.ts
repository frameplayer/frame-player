/**
 * How well each member is keeping up with the room, as one word, judged by the member about
 * themselves. Two things can be the trouble, with different answers:
 *
 * - **the network**: the round trip to the relay is long, uneven or losing pings, which limits
 *   how tightly the room *can* be held;
 * - **playback**: this player keeps having to be hauled back, because the source starves or the
 *   machine cannot decode the file in real time.
 */

/** Green, yellow, red. */
export type QualityLevel = 'good' | 'fair' | 'poor';
/** Which of the two things is the trouble, when there is any. */
export type QualityCause = 'net' | 'play';

/** What travels in `Member.link`. The relay does not read it. */
export type LinkWord = 'good' | 'fair-net' | 'fair-play' | 'poor-net' | 'poor-play';

const WORDS: ReadonlySet<string> = new Set<LinkWord>([
  'good',
  'fair-net',
  'fair-play',
  'poor-net',
  'poor-play',
]);

/** A word off the wire, or null for one this build does not know. */
export function parseLink(word: string | undefined): LinkWord | null {
  return word && WORDS.has(word) ? (word as LinkWord) : null;
}

export function levelOf(word: LinkWord): QualityLevel {
  return word === 'good' ? 'good' : word.startsWith('poor') ? 'poor' : 'fair';
}

export function causeOf(word: LinkWord): QualityCause | null {
  return word === 'good' ? null : word.endsWith('net') ? 'net' : 'play';
}

// ---- the network ------------------------------------------------------------

/** Fewer samples than this and there is nothing to say yet: the first two seconds of a session. */
export const MIN_SAMPLES = 3;

/**
 * Where the consequences begin; chosen, not measured over many networks.
 *
 * The round trip is tied to the drift band: past 150 ms `deadbandFor` is at its ceiling
 * (`MAX_DEADBAND_S`), and the network is what limits the room. 400 ms is where somebody else's
 * pause is visibly late. The spread (median minus fastest) is the jitter, which is what a
 * connection about to drop looks like first. Over TCP a lost ping (`LOST_AFTER_MS`) is a connection
 * stalled for seconds.
 */
export const NET = {
  fairRtt: 150,
  poorRtt: 400,
  fairSpread: 100,
  poorSpread: 300,
  fairLost: 1,
  poorLost: 2,
} as const;

/// How long a ping may go unanswered before it counts as lost.
export const LOST_AFTER_MS = 5000;

export interface NetStats {
  /** Recent round trips, milliseconds, oldest first. */
  rtts: readonly number[];
  /** Pings in the same window that were never answered. */
  lost: number;
}

/** The network's verdict, or null while there are too few samples. */
export function netLevel(s: NetStats): QualityLevel | null {
  if (s.rtts.length < MIN_SAMPLES) return null;
  const sorted = [...s.rtts].sort((a, b) => a - b);
  const best = sorted[0];
  const spread = sorted[sorted.length >> 1] - best;
  if (best > NET.poorRtt || spread > NET.poorSpread || s.lost >= NET.poorLost) return 'poor';
  if (best > NET.fairRtt || spread > NET.fairSpread || s.lost >= NET.fairLost) return 'fair';
  return 'good';
}

/** The figures a tooltip shows: the fastest round trip and the spread. */
export function netFigures(rtts: readonly number[]): { rtt: number; spread: number } | null {
  if (rtts.length === 0) return null;
  const sorted = [...rtts].sort((a, b) => a - b);
  return { rtt: Math.round(sorted[0]), spread: Math.round(sorted[sorted.length >> 1] - sorted[0]) };
}

// ---- playback ---------------------------------------------------------------

/**
 * How far back a disruption still counts: long enough for a torrent that stalls every minute, short
 * enough to forget one bad moment.
 */
export const DISRUPTION_WINDOW_MS = 120_000;

/**
 * The verdict from disruptions: a stall on the source, or a seek the reconciler had to make. The
 * caller leaves out what is the room working, such as somebody else's seek or a file just opened
 * (`noteDisruption` in `apply.svelte.ts`).
 */
export function playLevel(disruptions: readonly number[], now: number): QualityLevel {
  const recent = disruptions.filter((at) => now - at <= DISRUPTION_WINDOW_MS).length;
  if (recent >= 2) return 'poor';
  if (recent === 1) return 'fair';
  return 'good';
}

/** Drop what has aged out, so the list cannot grow for the length of a film. */
export function pruneDisruptions(disruptions: readonly number[], now: number): number[] {
  return disruptions.filter((at) => now - at <= DISRUPTION_WINDOW_MS);
}

// ---- together ---------------------------------------------------------------

const RANK: Record<QualityLevel, number> = { good: 0, fair: 1, poor: 2 };

/**
 * The word for both halves: the worse of the two, and its cause. Network first on a tie: a bad
 * network is the likelier reason for the playback trouble than the other way round.
 */
export function combine(net: QualityLevel | null, play: QualityLevel): LinkWord | null {
  if (net === null) return null;
  if (net === 'good' && play === 'good') return 'good';
  return RANK[net] >= RANK[play] ? (`${net}-net` as LinkWord) : (`${play}-play` as LinkWord);
}

/**
 * How long a better word has to hold before it is reported; worse is reported at once. Otherwise a
 * value on a threshold would send a member list to the whole room every few seconds.
 */
export const UPGRADE_HOLD_MS = 20_000;

export interface Settled {
  /** What is being shown. */
  word: LinkWord | null;
  /** A better word waiting out `UPGRADE_HOLD_MS`, and since when. */
  pending: LinkWord | null;
  since: number;
}

export const UNSETTLED: Settled = { word: null, pending: null, since: 0 };

/** Fold one fresh verdict into what is shown. */
export function settle(prev: Settled, next: LinkWord | null, now: number): Settled {
  // Nothing to say yet, or the session started again.
  if (next === null || prev.word === null) return { word: next, pending: null, since: now };
  if (next === prev.word) return { word: next, pending: null, since: now };
  const worse = RANK[levelOf(next)] > RANK[levelOf(prev.word)];
  // A different cause at the same level is news too.
  const sameLevel = levelOf(next) === levelOf(prev.word);
  if (worse || sameLevel) return { word: next, pending: null, since: now };
  if (prev.pending !== next) return { word: prev.word, pending: next, since: now };
  if (now - prev.since >= UPGRADE_HOLD_MS) return { word: next, pending: null, since: now };
  return prev;
}
