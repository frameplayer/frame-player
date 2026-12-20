/**
 * What the room's panel says about each member of a share: one line, and when something is wrong, what
 * and on whose side. Pure.
 *
 * **A side is named only when the measurement tells the sides apart.** Two players that cannot reach
 * each other look the same from both ends; with nothing else to go by the line says that the two do not
 * connect, and blames neither. A network that lets no direct connection out says so itself
 * (`udp: 'blocked'`), and a member who reaches somebody else has a working one.
 */
import type { ShareState } from './share-words';

/** What a member said to the offer. `old`: their player does not know of sharing. */
export type ShareAnswer = 'asked' | 'joined' | 'no' | 'full' | 'old';

export interface ShareMember {
  answer: ShareAnswer;
  state: ShareState | null;
  /** When their connection was first up, ms; a speed means nothing before it had time to show. */
  since?: number;
}

export interface ShareLine {
  key: ShareKey;
  params?: Record<string, string | number>;
  tone: 'plain' | 'ok' | 'wait' | 'bad';
}

export type ShareKey =
  | 'share.row_asked' | 'share.row_no' | 'share.row_full' | 'share.row_old'
  | 'share.row_reading' | 'share.row_sending' | 'share.row_offering' | 'share.row_sender_slow'
  | 'share.row_connecting' | 'share.row_waiting' | 'share.row_receiving' | 'share.row_got' | 'share.row_through' | 'share.row_slow' | 'share.row_guest_slow'
  | 'share.row_lost' | 'share.row_blocked' | 'share.row_sender_blocked' | 'share.row_no_path'
  | 'share.row_file_gone' | 'share.row_file_changed' | 'share.row_file_unreadable' | 'share.row_no_space' | 'share.row_cannot_write' | 'share.row_refused';

/** A connection this long up has shown its speed. */
const SETTLED_MS = 15_000;
/** Short of the film by this much is short: a speed wanders. */
const SHORT = 0.9;

const speed = (mbit: number): string => (mbit >= 10 ? String(Math.round(mbit)) : mbit.toFixed(1));
const percent = (part: number): number => Math.floor(part * 100);

/** Megabits a second the film takes to watch, or 0 when its length is not known. */
export function needOf(film: { size: number; duration: number }): number {
  return film.size > 0 && film.duration > 0 ? (film.size * 8) / film.duration / 1e6 : 0;
}

function isShort(m: ShareMember, need: number, now: number): boolean {
  const s = m.state;
  return m.answer === 'joined' && !!s && s.got < 1 && s.links > 0 && need > 0 && s.down < need * SHORT && now - (m.since ?? now) > SETTLED_MS;
}

const FAULT: Record<NonNullable<ShareState['fault']>, ShareKey> = {
  'file-gone': 'share.row_file_gone',
  'file-changed': 'share.row_file_changed',
  'file-unreadable': 'share.row_file_unreadable',
  'no-space': 'share.row_no_space',
  'cannot-write': 'share.row_cannot_write',
  refused: 'share.row_refused',
};

/** The sender's line. `guests`: everybody else in the share. */
export function senderLine(me: ShareState | null, guests: ShareMember[], need: number, now: number): ShareLine {
  if (!me) return { key: 'share.row_offering', tone: 'plain' };
  if (me.fault) return { key: FAULT[me.fault], tone: 'bad' };
  if (me.got < 1) return { key: 'share.row_reading', params: { pct: percent(me.got) }, tone: 'wait' };
  const taking = guests.filter((g) => g.answer === 'joined' && g.state && g.state.got < 1 && g.state.links > 0);
  if (me.udp === 'blocked' && !taking.length && guests.some((g) => g.answer === 'joined')) return { key: 'share.row_blocked', tone: 'bad' };
  // Several guests, every one of them short: what leaves the sender is what they have in common.
  if (taking.length > 1 && taking.every((g) => isShort(g, need, now))) {
    return { key: 'share.row_sender_slow', params: { have: speed(me.up), need: speed(need * taking.length) }, tone: 'bad' };
  }
  return taking.length
    ? { key: 'share.row_sending', params: { count: taking.length, speed: speed(me.up) }, tone: 'plain' }
    : { key: 'share.row_offering', tone: 'plain' };
}

/** A guest's line. `others`: the guests beside this one. */
export function guestLine(m: ShareMember, sender: ShareState | null, senderName: string, others: ShareMember[], need: number, now: number): ShareLine {
  switch (m.answer) {
    case 'asked':
      return { key: 'share.row_asked', tone: 'plain' };
    case 'no':
      return { key: 'share.row_no', tone: 'plain' };
    case 'full':
      return { key: 'share.row_full', tone: 'plain' };
    case 'old':
      return { key: 'share.row_old', tone: 'plain' };
  }
  const s = m.state;
  if (!s) return { key: 'share.row_connecting', tone: 'wait' };
  if (s.fault) return { key: FAULT[s.fault], tone: 'bad' };
  if (s.got >= 1) return { key: 'share.row_got', tone: 'ok' };
  if (s.links > 0) {
    if (sender && sender.got < 1) return { key: 'share.row_waiting', params: { name: senderName }, tone: 'wait' };
    if (isShort(m, need, now)) {
      const well = others.some((o) => o.state && o.state.links > 0 && o.state.got < 1 && !isShort(o, need, now) && now - (o.since ?? now) > SETTLED_MS);
      return { key: well ? 'share.row_guest_slow' : 'share.row_slow', params: { have: speed(s.down), need: speed(need), pct: percent(s.got) }, tone: 'wait' };
    }
    const params = { pct: percent(s.got), speed: speed(s.down) };
    return s.link === 'linked' ? { key: 'share.row_receiving', params, tone: 'plain' } : { key: 'share.row_through', params, tone: 'plain' };
  }
  if (s.link === 'lost') return { key: 'share.row_lost', params: { name: senderName }, tone: 'bad' };
  if (s.link !== 'no-path') return { key: 'share.row_connecting', tone: 'wait' };
  if (s.udp === 'blocked') return { key: 'share.row_blocked', tone: 'bad' };
  if (sender?.udp === 'blocked') return { key: 'share.row_sender_blocked', params: { name: senderName }, tone: 'bad' };
  return { key: 'share.row_no_path', params: { name: senderName }, tone: 'bad' };
}

/** What a viewer whose own network is in the way is told to try. */
export function adviceOf(own: ShareState | null): 'share.advice_blocked' | 'share.advice_port' | null {
  if (!own || own.links > 0 || own.got >= 1) return null;
  if (own.udp === 'blocked') return 'share.advice_blocked';
  return own.udp === 'per-destination' && (own.link === 'no-path' || own.link === 'lost') ? 'share.advice_port' : null;
}
