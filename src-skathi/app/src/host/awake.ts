// The display kept on: Skathi's `navigator.wakeLock` (the `power` feature of Cargo.toml). Skathi lets it go
// by itself when the window is minimized, and refuses a new one until the window is back (`document.hidden`).

import { call, count } from './calls';

/** `onGone` runs when the system or the engine let it go, not for `release`. */
export interface AwakeHold {
  release(): void;
}

/** Rejects when the system refuses or the window is hidden. */
export async function holdDisplay(onGone: () => void): Promise<AwakeHold> {
  const lock = await call('awake.holdDisplay', () => navigator.wakeLock.request('screen'));
  let ours = false;
  lock.addEventListener('release', () => {
    if (!ours) onGone();
  });
  return {
    release() {
      count('awake.release');
      ours = true;
      void lock.release();
    },
  };
}

/** Not minimized. */
export function windowSeen(): boolean {
  count('awake.windowSeen');
  return !document.hidden;
}

export function onWindowSeen(then: () => void): () => void {
  count('awake.onWindowSeen');
  document.addEventListener('visibilitychange', then);
  return () => document.removeEventListener('visibilitychange', then);
}
