// Another window of the player. Skathi runs one page in a process, so a second window is a second
// process: the host starts it with a copy of the settings in a folder of its own, which goes when
// that window closes (`guest.rs`). What such a window changes is therefore not kept.
import { call } from './calls';
import { hostCall, optional } from './native';
import { notYet, refuse } from './unavailable';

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

/** Whether this host can open another window (macOS; `newWindow` in the table says why not elsewhere). */
export function canOpenWindow(): boolean {
  return typeof optional.openWindow === 'function';
}

/** Another window, playing `paths` (none: its start screen). Answered once its process is started; refused when it could not be. */
export function openWindow(arg: { paths: readonly string[] }): Promise<void> {
  const open = optional.openWindow;
  if (!open) return notYet('newWindow', 'windows.open', refuse('this host cannot open another window'));
  return call('windows.open', () => {
    flushStorage();
    return open.call(optional, [...arg.paths]);
  });
}
