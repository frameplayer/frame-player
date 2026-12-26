/**
 * The readiness rule. A member stuck "loading" freezes the film for everybody; one who claims to be
 * ready with nothing on screen is left behind. Neither shows from outside.
 */

import { describe, expect, it } from 'vitest';

import { isBusy, progressOf, readinessOf, swarmReason, type Readiness } from './ready';

/// A guest in a room that is watching something, with their own copy playing.
function guest(over: Partial<Readiness> = {}): Readiness {
  return {
    hasFile: true,
    playing: true,
    stalled: false,
    opening: false,
    resolving: false,
    failed: false,
    ownFailed: false,
    unopenable: false,
    roomHasContent: true,
    elsewhere: false,
    swarm: null,
    ...over,
  };
}

describe('holding the room up', () => {
  it('does not, while the film is running', () => {
    expect(isBusy(guest())).toBe(false);
  });

  it('does while the room is being caught up with', () => {
    // Nothing open, and the room is watching something we are about to fetch.
    expect(isBusy(guest({ hasFile: false, playing: false }))).toBe(true);
    // ...and while the fetch itself runs, the previous film still on screen.
    expect(isBusy(guest({ opening: true }))).toBe(true);
  });

  it('does while playback is stopped for the network', () => {
    expect(isBusy(guest({ stalled: true }))).toBe(true);
  });

  it('does when mpv has been handed a file it has not started playing', () => {
    // `filename` is set the moment a load is issued, so a torrent that never delivers a byte looks
    // open by every other mirror.
    expect(isBusy(guest({ playing: false }))).toBe(true);
  });

  it('stops once the attempt has definitively failed', () => {
    // A magnet that timed out will not resolve on the next tick either.
    expect(isBusy(guest({ hasFile: false, playing: false, failed: true }))).toBe(false);
  });

  it('stops at once when a file of the viewer\'s own could not be opened', () => {
    // A failed load of the viewer's own is an answer, not a wait.
    expect(readinessOf(guest({ hasFile: false, playing: false, ownFailed: true }))).toEqual({
      ready: true,
      reason: 'failed',
    });
    // ...and over the moment anything is open again.
    expect(isBusy(guest({ playing: false, ownFailed: true }))).toBe(true);
    expect(readinessOf(guest({ hasFile: false, opening: true, ownFailed: true })).reason).toBe('opening');
  });

  it('stops for something this player cannot open at all', () => {
    // Waiting changes nothing.
    expect(isBusy(guest({ hasFile: false, playing: false, unopenable: true }))).toBe(false);
  });

  it('stops in a room where nothing is playing', () => {
    expect(isBusy(guest({ hasFile: false, playing: false, roomHasContent: false }))).toBe(false);
  });

  it('is decided by the open in flight, not by what is on screen', () => {
    // Those describe the *previous* answer.
    expect(isBusy(guest({ opening: true, failed: true, unopenable: true }))).toBe(true);
  });
});

// What the others are told.
describe('what the room is told', () => {
  const reason = (over: Partial<Readiness> = {}) => readinessOf(guest(over)).reason;

  it('says nothing while the film is running', () => {
    expect(reason()).toBe('');
  });

  it('separates fetching the film from waiting for its bytes', () => {
    expect(reason({ opening: true })).toBe('opening');
    expect(reason({ hasFile: false, playing: false })).toBe('opening');
    expect(reason({ stalled: true })).toBe('buffering');
    expect(reason({ playing: false })).toBe('buffering');
  });

  it('says why it stopped waiting, which is the half a ready flag cannot carry', () => {
    const empty = { hasFile: false, playing: false };
    expect(readinessOf(guest({ ...empty, failed: true }))).toEqual({
      ready: true,
      reason: 'failed',
    });
    expect(readinessOf(guest({ ...empty, unopenable: true }))).toEqual({
      ready: true,
      reason: 'unopenable',
    });
  });

  it('says nothing about the room once this viewer is watching something else', () => {
    // A failure that a viewer has answered by opening their own copy is over.
    expect(reason({ failed: true })).toBe('');
    expect(reason({ unopenable: true })).toBe('');
  });
});

describe('why a torrent is slow', () => {
  const swarm = { peers: 0, seen: 0, downBps: 0, needBps: 0 };

  it('names the swarm, not the player', () => {
    expect(swarmReason(swarm)).toBe('no-peers');
    expect(swarmReason({ ...swarm, seen: 40 })).toBe('no-connect');
    expect(swarmReason({ ...swarm, peers: 3, downBps: 200_000, needBps: 600_000 })).toBe('slow');
    // Fast enough, or nothing to compare with: plain buffering.
    expect(swarmReason({ ...swarm, peers: 3, downBps: 900_000, needBps: 600_000 })).toBeNull();
    expect(swarmReason({ ...swarm, peers: 3, downBps: 10 })).toBeNull();
  });

  it('is what the room is told while buffering a torrent', () => {
    const reason = (over: Partial<Readiness>) => readinessOf(guest(over)).reason;
    expect(reason({ playing: false, swarm })).toBe('no-peers');
    expect(reason({ stalled: true, swarm: { ...swarm, peers: 2, downBps: 1, needBps: 2 } })).toBe('slow');
    // Playing, the swarm is nobody's business.
    expect(reason({ swarm })).toBe('');
  });
});

describe('watching something else', () => {
  it('never holds the room, and says so', () => {
    // Their own torrent buffering is not the room's wait.
    expect(readinessOf(guest({ elsewhere: true, stalled: true }))).toEqual({ ready: true, reason: 'elsewhere' });
    expect(readinessOf(guest({ elsewhere: true, hasFile: false, playing: false }))).toEqual({
      ready: true,
      reason: 'elsewhere',
    });
  });

  it('gives way to the room\'s own open', () => {
    // Pressing "back to the room's film" is an open like any other.
    expect(readinessOf(guest({ elsewhere: true, opening: true }))).toEqual({ ready: false, reason: 'opening' });
  });
});

describe('progress', () => {
  it('counts bytes for a torrent and the cache otherwise', () => {
    expect(progressOf({ resolvingMs: null, bytes: 1234.7, cachePct: 50 })).toBe(1234);
    expect(progressOf({ resolvingMs: null, bytes: null, cachePct: 41.6 })).toBe(42);
    expect(progressOf({ resolvingMs: null, bytes: null, cachePct: null })).toBe(0);
  });

  it('counts a resolve by its clock, so 90 s of it outlasts a 45 s grace', () => {
    expect(progressOf({ resolvingMs: 14_999, bytes: null, cachePct: null })).toBe(0);
    expect(progressOf({ resolvingMs: 15_000, bytes: 5, cachePct: null })).toBe(1);
    expect(progressOf({ resolvingMs: 89_000, bytes: null, cachePct: null })).toBe(5);
  });

  it('tells a resolve from the rest of an open', () => {
    expect(readinessOf(guest({ opening: true, resolving: true })).reason).toBe('resolving');
  });
});
