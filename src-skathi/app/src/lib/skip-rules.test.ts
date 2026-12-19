import { describe, expect, it } from 'vitest';

import { isFirstEpisode, offersAlways, SKIP_DEFAULTS, SKIP_STOPS, skipWaitsFrom, stopOf, waitFor } from './skip-rules';

describe('skipWaitsFrom', () => {
  it('changes nothing for somebody who never touched it', () => {
    expect(skipWaitsFrom({ queueFolder: true, autoSkipIntro: false })).toEqual({ skipIntro: null, skipCredits: 5, keepFirstIntro: true });
  });

  it('reads the switch that stood there before as five seconds, until a slider has spoken', () => {
    expect(skipWaitsFrom({ autoSkipIntro: true }).skipIntro).toBe(5);
    expect(skipWaitsFrom({ autoSkipIntro: true, skipIntro: null }).skipIntro).toBeNull();
    expect(skipWaitsFrom({ autoSkipIntro: true, skipIntro: 0 }).skipIntro).toBe(0);
  });

  it('keeps to the stops and refuses what is no number', () => {
    expect(skipWaitsFrom({ skipIntro: 400, skipCredits: '3', keepFirstIntro: 1 })).toEqual({ skipIntro: 15, skipCredits: 5, keepFirstIntro: true });
  });
});

it('finds every stop where it stands', () => {
  SKIP_STOPS.forEach((wait, i) => expect(stopOf(wait)).toBe(i));
});

describe('waitFor', () => {
  const usual = { ...SKIP_DEFAULTS, autoAdvance: true, first: false, always: false };
  const wait = (offer: Parameters<typeof waitFor>[0], now: Partial<typeof usual> = {}) => waitFor(offer, { ...usual, ...now }).wait;

  it('leaves openings their button and counts credits down, as it was', () => {
    expect(wait({ kind: 'intro' })).toBeNull();
    expect(wait({ kind: 'recap' })).toBeNull();
    expect(wait({ kind: 'credits' })).toBe(5);
    expect(wait({ kind: 'ad' }, { skipIntro: 0 })).toBeNull();
  });

  it('takes each kind after its own wait', () => {
    expect(wait({ kind: 'intro' }, { skipIntro: 0 })).toBe(0);
    expect(wait({ kind: 'recap' }, { skipIntro: 10 })).toBe(10);
    expect(wait({ kind: 'credits' }, { skipIntro: 0, skipCredits: null })).toBeNull();
  });

  it('keeps the first episode its opening, over the series too, and not its credits', () => {
    expect(wait({ kind: 'intro' }, { skipIntro: 0, first: true })).toBeNull();
    expect(wait({ kind: 'intro' }, { always: true, first: true })).toBeNull();
    expect(wait({ kind: 'intro' }, { skipIntro: 0, first: true, keepFirstIntro: false })).toBe(0);
    expect(wait({ kind: 'credits' }, { first: true })).toBe(5);
  });

  it('follows the series over the button, at the pace of the setting where that has one', () => {
    expect(wait({ kind: 'intro' }, { always: true })).toBe(5);
    expect(wait({ kind: 'intro' }, { always: true, skipIntro: 1 })).toBe(1);
  });

  it('does not go on to the next file when that is switched off', () => {
    expect(wait({ kind: 'credits' }, { autoAdvance: false, skipCredits: 0 })).toBeNull();
  });

  it('trusts other viewers with a countdown over an opening at most, and only when asked to', () => {
    expect(wait({ kind: 'intro', by: 'aniskip' })).toBeNull();
    expect(wait({ kind: 'intro', by: 'aniskip' }, { skipIntro: 0 })).toBe(3);
    expect(wait({ kind: 'intro', by: 'aniskip' }, { skipIntro: 7 })).toBe(7);
    expect(wait({ kind: 'credits', by: 'aniskip' })).toBeNull();
    expect(wait({ kind: 'intro', by: 'introdb' }, { skipIntro: 0, always: true })).toBeNull();
  });
});

it('knows the first episode by its number, and by its place only without one', () => {
  const named = (episode: number | null, absolute: number | null = null) => ({ episode, absolute });
  expect(isFirstEpisode(named(1), null, false)).toBe(true);
  expect(isFirstEpisode(named(null, 1), null, false)).toBe(true);
  // The folder begins with the fifth.
  expect(isFirstEpisode(named(5), null, true)).toBe(false);
  expect(isFirstEpisode(null, 2, true)).toBe(false);
  expect(isFirstEpisode(null, null, true)).toBe(true);
  expect(isFirstEpisode(null, null, false)).toBe(false);
});

it('asks about the series at the second skip and once more', () => {
  expect([1, 2, 3, 4].map(offersAlways)).toEqual([false, true, true, false]);
});
