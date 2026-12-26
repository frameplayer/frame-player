/**
 * Whether this player is holding the room up. Pure and tested, because **both ways of being wrong
 * are silent**: busy when it is not stops everybody for a wait that has ended, ready when it is not
 * leaves this viewer behind a black window.
 */
import type { ReadyReason } from './protocol';

export interface Readiness {
  /// mpv has a file. **Set the moment a load is *issued***, before the demuxer has opened anything.
  hasFile: boolean;
  /// ...and mpv is producing frames for it: a torrent whose first byte never arrives satisfies
  /// `hasFile` for ever.
  playing: boolean;
  /// Playback stopped waiting for the network (`paused-for-cache`).
  stalled: boolean;
  /// Fetching whatever the room switched to.
  opening: boolean;
  /// ...and that is a magnet resolve, the one wait with nothing to count.
  resolving: boolean;
  /// That attempt failed and nothing will retry it by itself.
  failed: boolean;
  /// A file this viewer opened themselves could not be opened, and the player is on its way back to
  /// the room's film. Neither the room's film failing (`failed`) nor a wait.
  ownFailed: boolean;
  /// The room is watching something this player cannot open at all — a local
  /// file, or one somebody has hidden.
  unopenable: boolean;
  /// The room is watching something. Where nothing is playing there is nothing to be ready *for*,
  /// and nobody is held up.
  roomHasContent: boolean;
  /// The viewer chose to watch something other than the room's film (`sync.own`).
  elsewhere: boolean;
  /// The swarm feeding the room's torrent here, while it is what is being waited on; null for
  /// anything else.
  swarm: Swarm | null;
}

/** What the torrent poll knows, as much of it as a reason needs. */
export interface Swarm {
  /// Peers connected right now.
  peers: number;
  /// Addresses heard of — from the trackers, the DHT, other peers.
  seen: number;
  /// Bytes a second arriving.
  downBps: number;
  /// Bytes a second the film needs at the room's speed, or 0 when not known.
  needBps: number;
}

/**
 * Why a torrent is slow, or null when its counters say nothing more than "buffering". Nobody in the
 * swarm: a release nobody seeds, or a network that lets no tracker and no DHT through. Addresses
 * but no connection: BitTorrent being filtered, or a machine nobody can dial. Slower than the film
 * plays: waiting will not help.
 */
export function swarmReason(s: Swarm): ReadyReason | null {
  if (s.peers === 0) return s.seen > 0 ? 'no-connect' : 'no-peers';
  if (s.needBps > 0 && s.downBps < s.needBps) return 'slow';
  return null;
}

/// A resolve counts a step of progress this often. See `progressOf`.
export const RESOLVE_STEP_MS = 15_000;

/**
 * The counter the relay watches while this player is not ready (`ready.progress`): a larger one
 * restarts its 45 s grace, so a member who is getting somewhere is waited for and one who is stuck
 * is let go. It counts bytes of the room's torrent on disk here, or mpv's cache fill for anything
 * else.
 *
 * A resolve has nothing to count and may take 90 s, so it counts its own clock, a step every
 * `RESOLVE_STEP_MS`; its own deadline ends it. The same rule as version 1's on the wire.
 */
export function progressOf(p: { resolvingMs: number | null; bytes: number | null; cachePct: number | null }): number {
  if (p.resolvingMs !== null) return Math.max(0, Math.floor(p.resolvingMs / RESOLVE_STEP_MS));
  if (p.bytes !== null) return Math.max(0, Math.floor(p.bytes));
  return Math.max(0, Math.round(p.cachePct ?? 0));
}

/**
 * Whether the room may play, and what to tell it we are doing about it. The reason travels while
 * ready too, for the cases where the room should not wait *and* should know why.
 */
export function readinessOf(s: Readiness): { ready: boolean; reason: ReadyReason } {
  // Opening the room's content outranks everything: the film on screen, and the verdicts of
  // `failed` and `unopenable`, are the previous one's.
  if (s.opening) return { ready: false, reason: s.resolving ? 'resolving' : 'opening' };
  // Ready, because the room must not wait for a film this viewer is not watching, and said, because
  // "ready" alone reads as watching with them.
  if (s.elsewhere) return { ready: true, reason: 'elsewhere' };
  if (!s.hasFile) {
    // Holding the room is right only while the wait can end: not with nothing to open, nothing we
    // *can* open, or an attempt that failed.
    if (!s.roomHasContent) return { ready: true, reason: '' };
    if (s.unopenable) return { ready: true, reason: 'unopenable' };
    if (s.failed || s.ownFailed) return { ready: true, reason: 'failed' };
    return { ready: false, reason: 'opening' };
  }
  // Busy until frames are coming, and whenever they stop coming for the network. A failure of the
  // room's own film does not matter here: this viewer is watching something.
  if (!s.playing || s.stalled) return { ready: false, reason: (s.swarm && swarmReason(s.swarm)) ?? 'buffering' };
  return { ready: true, reason: '' };
}

export function isBusy(s: Readiness): boolean {
  return !readinessOf(s).ready;
}
