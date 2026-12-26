/**
 * What arrives from the room, and what this player does about it. **Above everything**: it reaches
 * mpv, the torrent client and the queue, and meets the leaf `wire.svelte.ts` only through the
 * callbacks `initSync` registers.
 *
 * - **A remote timeline is not a gesture.** It goes to mpv directly, never through `playback`'s
 *   verbs: a verb publishes, and every peer would re-broadcast every peer.
 * - **Nothing has to arrive.** What travels is a snapshot, so a guard can simply *return*: the
 *   next tick of the reconciler corrects.
 * - **Never fight the viewer's own hands**: a gesture, a change of their own in flight or a stall
 *   stands the reconciler down.
 */

import { untrack } from 'svelte';
import { getVersion } from '$host/app';
import { getProperty, setProperty } from '$host/mpv';
import { canShare } from '$host/share';

import { demo, isDemoSource } from '../demo.svelte';
import { endOfFile } from '../endscreen.svelte';
import { formatTime } from '../format';
import { t } from '../i18n.svelte';
import { latest, type Attempt } from '../latest';
import { showOsd } from '../osd.svelte';
import { overlays } from '../overlays.svelte';
import { beginOpen, ensureYtdlpPath, hasYtdlp, isNetworkSource, loadFiles, player, positionNow, startPlayer } from '../player.svelte';
import { playlist, queueSettled, queueTorrent } from '../playlist.svelte';
import { roomAnswer } from '../plugins/room-share.svelte';
import { groupOf, openPluginRef, parsePluginRef, pluginIsOn, pluginRef, pluginSourceOf, refOf } from '../plugins/sources';
import { provideRoomRows } from '../report.svelte';
import { issueSeek, seek, wantExact } from '../seek.svelte';
import { addTorrent, releaseTorrent, torrent, torrentFailureText, torrentVideos } from '../torrent.svelte';
import { followRoomTrack } from '../tracks.svelte';
import { parseTorrentUrl, sourceId } from '../source';
import { notTheViewers } from '../undo-log';
import { capFor, clientCaps } from './caps';
import { compareLocal, contentOf, isStreamAddress, localOpen, restated, sameContent, type MatchVerdict } from './content';
import { cannotOpen } from './panel';
import { correctionFor, deadbandFor, speedChanged } from './drift';
import { progressOf, readinessOf, type Swarm } from './ready';
import { confirmTake, initShare, onShareWord, share, sharedAddress, shareRoomChanged, shareSwarm } from './share.svelte';
import { isShareSource } from './share-source';
import { UNSETTLED, combine, netLevel, playLevel, pruneDisruptions, settle } from './quality';
import type { ContentRef, Timeline, TrackKind } from './protocol';
import { roomFilmOf } from './room-film';

const TRACK_KINDS: readonly TrackKind[] = ['audio', 'sub'];
import {
  initWire,
  netStats,
  roomLeaves,
  publish,
  publishContent,
  publishSettling,
  publishState,
  reportedReadiness,
  reportLink,
  reportReady,
  serverNow,
  setClientInfo,
  targetPosition,
  wire,
} from './wire.svelte';

/// How often the reconciler runs.
const TICK_MS = 1000;

/// After a file loads, `time-pos` reports zero for a moment: correcting against that would seek to
/// the start and then back.
const SETTLE_AFTER_LOAD_MS = 1500;

/**
 * How far before its end a file counts as ended for the reconciler. A room still "playing" has a
 * target that runs on past the end: with mpv parked on the last frame, following it would unpause
 * and seek every second. A target further back is somebody who sought back, and is followed.
 */
const END_MARGIN_S = 1;
/** Less than one frame at any rate a film has: a paused target this far behind the frame shown is another frame. */
const STEP_BACK_S = 0.004;

/**
 * How long after a failed load of the room's source the failure stands: mpv's ytdl hook raises an
 * `end-file` error on its way to succeeding (as in `open.svelte.ts`).
 */
const LOAD_FAIL_GRACE_MS = 2500;

class Sync {
  /// What the room is watching that this player cannot open by itself: a local file, or one
  /// somebody has hidden.
  unopenable = $state<ContentRef | null>(null);
  /// How the file this viewer has open compares with the room's.
  match = $state<MatchVerdict>('unknown');
  /// Fetching whatever the room switched to.
  opening = $state(false);
  /// We tried to open what the room is watching and could not. State, because the popup fades and
  /// the window stays empty.
  failed = $state(false);
  /// Why, when there is something more useful to say than `sync.open_failed`.
  failedReason = $state('');
  /// A file this viewer opened themselves could not be opened, and mpv has nothing
  /// (`syncNoteLoadFailed`). Over when anything loads, the room's film opens, or the room is left.
  ownFailed = $state(false);
  /// The content this viewer said to go on with their own file for (`contentKey`).
  keptFor = $state('');
  /**
   * What this viewer is watching instead of the room's film, by choice. Null while they watch with
   * the room. `wire.elsewhere` is the same fact for the modules that may only reach the wire.
   */
  own = $state<{ ref: ContentRef; src: string } | null>(null);
  /// The panel is asking somebody who may drive whether to show `own` to everybody.
  asking = $state(false);
  /// The members who could not open `own` if it became the room's, named in the question.
  cannotOpen = $state<string[]>([]);

  /// The room's film waits for the set-up to be left: it would end it half way.
  heldForSetup = $state(false);
  /**
   * The film this player gave the room is a plugin's, and what the viewer said about showing it
   * (`roomAnswer`): null while they were not asked. Null altogether for any other film.
   */
  get shownPlugin(): { plugin: string; name: string; answer: boolean | null } | null {
    const room = wire.timeline.content;
    if (!wire.on || wire.elsewhere || room?.kind !== 'hidden' || !player.hasFile || !isOurOwn(room)) return null;
    const film = parsePluginRef(refOf(player.filePath) ?? '');
    if (!film) return null;
    return { plugin: film.plugin, name: pluginSourceOf(player.filePath)?.by || film.plugin, answer: roomAnswer(film.plugin) };
  }

  /// The file open here was opened as the room's present film.
  get copyOpen(): boolean {
    const room = wire.timeline.content;
    return !!room && !!roomCopy && roomCopy.src === player.filePath && restated(roomCopy.content, room);
  }

  /// This player is holding the room up.
  get holdingUp(): boolean {
    return wire.on && wire.waiting.includes(wire.me);
  }

  /**
   * The room's film is open here and has not started playing yet: keeps the loading plate up until
   * frames are produced (`syncNotePlaybackRestart`), which for a torrent is long after mpv is
   * handed the file.
   */
  get startingRoomFilm(): boolean {
    if (!wire.on || wire.elsewhere || this.opening || !player.hasFile) return false;
    const c = wire.timeline.content;
    if (!c || (c.kind !== 'torrent' && c.kind !== 'url' && !isShareSource(player.filePath))) return false;
    return this.match === 'exact' && startedSrc !== player.filePath;
  }
}

export const sync = new Sync();

/// Only the newest attempt at opening may finish: a room may switch episode twice in a second.
const opens = latest();
/// How many room opens have begun, so a film's identification can tell an open that started after
/// the film was loaded from one before.
let roomOpens = 0;
/// The file of the room's torrent last handed to mpv by `openContent`, by index or by name (a
/// re-upload renumbers its files), so a failure of the one chosen by name is the room's too
/// (`isRoomSource`).
let roomLoadSrc: string | null = null;

/// The content this player last acted on, so an echo or a restatement does not reopen anything.
let openedFor: ContentRef | null = null;
/// The closest a file opened here has come to the room's local one (`localOpen`).
let had: MatchVerdict = 'unknown';
/// The release hash of the local file open here, once it has been read.
let openedHash = $state<{ src: string; hash: string } | null>(null);
/// The last content this player published itself. The room states it back after a reconnect, which
/// forgets `openedFor`, and it must not read as somebody else's film.
let published: { ref: ContentRef; src: string } | null = null;
let loadedAt = 0;
/// The source mpv last started producing frames for (`playback-restart`). `filename` and `path` are
/// set the moment a load *starts*, so a torrent whose first byte never arrives looks open by every
/// other mirror.
let startedSrc = $state<string | null>(null);
/// The wall clock, written once a second while a resolve of the room's magnet runs, for the
/// readiness effect's `progressOf`.
let second = $state(0);
/// When the wait for a film somebody in the room is sending began (`openSent`); 0 outside one.
let sentSince = $state(0);
/// Told once per room that the others do not see what this guest opened.
let toldNotShared = false;
/// The plugins the viewer opened the room's film through in this room: the next film of the same
/// plugin opens by itself. Never before a press: a key somebody sent is not a reason to run a
/// plugin.
const openedThrough = new Set<string>();
/// The film held back for the set-up was asked for by a press, which stands for that film alone.
let heldPress = false;
/// The plugins the panel has already been opened to ask about in this run.
const askedAbout = new Set<string>();
/// The file of the room's film last open here, for "back to the room's film".
let roomCopy = $state.raw<{ content: ContentRef; src: string } | null>(null);
/// The speed drift correction is holding now; 0 when it holds none.
let correctedSpeed = 0;
/// The last speed drift correction wrote. `restoreSpeed` clears `correctedSpeed` at once, while
/// mpv's `speed` mirror keeps the corrected value until mpv reports the reset; `restateAlone` must
/// not take it for the viewer's.
let lastCorrection = 0;
/**
 * The paused revision this player has already been brought to frame by frame. A frame is far under
 * `PAUSED_TOLERANCE_S`, so a paused timeline is met to the frame, and only once: an exact seek
 * lands up to a frame past its target, and would land there again every second.
 */
let framedRev = -1;
/// The length of one frame of the file open here, seconds; 0 while not known.
let frame = 0;
/// When the last load of the room's source failed (`LOAD_FAIL_GRACE_MS`).
let loadFailedAt = 0;
let loadFailTimer: ReturnType<typeof setTimeout> | undefined;
/// When a file last loaded here (`file-loaded`): `loadedAt` is also stamped when the room's open is
/// merely issued.
let fileLoadedAt = 0;
/// The worst lateness of the reconciler's tick since joining, for the report: whether a hidden
/// window kept its timers.
let tickLate = 0;
let lastTick = 0;

/// When the room's timeline last arrived, and the moments this player had to be hauled back since:
/// the playback half of the quality dot (`quality.ts`).
let timelineAt = 0;
let disruptions: number[] = [];
let linkSettled = UNSETTLED;

/**
 * How long after the room moves, or a file opens, a seek is the room working rather than this
 * player failing. Three seconds cover the round trip and the catch-up, ten a torrent's first
 * buffering after a load.
 */
const COMMANDED_MS = 3000;
const AFTER_LOAD_MS = 10_000;

// ---- wiring -----------------------------------------------------------------

/**
 * Start the standing effects and the reconciler. Called from the page: a `$effect` at a module's
 * top level throws `effect_orphan` on import.
 */
export function initSync() {
  initWire({ timeline: onTimeline, room: onRoom, signal: onShareWord });
  initShare();
  // What this build opens is known now; the version arrives later than the first join could.
  const caps = () => clientCaps(hasYtdlp(), canShare());
  setClientInfo(null, caps);
  void getVersion()
    .catch(() => '')
    .then((v) => setClientInfo(`fp2/${v || '?'}`, caps));
  provideRoomRows(roomReport);

  // Readiness: the relay freezes the room while anybody is not ready. The rule is `ready.ts`.
  $effect(() => {
    const sent = shareSwarm(wire.timeline.speed || 1);
    // What came whole is a file on this disk: nothing is waited for from anybody.
    const swarm = sent ? (sent.have < sent.size ? sent : null) : roomSwarm();
    // Counted by its clock (`progressOf`): the second's tick is read here and only here.
    const resolving = sync.opening && torrent.resolving;
    // Waiting for the room's sender, which ends by itself too (`sharedAddress`).
    const asking = sync.opening && sentSince > 0;
    const { ready, reason } = readinessOf({
      hasFile: fileHere(),
      playing: startedSrc === player.filePath,
      stalled: player.stalled,
      opening: sync.opening,
      resolving,
      failed: sync.failed,
      ownFailed: sync.ownFailed,
      unopenable: sync.unopenable !== null,
      roomHasContent: wire.timeline.content !== null,
      elsewhere: wire.elsewhere,
      swarm,
    });
    const s = torrent.status;
    reportReady(
      ready,
      reason,
      progressOf({
        resolvingMs: resolving ? Math.max(0, second - torrent.resolvingSince) : asking ? Math.max(0, second - sentSince) : null,
        bytes: sent ? sent.have : swarm && s ? s.total_done : null,
        cachePct: player.cacheBuffering,
      }),
      resolving ? 'resolve' : asking ? 'share' : sent ? 'sent' : swarm && s ? `bytes:${player.filePath}` : `cache:${player.filePath ?? ''}`,
    );
  });

  // The room's track choices, for the kinds the room shares. An effect, so that the host flipping a
  // switch takes effect at once.
  $effect(() => {
    const tracks = wire.timeline.tracks;
    for (const kind of TRACK_KINDS) {
      if (!wire.shares(kind)) {
        followed[kind] = null;
        continue;
      }
      const wish = tracks?.[kind] ?? null;
      const key = wish === null ? '' : JSON.stringify(wish);
      if (key === followed[kind]) continue;
      followed[kind] = key;
      if (wish !== null) followRoomTrack(kind, wish);
    }
  });

  // An effect, because this is what is *shown*, and the panel should not wait for a tick.
  $effect(() => {
    sync.match = compareLocal(wire.timeline.content, currentLocal());
    if (sync.match === 'rip' && had !== 'exact' && sync.unopenable) had = 'rip';
  });

  // The set-up was left: the room's film it held back opens now. Not over a file that ended the
  // set-up, which is the viewer's own (`identify` asks).
  $effect(() => {
    // Not while the connection is down: the room coming back states the same film, which opens nothing.
    if (demo.on || !sync.heldForSetup || !wire.on) return;
    untrack(() => {
      sync.heldForSetup = false;
      if (!wire.elsewhere && !fileHere()) void openContent(wire.timeline.content, heldPress);
    });
  });

  // The viewer's answer about showing a plugin's films reaches the room at once.
  $effect(() => {
    if (sync.shownPlugin) untrack(() => void restateOwn());
  });

  // Inside an effect, so the interval is torn down with the component, HMR included.
  $effect(() => {
    lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      if (wire.on) tickLate = Math.max(tickLate, now - lastTick - TICK_MS);
      lastTick = now;
      reconcile();
      assessLink();
      if (sync.opening && (torrent.resolving || sentSince > 0)) second = Date.now();
    }, TICK_MS);
    return () => clearInterval(timer);
  });

  // Read once per ending: what `noteEnded` reads besides is not a reason to run it again.
  $effect(() => {
    if (endOfFile.ended) untrack(noteEnded);
  });

  $effect(() => {
    if (wire.error === 'room_gone') untrack(() => showOsd(t('sync.err_room_gone')));
  });

  // A stall on the source is a disruption, but only its onset.
  let wasStalled = false;
  $effect(() => {
    const stalled = player.stalled;
    if (stalled && !wasStalled) noteDisruption();
    wasStalled = stalled;
  });
}

/**
 * The room as the issue report shows it: states and numbers, never a title or a name. Members are
 * numbered in join order.
 */
function roomReport(): Array<[string, string]> | null {
  if (wire.phase === 'off') return null;
  const ms = wire.members;
  const no = (id: string) => {
    const i = ms.findIndex((m) => m.id === id);
    return i < 0 ? '?' : `#${i + 1}`;
  };
  const me = reportedReadiness();
  const c = wire.timeline.content;
  const mine = [
    sync.opening ? 'opening the room\'s film' : '',
    sync.failed ? 'open failed' : '',
    sync.startingRoomFilm ? 'waiting for the first frame' : '',
    wire.elsewhere ? `watching something else (${sync.own?.ref.kind ?? '?'})${sync.asking ? ', asked whether to share it' : ''}` : '',
    sync.unopenable ? 'cannot open it here' : '',
  ].filter(Boolean);
  const rows: Array<[string, string]> = [
    ['Room', `${wire.phase}, ${ms.length} member${ms.length === 1 ? '' : 's'}, this player ${no(wire.me)} (${wire.isHost ? 'host' : 'guest'})`],
    ['Rules', `${wire.hostOnly ? 'host only' : 'everybody drives'}, audio ${wire.shareAudio ? 'shared' : 'own'}, subtitles ${wire.shareSubs ? 'shared' : 'own'}`],
    ['Relay understands', wire.caps.length ? wire.caps.join(', ') : 'nothing beyond version 1'],
    ['Room\'s film', c ? `${c.kind}, ${wire.timeline.paused ? 'paused' : 'playing'} at ${formatTime(targetPosition())}, speed ${wire.timeline.speed}, rev ${wire.timeline.rev}` : 'none'],
    ['Here', `${mine.length ? mine.join(', ') : 'with the room'}; match ${sync.match}; reported ${me.ready ? 'ready' : 'not ready'}${me.reason ? ` (${me.reason})` : ''}${me.progress ? `, progress ${me.progress}` : ''}`],
    ['Reconciler tick', `worst ${Math.round(tickLate)} ms late`],
    ['Waiting for', wire.waitingFor.length ? wire.waitingFor.map((m) => `${no(m.id)} ${m.reason || 'no reason'}`).join(', ') : 'nobody'],
  ];
  for (const m of ms) {
    const state = m.away ? 'away (reconnecting)' : m.late ? `late (${m.reason || 'no reason'})` : m.ready ? `ready${m.reason ? ` (${m.reason})` : ''}` : `not ready (${m.reason || 'no reason'})`;
    rows.push([`Member ${no(m.id)}`, [state, m.link || '', m.app || '', m.id === wire.host ? 'host' : ''].filter(Boolean).join(', ')]);
  }
  return rows;
}

/**
 * Record that this player had to be hauled back, except where that is the room working
 * (`COMMANDED_MS`).
 */
function noteDisruption() {
  if (!wire.on || wire.members.length < 2 || !wire.timeline.content) return;
  const now = performance.now();
  if (now - timelineAt < COMMANDED_MS || now - loadedAt < AFTER_LOAD_MS) return;
  disruptions = [...pruneDisruptions(disruptions, now), now];
}

/// Judge both halves and tell the room: only a change is sent.
function assessLink() {
  if (!wire.on) {
    linkSettled = UNSETTLED;
    disruptions = [];
    return;
  }
  const now = performance.now();
  disruptions = pruneDisruptions(disruptions, now);
  linkSettled = settle(linkSettled, combine(netLevel(netStats()), playLevel(disruptions, now)), now);
  reportLink(linkSettled.word);
}

/**
 * The swarm of the room's torrent as open here, while it is what playback waits on; null for
 * anything else.
 */
function roomSwarm(): Swarm | null {
  const s = torrent.status;
  const c = wire.timeline.content;
  if (!s || s.state !== 'live' || c?.kind !== 'torrent' || wire.elsewhere) return null;
  const open = parseTorrentUrl(player.filePath ?? '');
  if (!open || open.infoHash.toLowerCase() !== c.infoHash.toLowerCase()) return null;
  // What the film needs: its size over its length, at the room's speed. An average, which is enough
  // to say whether waiting can end.
  const length = player.duration > 0 ? player.duration : c.duration;
  const need = s.file_size > 0 && length > 0 ? (s.file_size / length) * (wire.timeline.speed || 1) : 0;
  return { peers: s.peers, seen: s.peers_seen, downBps: s.down_bps, needBps: need };
}

/// Something to watch is open here: the set-up's backdrop is a file to mpv alone.
function fileHere(): boolean {
  return player.hasFile && !isDemoSource(player.filePath);
}

function currentLocal() {
  if (!fileHere() || !player.filePath) return null;
  const hash = openedHash?.src === player.filePath ? openedHash.hash : undefined;
  return { src: player.filePath, duration: player.duration, hash };
}

// ---- what arrives -----------------------------------------------------------

/**
 * The choice last acted on, per kind: every pause and seek carries the tracks along, and would
 * re-select them. `null` means "not following this kind", so turning the switch back on applies at
 * once.
 */
const followed: Record<TrackKind, string | null> = { audio: null, sub: null };

function onTimeline(next: Timeline, fromSelf: boolean) {
  timelineAt = performance.now();
  // A content change cannot wait for the reconciler. Handled before the self-check: our own publish
  // says that the open we started is the one the room settled on. Not while this viewer watches
  // something else by choice.
  // A recreated room's restore, which this film was held out for (`wire.awaitingRestore`), has
  // landed: the film is identified again, now against the room's, and that decides whether anything
  // opens.
  const restoreLanded = restoreHeld && next.content !== null;
  if (next.content) restoreHeld = false;
  if (restoreLanded && heldSrc !== null && heldSrc === player.filePath) {
    heldSrc = null;
    void shareWhatIsPlaying(roomOpens, true);
  } else if (heldSrc !== null && heldSrc === player.filePath && next.content && compareLocal(next.content, currentLocal()) === 'exact') {
    // The film held out while the room's own was opening (`identify` yielded) is the one the room
    // moved to. Nothing loads, so the hold ends here.
    heldSrc = null;
    openedFor = next.content;
    opens.begin();
    sync.opening = false;
    // That failure is about a film the room left.
    sync.failed = false;
    sync.failedReason = '';
    wire.identifying = false;
  } else if (wire.elsewhere && next.content && compareLocal(next.content, currentLocal()) === 'exact') {
    // The room moved to the very film this viewer kept to themselves.
    openedFor = next.content;
    endElsewhere();
  } else if (
    !wire.elsewhere && next.content?.kind === 'hidden' && openedFor?.kind === 'hidden' && !sameContent(next.content, openedFor) &&
    roomCopy?.src === player.filePath && restated(roomCopy.content, openedFor) && (!roomFilmOf(next.content) || !roomFilmOf(openedFor)) &&
    compareLocal(next.content, currentLocal()) !== 'mismatch'
  ) {
    // The publisher began, or stopped, showing what a hidden film is: the same film, and this
    // viewer's copy of it is already open.
    openedFor = next.content;
    roomCopy = { content: next.content, src: roomCopy.src };
  } else if (!wire.elsewhere && !sameContent(next.content, openedFor) && !restated(next.content, openedFor)) {
    void openContent(next.content);
  }
  if (fromSelf) return;
  // The verdict is an effect's, which has not run yet: the previous film must not be taken to this
  // one's place.
  sync.match = compareLocal(next.content, currentLocal());
  reconcile();
}

function onRoom(welcome: boolean) {
  // **Joining a room while something is already playing has to say so**: `syncNoteFileLoaded` fires
  // only when a file *loads*. Only when the room has nothing, or it would overwrite the room's
  // film. Also where the wait for a recreated room's restore ends with nothing restored.
  shareRoomChanged(welcome);
  if (wire.on && !wire.timeline.content && player.hasFile && !wire.elsewhere) void shareWhatIsPlaying();
  if (welcome) restateAlone();
  if (!wire.on) {
    // Leaving must not leave the film running at a corrected speed.
    restoreSpeed();
    sync.unopenable = null;
    sync.opening = false;
    sync.failed = false;
    sync.failedReason = '';
    sync.ownFailed = false;
    sync.keptFor = '';
    endElsewhere();
    toldNotShared = false;
    sync.heldForSetup = false;
    heldPress = false;
    // An open still under way was for the room that was left.
    opens.begin();
    openedThrough.clear();
    roomCopy = null;
    openedFor = null;
    followed.audio = null;
    followed.sub = null;
    framedRev = -1;
    tickLate = 0;
    restoreHeld = false;
    roomLoadSrc = null;
    lastCorrection = 0;
    clearTimeout(loadFailTimer);
  }
}

/**
 * Back in a room nobody else is in, on its film: this player is the room. The relay paused the film
 * when its last connected member went, and the reconciler stands down alone, so what plays here is
 * said for whoever joins next.
 */
function restateAlone() {
  const tl = wire.timeline;
  if (wire.members.length > 1 || !wire.shared || !wire.mayDrive || !tl.content || !player.hasFile) return;
  // Judged here: the effect that keeps `sync.match` fresh has not run yet when the welcome lands,
  // and a position in another film would be published as the room's.
  const match = compareLocal(tl.content, currentLocal());
  if (match !== 'exact' && match !== 'rip') return;
  const here = positionNow();
  // The speed this player runs at, unless it is drift correction's: one the viewer chose while the
  // connection was down never reached the room.
  const corrected = correctedSpeed !== 0 || (lastCorrection !== 0 && !speedChanged(player.speed, lastCorrection));
  const speed = corrected ? tl.speed || 1 : player.speed || 1;
  if (player.paused === tl.paused && Math.abs(here - targetPosition()) < 1 && !speedChanged(speed, tl.speed || 1)) return;
  publishState(player.paused, here, speed);
}

/**
 * Open what the room is watching. A local file cannot be opened from here: the panel names it, and
 * the viewer opens their own copy.
 *
 * A plugin's film opens through this viewer's own copy of the plugin, when its key came with it:
 * the first time at a press in the panel (`openRoomFilm`), and by itself from then on in this room
 * (`openedThrough`). `press`: this is it. `known`: this very film was open here already.
 */
async function openContent(ref: ContentRef | null, press = false, known = false) {
  const run = opens.begin();
  roomOpens += 1;
  openedFor = ref;
  // Whoever asked for it, this is going back to the room.
  endElsewhere();
  had = 'unknown';
  sync.unopenable = null;
  sync.failed = false;
  sync.failedReason = '';
  sync.ownFailed = false;
  sync.heldForSetup = false;
  heldPress = false;

  // What was followed for the last film must not suppress the first choice for this one.
  followed.audio = null;
  followed.sub = null;

  // **Every path out of here has to leave `opening` false**, so the cases that open nothing are
  // inside the `try` too: a stale attempt may have raised the flag, and its own `finally` declines
  // to clear it.
  try {
    if (!ref) return;
    if (ref.kind === 'file' || ref.kind === 'hidden') {
      if (isOurOwn(ref)) return;
      const film = roomFilmOf(ref)?.open;
      const plays = film && pluginIsOn(film.plugin) && (press || known || openedThrough.has(film.plugin));
      // Open here already, and the room said it again. Not when it is what is left of an earlier
      // sharing, and the film was just taken anew.
      if (isShareSource(player.filePath) && !(share.taking && share.status?.url !== player.filePath) && compareLocal(ref, currentLocal()) === 'exact') {
        roomCopy = { content: ref, src: player.filePath! };
        return;
      }
      if (!plays && share.taking) {
        if (demo.on) {
          sync.heldForSetup = true;
          return;
        }
        await openSent(run);
        return;
      }
      if (!plays) {
        sync.unopenable = ref;
        return;
      }
      if (demo.on) {
        sync.heldForSetup = true;
        heldPress = press;
        return;
      }
      sync.opening = true;
      const how = await openPluginRef(pluginRef(film), forRoom(run), press, true);
      if (run.stale || how === 'overtaken') return;
      // The plugin has said why on screen; their own copy is still a way.
      if (how === 'failed') {
        openedThrough.delete(film.plugin);
        sync.unopenable = ref;
        return;
      }
      openedThrough.add(film.plugin);
      loadedAt = performance.now();
      return;
    }

    // Only what is on the network, whatever the room calls a link: mpv also takes addresses that
    // run filters and read files of this machine, and these words are another member's.
    if (ref.kind === 'url' ? !isStreamAddress(ref.url) : !/^magnet:\?/i.test(ref.magnet)) {
      reportOpenFailure(t('sync.bad_address'));
      return;
    }
    if (demo.on) {
      sync.heldForSetup = true;
      return;
    }

    // The one open that may play (`beginOpen`), claimed before any wait: a newer open of any kind,
    // or leaving the room (even to rejoin it), stops this before anything reaches mpv.
    const claim = beginOpen();
    notTheViewers(claim);
    const left = roomLeaves();
    const gone = () => run.stale || claim.stale || roomLeaves() !== left;
    // A web page's video needs yt-dlp, said at once where there is none. Asked first: before the
    // player's first open nothing has looked for it.
    if (ref.kind === 'url' && capFor(ref) === 'url') {
      await ensureYtdlpPath();
      if (gone()) return;
      if (!hasYtdlp()) {
        reportOpenFailure(t('sync.needs_ytdlp'));
        return;
      }
    }
    sync.opening = true;
    if (ref.kind === 'url') {
      await startPlayer();
      if (gone()) return;
      await loadFiles([ref.url], claim);
      if (run.stale) return;
    } else {
      // `addTorrent` starts mpv and waits for it before the session.
      const info = await addTorrent(ref.magnet);
      // Stopped with the torrent added: let go of it, unless a newer open or what plays now has it.
      const letGo = () => {
        const now = player.filename !== null ? parseTorrentUrl(player.filePath ?? '') : null;
        if (!claim.stale && torrent.info?.info_hash === info.info_hash && now?.infoHash !== info.info_hash) {
          void releaseTorrent();
        }
      };
      if (gone()) return letGo();
      const videos = torrentVideos(info);
      // By index, which is the identity; by name as a fallback, since a re-upload renumbers its
      // files.
      const file =
        info.files.find((f) => f.index === ref.index) ??
        videos.find((f) => f.path === ref.file) ??
        null;
      if (!file) {
        reportOpenFailure(t('sync.no_such_file'));
        return;
      }
      await startPlayer();
      if (gone()) return letGo();
      roomLoadSrc = file.url;
      if (!(await loadFiles([file.url], claim)) || run.stale) return;
      await queueTorrent(videos, file.url);
    }
    loadedAt = performance.now();
  } catch (e) {
    // A torrent has something to say (`torrentFailureText`); a URL's failure is mpv's, with no
    // reason worth showing.
    if (!run.stale) reportOpenFailure(ref?.kind === 'torrent' ? torrentFailureText(e) : '');
    console.warn('[sync] could not open what the room is watching:', e);
  } finally {
    if (!run.stale) sync.opening = false;
  }
}

/**
 * Open the room's film as another member sends it: from its first pieces, while the rest arrives.
 */
async function openSent(run: Attempt) {
  const claim = forRoom(run);
  sync.opening = true;
  sentSince = second = Date.now();
  let url: string;
  try {
    url = await sharedAddress(() => claim.stale);
  } catch (why) {
    if (claim.stale || why === null) {
      // The viewer opened something else, or stopped the share.
      if (!run.stale && !player.hasFile) sync.unopenable = wire.timeline.content;
      return;
    }
    reportOpenFailure(String(why));
    return;
  } finally {
    if (!run.stale) sentSince = 0;
  }
  await startPlayer();
  if (claim.stale) return;
  await loadFiles([url], claim);
  if (!run.stale) loadedAt = performance.now();
}

/// The yes of the guest's dialog.
export async function takeShared() {
  if (await confirmTake()) void openContent(wire.timeline.content);
}

/// A claim on the player that is over as soon as the room's open `run` is: the room moved on, or
/// was left, while a plugin was asked.
function forRoom(run: Attempt): Attempt {
  const claim = beginOpen();
  notTheViewers(claim);
  return {
    of: claim,
    get stale() {
      return claim.stale || run.stale;
    },
  };
}

function isOurOwn(ref: ContentRef): boolean {
  return published !== null && published.src === player.filePath && restated(published.ref, ref);
}

/**
 * Have another go at what the room is watching, from the panel's failure line. **A failed open is
 * never retried by itself**: the room restates its content with every pause and seek, and each
 * would be a magnet resolve.
 */
export function retryOpen() {
  if (!wire.on || !sync.failed) return;
  void openContent(wire.timeline.content, true);
}

/// "Open with …" in the panel: the room's film through this viewer's plugin.
export function openRoomFilm() {
  if (wire.on) void openContent(wire.timeline.content, true);
}

function clearOpenFailure() {
  sync.failed = false;
  sync.failedReason = '';
}

function reportOpenFailure(reason: string) {
  sync.failed = true;
  sync.failedReason = reason;
  showOsd(t('sync.open_failed'), reason ? { sub: reason } : undefined);
}

// ---- keeping in step --------------------------------------------------------

/**
 * Bring this player to where the room is, if it may be touched at all. Runs once a second and on
 * every arrival. Every early return is a moment when acting would be worse than being a second
 * late.
 */
function reconcile() {
  if (!wire.on || !fileHere()) return;
  // Their own film: nothing about the room's timeline applies to it.
  if (wire.elsewhere) {
    restoreSpeed();
    return;
  }
  // Not yet known to be the room's film: a copy of the same length reads `rip` before its hash
  // arrives, and what was applied would stay on a film that proves to be private.
  if (wire.identifying) return;
  // **Alone in a room there is nothing to keep in step with**, and a lone member is always a little
  // out of step with their own timeline (`at` is stamped later than `position` is read): the film
  // would play slightly fast.
  if (wire.members.length < 2) {
    restoreSpeed();
    return;
  }
  const tl = wire.timeline;
  if (!tl.content) return;
  // Our own last change has not come back yet, so the timeline describes where the film *was*.
  if (publishSettling()) return;
  // The viewer's own hands own the position.
  if (seek.dragging || seek.scrubbing || seek.settling) return;
  // We are the reason the room is frozen, and a seek would ask the swarm for another piece than the
  // one being waited on.
  if (player.stalled) return;
  // See `SETTLE_AFTER_LOAD_MS`.
  if (sync.opening || performance.now() - loadedAt < SETTLE_AFTER_LOAD_MS) return;
  // On a different film: a position in the room's means nothing in it.
  if (sync.unopenable && sync.match === 'unknown') return;
  if (sync.match === 'mismatch') return;
  // The room's film waits for a press ("Open with …"), and what is open here is not it.
  const offered = sync.unopenable && sync.match !== 'exact' && !sync.copyOpen ? roomFilmOf(tl.content)?.open : null;
  if (offered && pluginIsOn(offered.plugin)) return;
  // At the end of the file, with the room at the end or past it (`END_MARGIN_S`). Not for a paused
  // room whose frame is behind the one shown here: a shared step back from the end.
  const target = targetPosition();
  const steppedBack = tl.paused && target < positionNow() - STEP_BACK_S;
  if (endOfFile.ended && target >= player.duration - END_MARGIN_S && !steppedBack) {
    restoreSpeed();
    return;
  }

  if (player.paused !== tl.paused) {
    // An absolute set rather than `cycle`: a toggle against a stale mirror would keep this player
    // in the opposite state to the room.
    void setProperty('pause', tl.paused);
  }

  // `positionNow()`, not the mirror: `time-pos` is an event, tens of milliseconds old by the time
  // it is read.
  const drift = positionNow() - targetPosition();
  // A paused room is met to the frame, once per revision (`framedRev`).
  const toFrame = tl.paused && frame > 0 && framedRev !== tl.rev;
  const plan = correctionFor(drift, tl.speed, tl.paused, deadbandFor(wire.uncertainty), toFrame ? frame : undefined);
  switch (plan.do) {
    case 'seek':
      if (tl.paused) framedRev = tl.rev;
      noteDisruption();
      restoreSpeed();
      // The file's own exact/keyframe verdict, as for every other seek.
      void issueSeek(targetPosition(), wantExact(false));
      break;
    case 'speed':
      writeSpeed(plan.speed);
      break;
    case 'nothing':
      restoreSpeed();
      break;
  }
}

/**
 * Write a corrected speed, and remember it. The room's own speed is the base and is re-read every
 * tick, so a speed changed mid-correction is not undone.
 */
function writeSpeed(next: number) {
  if (!speedChanged(player.speed, next)) return;
  correctedSpeed = next;
  lastCorrection = next;
  void setProperty('speed', next);
}

/// Back to what the room is running at. Only when we are the ones who moved it, or it would
/// overwrite a speed the viewer chose.
function restoreSpeed() {
  if (!correctedSpeed) return;
  correctedSpeed = 0;
  const base = wire.on ? wire.timeline.speed || 1 : 1;
  if (speedChanged(player.speed, base)) void setProperty('speed', base);
}

// ---- what this player is watching -------------------------------------------

/** mpv started producing frames (`startedSrc`). Called from the page's `playbackRestart` hook. */
export function syncNotePlaybackRestart() {
  startedSrc = player.filePath;
}

/**
 * Tell the room what has just been opened here, from `onFileLoaded`. A file opened *because* the
 * room asked for it says nothing (`identify`).
 */
export async function syncNoteFileLoaded() {
  loadedAt = fileLoadedAt = performance.now();
  void readFrame(player.filePath);
  sync.ownFailed = false;
  if (!wire.on) return;
  // A failure said before this was provisional: the room's own film has now opened, after the
  // grace.
  const c = wire.timeline.content;
  if (sync.failed && c && player.filePath && isRoomSource(c, player.filePath)) {
    sync.failed = false;
    sync.failedReason = '';
  }
  // Not the room's until it is known to be. Taken down by the identification that ends it
  // (`shareWhatIsPlaying`), not here.
  const openAt = roomOpens;
  wire.identifying = true;
  await shareWhatIsPlaying(openAt);
}

let shareRun = 0;

/// The length of a frame of what has just loaded, for `framedRev`.
async function readFrame(src: string | null) {
  frame = 0;
  for (const name of ['container-fps', 'estimated-vf-fps']) {
    const fps = await getProperty(name, 'double').catch(() => null);
    if (player.filePath !== src) return;
    if (typeof fps === 'number' && fps >= 4 && fps <= 300) {
      frame = 1 / fps;
      return;
    }
  }
}

/// A new open began (`beforeLoad`): a failure of the last one is over.
export function syncNoteLoadStarting() {
  sync.ownFailed = false;
}

/**
 * mpv could not open a file (`end-file` with an error), from the page's `loadFailed` hook.
 *
 * The room's own source: the room is told so (`sync.failed`), after a grace. Otherwise the
 * readiness would say "opening" for good.
 *
 * **A file of the viewer's own is a definite state too** (`sync.ownFailed`): at once for a file on
 * disk, after the grace for a link, whose first error may be the ytdl hook's. What comes back is
 * the way back to the room's film, which the page runs *after* it has said "could not open"
 * (`reportLoadFailure`), because the return's own `beforeLoad` cancels a verdict still pending.
 */
export function syncNoteLoadFailed(path: string): (() => void) | null {
  const c = wire.timeline.content;
  if (!wire.on || wire.elsewhere || !c || !path) return null;
  if (!isRoomSource(c, path)) return ownLoadFailed(c, path);
  const at = performance.now();
  loadFailedAt = at;
  clearTimeout(loadFailTimer);
  loadFailTimer = setTimeout(() => {
    // Something loaded since, or the room moved on, or this is not the newest failure.
    if (loadFailedAt !== at || fileLoadedAt > at || !wire.on || sync.failed) return;
    const now = wire.timeline.content;
    if (!now || !isRoomSource(now, path)) return;
    reportOpenFailure(
      now.kind === 'url'
        ? capFor(now) === 'url' && !hasYtdlp()
          ? t('sync.needs_ytdlp')
          : ''
        : now.kind === 'torrent'
          ? t('torrent.stream_failed')
          : '',
    );
  }, LOAD_FAIL_GRACE_MS);
  return null;
}

function ownLoadFailed(room: ContentRef, path: string): (() => void) | null {
  // The room's own local film, reopened here, is what failed: there is nothing to go back to.
  if ((room.kind === 'file' || room.kind === 'hidden') && roomCopy?.src === path && restated(roomCopy.content, room)) {
    roomCopy = null;
    reportOpenFailure('');
    return null;
  }
  const at = performance.now();
  if (!isNetworkSource(path)) sync.ownFailed = true;
  return () => {
    // Something opened since, the room was left or moved on, or the viewer went elsewhere. Nor
    // while the room's film is already being opened: a second open would make that one stale.
    if (fileLoadedAt > at || player.hasFile || !wire.on || wire.elsewhere || sync.opening) return;
    if (!sameContent(wire.timeline.content, room) && !restated(wire.timeline.content, room)) return;
    sync.ownFailed = true;
    void backToRoom(false);
  };
}

/// The source mpv was given is the room's film: its stream, or a file of its torrent, served from
/// this player's own loopback address.
function isRoomSource(c: ContentRef, path: string): boolean {
  // By `sourceId`, as in `sameContent`: the copy opened here may be the room's link said another
  // way.
  if (c.kind === 'url') return sourceId(c.url) === sourceId(path);
  if (c.kind === 'hidden' || isShareSource(path)) return compareLocal(c, { src: path, duration: 0 }) === 'exact';
  if (c.kind !== 'torrent') return false;
  const open = parseTorrentUrl(path);
  // The file too: a failure must not be charged to a neighbor the room moved on to within the
  // grace, unless it is the one `openContent` chose by name (`roomLoadSrc`).
  return (
    !!open &&
    open.infoHash.toLowerCase() === c.infoHash.toLowerCase() &&
    (open.index === c.index || path === roomLoadSrc)
  );
}

/**
 * The room's film reached its end here. Somebody who may drive pauses the room at its length, so
 * that nobody is carried past it. Whoever may drive also moves the room on to the next file
 * (`onReachedEnd`).
 */
function noteEnded() {
  if (!wire.shared || !wire.mayDrive) return;
  const tl = wire.timeline;
  if (!tl.content || tl.paused) return;
  if (sync.match !== 'exact' && sync.match !== 'rip') return;
  if (!(player.duration > 0)) return;
  publishState(true, player.duration, tl.speed || 1);
}

/**
 * Wait for the length of a local file, whose event comes a moment after the load. Published as 0 it
 * leaves every guest's copy with nothing to be compared by.
 */
async function durationKnown(src: string | null) {
  // A plugin's film is waited for too: the others' copies are held against its length.
  if (!src || (isNetworkSource(src) && !refOf(src))) return;
  for (let i = 0; i < 20 && player.filePath === src && !(player.duration > 0); i++) {
    await new Promise((done) => setTimeout(done, 50));
  }
}

/**
 * Tell the room what this player has open. Apart from `syncNoteFileLoaded`, because joining a room
 * that is watching nothing must not stamp `loadedAt`, which stands the reconciler down.
 */
async function shareWhatIsPlaying(openAt = roomOpens, restore = false) {
  if (!wire.on) return;
  // Only the newest identification may act (A, then B, then A again passes the path check with the
  // first A's answer), and only the newest ends `wire.identifying`, unless it leaves the film
  // isolated (`'yield'`).
  const mark = ++shareRun;
  const src = player.filePath;
  let held = false;
  try {
    held = (await identify(openAt, mark, restore)) === 'yield';
  } finally {
    if (mark === shareRun) {
      heldSrc = held ? src : null;
      if (!held) wire.identifying = false;
    }
  }
}

/// The file kept out of the room by an identification that yielded to the room's opening film,
/// until a load identifies anew or the room adopts it (`onTimeline`).
let heldSrc: string | null = null;
/// That hold is for a recreated room's restore, which ends it when it lands.
let restoreHeld = false;

async function identify(openAt: number, mark: number, restore = false): Promise<'yield' | void> {
  const src = player.filePath;
  // Where the room's film was open here before this file replaced it; read before this file's
  // verdict overwrites it. Not while watching something else: a film opened then is never the
  // room's.
  const prev = wire.elsewhere ? null : roomCopy;
  await durationKnown(src);
  const ref = await contentOf(src, {
    title: player.mediaTitle,
    duration: player.duration,
    torrent: torrent.info,
  });
  // A film of the viewer's queue is up before the queue is written around it, which says what its
  // neighbors are.
  await queueSettled();
  // The file changed again while the hash was being read.
  if (!wire.on || player.filePath !== src || mark !== shareRun) return;
  openedHash = src && ref?.kind === 'file' && ref.hash ? { src, hash: ref.hash } : null;
  const room = wire.timeline.content;
  // Another film of the driver's own that the room is told nothing about: the two are one to
  // `sameContent`, and the room would keep the place of the first.
  if (
    ref?.kind === 'hidden' && src && !roomFilmOf(ref) && room?.kind === 'hidden' && !roomFilmOf(room) &&
    wire.mayDrive && prev && published?.src === prev.src && prev.src !== src
  ) {
    shareOwn(ref, src);
    return;
  }
  // The room's film, opened through this viewer's own copy of its plugin, or as another member sent
  // it. Asked beside `sameContent`: what this viewer lets be shown has no part in it.
  if (src && room && (room.kind === 'hidden' || isShareSource(src)) && compareLocal(room, { src, duration: player.duration }) === 'exact') {
    openedFor = room;
    had = 'exact';
    // Found by the viewer in the plugin itself, which is as good as the press.
    const through = roomFilmOf(room)?.open?.plugin;
    if (through) openedThrough.add(through);
    sync.unopenable = null;
    roomCopy = { content: room, src };
    clearOpenFailure();
    endElsewhere();
    return;
  }
  if (sameContent(ref, room)) {
    openedFor = ref;
    if (ref?.kind === 'file') had = 'exact';
    if (ref && src) roomCopy = { content: ref, src };
    // A failure of an earlier copy is over (`syncNoteFileLoaded` clears only a stream's or a
    // torrent's).
    clearOpenFailure();
    endElsewhere();
    return;
  }
  // Their own copy of the room's film (`localOpen`).
  const waiting = sync.unopenable !== null;
  if (localOpen(room, ref, player.duration, { waiting, had }) === 'copy') {
    if (room && src) roomCopy = { content: room, src };
    clearOpenFailure();
    endElsewhere();
    return;
  }
  if (!ref || !src) return;
  // The room began opening its film after this one was loaded: that is newer than the viewer's
  // choice and lands over it. Kept out of the room until then, or a pause here would be published
  // as the room's. Should the open fail, this film stays out.
  if (sync.opening && roomOpens !== openAt) return 'yield';
  // A recreated room whose host is still putting back its film: held out the same way, until the
  // restore lands (`onTimeline`) or the wait ends (`onRoom`).
  if (!room && wire.awaitingRestore) {
    wire.identifying = true;
    restoreHeld = true;
    return 'yield';
  }
  // The film already being watched alone, said again: the choice made about it stands.
  if (wire.elsewhere && sync.own?.src === src) {
    sync.own = { ref, src };
    return;
  }
  // **Another film, and whose it is now is a question.** Nothing to ask in a room watching nothing,
  // or with nobody else in it, or for the next episode of the room's own torrent.
  const sameTorrent =
    ref.kind === 'torrent' && room?.kind === 'torrent' && ref.infoHash === room.infoHash.toLowerCase();
  // The next or previous entry of the queue the room's film played from goes on for the room too; a
  // jump elsewhere in the queue is a choice, and asked about. All of the queue, not the part mpv
  // holds: the neighbor may be another torrent. A plugin's queue holds every film but the one
  // playing by its reference.
  const at = (path: string | null) => {
    const named = refOf(path);
    // A torrent's file that is not the one playing may be back at its reference too.
    const id = path && parseTorrentUrl(path) ? sourceId(path) : null;
    return playlist.all.findIndex((e) => e.path === path || (id !== null && sourceId(e.path) === id) || (named !== null && (refOf(e.path) ?? e.path) === named));
  };
  // Only from the film the room is still on.
  const prevSrc = prev && sameContent(prev.content, room) ? prev.src : null;
  const sameQueue = !!prevSrc && at(prevSrc) >= 0 && at(src) >= 0 && Math.abs(at(src) - at(prevSrc)) === 1;
  // Any film of the same season of the same plugin.
  const season = groupOf(src);
  const sameSeason = !!prevSrc && season !== null && groupOf(prevSrc) === season;
  const alone = wire.members.length < 2;
  const blocked = cannotOpen(ref, wire.members, wire.me);
  // Not after a recreated room's restore: published, the guest's next episode would replace the
  // film just put back.
  const continues = !restore && (sameTorrent || sameQueue || sameSeason);
  if (wire.mayDrive && (!room || alone || continues) && blocked.length === 0) {
    shareOwn(ref, src);
    return;
  }
  const already = wire.elsewhere;
  sync.own = { ref, src };
  wire.elsewhere = true;
  // A room's film still being fetched must not land on top of this one.
  if (sync.opening) {
    opens.begin();
    sync.opening = false;
  }
  if (wire.mayDrive) {
    // Asked once per excursion: the next file of their own queue is still theirs.
    if (!already) {
      sync.asking = true;
      sync.cannotOpen = blocked.map((m) => m.name || t('sync.anon'));
      overlays.room = true;
    }
    return;
  }
  // A guest in a host-only room: the room is told nothing, and they are told so once.
  if (!toldNotShared) {
    toldNotShared = true;
    showOsd(t('sync.not_shared'), { sub: t('sync.not_shared_sub') });
  }
}

/// Make the film open here the room's.
function shareOwn(ref: ContentRef, src: string) {
  endElsewhere();
  openedFor = ref;
  published = { ref, src };
  roomCopy = { content: ref, src };
  sync.unopenable = null;
  publishContent(ref, player.timePos, player.paused);
  // A plugin's film the viewer was never asked about: the panel asks, once.
  const film = ref.kind === 'hidden' ? parsePluginRef(refOf(src) ?? '') : null;
  if (film && roomAnswer(film.plugin) === null && !askedAbout.has(film.plugin)) {
    askedAbout.add(film.plugin);
    overlays.room = true;
  }
}

/// The film this player gave the room, said again as it may be said now: with or without its name.
async function restateOwn() {
  const src = player.filePath;
  const before = published;
  if (!src || !before || before.src !== src || !wire.mayDrive) return;
  const ref = await contentOf(src, { title: player.mediaTitle, duration: player.duration, torrent: torrent.info });
  if (!ref || published !== before || player.filePath !== src || !wire.shared || !wire.mayDrive) return;
  const room = wire.timeline.content;
  if (!room || !isOurOwn(room) || sameContent(ref, before.ref)) return;
  openedFor = ref;
  published = { ref, src };
  roomCopy = { content: ref, src };
  // The relay's own pause, for somebody still loading, is not this viewer's: said as theirs, it
  // would stay after everybody is ready. Said as playing, the relay freezes it again.
  const frozen = room && wire.timeline.paused && wire.timeline.by === '' && wire.waiting.length > 0;
  publish({ ...wire.timeline, content: ref, paused: player.paused && !frozen, position: positionNow() });
}

function endElsewhere() {
  sync.own = null;
  sync.asking = false;
  sync.cannotOpen = [];
  wire.elsewhere = false;
}

/**
 * "Show to everyone": the film this viewer opened becomes the room's, from where they are in it.
 */
export async function showOwnToRoom() {
  const src = sync.own?.src ?? null;
  // What the viewer lets a room be told may have changed since the film was opened.
  const ref = await contentOf(src, { title: player.mediaTitle, duration: player.duration, torrent: torrent.info });
  const own = sync.own;
  if (!own || !ref || own.src !== src || !wire.mayDrive || player.filePath !== src) {
    sync.asking = false;
    return;
  }
  // Somebody who cannot open it may have joined since, and is named before it is shown.
  const blocked = cannotOpen(ref, wire.members, wire.me).map((m) => m.name || t('sync.anon'));
  const unnamed = blocked.some((name) => !sync.asking || !sync.cannotOpen.includes(name));
  if (unnamed) {
    sync.cannotOpen = blocked;
    sync.asking = true;
    return;
  }
  shareOwn(ref, own.src);
}

/// "Just me".
export function keepOwnToSelf() {
  sync.asking = false;
}

/**
 * "Back to the room's film". A torrent or a stream is opened as on joining; a local file is the
 * copy last open here, and the open dialog otherwise.
 *
 * `press`: the viewer asked for it. Without one (`ownLoadFailed`), a plugin is asked only for the
 * film that was open here already, or any once the viewer opened one through it.
 */
export async function backToRoom(press = true): Promise<boolean> {
  if (!wire.on) return false;
  const room = wire.timeline.content;
  if (!room) {
    endElsewhere();
    return true;
  }
  if (room.kind === 'torrent' || room.kind === 'url') {
    endElsewhere();
    await openContent(room);
    return true;
  }
  // Asked of the plugin again: the address of the last opening may not be good any more.
  const film = roomFilmOf(room)?.open ?? (roomCopy && restated(roomCopy.content, room) ? parsePluginRef(refOf(roomCopy.src) ?? '') : null);
  if (film && pluginIsOn(film.plugin)) {
    if (roomFilmOf(room)?.open) {
      const wasHere = !!roomCopy && restated(roomCopy.content, room) && refOf(roomCopy.src) === pluginRef(film);
      await openContent(room, press, wasHere);
      return true;
    }
    endElsewhere();
    openedFor = room;
    sync.opening = false;
    await openPluginRef(pluginRef(film), forRoom(opens.begin()), press);
    return true;
  }
  // As another member sends it; the address of an earlier sharing leads nowhere.
  if (share.taking) {
    await openContent(room);
    return true;
  }
  if (roomCopy && !isShareSource(roomCopy.src) && restated(roomCopy.content, room)) {
    endElsewhere();
    openedFor = room;
    const claim = beginOpen();
    notTheViewers(claim);
    await loadFiles([roomCopy.src], claim);
    return true;
  }
  // Nothing to reopen: the viewer picks their copy. Still elsewhere until then, since the dialog
  // may be closed without a choice.
  if (!isOurOwn(room)) sync.unopenable = room;
  return false;
}
