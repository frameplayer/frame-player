/**
 * When the player skips an opening, a recap or the credits by itself, and when it leaves the button: the
 * two waits of Settings, the first episode's exception and what the viewer chose for one series. Pure, and
 * tested; `endscreen.svelte.ts` asks for the offer on screen.
 *
 * From the general to the particular: a series' own choice goes before the setting. And the mistake allowed
 * is the button that stays: every doubt here ends in one, since a skip nobody wanted takes a piece of the film.
 */

import type { ParsedName } from './covers/parse';
import { AUTO_SKIP_SECONDS } from './auto-skip';

/// Seconds of playback until an offer is taken by itself; 0 takes it at once, null never: the button alone.
export type SkipWait = number | null;

/// The slider's stops, left to right.
export const SKIP_STOPS: readonly SkipWait[] = [0, 1, 2, 3, 5, 7, 10, 15, null];

/// The stop a wait stands at. One that is none of them (a file edited by hand) stands at the nearest.
export function stopOf(wait: SkipWait): number {
  if (wait === null) return SKIP_STOPS.length - 1;
  let best = 0;
  SKIP_STOPS.forEach((stop, i) => {
    if (stop !== null && Math.abs(stop - wait) < Math.abs((SKIP_STOPS[best] as number) - wait)) best = i;
  });
  return best;
}

export interface SkipWaits {
  skipIntro: SkipWait;
  skipCredits: SkipWait;
  keepFirstIntro: boolean;
}

/// Nobody's film begins to skip by an update: an opening keeps its button, credits their five seconds.
export const SKIP_DEFAULTS: SkipWaits = { skipIntro: null, skipCredits: AUTO_SKIP_SECONDS, keepFirstIntro: true };

/// Out of the stored preferences. `autoSkipIntro` is the switch that stood here before the sliders.
export function skipWaitsFrom(saved: Record<string, unknown>): SkipWaits {
  const wait = (value: unknown, none: SkipWait): SkipWait =>
    value === null ? null : typeof value === 'number' && Number.isFinite(value) ? SKIP_STOPS[stopOf(value)] : none;
  return {
    skipIntro: wait(saved.skipIntro, saved.autoSkipIntro === true ? AUTO_SKIP_SECONDS : SKIP_DEFAULTS.skipIntro),
    skipCredits: wait(saved.skipCredits, SKIP_DEFAULTS.skipCredits),
    keepFirstIntro: typeof saved.keepFirstIntro === 'boolean' ? saved.keepFirstIntro : SKIP_DEFAULTS.keepFirstIntro,
  };
}

/// Who marked an offer that the file itself did not give.
export type ListedBy = 'introdb' | 'aniskip';

/**
 * How long until an offer takes itself, or null and why it keeps its button, as the log says it.
 *
 * Of the marks other viewers made, only AniSkip's openings and recaps, which were made on a file of this
 * length (`skip_times.rs`), and only where the viewer asked for openings to be skipped: their default is the
 * button. They then wait as long as the slider says, "at once" included (they waited three seconds at least, and
 * a viewer who had chosen "at once" saw a button counting down); a wrong one is answered by going back, after
 * which the offer is a plain button. Credits take themselves by default, so a listed ending would cut a last scene for somebody who
 * chose nothing.
 */
export function waitFor(
  offer: { kind: string; by?: ListedBy },
  now: SkipWaits & { autoAdvance: boolean; first: boolean; always: boolean },
): { wait: number } | { wait: null; why: string } {
  const button = (why: string) => ({ wait: null, why });
  if (offer.by === 'introdb') return button('marked by other viewers of some other copy');
  if (offer.kind === 'credits') {
    if (offer.by) return button('credits marked by other viewers');
    if (!now.autoAdvance) return button('the next file by itself is switched off');
    return now.skipCredits === null ? button('credits are set to the button alone') : { wait: now.skipCredits };
  }
  if (offer.kind !== 'intro' && offer.kind !== 'recap') return button('this kind is never taken by itself');
  if (now.keepFirstIntro && now.first) return button('the first episode keeps its opening');
  const wait = now.skipIntro ?? (now.always ? AUTO_SKIP_SECONDS : null);
  if (wait === null) return button('openings are set to the button alone');
  return { wait };
}

/**
 * Whether a file is the first episode of its season: by the number its plugin or its name gives, and only
 * without one by its place, the first of a queue (`leads`).
 */
export function isFirstEpisode(parsed: Pick<ParsedName, 'episode' | 'absolute'> | null, told: number | null, leads: boolean): boolean {
  const number = told ?? parsed?.episode ?? parsed?.absolute ?? null;
  return number === null ? leads : number === 1;
}

/// What is kept for a series: how many of its files had their opening skipped by hand, and the choice itself.
export interface SeriesSkip {
  n: number;
  auto?: true;
}

/// The skips by hand after which "Always in this series" is offered: not at the first, which may be a whim,
/// and not for ever, since two offers passed over are an answer.
export function offersAlways(n: number): boolean {
  return n === 2 || n === 3;
}
