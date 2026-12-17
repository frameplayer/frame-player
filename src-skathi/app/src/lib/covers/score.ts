/**
 * Which of the metadata service's answers a video is, if any: the title, the year, the length and,
 * for an episode, whether that episode exists. Pure, and tested (`score.test.ts`).
 *
 * **Better no cover than someone else's.** A candidate is taken only above a threshold and with a
 * margin over the next one; between the two it is offered as a question (`ask`), below nothing is
 * shown. A length that cannot be the film's (a 47-minute file against a two-hour film) is a veto,
 * whatever the name says: names repeat across films and series far more often than lengths agree.
 */

import { foldName, type ParsedName } from './parse';

/** A search result with what its details added. */
export interface Candidate {
  kind: 'movie' | 'tv';
  id: number;
  title: string;
  original_title: string;
  year: number | null;
  /// A film's length in minutes, when its details were read.
  runtime?: number | null;
  /// A series' usual episode length in minutes.
  episode_runtime?: number | null;
  /// The episodes of the season the file names, when they were read: null for none asked, an
  /// empty list for a season TMDB does not have.
  episodes?: { number: number; runtime: number | null }[] | null;
}

export type Verdict =
  | { state: 'match'; pick: Candidate; posterOnly: boolean; score: number }
  | { state: 'ask'; pick: Candidate; score: number }
  | { state: 'none' };

/// Taken without asking at this score and with `MARGIN` over the next candidate.
export const ACCEPT = 0.9;
export const MARGIN = 0.15;
/// Asked about at this score.
export const ASK = 0.6;
/// A title less like the name than this is not a candidate at all.
const MIN_TITLE = 0.5;

function words(s: string): string[] {
  return foldName(s)
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** How alike two titles are, 0 to 1: the same words in the same order are 1, else the share of words in common. */
export function titleSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return 0;
  if (x.join(' ') === y.join(' ')) return 1;
  const rest = [...y];
  let common = 0;
  for (const w of x) {
    const at = rest.indexOf(w);
    if (at >= 0) {
      common++;
      rest.splice(at, 1);
    }
  }
  return (2 * common) / (x.length + y.length);
}

/** How a file's length compares with a film's: `strong` within max(8 min, 12 %), `short` at 50–88 %, `veto` under half or over 160 %. */
export function movieLength(fileMin: number, runtime: number): 'strong' | 'short' | 'veto' | 'neutral' {
  // The veto first: for a short film the absolute tolerance alone would take a clip of a quarter of it.
  const ratio = fileMin / runtime;
  if (ratio < 0.5 || ratio > 1.6) return 'veto';
  if (Math.abs(fileMin - runtime) <= Math.max(8, runtime * 0.12)) return 'strong';
  if (ratio < 0.88) return 'short';
  return 'neutral';
}

/** Whether a file's length fits an episode's: within max(6 min, 25 %). */
export function episodeFits(fileMin: number, runtime: number): boolean {
  return Math.abs(fileMin - runtime) <= Math.max(6, runtime * 0.25);
}

/**
 * One candidate's score against what the name and the length say; null for a veto. `dur` is the
 * file's length in seconds, 0 when not known (a torrent's card), which leaves the length out.
 */
export function scoreCandidate(parsed: ParsedName, dur: number, c: Candidate): number | null {
  const title = Math.max(titleSimilarity(parsed.title, c.title), titleSimilarity(parsed.title, c.original_title));
  if (title < MIN_TITLE) return null;
  let score = title;
  if (parsed.year !== null && c.year !== null) {
    const off = Math.abs(parsed.year - c.year);
    // A series is dated by its first season, a release often by the season it carries.
    score += off === 0 ? 0.2 : off === 1 ? 0.1 : c.kind === 'tv' ? -0.3 : -0.5;
  }
  const fileMin = dur > 0 ? dur / 60 : 0;
  if (c.kind === 'movie') {
    if (fileMin > 0 && c.runtime) {
      const fit = movieLength(fileMin, c.runtime);
      if (fit === 'veto') return null;
      score += fit === 'strong' ? 0.2 : fit === 'short' ? -0.25 : 0;
    }
    return score;
  }
  // A series: an episode numbered through it is found by the series alone.
  if (parsed.absolute !== null || parsed.episode === null || !c.episodes) return score;
  const ep = c.episodes.find((e) => e.number === parsed.episode);
  if (!ep) return null;
  score += 0.1;
  const runtime = ep.runtime ?? c.episode_runtime ?? null;
  if (fileMin > 0 && runtime) {
    if (!episodeFits(fileMin, runtime)) return null;
    score += 0.1;
  }
  return score;
}

/** `kind:id`, how a rejection is remembered. */
export function candidateKey(c: Pick<Candidate, 'kind' | 'id'>): string {
  return `${c.kind}:${c.id}`;
}

/**
 * The verdict over every candidate, those the viewer rejected left out: taken when the best clears
 * `ACCEPT` by `MARGIN` over the next, asked about from `ASK`, nothing below. An episode numbered
 * through its series is taken for the series' poster alone (`posterOnly`).
 */
export function decide(parsed: ParsedName, dur: number, candidates: readonly Candidate[], rejected: ReadonlySet<string> = new Set()): Verdict {
  const scored = candidates
    .filter((c) => !rejected.has(candidateKey(c)))
    .map((c) => ({ c, score: scoreCandidate(parsed, dur, c) }))
    .filter((x): x is { c: Candidate; score: number } => x.score !== null)
    .sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best) return { state: 'none' };
  const clear = !next || best.score - next.score >= MARGIN;
  if (best.score >= ACCEPT && clear) {
    return { state: 'match', pick: best.c, posterOnly: best.c.kind === 'tv' && parsed.absolute !== null, score: best.score };
  }
  if (best.score >= ASK) return { state: 'ask', pick: best.c, score: best.score };
  return { state: 'none' };
}
