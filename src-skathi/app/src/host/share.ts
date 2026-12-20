// The room's film sent from player to player: the calls into the host's `native:share`
// (`src-skathi/src/share_module.rs`). Started with a number and answered by `done`, as the torrents'
// calls are (`host/torrents.ts` says why). One share at a time, this player its sender or a guest.
import { call } from './calls';
import { share } from './native';

/** How this player is reached by the others: opaque to the page, which only passes it on. */
export type ShareOffer = object;

export type ShareUdp = 'stable' | 'per-destination' | 'open' | 'unsure' | 'blocked';
export type ShareFault = 'file-gone' | 'file-changed' | 'file-unreadable' | 'no-space' | 'cannot-write' | 'refused';
export type ShareLink = 'connecting' | 'linked' | 'no-path' | 'lost';

export interface ShareStatus {
  offer: ShareOffer;
  udp: ShareUdp;
  ready: boolean;
  /** Bytes of the sender's file hashed so far. */
  hashed: number;
  /** The film's address for mpv, once it has begun to arrive. */
  url: string | null;
  /** Bytes of the film here. */
  have: number;
  /** Megabits a second. */
  down: number;
  up: number;
  members: Record<string, { state: ShareLink; sender?: boolean }>;
  fault: ShareFault | null;
}

type Module = NonNullable<typeof share>;

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

function job<R>(id: string, start: (module: Module, job: number) => void): Promise<R> {
  return call(id, () => {
    const module = share;
    if (!module) return Promise.reject('no sharing in this host');
    if (!listening) {
      listening = true;
      module.on('done', (answer) => {
        const asked = waiting.get(answer.id);
        waiting.delete(answer.id);
        if (answer.ok) asked?.resolve(answer.value ?? null);
        else asked?.reject(String(answer.error ?? 'failed'));
      });
    }
    const n = ++nextJob;
    return new Promise<R>((resolve, reject) => {
      waiting.set(n, { resolve: resolve as (value: unknown) => void, reject });
      try {
        start(module, n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
  });
}

/** Whether this host can share at all. */
export const canShare = (): boolean => share !== null;

/** Hash `path` and wait for the guests. Only after the sender's yes. */
export function shareSend(arg: { path: string; route: unknown }): Promise<{ key: string; mark: number[]; size: number }> {
  return job('share.send', (m, n) => m.shareSend(n, arg.path, arg.route));
}
/** Join a share as its guest. Only after this viewer's yes. */
export function shareTake(arg: { key: string; mark: number[]; size: number; route: unknown }): Promise<{ offer: ShareOffer }> {
  return job('share.take', (m, n) => m.shareTake(n, arg.key, arg.mark, arg.size, arg.route));
}
/** Another member of the share, or where they are reached now. Fails with `full`. */
export function shareMember(arg: { who: string; offer: ShareOffer }): Promise<void> {
  return job('share.member', (m, n) => m.shareMember(n, arg.who, arg.offer));
}
export function shareForget(arg: { who: string }): Promise<void> {
  return job('share.forget', (m, n) => m.shareForget(n, arg.who));
}
export function shareStatus(): Promise<ShareStatus | null> {
  return job('share.status', (m, n) => m.shareStatus(n));
}
export function shareStop(): Promise<void> {
  return job('share.stop', (m, n) => m.shareStop(n));
}
