/**
 * The connection to a room: the socket, the clock offset, and the one function everything else
 * calls to say that the timeline moved.
 *
 * **This module imports nothing from the player**: `playback` and `seek` publish into it, and
 * reaching back for `player` or `cast` would be a cycle, which costs no error, only a
 * module-evaluation order nobody chose. What arrives is applied in `apply.svelte.ts`, through the
 * callbacks registered here. What travels is the **timeline after a change, never the change**
 * (`Timeline` in `protocol.ts`).
 */

import {
  CODE_LENGTH,
  PROTOCOL_VERSION,
  emptyTimeline,
  isErrorCode,
  normalizeCode,
  positionAt,
  shouldApply,
  type ClientMsg,
  type ContentRef,
  type ErrorCode,
  type Member,
  type RelayCap,
  type RoomRules,
  type ServerMsg,
  type SharedTracks,
  type Timeline,
  type TrackKind,
} from './protocol';
import {
  estimateOffset,
  offsetUncertainty,
  pushSample,
  relayClock,
  sampleOf,
  type Sample,
} from './clock';
import { LOST_AFTER_MS, netFigures, type LinkWord, type NetStats } from './quality';
import { noteFailed, noteWorked, routes } from '../mirror';

/**
 * The relay this build points at by default. An **empty setting means this**. The relay learns a
 * room code, a display name and what the room is watching (unless it is hidden), and keeps none of
 * it.
 */
export const DEFAULT_RELAY = 'relay.frameplayer.app';

const RELAY_KEY = 'frameplayer.relay';
const NAME_KEY = 'frameplayer.syncName';

/// Reconnect backoff.
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000] as const;

/// Pings are frequent while the offset settles and rare afterwards: an estimate of a clock, not a
/// heartbeat.
const PING_FAST_MS = 500;
const PING_FAST_COUNT = 8;
/**
 * The uncertainty *sets the correction band* (`deadbandFor`), so it must follow a change of
 * network: the window of eight samples refreshes in about a minute and a half.
 */
const PING_SLOW_MS = 10_000;

/**
 * How long after our own publish the timeline is treated as ours: one round trip and room to spare.
 * Until the echo, the authoritative timeline describes where the film *was*, and drift correction
 * would haul playback back to it.
 */
const PUBLISH_SETTLE_MS = 1500;

/**
 * The watchdog. A socket whose network went away says nothing until TCP gives up minutes later, so
 * the clock loop's pings are watched: one not answered in `PING_MISSED_MS` is missed, after one
 * miss they go every `PING_SUSPECT_MS`, and `MISSED_TO_RECONNECT` in a row close the socket and
 * open another. Noticed in sixteen seconds at most.
 */
const PING_MISSED_MS = 1500;
const PING_SUSPECT_MS = 2000;
const MISSED_TO_RECONNECT = 3;

/**
 * How long a socket to the built-in relay may take to open and be answered before the next attempt
 * goes to its other name (`mirror.ts`): a network may let a socket open and then pass nothing. 3 s,
 * 3 more for every second failed attempt, up to 15 s, for a merely slow network. A relay the viewer
 * chose has no other name and no such limit.
 */
export function openTimeoutMs(attempt: number): number {
  return Math.min(15_000, 3000 * (1 + Math.floor(attempt / 2)));
}
/// When a ping is looked at again, to start the suspect cadence early.
const PING_LOOK_MS = PING_MISSED_MS + 100;

/**
 * A machine that slept: the wall clock jumped while no timer ran, so the socket is one of before
 * the sleep and is opened again at once. Skathi keeps a hidden window's timers within a tenth of a
 * second, so a beat this late is not a minimized window.
 */
const WAKE_BEAT_MS = 2000;
const WAKE_GAP_MS = 10_000;

/**
 * A refusal worth showing, or a socket that will not open. `room_gone`: the room this player was in
 * is not on the relay any more and could not be made again.
 */
export type SyncError = ErrorCode | 'unreachable' | 'no_relay' | 'room_gone';

export type Phase = 'off' | 'connecting' | 'joined';

export interface RoomEvent {
  /// `late`: the room stopped waiting for somebody (`Member.late`). `away`: the relay keeps the
  /// place of somebody whose connection was lost. `restored`: this player made the room again after
  /// the relay restarted (`hello.recreate`).
  kind: 'joined' | 'left' | 'host' | 'late' | 'away' | 'restored';
  name: string;
  /// `host` after somebody left: the member who has it now. `host` on its own:
  /// whether that is this viewer.
  host?: string;
  me?: boolean;
  /// `late`: what they were doing when the room went on without them.
  reason?: string;
  /// `performance.now()` when it happened — the chip fades it out on age.
  at: number;
}

class Wire {
  phase = $state<Phase>('off');
  /// The last `joinRoom` asked for a new room rather than a code: the panel already shows the room
  /// (`faceOf`). Only read while `phase` is `connecting`.
  creating = $state(false);
  /**
   * The relay's address this player reached it by (`https://…`, no path), or '' while not
   * connected. The built-in relay has two names (`mirror.ts`), and an invitation names the one that
   * worked here.
   */
  via = $state('');
  /// The room code, once the relay has answered. Never what was typed.
  room = $state('');
  me = $state('');
  host = $state('');
  hostOnly = $state(false);
  /// The room's own rules about tracks. Defaults mirror the relay's.
  shareAudio = $state(true);
  shareSubs = $state(false);
  members = $state<Member[]>([]);
  /// Ids of members the room is waiting for. Ours included, when it is us.
  waiting = $state<string[]>([]);
  timeline = $state<Timeline>(emptyTimeline());
  /// The last refusal. Cleared by the next successful action.
  error = $state<SyncError | null>(null);
  /// How far our clock estimate could be out, in milliseconds.
  uncertainty = $state(Infinity);
  /// The fastest recent round trip to the relay and the spread above it, for
  /// this viewer's own tooltip. Null before the first pong.
  net = $state<{ rtt: number; spread: number } | null>(null);
  /// What this viewer last told the room about how well it is keeping up: its own row reads this,
  /// not the echo.
  link = $state<LinkWord | null>(null);
  /**
   * The last thing that happened to the room's membership, which the chip announces for a few
   * seconds: a notification, so it carries the time it happened rather than a flag somebody has to
   * clear.
   */
  event = $state<RoomEvent | null>(null);
  /// What the relay said it understands beyond the first version (`welcome.caps`). Ask `can` before
  /// sending a message type.
  caps = $state<string[]>([]);
  /**
   * This viewer is watching something other than the room's film, by choice (`sync.own` in
   * apply.svelte.ts). While it is true nothing this viewer does is the room's, and nothing the room
   * does is theirs. Here because the verbs read it, and they may only reach this leaf.
   */
  elsewhere = $state(false);
  /// A file has just loaded here and is not known yet to be the room's film (`syncNoteFileLoaded`).
  /// Until it is, nothing done to it is published.
  identifying = $state(false);

  /// Back in a room the relay forgot and made again, as a guest: its host is putting back what it
  /// was watching (`restore`). Until that lands, or nobody else is in the room, or
  /// `RESTORE_WAIT_MS` passes, a film of this player's own is not published, or it would replace
  /// the room's.
  awaitingRestore = $state(false);

  /// In a room at all: what every publisher checks first.
  get on(): boolean {
    return this.phase === 'joined';
  }

  /// Somebody is holding the room up.
  get waitingFor(): Member[] {
    return this.members.filter((m) => this.waiting.includes(m.id));
  }

  /// What this viewer does to playback is the room's: in a room, and on its film.
  get shared(): boolean {
    return this.on && !this.elsewhere && !this.identifying && !this.awaitingRestore;
  }

  /// The relay listed this among what it understands.
  can(cap: RelayCap): boolean {
    return this.on && this.caps.includes(cap);
  }

  /// This viewer may move the timeline.
  get mayDrive(): boolean {
    return this.on && (!this.hostOnly || this.me === this.host);
  }

  get isHost(): boolean {
    return this.on && this.me === this.host;
  }

  /// Whether this kind of track choice is the room's, both to publish and to take.
  shares(kind: TrackKind): boolean {
    if (this.elsewhere || this.identifying || this.awaitingRestore) return false;
    return kind === 'audio' ? this.shareAudio : this.shareSubs;
  }
}

export const wire = new Wire();

// ---- settings ---------------------------------------------------------------
//
// The two that are this machine's. Everything else is the *room's* (`RoomRules`).

export function relayUrl(): string {
  try {
    return localStorage.getItem(RELAY_KEY) ?? DEFAULT_RELAY;
  } catch {
    return DEFAULT_RELAY;
  }
}

export function setRelayUrl(url: string) {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(RELAY_KEY, clean);
    else localStorage.removeItem(RELAY_KEY);
  } catch {
    // not critical: the address simply will not survive a restart
  }
}

export function displayName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setDisplayName(name: string) {
  try {
    const clean = name.trim().slice(0, 32);
    if (clean) localStorage.setItem(NAME_KEY, clean);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    // not critical
  }
}

/**
 * The websocket address for an `https://relay.example` style setting. Plain `ws://` is refused
 * except on loopback: the relay carries what everyone in the room is watching.
 */
export function socketUrl(setting: string): string | null {
  // Trimmed only: a slash stripped before the scheme is detected turns `http://` into a host named
  // `http`. The path is tidied below.
  const raw = setting.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!url.hostname) return null;
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  if (url.protocol === 'http:' || url.protocol === 'ws:') {
    if (!loopback) return null;
    url.protocol = 'ws:';
  } else if (url.protocol === 'https:' || url.protocol === 'wss:') {
    url.protocol = 'wss:';
  } else {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/$/, '')}/ws`;
}

/**
 * The same address with the room in it, `new` for one yet to be made: a relay that keeps each room
 * in a place of its own has to know before it accepts the socket, and any other ignores the
 * parameter. Put on at the socket itself, since `routes` and its verdicts know the address without
 * it.
 */
export function roomAddress(url: string, room: string | null): string {
  return `${url}?room=${room || 'new'}`;
}

// ---- subscribers ------------------------------------------------------------
//
// `apply.svelte.ts` registers here, so that this file stays a leaf.

type TimelineHandler = (timeline: Timeline, fromSelf: boolean) => void;
/// `welcome`: the room was (re)joined just now, rather than changed around us.
type RoomHandler = (welcome: boolean) => void;

let onTimelineCb: TimelineHandler = () => {};
let onRoomCb: RoomHandler = () => {};
let onSignalCb: (from: string, data: string) => void = () => {};

export function initWire(handlers: { timeline?: TimelineHandler; room?: RoomHandler; signal?: (from: string, data: string) => void }) {
  if (handlers.timeline) onTimelineCb = handlers.timeline;
  if (handlers.room) onRoomCb = handlers.room;
  if (handlers.signal) onSignalCb = handlers.signal;
}

// ---- the connection ---------------------------------------------------------

let socket: WebSocket | null = null;
/// The room we mean to be in. Kept across a drop, so a reconnect lands in it.
let wantRoom: string | null = null;
/// How many times a room has been left: an open made for a room checks it did not change while the
/// open waited.
let leaves = 0;
export const roomLeaves = () => leaves;
let wantJoin = false;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let pingTimer: ReturnType<typeof setTimeout> | undefined;
let pingsSent = 0;
/// The address the socket was opened with, for a reconnect.
let wantUrl = '';
/// The address the current socket was actually opened to: `wantUrl` or its mirror.
let openedTo = '';
let openTimer: ReturnType<typeof setTimeout> | undefined;
/// The watchdog's beat (`WAKE_BEAT_MS`) and when it last ran.
let wakeTimer: ReturnType<typeof setInterval> | undefined;
let lastBeat = 0;
/**
 * This member's way back after a lost connection (`welcome.resume`), for the room it was given in.
 * In memory only: a player started again is somebody joining again.
 */
let resume: { room: string; token: string } | null = null;
/// The room this player has been in: what makes a `hello` a return rather than a first join
/// (`recreate`, `room_gone`).
let beenIn = '';
/// The `hello` on this socket asked for the room to be made again, and whether that has been
/// retried once since the last `welcome`. A room the relay closes during the handshake answers
/// `no_room` even to `recreate`; the next `hello` makes it.
let sentRecreate = false;
let recreateRetried = false;
/// What the last `welcome` said the relay understands, kept across a drop for the next `hello`.
let relayCaps: string[] = [];
/// Who this player was in the room before the socket went.
let lastMe = '';

let samples: Sample[] = [];
/// The last few pings, answered or not: the clock estimator sees only the ones that came back.
let pings: { c: number; answered: boolean }[] = [];
const PING_LOG = 8;
/// Relay clock minus ours, milliseconds. Seeded from the handshake.
let offset = 0;
let publishedUntil = 0;
/// A hold of its own (`holdFor`): the echo of an earlier publish clears `publishedUntil`, and must
/// not end a frame step's hold.
let heldUntil = 0;
/// Operations under way that the reconciler must leave alone however long they take (`holdDuring`).
let holding = 0;
/// How many timelines this player has published: a deferred publish asks whether something newer
/// has gone (`stepFrame`).
let publishes = 0;
export function publishCount(): number {
  return publishes;
}
/// How many times another member moved the room, for the same question. A restatement that moves
/// nothing is not counted (`movesRoom`).
let roomMoves = 0;
export function roomMoveCount(): number {
  return roomMoves;
}

/// How far a playing room's restated position may sit from the previous snapshot's projection and
/// still be the same playback: the publisher's clock and the relay's stamp never agree to the
/// millisecond.
const RESTATE_SLACK_S = 0.25;

/// How long a guest back in a recreated room waits for its host's restore (`awaitingRestore`).
const RESTORE_WAIT_MS = 5000;
let restoreWaitTimer: ReturnType<typeof setTimeout> | undefined;
/// What this player held when it came back to a recreated room as a guest: should the host leave
/// before restoring, this player is the host and the restore is its own to do (`members`). Outlives
/// `awaitingRestore`, since that may happen after the wait ran out. Dropped when restored, when
/// somebody else's timeline replaces the room's, on a new welcome, and on leaving.
let heldForRestore: {
  timeline: Timeline;
  /// The relay-clock time the timeline is projected from, and the monotonic time it was taken at,
  /// so a later restore projects to *now*.
  at: number;
  taken: number;
  rules: { hostOnly: boolean; shareAudio: boolean; shareSubs: boolean };
} | null = null;
function endRestoreWait() {
  clearTimeout(restoreWaitTimer);
  wire.awaitingRestore = false;
}

/** Whether `next` is a change of the room's state rather than a restatement of `prev`. */
export function movesRoom(prev: Timeline, next: Timeline): boolean {
  if (next.paused !== prev.paused || next.speed !== prev.speed) return true;
  if (JSON.stringify(next.content) !== JSON.stringify(prev.content)) return true;
  if (prev.paused) return next.position !== prev.position;
  // The slack is for a restatement of the tracks, which re-sends the position projected to now. A
  // snapshot that changes nothing but the position is somebody's seek, however small.
  if (JSON.stringify(next.tracks) === JSON.stringify(prev.tracks)) return true;
  return Math.abs(positionAt(prev, next.at) - next.position) > RESTATE_SLACK_S;
}

/// What we last told the relay about ourselves, so a reconnect can restate it. **False until
/// something says otherwise**: the relay counts a joining member as not ready, and a first message
/// saying "ready" would undo that freeze before anything was opened.
let lastReady = false;
let lastReason = '';
let lastLink = '';
/// The last `progress` counter sent, and when: see `reportReady`.
let lastProgress = 0;
let progressSentAt = 0;
/// What the counter counts (`reportReady`'s `phase`).
let progressPhase = '';
/// What this player says about itself in `hello` (`setClientInfo`).
let clientApp = '';
/// `null` until `setClientInfo`: a list without the open words would read as a player that can open
/// nothing (`cannotOpen`).
let clientCaps: (() => readonly string[]) | null = null;

/// The relay's clock, as well as we can tell (`relayClock`).
export function serverNow(): number {
  return relayClock(Date.now(), offset);
}

/// Where the room says playback should be, right now.
export function targetPosition(): number {
  return positionAt(wire.timeline, serverNow());
}

/**
 * Our own last change is still in flight, or something holds the reconciler off: drift correction
 * stands down.
 */
export function publishSettling(): boolean {
  const now = performance.now();
  return now < publishedUntil || now < heldUntil || holding > 0;
}

/**
 * Keep the reconciler off this player for `ms`: a frame step is on its way to the room
 * (`stepFrame`), and correcting against the timeline it is about to replace would undo it.
 */
export function holdFor(ms: number) {
  heldUntil = Math.max(heldUntil, performance.now() + ms);
}

/** Stand the reconciler down until `work` settles, however long it takes. */
export async function holdDuring<T>(work: Promise<T>): Promise<T> {
  holding += 1;
  try {
    return await work;
  } finally {
    holding -= 1;
  }
}

/** Join a room, or create one when `code` is null. Leaves the current one first. */
export function joinRoom(code: string | null) {
  const wanted = code === null ? '' : normalizeCode(code);
  if (code !== null && wanted.length !== CODE_LENGTH) {
    wire.error = 'bad_message';
    return;
  }
  leaveRoom({ quiet: true });
  const url = socketUrl(relayUrl());
  if (!url) {
    wire.error = 'no_relay';
    return;
  }
  wantRoom = wanted;
  wire.creating = code === null;
  wantJoin = true;
  wantUrl = url;
  attempt = 0;
  wire.error = null;
  wire.phase = 'connecting';
  startWatch();
  open(url);
}

export function leaveRoom(opts: { quiet?: boolean } = {}) {
  leaves += 1;
  // Leaving while the connection is down: the relay would keep the seat, and a host's controls, for
  // the whole resume window.
  const live = socket !== null && socket.readyState === WebSocket.OPEN && wire.on;
  if (!live && resume && wantUrl && wantRoom === resume.room) releaseSeat(routes(wantUrl), resume.room, resume.token);
  wantJoin = false;
  wantRoom = null;
  resume = null;
  beenIn = '';
  heldForRestore = null;
  relayCaps = [];
  lastMe = '';
  clearTimeout(retryTimer);
  clearTimeout(pingTimer);
  clearTimeout(openTimer);
  stopWatch();
  const sock = socket;
  socket = null;
  if (sock && sock.readyState === WebSocket.OPEN) {
    try {
      sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
    } catch {
      // going away regardless
    }
  }
  sock?.close();
  wire.phase = 'off';
  wire.via = '';
  wire.room = '';
  wire.me = '';
  wire.host = '';
  wire.hostOnly = false;
  wire.shareAudio = true;
  wire.shareSubs = false;
  wire.members = [];
  wire.waiting = [];
  wire.timeline = emptyTimeline();
  wire.uncertainty = Infinity;
  wire.net = null;
  wire.link = null;
  wire.event = null;
  wire.caps = [];
  wire.elsewhere = false;
  wire.identifying = false;
  endRestoreWait();
  samples = [];
  pings = [];
  lastLink = '';
  lastProgress = 0;
  progressSentAt = 0;
  progressPhase = '';
  offset = 0;
  publishedUntil = 0;
  heldUntil = 0;
  if (!opts.quiet) wire.error = null;
  onRoomCb(false);
}

function open(url: string) {
  // The built-in relay's name that worked last, or its other one after a failure (`noteFailed`
  // below).
  const ways = routes(url);
  const target = ways[0];
  let sock: WebSocket;
  try {
    sock = new WebSocket(roomAddress(target, wantRoom));
  } catch {
    fail('unreachable');
    return;
  }
  socket = sock;
  openedTo = target;
  /// Whether this socket's `hello` carried a resume token (set in `onopen`).
  let resuming = false;
  clearTimeout(openTimer);
  if (ways.length > 1) {
    // Closed here and moved on by `onclose`, without waiting for the system's own timeout. The
    // relay's answer clears it (`handle`).
    const ms = openTimeoutMs(attempt);
    openTimer = setTimeout(() => {
      if (socket === sock) {
        console.info(`[sync] no answer in ${ms} ms, trying the other address`);
        // A first join's `hello` may have been admitted with its `welcome` still on the way: the
        // goodbye on the same socket frees that seat, instead of leaving a second member beside the
        // retry.
        if (!resuming || sock.readyState !== WebSocket.OPEN) {
          sayBye(sock);
          sock.close();
          return;
        }
        // A resume is decided by the relay's answer: an expired token is admitted as a new member.
        // This socket stays to hear a late `welcome` while the retry starts. A fresh admission is
        // said goodbye to; a real resume is not, since a `bye` would take the member, and a host's
        // role, out of the room the retry is coming back to.
        socket = null;
        sock.onclose = null;
        sock.onmessage = (ev) => {
          let msg: ServerMsg;
          try {
            msg = JSON.parse(String(ev.data)) as ServerMsg;
          } catch {
            return;
          }
          if (msg.t === 'welcome' && msg.me !== lastMe) sayBye(sock);
          if (msg.t === 'welcome' || msg.t === 'error') sock.close();
        };
        setTimeout(() => sock.close(), LATE_WELCOME_MS);
        lost(target, url);
      }
    }, ms);
  }

  sock.onopen = () => {
    if (socket !== sock) return;
    const room = wantRoom ?? '';
    // A return: the token brings the same member back, and a relay that restarted is asked to make
    // the room again. Never on a first join: a code typed wrong must be "no such room".
    const back = room !== '' && room === beenIn;
    sentRecreate = back && relayCaps.includes('recreate');
    resuming = back && resume?.room === room;
    send({
      t: 'hello',
      ver: PROTOCOL_VERSION,
      room,
      name: displayName(),
      ...(clientApp ? { app: clientApp } : {}),
      // The relay holds a dropped member's seat only for a player that lists `resume`.
      ...(clientCaps ? { caps: [...clientCaps(), 'resume'] } : {}),
      ...(back && resume?.room === room ? { resume: resume.token } : {}),
      ...(sentRecreate ? { recreate: true } : {}),
    });
  };

  sock.onmessage = (ev) => {
    if (socket !== sock) return;
    let msg: ServerMsg;
    try {
      msg = JSON.parse(String(ev.data)) as ServerMsg;
    } catch {
      return;
    }
    handle(msg);
  };

  sock.onclose = () => {
    if (socket !== sock) return;
    socket = null;
    lost(target, url);
  };

  sock.onerror = () => {
    // `onclose` always follows, and the retry lives there.
  };
}

function retry(url: string) {
  clearTimeout(retryTimer);
  const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
  attempt += 1;
  // Only after the ladder has been walked once: a first blip is not "unreachable".
  if (attempt > RETRY_MS.length) wire.error = 'unreachable';
  retryTimer = setTimeout(() => {
    if (wantJoin) open(url);
  }, wait);
}

/**
 * Whether a refusal before `welcome` is of this attempt rather than of the seat. On the way back
 * into a room `rate_limited` is: the relay holds the seat, and the token is good on the next try.
 */
export function refusalIsTransient(code: SyncError, returning: boolean): boolean {
  return returning && code === 'rate_limited';
}

function fail(code: SyncError) {
  wire.error = code;
  wantJoin = false;
  wantRoom = null;
  resume = null;
  beenIn = '';
  heldForRestore = null;
  stopWatch();
  wire.phase = 'off';
}

/**
 * Close the socket and open another now: the watchdog decided this one is dead. The old one is let
 * go first, so nothing it still says is this session's (`socket !== sock`).
 */
function reconnectNow(why: string, lost = false) {
  if (!wantJoin || !wantUrl) return;
  console.info(`[sync] reconnecting: ${why}`);
  // A connection cut part-way through goes silent like this: the other name is tried. A wake from
  // sleep says nothing about the address.
  if (lost && openedTo) noteFailed(openedTo);
  const sock = socket;
  socket = null;
  clearTimeout(pingTimer);
  clearTimeout(retryTimer);
  clearTimeout(openTimer);
  wire.via = '';
  try {
    sock?.close();
  } catch {
    // going regardless
  }
  wire.phase = 'connecting';
  attempt = 0;
  open(wantUrl);
}

function startWatch() {
  stopWatch();
  lastBeat = Date.now();
  wakeTimer = setInterval(() => {
    const now = Date.now();
    const gap = now - lastBeat;
    lastBeat = now;
    if (gap > WAKE_BEAT_MS + WAKE_GAP_MS) reconnectNow(`woke after ${Math.round(gap / 1000)} s`);
  }, WAKE_BEAT_MS);
}

function stopWatch() {
  clearInterval(wakeTimer);
  wakeTimer = undefined;
}

/// How long a seat release may take before its socket is simply closed.
const RELEASE_MS = 5000;

/**
 * Take back the seat a dropped connection left, after the viewer chose to leave: resume it and say
 * `bye` at once. A failure only means the relay lets the seat go when its window runs out.
 *
 * `bye` goes right behind `hello`, not after the `welcome`: a welcome lost on the way would end in
 * a close without a goodbye, and a whole new window.
 *
 * `urls` is every name the relay has (`routes`). The next one is tried only when this one never
 * opened: a second resume could only renew the hold.
 */
function releaseSeat(urls: readonly string[], room: string, token: string) {
  const [url, ...rest] = urls;
  if (!url) return;
  const next = () => releaseSeat(rest, room, token);
  let sock: WebSocket;
  try {
    sock = new WebSocket(roomAddress(url, room));
  } catch {
    next();
    return;
  }
  let opened = false;
  const give = setTimeout(() => sock.close(), RELEASE_MS);
  sock.onopen = () => {
    opened = true;
    try {
      sock.send(
        JSON.stringify({
          t: 'hello',
          ver: PROTOCOL_VERSION,
          room,
          name: displayName(),
          ...(clientApp ? { app: clientApp } : {}),
          ...(clientCaps ? { caps: [...clientCaps(), 'resume'] } : {}),
          resume: token,
        } satisfies ClientMsg),
      );
      sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
    } catch {
      // closed below regardless
    }
  };
  // The relay's first answer means both messages have been read.
  sock.onmessage = () => {
    clearTimeout(give);
    sock.close();
  };
  sock.onclose = () => {
    clearTimeout(give);
    if (!opened) next();
  };
}

/// How long a socket given up on during a resume waits for its late `welcome`.
const LATE_WELCOME_MS = 15_000;

function sayBye(sock: WebSocket) {
  if (sock.readyState !== WebSocket.OPEN) return;
  try {
    sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
  } catch {
    // closing regardless
  }
}

/// The current socket is gone (closed, or given up on): retry, or stop.
function lost(target: string, url: string) {
  clearTimeout(pingTimer);
  clearTimeout(openTimer);
  wire.via = '';
  // A refusal has already cleared `wantJoin`; anything else is the network, and it comes back.
  if (!wantJoin) {
    wire.phase = 'off';
    return;
  }
  wire.phase = 'connecting';
  // The next attempt goes to the relay's other name, if it has one.
  noteFailed(target);
  retry(url);
}

function send(msg: ClientMsg) {
  const sock = socket;
  if (!sock || sock.readyState !== WebSocket.OPEN) return;
  try {
    sock.send(JSON.stringify(msg));
  } catch {
    // the close handler will deal with it
  }
}

function handle(msg: ServerMsg) {
  switch (msg.t) {
    case 'welcome': {
      clearTimeout(openTimer);
      attempt = 0;
      noteWorked(openedTo);
      wire.via = openedTo.replace(/^ws/i, 'http').replace(/\/ws$/, '');
      // What this player held before the socket went, for a room the relay has just made again
      // (`restore` below).
      const returning = beenIn !== '' && beenIn === msg.room;
      const held = wire.timeline;
      const heldRules = { hostOnly: wire.hostOnly, shareAudio: wire.shareAudio, shareSubs: wire.shareSubs };
      const heldAt = serverNow();
      const resumed = returning && msg.me === lastMe;
      // A resume into the same room keeps what is still to be put back.
      if (!resumed) heldForRestore = null;
      wire.phase = 'joined';
      wire.room = msg.room;
      // A reconnect goes back to this room: the `hello` of a create carries no code, and sending
      // none again would make another.
      wantRoom = msg.room;
      beenIn = msg.room;
      recreateRetried = false;
      wire.me = msg.me;
      wire.host = msg.host;
      wire.caps = Array.isArray(msg.caps) ? msg.caps : [];
      relayCaps = wire.caps;
      resume = msg.resume ? { room: msg.room, token: msg.resume } : null;
      lastMe = msg.me;
      applyRules(msg);
      wire.members = msg.members;
      wire.waiting = msg.waiting;
      wire.error = null;
      // Usable at once; without it the first projected position is out by the whole clock
      // difference between the two machines.
      offset = msg.now - Date.now();
      samples = [];
      pings = [];
      wire.uncertainty = Infinity;
      wire.net = null;
      pingsSent = 0;
      schedulePing();
      // A room the relay forgot and made again, which this player puts back. The host only: a
      // second restatement would put the room on whatever *that* member last saw.
      const restoring =
        returning && !resumed && msg.timeline.rev === 0 && !msg.timeline.content && !!held.content && wire.isHost;
      // Not handed on when it is about to be restored: an empty room passing through would close
      // the film here, and the restore's echo open it again.
      if (restoring) wire.timeline = msg.timeline;
      else applyTimeline(msg.timeline, true);
      // Restate what the relay cannot know after a reconnect.
      sendReady();
      // A room made afresh has the relay's default rules, and a host-only room would come back open
      // to everybody: its host restates the rules it held, before the film, so no timeline from
      // anybody else lands between. Not on a resume: the relay kept the rules, and these may be
      // older.
      if (
        returning &&
        !resumed &&
        msg.timeline.rev === 0 &&
        wire.isHost &&
        (heldRules.hostOnly !== msg.hostOnly ||
          heldRules.shareAudio !== msg.shareAudio ||
          heldRules.shareSubs !== msg.shareSubs)
      ) {
        setRoomRules(heldRules);
      }
      if (restoring) restore(held, heldAt);
      // A guest back in a recreated room with others in it: the host restores.
      endRestoreWait();
      if (returning && !resumed && msg.timeline.rev === 0 && !msg.timeline.content && !wire.isHost && wire.members.length > 1) {
        wire.awaitingRestore = true;
        heldForRestore = { timeline: held, at: heldAt, taken: performance.now(), rules: heldRules };
        restoreWaitTimer = setTimeout(() => {
          if (!wire.awaitingRestore) return;
          wire.awaitingRestore = false;
          onRoomCb(false);
        }, RESTORE_WAIT_MS);
      }
      onRoomCb(true);
      break;
    }
    case 'timeline':
      // Somebody else put the room back, or moved on. Not the relay's own change (`by` empty),
      // which replaces nobody's film.
      if (msg.by !== '' && msg.by !== wire.me) heldForRestore = null;
      applyTimeline({
        content: msg.content,
        tracks: msg.tracks,
        paused: msg.paused,
        position: msg.position,
        speed: msg.speed,
        at: msg.at,
        rev: msg.rev,
        by: msg.by,
      });
      break;
    case 'members':
      noteMembership(msg.members, msg.host);
      wire.members = msg.members;
      wire.host = msg.host;
      applyRules(msg);
      wire.waiting = msg.waiting;
      // Made host before anybody put the recreated room back: this player does. The rules always,
      // the film only while the room is still empty.
      if (heldForRestore && wire.isHost) {
        const { timeline: heldTl, at, taken, rules } = heldForRestore;
        heldForRestore = null;
        const empty = wire.timeline.rev === 0 && !wire.timeline.content;
        endRestoreWait();
        if (rules.hostOnly !== wire.hostOnly || rules.shareAudio !== wire.shareAudio || rules.shareSubs !== wire.shareSubs) {
          setRoomRules(rules);
        }
        if (empty && heldTl.content) restore(heldTl, at + (performance.now() - taken));
      }
      // Nobody else left to restore the room: what plays here may be said.
      if (wire.members.length < 2) endRestoreWait();
      onRoomCb(false);
      break;
    case 'signal':
      onSignalCb(msg.from, msg.data);
      break;
    case 'pong': {
      const ping = pings.find((p) => p.c === msg.c);
      if (ping) ping.answered = true;
      const sample = sampleOf(msg.c, msg.s, Date.now());
      if (!sample) break;
      samples = pushSample(samples, sample);
      offset = estimateOffset(samples);
      wire.uncertainty = offsetUncertainty(samples);
      wire.net = netFigures(samples.map((x) => x.rtt));
      break;
    }
    case 'error': {
      // The relay answered: the handshake's deadline is over.
      clearTimeout(openTimer);
      let code: SyncError = isErrorCode(msg.code) ? msg.code : 'bad_message';
      // Going back to a room the relay forgot, on one that could not make it again: not "no such
      // room" about a code that was fine a minute ago.
      if (!wire.on && code === 'no_room' && sentRecreate && !recreateRetried) {
        recreateRetried = true;
        reconnectNow('the room closed during the handshake');
        break;
      }
      if (!wire.on && code === 'no_room' && beenIn !== '' && beenIn === wantRoom) code = 'room_gone';
      // Always logged: a viewer cannot diagnose this, and a developer cannot reproduce it from a
      // description.
      console.warn(`[sync] relay refused: ${msg.code}`, msg.message);
      // **A refusal while in a room is about one message, never about the session.** Before that an
      // error *is* the answer to the attempt.
      if (wire.on) {
        wire.error = code;
        break;
      }
      // `onclose` takes the next step of the ladder, token and all.
      if (refusalIsTransient(code, beenIn !== '' && beenIn === wantRoom)) break;
      fail(code);
      break;
    }
  }
}

/**
 * Notice who arrived and who left, by comparing the lists: the relay broadcasts nothing else. Only
 * ever one event, the newest.
 */
function noteMembership(next: Member[], host: string) {
  const before = wire.members;
  // Everybody in the first list was already here.
  if (before.length === 0) return;
  const had = new Set(before.map((m) => m.id));
  const has = new Set(next.map((m) => m.id));
  const at = performance.now();
  // **Every change of host is said, whoever caused it**: a handover, or the relay's succession when
  // the host leaves.
  const newHost = host && wire.host && host !== wire.host ? next.find((m) => m.id === host) : undefined;

  const arrived = next.find((m) => !had.has(m.id) && m.id !== wire.me);
  if (arrived) {
    wire.event = { kind: 'joined', name: arrived.name, at };
    return;
  }
  // Somebody's connection was lost: still in the room, coming back (`away`).
  const away = next.find((m) => m.away && m.id !== wire.me && !before.find((b) => b.id === m.id)?.away);
  if (away) {
    wire.event = { kind: 'away', name: away.name, at };
    return;
  }
  const gone = before.find((m) => !has.has(m.id));
  if (gone) {
    wire.event = newHost
      ? { kind: 'left', name: gone.name, host: newHost.name, me: newHost.id === wire.me, at }
      : { kind: 'left', name: gone.name, at };
    return;
  }
  if (newHost) {
    wire.event = { kind: 'host', name: newHost.name, me: newHost.id === wire.me, at };
    return;
  }
  // The room stopped waiting for somebody.
  const late = next.find((m) => m.late && m.id !== wire.me && !before.find((b) => b.id === m.id)?.late);
  if (late) wire.event = { kind: 'late', name: late.name, reason: late.reason ?? '', at };
}

function applyTimeline(next: Timeline, authoritative = false) {
  if (!shouldApply(wire.timeline, next, authoritative)) return;
  const fromSelf = next.by === wire.me;
  // Our own change coming back ends the settling window.
  if (fromSelf) publishedUntil = 0;
  if (next.content) endRestoreWait();
  if (!fromSelf && movesRoom(wire.timeline, next)) roomMoves++;
  wire.timeline = next;
  onTimelineCb(next, fromSelf);
}

// ---- saying things ----------------------------------------------------------

/** What a publisher supplies. `at`, `rev` and `by` are not the caller's. */
export type TimelinePatch = Pick<Timeline, 'content' | 'tracks' | 'paused' | 'position' | 'speed'>;

/**
 * Say that the timeline moved. Called from `playback`'s verbs and from where a gesture in `seek`
 * *ends*, never from a preview: each would be a seek on somebody else's machine.
 */
export function publish(patch: TimelinePatch) {
  publishes++;
  if (!wire.on) return;
  if (!wire.mayDrive) {
    wire.error = 'not_allowed';
    return;
  }
  const next: Timeline = {
    ...patch,
    at: serverNow(),
    // Unchanged: the relay assigns the new one, a higher one, so the echo is still applied.
    rev: wire.timeline.rev,
    by: wire.me,
  };
  // Optimistically ours, so the projection is right for this viewer at once.
  wire.timeline = next;
  publishedUntil = performance.now() + PUBLISH_SETTLE_MS;
  send({ t: 'timeline', timeline: next });
}

/**
 * Keep the content and the tracks, change the rest. The timeline is a *snapshot*: left out,
 * `tracks` would undo somebody's track choice at every pause.
 */
export function publishState(paused: boolean, position: number, speed: number) {
  // Their own film's state is not the room's.
  if (wire.elsewhere || wire.identifying || wire.awaitingRestore) return;
  publish({ content: wire.timeline.content, tracks: wire.timeline.tracks, paused, position, speed });
}

/** Announce what this viewer is playing, and start it from `position`. */
export function publishContent(content: ContentRef | null, position: number, paused: boolean) {
  publish({
    content,
    // A new film is a new set of tracks. The opener's own choice is published when it is made.
    tracks: null,
    paused,
    position,
    speed: wire.timeline.speed || 1,
  });
}

/**
 * Say which track the room is watching or listening to, for one kind. **Merged with what the room
 * already holds**: `{audio}` alone would undo everybody's subtitle choice. Position and pause come
 * from the room: this machine's own `timePos` would be published as a seek.
 */
export function publishTrack(kind: TrackKind, wish: SharedTracks['audio']) {
  if (!wire.shared) return;
  const tl = wire.timeline;
  // The room's choice already: said again, it would read as a seek and cancel a frame step waiting
  // to be published.
  if (JSON.stringify(tl.tracks?.[kind] ?? null) === JSON.stringify(wish)) return;
  const tracks: SharedTracks = {
    audio: tl.tracks?.audio ?? null,
    sub: tl.tracks?.sub ?? null,
    [kind]: wish,
  };
  publish({
    content: tl.content,
    tracks,
    paused: tl.paused,
    position: positionAt(tl, serverNow()),
    speed: tl.speed || 1,
  });
}

/** Whether this viewer can be played to right now. The relay freezes the room on it. */
export function reportReady(ready: boolean, reason = '', progress = 0, phase = '') {
  const now = performance.now();
  // **A counter of another thing starts from nothing**: measured against the old baseline it would
  // not grow, and the relay would let go a member who is getting somewhere.
  if (phase !== progressPhase) {
    progressPhase = phase;
    lastProgress = 0;
    progressSentAt = 0;
  }
  // At most every `PROGRESS_EVERY_MS`: it only restarts a 45-second grace.
  const grew = !ready && progress > lastProgress && now - progressSentAt >= PROGRESS_EVERY_MS;
  if (lastReady === ready && lastReason === reason && !grew) return;
  lastReady = ready;
  lastReason = reason;
  if (ready) lastProgress = 0;
  else if (progress > lastProgress) {
    lastProgress = progress;
    progressSentAt = now;
  }
  sendReady();
}

/// What this player last told the room about itself, for the issue report.
export function reportedReadiness(): { ready: boolean; reason: string; progress: number } {
  return { ready: lastReady, reason: lastReason, progress: lastProgress };
}

/// See `reportReady`. Well inside the relay's 45 s grace.
const PROGRESS_EVERY_MS = 10_000;

/**
 * What this player says about itself when it joins: which build (`fp2/2.0.0`), and what it can
 * open, asked at each join since that can change (`caps.ts`).
 */
export function setClientInfo(app: string | null, caps: () => readonly string[]) {
  if (app !== null) clientApp = app;
  clientCaps = caps;
}

/**
 * The host keeps the room waiting for a member it has stopped waiting for (`Member.late`): their
 * grace starts again.
 */
export function keepWaiting(id: string) {
  if (!wire.isHost || !wire.can('wait')) return;
  send({ t: 'wait', id });
}

/**
 * Hand the host's role to another member. The new host arrives in the `members` broadcast, which
 * also announces it (`noteMembership`).
 */
export function makeHost(id: string) {
  if (!wire.isHost || !wire.can('host') || id === wire.me) return;
  send({ t: 'host', to: id });
}

/**
 * Say something to one member, or to everybody else when `to` is empty, past the timeline. False
 * when it did not go.
 */
export function sendSignal(to: string, data: string): boolean {
  if (!wire.can('signal') || socket?.readyState !== WebSocket.OPEN) return false;
  send({ t: 'signal', to, data });
  return true;
}

/**
 * Tell the room how well this viewer is keeping up (`quality.ts`), or null while there is nothing
 * to say yet. On the `ready` message, because an older relay answers an unknown message type with
 * an error.
 */
export function reportLink(word: LinkWord | null) {
  wire.link = word;
  const next = word ?? '';
  if (lastLink === next) return;
  lastLink = next;
  sendReady();
}

/// All three answers at once: the relay takes the message as the whole of it.
function sendReady() {
  if (!wire.on) return;
  send({
    t: 'ready',
    ready: lastReady,
    reason: lastReason,
    link: lastLink,
    ...(lastProgress > 0 ? { progress: lastProgress } : {}),
  });
}

/// The network half of the quality verdict, from the clock loop's pings.
export function netStats(now = Date.now()): NetStats {
  return {
    rtts: samples.map((x) => x.rtt),
    lost: pings.filter((p) => !p.answered && now - p.c > LOST_AFTER_MS).length,
  };
}

/**
 * Change the room's rules. The relay refuses anybody but the host; this refuses first, so a guest's
 * switch does not flicker. Nothing is applied optimistically: the rules arrive in the `members`
 * broadcast, for everybody alike.
 */
export function setRoomRules(rules: RoomRules) {
  if (!wire.isHost) return;
  send({ t: 'mode', ...rules });
}

function applyRules(rules: { hostOnly: boolean; shareAudio: boolean; shareSubs: boolean }) {
  wire.hostOnly = rules.hostOnly;
  wire.shareAudio = rules.shareAudio;
  wire.shareSubs = rules.shareSubs;
}

// ---- the clock loop ---------------------------------------------------------

function schedulePing(wait = PING_FAST_MS) {
  clearTimeout(pingTimer);
  if (!socket) return;
  pingTimer = setTimeout(() => {
    if (!socket) return;
    const c = Date.now();
    const missed = missedInARow(pings, c);
    if (missed >= MISSED_TO_RECONNECT) {
      reconnectNow(`${missed} pings unanswered`, true);
      return;
    }
    pingsSent += 1;
    pings = [...pings, { c, answered: false }].slice(-PING_LOG);
    send({ t: 'ping', c });
    const next = missed > 0 ? PING_SUSPECT_MS : pingsSent < PING_FAST_COUNT ? PING_FAST_MS : PING_SLOW_MS;
    if (next <= PING_LOOK_MS) {
      schedulePing(next);
      return;
    }
    // A look once this ping has had its chance: unanswered, the next one goes at the suspect
    // cadence.
    pingTimer = setTimeout(() => {
      if (!socket) return;
      const answered = pings.find((p) => p.c === c)?.answered ?? true;
      schedulePing((answered ? next : PING_SUSPECT_MS) - PING_LOOK_MS);
    }, PING_LOOK_MS);
  }, wait);
}

/**
 * Pings missed in a row, newest first: unanswered and older than `PING_MISSED_MS`. The youngest
 * have not had their chance and are skipped.
 */
export function missedInARow(log: readonly { c: number; answered: boolean }[], now: number): number {
  let n = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    const p = log[i];
    if (p.answered) break;
    if (now - p.c > PING_MISSED_MS) n += 1;
  }
  return n;
}

/**
 * Put back a room the relay forgot and this player has just made again (`recreate`): the film as it
 * was shown here, projected to now on the clock it had before the drop. The rules go first, in the
 * welcome.
 */
function restore(held: Timeline, at: number) {
  wire.event = { kind: 'restored', name: '', at: performance.now() };
  publish({
    content: held.content,
    tracks: held.tracks,
    paused: held.paused,
    position: positionAt(held, at),
    speed: held.speed || 1,
  });
}
