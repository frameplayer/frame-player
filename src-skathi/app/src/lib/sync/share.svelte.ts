/**
 * The room's film sent from player to player: who offered it, who said yes, and how it goes.
 *
 * The host does the sending (`$host/share`); the relay carries what the members say to each other about
 * it (`share-words.ts`) and no part of the film. This module is between the two. It sits beside the
 * wire, below `apply`: what opens the film that arrives is there (`openShared`).
 *
 * What holds whatever else changes here:
 *
 * - **Nothing starts without a yes.** `confirmSend` and `confirmTake` are called from the two dialogs
 *   and from nowhere else, and before them nothing is read, announced or connected.
 * - **An offer, which holds addresses, goes to members who said yes and to nobody else**: a guest's to
 *   the sender, who hands it to the other guests. A member's `state` goes to the whole room, and has none.
 * - **The film's torrent settings hold**: the route is the torrents', and with a proxy set there is no
 *   sharing at all, since these connections cannot go through one.
 */
import { untrack } from 'svelte';

import { canShare, shareForget, shareMember, shareSend, shareStatus, shareStop, shareTake, type ShareOffer, type ShareStatus } from '$host/share';

import { demo } from '../demo.svelte';
import { isPrivatePath } from '../history.svelte';
import { t } from '../i18n.svelte';
import { player } from '../player.svelte';
import { isLocalFile } from '../source';
import { effectiveRoute, torrentPrefs } from '../torrent/prefs.svelte';
import { compareLocal, restated } from './content';
import type { Swarm } from './ready';
import { adviceOf, guestLine, needOf, senderLine, type ShareAnswer, type ShareLine, type ShareMember } from './share-rows';
import { noteShareSource, type SharedFile } from './share-source';
import { readWord, type ShareState, type ShareWord } from './share-words';
import { sendSignal, wire } from './wire.svelte';

/** A film somebody in the room offers. */
export interface Offered {
  id: string;
  key: string;
  mark: number[];
  size: number;
  film: SharedFile;
  /** The sender's id in the room; empty once they left it. */
  from: string;
}

const TICK_MS = 1000;
/** A member's figures are told this often at most; a change of what is wrong goes sooner. */
const TELL_MS = 4000;
/** How long a guest waits for the film with nothing at all moving before the room stops waiting too. */
const STUCK_MS = 60_000;

class Share {
  /// What the room is offered, by somebody else.
  offered = $state.raw<Offered | null>(null);
  /// What this player is in the share. Null outside one.
  role = $state<'sender' | 'guest' | null>(null);
  /// The share this player is in, by the id it was offered under.
  id = $state('');
  /// Whom this viewer said yes to take it from, by their id in the room.
  from = $state('');
  film = $state.raw<SharedFile | null>(null);
  status = $state.raw<ShareStatus | null>(null);
  /// The other members, by their id in the room.
  members = $state.raw<Record<string, ShareMember>>({});
  /// The question that is up.
  dialog = $state<'send' | 'take' | null>(null);
  /// A yes was given and the host is starting.
  starting = $state(false);
  /// Why it did not start, or ended by itself.
  failure = $state('');
  now = $state(0);

  /// The sender's id in the room, this player's own included.
  get sender(): string {
    return this.role === 'sender' ? wire.me : (this.offered?.from ?? '');
  }

  /// The film that is offered is the one the room watches.
  get onOffer(): boolean {
    return wire.on && !!this.offered?.from && restated(this.offered.film, wire.timeline.content);
  }

  /// This player takes the room's film from somebody.
  get taking(): boolean {
    return this.role === 'guest' && wire.on && restated(this.film, wire.timeline.content);
  }

  /// Whoever sends the film stopped, or left the room: no more of it comes, and what came is here.
  /// Somebody who offers the same share in their place may be them, back under another id, and may be
  /// anybody who was offered it: that is a question again, as an answer holds this player's addresses.
  get senderGone(): boolean {
    return this.role === 'guest' && wire.on && (!this.offered?.from || this.offered.id !== this.id || this.offered.from !== this.from);
  }

  /// The film stopped coming part of the way, and is offered anew: a share of its own, with a question of its own.
  get again(): boolean {
    return this.senderGone && this.onOffer && (this.own?.got ?? 0) < 1;
  }

  /// This player's own side, as the others are told of it.
  get own(): ShareState | null {
    const s = this.status;
    if (!s || !this.film) return null;
    const links = Object.entries(s.members).filter(([, m]) => m.state === 'linked');
    return {
      udp: s.udp,
      got: this.role === 'sender' ? (s.ready ? 1 : Math.min(0.99, s.hashed / Math.max(1, size))) : Math.min(1, s.have / Math.max(1, size)),
      down: smooth.down,
      up: smooth.up,
      link: this.role === 'sender' ? null : (s.members[this.sender]?.state ?? 'connecting'),
      links: links.length,
      fault: s.fault,
    };
  }
}

export const share = new Share();

/// The share this player is in: not shown, so not state.
let id = '';
let size = 0;
/// The guests' offers, to hand to the next one, and this player's own as last said.
const offers = new Map<string, ShareOffer>();
/// The yes being seen to for each guest; taken away with their leaving, whatever the host is at.
const joins = new Map<string, ShareOffer>();
let said = '';
let told: { at: number; text: string; mark: string } = { at: 0, text: '', mark: '' };
/// Members the film was already offered to.
const announced = new Set<string>();
/// Shares this viewer said no to: no dialog of theirs opens by itself again.
const refused = new Set<string>();
let movedAt = 0;
let moved = '';
/// When this player first had a connection in this share.
let linkedAt: number | undefined;
const smooth = { down: 0, up: 0 };
/// Only the newest start counts: the room may move on while the host starts.
let run = 0;

const say = (to: string, word: ShareWord) => sendSignal(to, JSON.stringify(word));
const patch = (who: string, next: Partial<ShareMember>) => {
  const was = share.members[who] ?? { answer: 'asked' as ShareAnswer, state: null };
  share.members = { ...share.members, [who]: { ...was, ...next } };
};

// ---- what may be done --------------------------------------------------------

/** The viewer's torrents go through a proxy, which these connections cannot. */
export const proxied = (): boolean => torrentPrefs.proxy.trim() !== '';

/**
 * This player has the room's film as a file of its own and may send it. `exact`: it is that very
 * release, as far as the room's words for it go. A file from a folder kept out of the history is never
 * offered: the room is told nothing of it, so there is no film to name here (`contentOf`).
 */
export function maySend(exact: boolean): boolean {
  const c = wire.timeline.content;
  return (
    canShare() && wire.can('signal') && wire.members.length > 1 && share.role === null && !share.onOffer && !share.starting &&
    exact && !wire.elsewhere && c?.kind === 'file' && !!player.filePath && isLocalFile(player.filePath) &&
    // Asked anew: the folder may have been excluded after the room was told of the film.
    !isPrivatePath(player.filePath)
  );
}

/** The members a share would go to now. */
export const audience = () => wire.members.filter((m) => m.id !== wire.me && (!Array.isArray(m.caps) || m.caps.includes('share')));

// ---- the sender --------------------------------------------------------------

/** The sender's yes. `exact` as for `maySend`: another file may have been opened under the question. */
export async function confirmSend(exact: boolean) {
  share.dialog = null;
  const film = wire.timeline.content;
  const path = player.filePath;
  if (!maySend(exact) || film?.kind !== 'file' || !path || proxied()) return;
  const mine = ++run;
  share.starting = true;
  share.failure = '';
  try {
    const made = await shareSend({ path, route: effectiveRoute() });
    if (mine !== run) return;
    if (!wire.on || !restated(film, wire.timeline.content)) {
      endShare();
      return;
    }
    // Over the room's own words for the size: the file may have been replaced since they were said.
    if (film.size && film.size !== made.size) {
      void shareStop();
      share.failure = t('share.row_file_changed');
      return;
    }
    id = fresh();
    begin('sender', film, made.size);
    key = made.key;
    mark = made.mark;
    announce();
  } catch (e) {
    if (mine === run) share.failure = failureText(e);
  } finally {
    if (mine === run) share.starting = false;
  }
}

let key = '';
let mark: number[] = [];

function fresh(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Offer the film to whoever in the room was not offered it yet. */
function announce() {
  if (share.role !== 'sender' || !wire.on || !share.film) return;
  for (const m of wire.members) {
    if (m.id === wire.me || announced.has(m.id)) continue;
    if (Array.isArray(m.caps) && !m.caps.includes('share')) {
      announced.add(m.id);
      patch(m.id, { answer: 'old', state: null });
      continue;
    }
    if (!say(m.id, { t: 'share', id, key, mark, size, film: share.film })) return;
    announced.add(m.id);
    if (share.members[m.id]?.answer !== 'joined') patch(m.id, { answer: 'asked', state: null });
    told.at = 0;
  }
}

async function joined(who: string, offer: ShareOffer) {
  const mine = id;
  joins.set(who, offer);
  const holds = () => share.role === 'sender' && id === mine && joins.get(who) === offer;
  try {
    await shareMember({ who, offer });
  } catch (e) {
    if (String(e) !== 'full' || !holds()) return;
    patch(who, { answer: 'full' });
    say(who, { t: 'full', id });
    return;
  }
  // Stopped, or the yes was taken back, while the host was asked: nobody's address goes by it then.
  if (!holds()) {
    if (share.role === 'sender' && !joins.has(who)) void shareForget({ who }).catch(() => {});
    return;
  }
  offers.set(who, offer);
  if (share.members[who]?.answer !== 'joined') patch(who, { answer: 'joined' });
  const own = share.status?.offer ?? (await shareStatus().catch(() => null))?.offer;
  if (!holds()) return;
  if (own) say(who, { t: 'peer', id, who: wire.me, offer: own });
  for (const [other, theirs] of offers) {
    if (other === who) continue;
    say(who, { t: 'peer', id, who: other, offer: theirs });
    say(other, { t: 'peer', id, who, offer });
  }
}

// ---- a guest -----------------------------------------------------------------

/** A guest's yes. True when the share began: the caller then opens the film (`openShared`). */
export async function confirmTake(): Promise<boolean> {
  share.dialog = null;
  const o = share.offered;
  if (!o || !share.onOffer || proxied() || share.role === 'sender') return false;
  // The share this player is in, offered by somebody under another id: only whom the addresses go to is new.
  if (share.role && o.id === id && share.status) {
    share.from = o.from;
    refused.delete(o.id);
    say(o.from, { t: 'join', id, offer: share.status.offer });
    return false;
  }
  const mine = ++run;
  share.starting = true;
  share.failure = '';
  try {
    const { offer } = await shareTake({ key: o.key, mark: o.mark, size: o.size, route: effectiveRoute() });
    if (mine !== run) return false;
    // Another member in the sender's place is not whom the question named.
    if (!share.onOffer || share.offered?.id !== o.id || share.offered.from !== o.from) {
      endShare();
      return false;
    }
    id = o.id;
    refused.delete(o.id);
    begin('guest', o.film, o.size);
    share.from = o.from;
    said = JSON.stringify(offer);
    say(share.offered.from, { t: 'join', id, offer });
    return true;
  } catch (e) {
    if (mine === run) share.failure = failureText(e);
    return false;
  } finally {
    if (mine === run) share.starting = false;
  }
}

/** A guest's no: the dialog closed in any way but its button. */
export function refuseTake() {
  share.dialog = null;
  const o = share.offered;
  if (!o || (share.role && !share.again)) return;
  refused.add(o.id);
  if (o.from) say(o.from, { t: 'no', id: o.id });
}

/**
 * The film's address, once it can be opened. Rejects with a sentence when it will not come, and with
 * null when the wait is not wanted any more.
 */
export async function sharedAddress(stale: () => boolean): Promise<string> {
  movedAt = performance.now();
  for (;;) {
    if (stale()) throw null;
    if (share.role !== 'guest') throw share.failure || null;
    const s = share.status;
    if (s?.url) return s.url;
    if (share.senderGone) throw t('share.stopped');
    if (s?.fault || performance.now() - movedAt > STUCK_MS) {
      const line = lineOf(wire.me);
      throw line?.tone === 'bad' ? t(line.key, line.params) : t('share.no_answer');
    }
    await new Promise((done) => setTimeout(done, 250));
  }
}

/** How the film arrives, for what the room is told a wait is for. Null when nothing is arriving. */
export function shareSwarm(speed: number): (Swarm & { have: number; size: number }) | null {
  const s = share.status;
  if (!share.taking || !s) return null;
  return {
    peers: share.own?.links ?? 0,
    seen: Object.keys(s.members).length,
    downBps: (smooth.down * 1e6) / 8,
    needBps: ((needOf({ size, duration: share.film?.duration ?? 0 }) * 1e6) / 8) * speed,
    have: s.have,
    size,
  };
}

// ---- both --------------------------------------------------------------------

function begin(role: 'sender' | 'guest', film: SharedFile, bytes: number) {
  size = bytes;
  share.role = role;
  share.id = id;
  share.film = film;
  share.status = null;
  share.members = {};
  offers.clear();
  joins.clear();
  announced.clear();
  said = '';
  told = { at: 0, text: '', mark: '' };
  smooth.down = smooth.up = 0;
  linkedAt = undefined;
  movedAt = performance.now();
}

/** Stop sending, or stop taking: the viewer's own press, and what ends with the room. */
export function endShare() {
  run += 1;
  const role = share.role;
  // One that is still starting has no role yet, and the host is told to drop it all the same.
  if (role || share.starting) void shareStop().catch(() => {});
  share.starting = false;
  if (!role) return;
  if (wire.on) say('', role === 'sender' ? { t: 'stop', id } : { t: 'leave', id });
  share.role = null;
  share.film = null;
  share.status = null;
  share.members = {};
  offers.clear();
  joins.clear();
  announced.clear();
}

function failureText(e: unknown): string {
  const reason = String(e);
  if (reason === 'no-space') return t('share.no_space');
  if (reason === 'route_no_direct') return t('torrent.route_no_direct');
  if (reason.startsWith('route_missing:')) return t('torrent.route_missing', { name: reason.slice('route_missing:'.length) });
  console.warn('[share]', reason);
  return t('share.failed');
}

/** Another member's word (`initWire`). */
export function onShareWord(from: string, data: string) {
  const word = readWord(data);
  if (!word || from === wire.me) return;
  if (word.t === 'share') {
    offeredBy(from, word);
    return;
  }
  const mine = share.role !== null && word.id === id;
  const theirs = share.offered !== null && share.offered.id === word.id && share.offered.from === from;
  switch (word.t) {
    case 'join':
      if (mine && share.role === 'sender') void joined(from, word.offer);
      break;
    case 'no':
      if (mine && share.role === 'sender') patch(from, { answer: 'no', state: null });
      break;
    case 'peer':
      // Only the sender introduces anybody: they alone know who said yes.
      if (mine && theirs && share.role === 'guest' && !share.senderGone) void shareMember({ who: word.who, offer: word.offer }).catch(() => {});
      break;
    case 'leave':
      dropMember(from);
      if (mine && share.role === 'sender') patch(from, { answer: 'no' });
      break;
    case 'full':
      if (mine && theirs && share.role === 'guest') {
        share.failure = t('share.full');
        endShare();
      }
      break;
    case 'stop':
      if (theirs) {
        share.offered = null;
        if (share.dialog === 'take') share.dialog = null;
      }
      break;
    case 'state': {
      if (!mine && !theirs && share.offered?.id !== word.id) break;
      const { t: _t, id: _id, ...state } = word;
      const was = share.members[from];
      patch(from, { answer: 'joined', state, since: state.links > 0 ? (was?.since ?? performance.now()) : undefined });
      break;
    }
  }
}

function offeredBy(from: string, word: Extract<ShareWord, { t: 'share' }>) {
  if (share.role === 'sender' || !canShare()) return;
  const was = share.offered;
  // One share at a time, and nobody takes over another's: a second sender, or somebody repeating the
  // first one's words, is not heard while the first is in the room.
  if (was && was.from && was.from !== from && wire.members.some((m) => m.id === was.from)) return;
  if (was?.id === word.id && (was.key !== word.key || was.size !== word.size)) return;
  if (word.film.size && word.film.size !== word.size) return;
  const { t: _t, ...offer } = word;
  share.offered = { ...offer, from };
  if (was?.id !== word.id) {
    if (share.role === null) share.members = {};
    share.failure = '';
  }
  if (share.role === 'guest' && word.id === id && from === share.from) {
    // The sender is back, or this player is: they may not have kept who was in the share.
    const offer = share.status?.offer;
    if (offer) say(from, { t: 'join', id, offer });
    told.at = 0;
    return;
  }
  // Asked by itself only of somebody who has not got the film, and once: the panel keeps the offer for the rest.
  const match = compareLocal(word.film, player.filePath ? { src: player.filePath, duration: player.duration } : null);
  const idle = !demo.on && !wire.elsewhere && (!player.hasFile || match === 'mismatch' || share.again);
  if (idle && share.onOffer && !refused.has(word.id) && !share.dialog && !share.starting) share.dialog = 'take';
}

function dropMember(who: string) {
  joins.delete(who);
  offers.delete(who);
  if (share.role) void shareForget({ who }).catch(() => {});
  if (!(who in share.members)) return;
  const { [who]: _gone, ...rest } = share.members;
  share.members = rest;
}

/** The room's members or its film changed (`onRoom`). `welcome`: this player has just (re)joined. */
export function shareRoomChanged(welcome: boolean) {
  if (wire.phase === 'off') {
    share.offered = null;
    share.dialog = null;
    share.failure = '';
    refused.clear();
    return;
  }
  if (!wire.on) return;
  if (welcome) announced.clear();
  const here = new Set(wire.members.map((m) => m.id));
  for (const who of new Set([...Object.keys(share.members), ...announced, ...offers.keys()])) {
    if (here.has(who)) continue;
    announced.delete(who);
    dropMember(who);
  }
  if (share.offered?.from && !here.has(share.offered.from)) share.offered = { ...share.offered, from: '' };
  announce();
}

async function look() {
  const mine = id;
  const s = await shareStatus().catch(() => null);
  if (!share.role || id !== mine) return;
  if (!s) return;
  smooth.down += (s.down - smooth.down) / 5;
  smooth.up += (s.up - smooth.up) / 5;
  share.status = s;
  share.now = performance.now();
  linkedAt = share.own?.links ? (linkedAt ?? share.now) : undefined;
  if (s.url && share.film) noteShareSource(s.url, share.film);
  // Anything that shows the share is getting somewhere, the sender reading the file through included.
  const at = `${s.have} ${Object.values(s.members).filter((m) => m.state === 'linked').length} ${share.members[share.sender]?.state?.got ?? ''}`;
  if (at !== moved) {
    moved = at;
    movedAt = performance.now();
  }
  const mineNow = JSON.stringify(s.offer);
  if (wire.on && mineNow !== said) {
    // This player is reached elsewhere now: the sender tells the guests, a guest tells the sender.
    if (share.role === 'sender') for (const who of offers.keys()) say(who, { t: 'peer', id, who: wire.me, offer: s.offer });
    else if (!share.senderGone) say(share.from, { t: 'join', id, offer: s.offer });
    said = mineNow;
  }
  tell();
}

/** The room's members see how this side does: at once when what is wrong changes, the figures seldom. */
function tell() {
  const own = share.own;
  if (!own || !wire.on) return;
  const word: ShareWord = { t: 'state', id, ...own, got: Math.floor(own.got * 1000) / 1000, down: Math.round(own.down * 10) / 10, up: Math.round(own.up * 10) / 10 };
  const text = JSON.stringify(word);
  const mark = `${own.udp} ${own.link} ${own.links} ${own.fault} ${own.got >= 1}`;
  const now = performance.now();
  if (text === told.text && told.at) return;
  if (now - told.at < TELL_MS && mark === told.mark && told.at) return;
  if (say('', word)) told = { at: now, text, mark };
}

/**
 * Whether the share has anything left to do. The sender's lasts as long as the room is on that film;
 * a guest's also as long as the film is open here, which goes on playing after the room was left.
 */
function wanted(): boolean {
  const c = wire.timeline.content;
  // A lost connection, and a room being put back, are not the room moving on.
  const roomIsOn = wire.phase !== 'off' && (!wire.on || !c || restated(share.film, c));
  return roomIsOn || (share.role === 'guest' && !!share.status?.url && player.filePath === share.status.url);
}

/** The standing effects; from `initSync`. */
export function initShare() {
  $effect(() => {
    if (!share.role) return;
    const timer = setInterval(() => void look(), TICK_MS);
    untrack(() => void look());
    return () => clearInterval(timer);
  });
  $effect(() => {
    if (share.role && !wanted()) untrack(endShare);
  });
  // The question goes with what it is about.
  $effect(() => {
    if (share.dialog === 'take' && !share.onOffer) share.dialog = null;
    if (share.dialog === 'send' && !(wire.on && wire.timeline.content?.kind === 'file')) share.dialog = null;
  });
}

// ---- the panel ---------------------------------------------------------------

/** What a member's row says of the share, or null outside one. */
export function lineOf(who: string): ShareLine | null {
  const offered = share.onOffer || share.taking || share.role === 'sender';
  if (!offered) return null;
  const film = share.film ?? share.offered?.film;
  const need = film ? needOf({ size: share.role ? size : (share.offered?.size ?? 0), duration: film.duration }) : 0;
  const now = share.now;
  const all: Record<string, ShareMember> = { ...share.members };
  if (share.role) all[wire.me] = { answer: 'joined', state: share.own, since: linkedAt };
  const sender = share.sender;
  if (who === sender) return senderLine(all[who]?.state ?? null, Object.entries(all).filter(([w]) => w !== who).map(([, m]) => m), need, now);
  const m = all[who];
  if (!m) return null;
  // Nobody is sending any more: "connecting" would promise what will not come. The panel says what is here.
  if (share.senderGone && !m.state?.fault && !m.state?.links && (m.state?.got ?? 0) < 1) return null;
  const name = wire.members.find((x) => x.id === sender)?.name || t('sync.anon');
  return guestLine(m, all[sender]?.state ?? null, name, Object.entries(all).filter(([w]) => w !== who && w !== sender).map(([, x]) => x), need, now);
}

/** What the wait for a film somebody sends says in the middle of the window. Null once it has begun to arrive. */
export function shareWait(): { label: string; sub: string | null } | null {
  if (!share.taking || share.status?.url) return null;
  const name = wire.members.find((m) => m.id === share.sender)?.name || t('sync.anon');
  const line = lineOf(wire.me);
  return { label: t('share.waiting', { name }), sub: line ? t(line.key, line.params) : null };
}

/** What this viewer can do about their own network, when it is what is in the way. */
export const shareAdvice = () => (share.role === 'guest' && !share.senderGone ? adviceOf(share.own) : null);
