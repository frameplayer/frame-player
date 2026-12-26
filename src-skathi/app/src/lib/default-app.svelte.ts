/**
 * The player as the default app for its file types. macOS sets it from here (`$host/default-apps`),
 * and the host writes down the applications that had them so a restore gives them back. Windows
 * lets nobody but the viewer choose, so there the action opens Settings → Default apps.
 *
 * The state is the host's answer, read again after every change and whenever a surface that shows
 * it opens: another application may have taken a type since.
 */

import { isGuestWindow } from '$host/new-window';
import { openUrl } from '$host/app';
import {
  defaultAppState,
  defaultAppsSettingsUrl,
  restoreDefaultApp,
  setDefaultApp,
  type DefaultAppResult,
  type DefaultAppState,
} from '$host/default-apps';

import { IS_MAC } from './platform';

const AUDIO_KEY = 'frameplayer.defaultAudio';

function readAudio(): boolean {
  try {
    return localStorage.getItem(AUDIO_KEY) === '1';
  } catch {
    return false;
  }
}

class DefaultApp {
  state = $state<DefaultAppState | null>(null);
  busy = $state(false);
  /// The settings' "also audio" switch.
  audio = $state(readAudio());
}

export const defaultApp = new DefaultApp();

/**
 * Whether the player can be made the default from here (macOS, an installed copy). Not from a
 * window another player opened: the record of what to give back is in the data folder, which goes
 * with that window.
 */
export function canSetDefault(): boolean {
  return IS_MAC && !isGuestWindow && !!defaultApp.state?.available;
}

export function isDefault(state: DefaultAppState | null = defaultApp.state, audio = defaultApp.audio): boolean {
  if (!state?.available || !state.allVideo) return false;
  return !audio || state.audio.ours >= state.audio.types;
}

export async function refreshDefaultApp(): Promise<void> {
  if (!IS_MAC) return;
  try {
    defaultApp.state = await defaultAppState();
  } catch (e) {
    console.warn('default app state failed:', e);
  }
}

export function setDefaultAudio(on: boolean) {
  defaultApp.audio = on;
  try {
    localStorage.setItem(AUDIO_KEY, on ? '1' : '0');
  } catch {
    // kept for this run only
  }
}

/**
 * The player takes the video types, and the audio ones with `audio`. True when every one is its own
 * afterwards; the reason for any that is not goes to the console.
 */
export async function makeDefault(audio: boolean): Promise<boolean> {
  if (defaultApp.busy) return false;
  defaultApp.busy = true;
  try {
    const results = await setDefaultApp({ audio });
    report('set', results);
    return results.every((r) => r.ok);
  } catch (e) {
    console.warn('default app: set failed:', e);
    return false;
  } finally {
    defaultApp.busy = false;
    await refreshDefaultApp();
  }
}

/** Every type the player took goes back to the application it had before. */
export async function restoreDefault(): Promise<boolean> {
  if (defaultApp.busy) return false;
  defaultApp.busy = true;
  try {
    const results = await restoreDefaultApp();
    report('restore', results);
    return results.every((r) => r.ok);
  } catch (e) {
    console.warn('default app: restore failed:', e);
    return false;
  } finally {
    defaultApp.busy = false;
    await refreshDefaultApp();
  }
}

/** Windows: the player's page of Settings → Default apps. */
export function openDefaultAppsSettings(): Promise<void> {
  return openUrl(defaultAppsSettingsUrl());
}

function report(what: string, results: readonly DefaultAppResult[]) {
  for (const r of results) if (!r.ok) console.warn(`default app: ${what} ${r.type}: ${r.error ?? 'failed'}`);
}
