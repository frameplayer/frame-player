// Another window of the player: a second process, since Skathi runs one page in each. It starts with a copy
// of the settings in a folder of its own, which goes when it closes (`guest.rs`); what it changes in its
// storage it hands to the first player (`saveGuestChanges`).
import { call, count } from './calls';
import { signal } from './events';
import { hostCall, optional } from './native';

/** Its settings and its history are a copy. */
export const isGuestWindow: boolean = hostCall(() => optional.isGuest?.() ?? false, false);

/** Among those open when it started (0: the first player): how far it steps aside. */
export const guestIndex: number = hostCall(() => optional.guestIndex?.() ?? 0, 0);

/**
 * A new window starts from a copy of the storage file, and Skathi writes a change only within 1.5 s.
 * TODO(skathi-api): the storage object's `flush` has no name in `skathi:app`; this is the engine's global.
 */
function flushStorage(): void {
  // One that fails throws, and the open with it: a window is not started from older settings.
  (globalThis as { __SK_STORAGE__?: { flush?: () => unknown } }).__SK_STORAGE__?.flush?.();
}

export const windowAsked = signal<void>();

/**
 * Opens the windows this player's guests asked for: the new one is a copy of *this* player's settings, and
 * only this page can write them out first (`flushStorage`). The guest says a failure in its own window.
 */
export async function answerWindowRequests(): Promise<void> {
  count('windows.takeRequests');
  for (const asked of hostCall(() => optional.takeWindowRequests?.() ?? [], [])) {
    const error = await openWindow({ paths: asked.paths }).then(
      () => '',
      (e: unknown) => String(e) || 'the window could not be opened',
    );
    count('windows.answerRequest');
    hostCall(() => optional.answerWindowRequest?.(asked.id, error), undefined);
  }
}

/**
 * A JSON batch of what changed in a guest's storage (`lib/guest-save.ts`). Whether it was taken: by the first
 * player, or by its storage file when no player has it open.
 */
export function saveGuestChanges(changes: string): Promise<boolean> {
  const save = optional.saveGuestChanges;
  if (!save) return Promise.resolve(false);
  return call('windows.saveChanges', () => save.call(optional, changes)).then(
    () => true,
    () => false,
  );
}

/** As the window closes: answered before this returns, half a second at most. */
export function saveGuestChangesNow(changes: string): boolean {
  count('windows.saveChangesNow');
  return hostCall(() => {
    if (!optional.saveGuestChangesNow) return false;
    optional.saveGuestChangesNow(changes);
    return true;
  }, false);
}

/** A batch to a string, once each. */
export function takeGuestChanges(): string[] {
  count('windows.takeChanges');
  return hostCall(() => optional.takeGuestChanges?.() ?? [], []);
}

/** A build older than the page cannot. */
export function canOpenWindow(): boolean {
  return typeof optional.openWindow === 'function';
}

/** Playing `paths` (none: its start screen). Answered once its process is started. */
export function openWindow(arg: { paths: readonly string[] }): Promise<void> {
  // One at a time: a guest's host waits for the first player's answer on one of its few workers, and several
  // asked at once would take them all.
  const opened = opening.then(() =>
    call('windows.open', () => {
      const open = optional.openWindow;
      if (!open) throw new Error('this host cannot open another window');
      flushStorage();
      return open.call(optional, [...arg.paths]);
    }),
  );
  opening = opened.catch(() => {});
  return opened;
}

/** For a run's `calls`: told of each write, or looking on a timer. */
export function noteGuestWatch(told: boolean): void {
  count(told ? 'windows.watchWrites' : 'windows.lookForWrites');
}

let opening: Promise<void> = Promise.resolve();
