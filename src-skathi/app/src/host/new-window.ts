// Another window of the player. Skathi runs one page in a process, so a second window is a second
// process: the host starts it with a copy of the settings in a folder of its own, which goes when
// that window closes (`guest.rs`). What such a window changes in its storage it hands to the first player (`saveGuestChanges`).
import { call, count } from './calls';
import { signal } from './events';
import { hostCall, optional } from './native';

/** Whether this window was opened by another player: its settings and its history are a copy. */
export const isGuestWindow: boolean = hostCall(() => optional.isGuest?.() ?? false, false);

/** Which window this is among those open when it started (0: the first player): how far it steps aside. */
export const guestIndex: number = hostCall(() => optional.guestIndex?.() ?? 0, 0);

/**
 * The page's storage written to disk now: a new window starts from a copy of that file, and a
 * setting changed a moment ago is otherwise still on its way there (Skathi writes within 1.5 s).
 * TODO(skathi-api): the storage object's `flush` has no name in `skathi:app`; this is the global
 * the engine installs it under.
 */
function flushStorage(): void {
  // A write that fails throws, and the open fails with it: a window is not started from older settings.
  (globalThis as { __SK_STORAGE__?: { flush?: () => unknown } }).__SK_STORAGE__?.flush?.();
}

/** A window this player opened asks it for another: `answerWindowRequests` opens it. */
export const windowAsked = signal<void>();

/**
 * Opens the windows this player's guests asked for. A guest does not open a window itself: the
 * new one is a copy of *this* player's settings, and only this page can write them out first
 * (`flushStorage` in `openWindow`). The answer goes back to the guest, which says a failure in
 * its own window.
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
 * A guest hands the first player what changed in its storage, a JSON batch (`lib/guest-save.ts`).
 * Whether it was taken: by that player, or by its storage file when no player has it open.
 */
export function saveGuestChanges(changes: string): Promise<boolean> {
  const save = optional.saveGuestChanges;
  if (!save) return Promise.resolve(false);
  return call('windows.saveChanges', () => save.call(optional, changes)).then(
    () => true,
    () => false,
  );
}

/** The same as the window closes: answered before this returns, and waited for half a second at most. */
export function saveGuestChangesNow(changes: string): boolean {
  count('windows.saveChangesNow');
  return hostCall(() => {
    if (!optional.saveGuestChangesNow) return false;
    optional.saveGuestChangesNow(changes);
    return true;
  }, false);
}

/** What this player's guests changed since the last ask, a batch to a string, once each. */
export function takeGuestChanges(): string[] {
  count('windows.takeChanges');
  return hostCall(() => optional.takeGuestChanges?.() ?? [], []);
}

/** Whether this host can open another window (both systems' hosts can; a build older than the page cannot). */
export function canOpenWindow(): boolean {
  return typeof optional.openWindow === 'function';
}

/** Another window, playing `paths` (none: its start screen). Answered once its process is started; refused when it could not be. */
export function openWindow(arg: { paths: readonly string[] }): Promise<void> {
  // One at a time: in a window opened by another the host waits for the first player's answer on
  // one of its few workers, and several asked at once would take them all from everything else.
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

/** How a guest learns of its own writes, for a run's `calls`: told of each one, or looking on a timer. */
export function noteGuestWatch(told: boolean): void {
  count(told ? 'windows.watchWrites' : 'windows.lookForWrites');
}

let opening: Promise<void> = Promise.resolve();
