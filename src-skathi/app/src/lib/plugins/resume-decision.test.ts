import { describe, expect, it } from 'vitest';

import { decideStart } from './resume-decision';

const NOW = 1_000_000;
const own = (pos: number, ts = 500, over = {}) => ({ pos, dur: 6000, ts, ...over });
const says = (position: number, updatedAt: number | null = null) => ({ position, updatedAt });

describe('where a plugin’s film begins', () => {
  it.each([
    // what was asked, what the player has, where it begins, whether it is said to be resumed
    ['nothing known', { startAt: null, resume: null }, null, 0, false],
    ['the player’s own place', { startAt: null, resume: null }, own(600), 597, true],
    ['an instruction outranks both', { startAt: 100, resume: says(900, 900) }, own(600), 100, false],
    ['"from the beginning" is one', { startAt: 0, resume: says(900, 900) }, own(600), 0, false],
    ['an instruction is exact', { startAt: 7.5, resume: null }, null, 7.5, false],
    ['the service is newer', { startAt: null, resume: says(900, 501) }, own(600), 897, true],
    ['the player is newer', { startAt: null, resume: says(900, 499) }, own(600), 597, true],
    ['the same moment is the same viewing', { startAt: null, resume: says(601, 500) }, own(600), 597, true],
    ['a service without a time is taken at its word', { startAt: null, resume: says(900) }, own(600, NOW), 897, true],
    ['a service without a record of the player’s', { startAt: null, resume: says(900, 1) }, null, 897, true],
    ['a clock that runs ahead is now', { startAt: null, resume: says(900, NOW * 9) }, own(600, NOW), 597, true],
    ['the service says it was started over', { startAt: null, resume: says(0, 501) }, own(600), 0, false],
    ['watched to its end here', { startAt: null, resume: null }, own(6000, 500, { done: true }), 0, false],
    ['watched here, half-way elsewhere since', { startAt: null, resume: says(900, 501) }, own(6000, 500, { done: true }), 897, true],
    ['half-way elsewhere, watched here since', { startAt: null, resume: says(900, 499) }, own(6000, 500, { done: true }), 0, false],
    ['barely started', { startAt: null, resume: says(15) }, null, 0, false],
    ['in the credits', { startAt: null, resume: says(5900, 501) }, own(600), 0, false],
  ] as const)('%s', (_, asked, record, pos, resumed) => {
    expect(decideStart(asked, record, NOW)).toMatchObject({ pos, resumed });
  });

  it('carries the length the player knows, so the bar has one before mpv does', () => {
    expect(decideStart({ startAt: null, resume: says(900) }, own(600), NOW).dur).toBe(6000);
    expect(decideStart({ startAt: null, resume: says(900) }, null, NOW).dur).toBe(0);
  });
});
