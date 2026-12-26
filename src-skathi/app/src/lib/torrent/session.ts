/**
 * Adding a torrent to the session and letting go of it: the resolve, what its failure says to the
 * viewer, and which torrents the host keeps running.
 */

import { torrentAdd, torrentKeep, torrentRelease } from '$host/torrents';

import { t } from '../i18n.svelte';
import { latest, type Attempt } from '../latest';
import { isBareMagnet, isMagnet, magnetFor } from '../source';
import { noteTorrentSource } from '../queue-ref';
import { startPlayer } from '../player/session';
import { askAboutVpn, effectiveRoute, torrentPrefs } from './prefs.svelte';
import { forgettingDone } from './forgetting';
import { type TorrentInfo, torrent } from './state.svelte';

/**
 * Resolve a magnet (or a `.torrent` URL) into its file list.
 *
 * Throws with a short reason the caller turns into a sentence — `resolve_timeout`
 * for a swarm that never answered, anything else for librqbit's own message.
 */
export async function addTorrent(
  source: string,
  opts: { claim?: Attempt; player?: boolean } = {},
): Promise<TorrentInfo> {
  // mpv is created on the first open: started now, alongside the VPN question, and waited for
  // before the session is touched, so a player that cannot start (its error is on screen) starts no
  // swarm. A caller that plays nothing says so.
  const ready = opts.player === false ? Promise.resolve(true) : startPlayer();
  // Before the resolve's clock starts: the question is the viewer's time, not the swarm's.
  await askAboutVpn();
  if (!(await ready)) throw new Error('mpv is not initialized');
  // The open this is a step of (`beginOpen`), overtaken during those waits. Its caller sees the
  // claim stale and says nothing.
  if (opts.claim?.stale) throw new Error('superseded');
  const run = resolves.begin();
  newestRuns = true;
  adding += 1;
  torrent.resolvingSince = Date.now();
  // Only an open with a claim can be called off: a room's film and a record-only add are waited for
  // elsewhere. Such an add, though the newer resolve, leaves the open's own lookup its cancel.
  const mine: Lookup | null = opts.claim ? { claim: opts.claim, run, cancel: null } : null;
  if (mine) lookup = mine;
  showResolving();
  try {
    // After `resolving` is up, so a Tracks cleanup checked from now on holds back, and one already
    // under way is finished before this add can find the torrent it is removing.
    await forgettingDone();
    // Let go of while it waited (`abandonOpening`). Only the claim says so: a newer resolve
    // (`run.stale`) decides who publishes, not whether a record-only add (`updateTorrent`) still
    // has to reach the host.
    if (opts.claim?.stale) throw new Error('superseded');
    const info = await torrentAdd<TorrentInfo>({
      source,
      prefs: sessionPrefs(),
      onStarted: (cancel) => {
        if (mine) mine.cancel = cancel;
      },
    });
    opens.push(info.info_hash.toLowerCase());
    // For a queue it is in, once another film's turn has come (queue-ref.ts). In memory: a tracker may carry a key.
    noteTorrentSource(info.info_hash, isMagnet(source) ? source : magnetFor(info.info_hash, info.name, info.trackers));
    // Only the newest resolve is the torrent the page follows; an overtaken one is its caller's to
    // use or drop.
    if (!run.stale) torrent.info = info;
    return info;
  } finally {
    adding -= 1;
    // Only the newest resolve may say that resolving is over.
    if (!run.stale) newestRuns = false;
    if (mine && lookup === mine) lookup = null;
    showResolving();
  }
}

const resolves = latest();

/// Adds not answered yet, called off or not.
let adding = 0;

/**
 * Whether some add may still put a torrent in the session. Longer than `torrent.resolving`: a
 * lookup the viewer called off leaves the screen at once, while one that already had its metadata
 * goes on at the host until it answers.
 */
export const addsUnanswered = (): boolean => adding > 0;

/// Whether the newest resolve is still under way.
let newestRuns = false;

/// The newest open's resolve while it is under way: its claim, its place among the resolves, and
/// what gives up on it at the host. Not "the newest resolve", which decides who publishes: a
/// torrent being replaced meanwhile takes that over and must not take the cancel.
type Lookup = { claim: Attempt; run: Attempt; cancel: (() => void) | null };
let lookup: Lookup | null = null;

function showResolving() {
  torrent.resolvingOpen = lookup !== null;
  torrent.resolving = newestRuns || lookup !== null;
}

/** Whether a newer open has begun since the one being resolved for. */
export const resolveOvertaken = (): boolean => lookup?.claim.stale ?? false;

/// Every torrent this page added to be opened, in order, for the run: hashes only, never stored.
const opens: string[] = [];

/**
 * A mark in the opens: `has(hash)` says whether the page opened that torrent at any moment after
 * the mark, even if it has been closed since. The catalog's Tracks look never removes such a
 * release (`probe.svelte.ts`).
 */
export function openedSince(): { has(hash: string): boolean } {
  const from = opens.length;
  return { has: (hash) => opens.indexOf(hash.toLowerCase(), from) >= 0 };
}

/**
 * What every add hands the session, shared with the catalog's Tracks look (`probe.svelte.ts`). The
 * host compares it whole to decide whether the live session can be reused, so every preference is
 * in it.
 */
export function sessionPrefs() {
  return {
    seeding: torrentPrefs.seeding,
    portForward: torrentPrefs.portForward,
    proxy: torrentPrefs.proxy,
    encryption: torrentPrefs.encryption,
    route: effectiveRoute(),
  };
}

/**
 * Stop waiting for a resolve the viewer walked away from. The host gives up on the lookup when it
 * is an open's; the caller, whose claim is stale by then, gets a rejection nobody is told about.
 * The link box and the loading plate stand for as long as this flag does.
 */
export function forgetResolve() {
  resolves.begin();
  newestRuns = false;
  endLookup();
}

/** Stop the viewer's own lookup, and nothing else. */
export function callOffLookup() {
  if (!lookup) return;
  if (lookup.run.stale) endLookup();
  else forgetResolve();
}

function endLookup() {
  const cancel = lookup?.cancel;
  lookup = null;
  showResolving();
  cancel?.();
}

/**
 * Turn what `addTorrent` threw into a sentence, for the link box and the room panel. A swarm that
 * never answered is a fact about the torrent, and gets other advice than librqbit's own message.
 * `source` is what was opened, where it came from outside: a magnet with no trackers says so, since
 * its seeders may only be out of reach.
 */
export function torrentFailureText(e: unknown, source = ''): string {
  const reason = String(e);
  if (reason === 'resolve_timeout') return t(isBareMagnet(source) ? 'torrent.timeout_bare' : 'torrent.timeout');
  // Refused rather than sent by the system route, where the viewer asked it not to go.
  if (reason === 'route_no_direct') return t('torrent.route_no_direct');
  if (reason.startsWith('route_missing:')) {
    return t('torrent.route_missing', { name: reason.slice('route_missing:'.length) });
  }
  return t('torrent.failed', { reason });
}

/**
 * Stop feeding a torrent that is no longer being watched. Paused, not deleted: the pieces stay for
 * a reopen, but uploading to strangers after the film is closed must not go on.
 */
export async function releaseTorrent() {
  const hash = torrent.info?.info_hash;
  torrent.info = null;
  torrent.status = null;
  if (hash) await torrentRelease({ infoHash: hash }).catch(() => {});
}

/// What was last said to the host; null until the first report, which is always sent: after a page
/// reload the host still holds the previous page's set.
let sent: { hashes: string[]; key: string } | null = null;
let shrinkTimer: ReturnType<typeof setTimeout> | undefined;

/// How long a torrent stays in the set after nothing holds it any more. Longer than the gap between
/// two files of a season, when mpv has no file: without it every episode change dropped the peers.
export const KEEP_GRACE_MS = 300;

/**
 * Tell the host which torrents the page has open: what keeps its session (the listening port, the
 * DHT, the router mapping) up (`stop_when_idle` in torrent/session.rs), and what it pauses
 * (whatever leaves the set).
 *
 * **The set is derived, never edited**: an effect in `trackTorrentPlayback` recomputes `wanted`
 * from what is on screen. Imperative releases race with newer opens of the same torrent. A resolve
 * is held by the host itself (`adding`), and a torrent is added paused.
 *
 * A torrent joins at once and leaves after `KEEP_GRACE_MS`; one that comes back within it never
 * left. The host applies these in the order they are made.
 *
 * `playing` is mpv's current file: its torrent is the only one the host starts again after pausing
 * it, and only while that file needs data, or an old selection would download while the viewer is
 * choosing another episode.
 */
export function keepTorrents(
  wanted: ReadonlySet<string>,
  playing: { infoHash: string; index: number } | null = null,
) {
  const hashes = [...wanted].map((h) => h.toLowerCase()).sort();
  const play = playing ? { infoHash: playing.infoHash.toLowerCase(), index: playing.index } : null;
  const key = keyOf(hashes, play);
  clearTimeout(shrinkTimer);
  shrinkTimer = undefined;
  if (key === sent?.key) return;
  const send = (set: string[]) => {
    const k = keyOf(set, play);
    if (k === sent?.key) return;
    sent = { hashes: set, key: k };
    void torrentKeep({ infoHashes: set, playing: play }).catch(() => {});
  };
  // What joins, and the file mpv plays, are said at once; what leaves, once the grace is over.
  const departing = (sent?.hashes ?? []).filter((h) => !hashes.includes(h));
  send(departing.length ? [...hashes, ...departing].sort() : hashes);
  if (departing.length) shrinkTimer = setTimeout(() => send(hashes), KEEP_GRACE_MS);
}

function keyOf(hashes: string[], play: { infoHash: string; index: number } | null): string {
  return `${hashes.join(',')}|${play ? `${play.infoHash}/${play.index}` : ''}`;
}
