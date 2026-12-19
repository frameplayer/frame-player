// The display kept on: Skathi's `navigator.wakeLock` (the `power` feature on the `skathi` line of
// Cargo.toml), one power request of the system's on macOS and Windows alike. Skathi lets it go by itself
// when the window is minimized, and refuses a new one until the window is back (`document.hidden`).

/** What holds the display on; `onGone` runs when the system or the engine let it go, not for `release`. */
export interface AwakeHold {
  release(): void;
}

/** Asks for the display to stay on. Rejects when the system refuses or the window is hidden. */
export async function holdDisplay(onGone: () => void): Promise<AwakeHold> {
  const lock = await navigator.wakeLock.request('screen');
  let ours = false;
  lock.addEventListener('release', () => {
    if (!ours) onGone();
  });
  return {
    release() {
      ours = true;
      void lock.release();
    },
  };
}

/** The window is there to be looked at: not minimized. */
export const windowSeen = (): boolean => !document.hidden;

/** `then` runs whenever that may have changed. Returns the unsubscribe. */
export function onWindowSeen(then: () => void): () => void {
  document.addEventListener('visibilitychange', then);
  return () => document.removeEventListener('visibilitychange', then);
}
