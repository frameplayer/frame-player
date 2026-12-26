/**
 * The watch-together wire, as this end sees it. Mirrored by
 * `services/relay/internal/wire/protocol.go`; both test suites read `shared/sync-protocol.txt`,
 * since a field renamed on one side alone decodes to a zero without an error.
 *
 * **A leaf module**: it imports nothing, so `playback` and `seek` reach the bus without a cycle
 * (`wire.svelte.ts`).
 */

/** Bumped only for a change a peer cannot ignore. */
export const PROTOCOL_VERSION = 1;

// ---- what is playing --------------------------------------------------------

/**
 * What the room is watching, as opposed to how any one member reaches it. The relay passes it on as
 * opaque JSON, so a new kind is a change here and never of the server.
 *
 * - `torrent`: an info hash plus an index names the file exactly, and everybody can fetch it.
 * - `url`: yt-dlp resolves it on each machine, if the site lets it.
 * - `file`: cannot be sent, so what travels is enough to *recognize* a copy. The hash is the
 *   OpenSubtitles one: the size plus 64 KiB from each end.
 * - `hidden`: under a privacy root, or a plugin's. The timeline works; the name does not travel,
 *   unless the viewer agreed to show that plugin's films (`film`).
 */
export type ContentRef =
  | {
      kind: 'torrent';
      /** How to reopen it: the info hash is the identity, `dn` only a label. */
      magnet: string;
      infoHash: string;
      /** Which file inside the torrent. */
      index: number;
      /** The path inside the torrent, for matching and for display. */
      file: string;
      title: string;
      duration: number;
    }
  | { kind: 'url'; url: string; title: string; duration: number }
  | {
      kind: 'file';
      title: string;
      duration: number;
      size: number;
      /** The OpenSubtitles release hash, or '' when it could not be read. */
      hash: string;
    }
  | {
      kind: 'hidden';
      /**
       * A plugin's film its viewer agreed to show (`plugins/room-share.svelte.ts`). Inside
       * `hidden`, because an older player opens an unknown kind as a torrent. Read through
       * `roomFilmOf`, never as it came.
       */
      film?: RoomFilm;
    };

/** What a room is told of a plugin's film. Never its address. */
export interface RoomFilm {
  title: string;
  duration: number;
  /** The plugin's name as its viewer has it. */
  by: string;
  /** How the others ask their own copy of the plugin for it; only when the plugin marked the film shareable. */
  open?: { plugin: string; source: string; key: string };
}

// ---- the timeline -----------------------------------------------------------

/**
 * What the room agrees on, as a snapshot of the state *after* a change, never a delta: idempotent,
 * unharmed by a dropped message, and an answer to "where should I be *now*". `at`, `rev` and `by`
 * are the relay's to fill in, which keeps revisions monotonic.
 */
export interface Timeline {
  content: ContentRef | null;
  /**
   * How the room is playing it. On the timeline, so that somebody joining mid-film gets it with the
   * handshake and a dropped message costs nothing.
   */
  tracks: SharedTracks | null;
  paused: boolean;
  /** Seconds into the file at `at`. */
  position: number;
  speed: number;
  /** Relay clock, milliseconds. */
  at: number;
  /** Monotonic within a room; only a strictly higher one may be applied. */
  rev: number;
  /** Member who caused it, or '' for the relay itself (the readiness freeze). */
  by: string;
}

/**
 * What the room agrees about *how* to play the film. Whether either kind is shared is a rule of the
 * room, set by the host: audio by default, subtitles not, since sharing that choice would turn them
 * *off* for somebody who cannot follow without them. Subtitle size, position and delay stay
 * personal.
 *
 * **A description, never an id**: a track's id is a position inside one file, and another release
 * has another order. The receiving end resolves it with `matchTrack`.
 *
 * `null`: the room has no opinion. `'no'`: play none of them.
 */
export interface SharedTracks {
  audio: TrackDescriptor | 'no' | null;
  sub: TrackDescriptor | 'no' | null;
}

export type TrackKind = 'audio' | 'sub';

/** Mirrors `TrackDesc` in player.svelte.ts — see `SharedTracks`. */
export interface TrackDescriptor {
  lang: string | null;
  title: string | null;
  codec: string | null;
  forced: boolean;
  index: number;
}

/**
 * What a member is waiting on. The relay passes it on unread, and members run different builds, so
 * an unknown value has to degrade to "something", not to a blank.
 */
export type ReadyReason =
  | 'opening'
  /// Opening, and the open is a magnet still looking for its metadata.
  | 'resolving'
  | 'buffering'
  /// Buffering, and the swarm has nobody in it (`swarmReason` in ready.ts).
  | 'no-peers'
  /// Buffering, and peers are known but none would connect.
  | 'no-connect'
  /// Buffering, and the download runs slower than the film plays.
  | 'slow'
  | 'failed'
  | 'unopenable'
  /// Watching something other than the room's film, by choice. Sent while ready.
  | 'elsewhere'
  | '';

export interface Member {
  id: string;
  name: string;
  /** False while this member is buffering or still opening the file. */
  ready: boolean;
  /** What they are doing about it. Omitted when empty, and by an older relay. */
  reason?: ReadyReason;
  /**
   * How well they are keeping up, judged by themselves: a `LinkWord` from `quality.ts`. A string,
   * because a newer build may send a word this one does not know (`parseLink`).
   */
  link?: string;
  /**
   * Not ready by their own report, and no longer waited for: they made no progress for the relay's
   * grace. `ready` is then true as well, being the relay's answer to "does the room wait". Sent
   * only by a relay that announced `ready-progress`.
   */
  late?: boolean;
  /**
   * Their connection was lost without a goodbye and they may still come back as themselves. An away
   * member does not hold the room up. Sent only by a relay that announced `resume`.
   */
  away?: boolean;
  /** Their player and version (`fp1/1.53.0`), as their `hello` said. */
  app?: string;
  /** What their player can open (`CLIENT_CAPS`), as their `hello` said. */
  caps?: string[];
}

/**
 * What a relay understands beyond the first version, announced in `welcome.caps`. An older relay
 * ignores a new *field*, but answers a new *message type* with `bad_message`, so those are sent
 * only to a relay that listed them.
 */
export type RelayCap = 'ready-progress' | 'wait' | 'host' | 'member-app' | 'resume' | 'recreate' | 'signal';

/**
 * Where the timeline says playback is at `nowMs` on the *relay's* clock. **Never past the film's
 * own length**, when the room knows it: the relay does not, and a room left playing runs on past
 * the end.
 */
export function positionAt(t: Timeline, nowMs: number): number {
  const c = t.content;
  // Content is opaque to the relay: a length is one only when finite and positive.
  const d = c && c.kind !== 'hidden' ? c.duration : 0;
  const end = typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : Infinity;
  if (t.paused || !c) return Math.min(t.position, end);
  return Math.max(0, Math.min(end, t.position + ((nowMs - t.at) / 1000) * t.speed));
}

/**
 * Whether an arriving timeline may replace the one this client holds.
 *
 * **`>=`, not `>`**: the relay answers a refusal by re-sending the current timeline at the *same*
 * revision, and that is what pulls a guest back from where they optimistically moved.
 *
 * `authoritative` is the handshake: a `welcome` describes the room as it is now, and a room created
 * afresh counts revisions from zero again.
 */
export function shouldApply(held: Timeline, next: Timeline, authoritative: boolean): boolean {
  return authoritative || next.rev >= held.rev;
}

/** An empty room's timeline: nothing playing, nothing stamped. */
export function emptyTimeline(): Timeline {
  return { content: null, tracks: null, paused: true, position: 0, speed: 1, at: 0, rev: 0, by: '' };
}

// ---- messages ---------------------------------------------------------------

export type ClientMsg =
  /**
   * `resume` is the token a previous `welcome.resume` handed out, the way back to the same member.
   * `recreate` asks a relay that no longer has this room to make it again under the same code.
   */
  | {
      t: 'hello';
      ver: number;
      room: string;
      name: string;
      app?: string;
      caps?: string[];
      resume?: string;
      recreate?: boolean;
    }
  | { t: 'timeline'; timeline: Timeline }
  /**
   * `progress` grows while a not-ready member gets somewhere (`progressOf` in ready.ts); a larger
   * one restarts the relay's grace.
   */
  | { t: 'ready'; ready: boolean; reason: string; link: string; progress?: number }
  | ({ t: 'mode' } & RoomRules)
  /** The host keeps waiting for a member the room stopped waiting for. */
  | { t: 'wait'; id: string }
  /** The host hands the role to another member. */
  | { t: 'host'; to: string }
  /**
   * Words for one member, or for everybody else when `to` is empty. The relay neither reads nor
   * keeps `data`.
   */
  | { t: 'signal'; to: string; data: string }
  | { t: 'ping'; c: number }
  | { t: 'bye' };

/**
 * The room's own rules, all the **host's**. On a `mode` message only what is being changed is sent;
 * on the way back all are present.
 */
export interface RoomRules {
  hostOnly?: boolean;
  /** A track choice by anybody applies to everybody, per kind. */
  shareAudio?: boolean;
  shareSubs?: boolean;
}

export interface Welcome {
  t: 'welcome';
  ver: number;
  room: string;
  me: string;
  host: string;
  hostOnly: boolean;
  shareAudio: boolean;
  shareSubs: boolean;
  members: Member[];
  timeline: Timeline;
  waiting: string[];
  /** What this relay understands beyond the first version (`RelayCap`). */
  caps?: string[];
  /** This member's way back after a lost connection (`hello.resume`). */
  resume?: string;
  /** The relay's clock, so there is a usable offset before the first ping. */
  now: number;
}

/** A Timeline flattened next to `t` rather than nested under a key. */
export type TimelineMsg = { t: 'timeline' } & Timeline;

export interface MembersMsg {
  t: 'members';
  members: Member[];
  host: string;
  hostOnly: boolean;
  shareAudio: boolean;
  shareSubs: boolean;
  /** Ids, not names, so a rename cannot desync the two lists. */
  waiting: string[];
}

/** Another member's `signal`. `from` is the relay's word, not the sender's. */
export interface SignalMsg {
  t: 'signal';
  from: string;
  data: string;
}

export interface PongMsg {
  t: 'pong';
  /** Our own reading, echoed untouched — the round trip is measured against it. */
  c: number;
  s: number;
}

export interface ErrorMsg {
  t: 'error';
  code: string;
  message: string;
}

export type ServerMsg = Welcome | TimelineMsg | MembersMsg | SignalMsg | PongMsg | ErrorMsg;

/**
 * Every refusal the relay can send. A union, so a code without its sentence (`t('sync.err_…')`) is
 * a compile error.
 */
export type ErrorCode =
  | 'no_room'
  | 'room_full'
  | 'busy'
  | 'rate_limited'
  | 'bad_message'
  | 'bad_version'
  | 'not_allowed';

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'no_room',
  'room_full',
  'busy',
  'rate_limited',
  'bad_message',
  'bad_version',
  'not_allowed',
]);

export function isErrorCode(code: string): code is ErrorCode {
  return ERROR_CODES.has(code);
}

// ---- the shared field-name contract -----------------------------------------
//
// Interfaces are erased at runtime, so their fields are listed here for the test. `Missing<T, F>`
// makes the lists provably complete: it resolves to the keys of `T` that `F` does not name, and
// each assertion below is `true` only while that is `never`.

type Missing<T, F extends readonly string[]> = Exclude<keyof T & string, F[number]>;
type Complete<T, F extends readonly string[]> =
  Missing<T, F> extends never ? true : ['missing from the field list:', Missing<T, F>];

const TIMELINE_FIELDS = ['content', 'tracks', 'paused', 'position', 'speed', 'at', 'rev', 'by'] as const;
const MEMBER_FIELDS = ['id', 'name', 'ready', 'reason', 'link', 'late', 'away', 'app', 'caps'] as const;
const HELLO_FIELDS = ['t', 'ver', 'room', 'name', 'app', 'caps', 'resume', 'recreate'] as const;
const CLIENT_TIMELINE_FIELDS = ['t', 'timeline'] as const;
const READY_FIELDS = ['t', 'ready', 'reason', 'link', 'progress'] as const;
const MODE_FIELDS = ['t', 'hostOnly', 'shareAudio', 'shareSubs'] as const;
const WAIT_FIELDS = ['t', 'id'] as const;
const HOST_FIELDS = ['t', 'to'] as const;
const CLIENT_SIGNAL_FIELDS = ['t', 'to', 'data'] as const;
const PING_FIELDS = ['t', 'c'] as const;
const BYE_FIELDS = ['t'] as const;
const WELCOME_FIELDS = [
  't',
  'ver',
  'room',
  'me',
  'host',
  'hostOnly',
  'shareAudio',
  'shareSubs',
  'members',
  'timeline',
  'waiting',
  'caps',
  'resume',
  'now',
] as const;
const SERVER_TIMELINE_FIELDS = [
  't',
  'content',
  'tracks',
  'paused',
  'position',
  'speed',
  'at',
  'rev',
  'by',
] as const;
const MEMBERS_FIELDS = ['t', 'members', 'host', 'hostOnly', 'shareAudio', 'shareSubs', 'waiting'] as const;
const SERVER_SIGNAL_FIELDS = ['t', 'from', 'data'] as const;
const PONG_FIELDS = ['t', 'c', 's'] as const;
const ERROR_FIELDS = ['t', 'code', 'message'] as const;

/** One variant of the client union, picked by its `t`. */
type ClientOf<K extends ClientMsg['t']> = Extract<ClientMsg, { t: K }>;

const _timeline: Complete<Timeline, typeof TIMELINE_FIELDS> = true;
const _member: Complete<Member, typeof MEMBER_FIELDS> = true;
const _hello: Complete<ClientOf<'hello'>, typeof HELLO_FIELDS> = true;
const _clientTimeline: Complete<ClientOf<'timeline'>, typeof CLIENT_TIMELINE_FIELDS> = true;
const _ready: Complete<ClientOf<'ready'>, typeof READY_FIELDS> = true;
const _mode: Complete<ClientOf<'mode'>, typeof MODE_FIELDS> = true;
const _wait: Complete<ClientOf<'wait'>, typeof WAIT_FIELDS> = true;
const _host: Complete<ClientOf<'host'>, typeof HOST_FIELDS> = true;
const _clientSignal: Complete<ClientOf<'signal'>, typeof CLIENT_SIGNAL_FIELDS> = true;
const _ping: Complete<ClientOf<'ping'>, typeof PING_FIELDS> = true;
const _bye: Complete<ClientOf<'bye'>, typeof BYE_FIELDS> = true;
const _welcome: Complete<Welcome, typeof WELCOME_FIELDS> = true;
const _serverTimeline: Complete<TimelineMsg, typeof SERVER_TIMELINE_FIELDS> = true;
const _members: Complete<MembersMsg, typeof MEMBERS_FIELDS> = true;
const _serverSignal: Complete<SignalMsg, typeof SERVER_SIGNAL_FIELDS> = true;
const _pong: Complete<PongMsg, typeof PONG_FIELDS> = true;
const _error: Complete<ErrorMsg, typeof ERROR_FIELDS> = true;

/**
 * What the test compares against `shared/sync-protocol.txt`: the assertions above prove each list
 * matches its interface, this that it matches the other language.
 */
export const PROTOCOL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  timeline: TIMELINE_FIELDS,
  member: MEMBER_FIELDS,
  'client:hello': HELLO_FIELDS,
  'client:timeline': CLIENT_TIMELINE_FIELDS,
  'client:ready': READY_FIELDS,
  'client:mode': MODE_FIELDS,
  'client:wait': WAIT_FIELDS,
  'client:host': HOST_FIELDS,
  'client:signal': CLIENT_SIGNAL_FIELDS,
  'client:ping': PING_FIELDS,
  'client:bye': BYE_FIELDS,
  'server:welcome': WELCOME_FIELDS,
  'server:timeline': SERVER_TIMELINE_FIELDS,
  'server:members': MEMBERS_FIELDS,
  'server:signal': SERVER_SIGNAL_FIELDS,
  'server:pong': PONG_FIELDS,
  'server:error': ERROR_FIELDS,
};

// Named here so that the assertions do not read as dead code to a linter.
export const FIELD_CHECKS = [
  _timeline,
  _member,
  _hello,
  _clientTimeline,
  _ready,
  _mode,
  _wait,
  _host,
  _clientSignal,
  _ping,
  _bye,
  _welcome,
  _serverTimeline,
  _members,
  _serverSignal,
  _pong,
  _error,
] as const;

// ---- room codes -------------------------------------------------------------

/**
 * Crockford's base32: a code is read out loud and typed in, so I, L, O and U are out of the
 * alphabet, and look-alikes are folded rather than refused. Kept in step with `NormalizeCode` in
 * `services/relay/internal/wire/code.go`.
 */
export const CODE_LENGTH = 6;
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function normalizeCode(input: string): string {
  let out = '';
  for (const raw of input.trim().toUpperCase()) {
    if (raw === ' ' || raw === '-' || raw === '_' || raw === '.') continue;
    const ch = raw === 'I' || raw === 'L' ? '1' : raw === 'O' ? '0' : raw;
    // `U` looks like nothing in the alphabet: a typo, and guessing would open another room.
    if (!CODE_ALPHABET.includes(ch)) return '';
    out += ch;
  }
  return out.length === CODE_LENGTH ? out : '';
}

/** A code as it is shown: `ABC-123`, which is how people read one aloud. */
export function formatCode(code: string): string {
  return code.length === CODE_LENGTH ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}
