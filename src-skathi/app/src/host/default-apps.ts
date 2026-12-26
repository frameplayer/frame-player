// The player as the default app for its file types.
//
// macOS: one action takes every type through LaunchServices (`default_app.rs`); the applications that had
// them are written down for `restoreDefaultApp`.
//
// Windows: no program may set a default, so the page opens Settings on the player's own page in Default apps.
// The player is registered there per user by the installer's hooks (`windows/shell.rs`).
import { call } from './calls';
import { optional } from './native';

export interface DefaultAppCounts {
  types: number;
  ours: number;
}

export interface DefaultAppState {
  /** False on Windows, and in a macOS development build (no bundle). */
  available: boolean;
  video: DefaultAppCounts;
  audio: DefaultAppCounts;
  allVideo: boolean;
  /** How many types a restore would give back. */
  saved: number;
}

export interface DefaultAppResult {
  /** The system's identifier for the type (`org.matroska.mkv`, `public.mpeg-4`). */
  type: string;
  ok: boolean;
  /** Why not, in the system's words. */
  error?: string;
  /** A set: the group and the extensions this type stands for. */
  group?: 'video' | 'audio';
  extensions?: string[];
  /** A restore: the bundle identifier given the type back, null where it was left as it was. */
  app?: string | null;
}

const NONE: DefaultAppState = {
  available: false,
  video: { types: 0, ours: 0 },
  audio: { types: 0, ours: 0 },
  allVideo: false,
  saved: 0,
};

const NOT_HERE = 'the default app is set in the system settings here';

export function defaultAppState(): Promise<DefaultAppState> {
  return call('defaultApps.state', async () => {
    const state = (await optional.defaultAppState?.()) as DefaultAppState | undefined;
    return state ?? NONE;
  });
}

/** One result per type (a type that was the player's already is `ok`). Rejected on Windows and in a development build. */
export function setDefaultApp(arg: { audio: boolean }): Promise<DefaultAppResult[]> {
  return call('defaultApps.set', async () => {
    if (!optional.defaultAppSet) throw NOT_HERE;
    const answer = (await optional.defaultAppSet(!!arg.audio)) as { results: DefaultAppResult[] };
    return answer.results;
  });
}

/** Every type the player took goes back to the application it had, where it is still the player's. One result per type. */
export function restoreDefaultApp(): Promise<DefaultAppResult[]> {
  return call('defaultApps.restore', async () => {
    if (!optional.defaultAppRestore) throw NOT_HERE;
    const answer = (await optional.defaultAppRestore()) as { results: DefaultAppResult[] };
    return answer.results;
  });
}

/** The player's name in `RegisteredApplications` (`REGISTERED_NAME` in `src/file_types.rs`). */
export const DEFAULT_APPS_NAME = 'Frame Player 2';

/**
 * Windows: Settings → Default apps, on the player's own page. `registeredAppUser` because the registration is
 * per user; Windows before 11 22H2 with its 2023-04 update opens the list of apps instead.
 */
export function defaultAppsSettingsUrl(): string {
  return `ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(DEFAULT_APPS_NAME)}`;
}
