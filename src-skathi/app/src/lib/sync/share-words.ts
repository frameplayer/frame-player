/**
 * What the members of a room say to each other about a shared file, past the timeline (`sendSignal`).
 *
 * Pure. The relay passes a word on unread, so every field of one is another player's and is checked
 * here; nothing else reads `data`. Addresses are in `offer` alone, and an offer is said only to members
 * who agreed to take part (`share.svelte.ts`).
 */
import { cleanLine } from '../plugins/film';
import type { ShareFault, ShareLink, ShareOffer, ShareUdp } from '$host/share';
import type { SharedFile } from './share-source';

/** How a member's side of the share is doing, for everybody's panel. No address in it. */
export interface ShareState {
  udp: ShareUdp;
  /** The part of the film here, 0..1; on the sender, the part read through so far. */
  got: number;
  /** Megabits a second. */
  down: number;
  up: number;
  /** Their connection to the sender; null on the sender. */
  link: ShareLink | null;
  /** How many members they are connected to. */
  links: number;
  fault: ShareFault | null;
}

export type ShareWord =
  /** The sender to everybody: this film can be had from me. */
  | { t: 'share'; id: string; key: string; mark: number[]; size: number; film: SharedFile }
  /** A guest to the sender: yes, and I am reached here. */
  | { t: 'join'; id: string; offer: ShareOffer }
  /** A guest to the sender: no. */
  | { t: 'no'; id: string }
  /** The sender to a guest: as many as can be had already. */
  | { t: 'full'; id: string }
  /** The sender to those who said yes: another of them, and where they are reached. */
  | { t: 'peer'; id: string; who: string; offer: ShareOffer }
  /** A guest to everybody: not taking part any more. */
  | { t: 'leave'; id: string }
  /** The sender to everybody. */
  | { t: 'stop'; id: string }
  | ({ t: 'state'; id: string } & ShareState);

const UDP: readonly string[] = ['stable', 'per-destination', 'open', 'unsure', 'blocked'] satisfies ShareUdp[];
const LINKS: readonly string[] = ['connecting', 'linked', 'no-path', 'lost'] satisfies ShareLink[];
const FAULTS: readonly string[] = ['file-gone', 'file-changed', 'file-unreadable', 'no-space', 'cannot-write', 'refused'] satisfies ShareFault[];

const num = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : 0);
const token = (v: unknown): v is string => typeof v === 'string' && /^[\w+/=.:-]{1,200}$/.test(v);
const isOffer = (v: unknown): v is ShareOffer => typeof v === 'object' && v !== null && !Array.isArray(v);

function filmOf(v: unknown): SharedFile | null {
  if (!isOffer(v)) return null;
  const { title, duration, size, hash } = v as Record<string, unknown>;
  if (typeof hash !== 'string' || !/^[0-9a-f]{0,64}$/i.test(hash)) return null;
  if (typeof title !== 'string' || typeof duration !== 'number' || typeof size !== 'number') return null;
  // As it came: it is held against the room's own words for the film (`restated`). Cleaned where it is shown.
  return { kind: 'file', title, duration, size, hash };
}

/** The word in `data`, or null for anything this player does not know. */
export function readWord(data: string): ShareWord | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isOffer(v) || !token(v.id)) return null;
  const id = v.id;
  switch (v.t) {
    case 'share': {
      const film = filmOf(v.film);
      const mark = v.mark;
      if (!film || !token(v.key) || typeof v.size !== 'number' || !(v.size >= 1 && v.size < 9e15)) return null;
      if (!Array.isArray(mark) || mark.length !== 16 || !mark.every((b) => Number.isInteger(b) && b >= 0 && b < 256)) return null;
      return { t: 'share', id, key: v.key, mark, size: v.size, film };
    }
    case 'join':
      return isOffer(v.offer) ? { t: 'join', id, offer: v.offer } : null;
    case 'peer':
      return isOffer(v.offer) && token(v.who) ? { t: 'peer', id, who: v.who, offer: v.offer } : null;
    case 'no':
    case 'full':
    case 'leave':
    case 'stop':
      return { t: v.t, id };
    case 'state': {
      const link = v.link;
      const fault = v.fault;
      return {
        t: 'state',
        id,
        udp: UDP.includes(v.udp as string) ? (v.udp as ShareUdp) : 'unsure',
        got: num(v.got, 1),
        down: num(v.down, 1e6),
        up: num(v.up, 1e6),
        link: LINKS.includes(link as string) ? (link as ShareLink) : null,
        links: Math.round(num(v.links, 64)),
        fault: FAULTS.includes(fault as string) ? (fault as ShareFault) : null,
      };
    }
    default:
      return null;
  }
}

/** A name another player sent, fit to be shown. */
export const shownTitle = (film: SharedFile): string => cleanLine(film.title, 300);
