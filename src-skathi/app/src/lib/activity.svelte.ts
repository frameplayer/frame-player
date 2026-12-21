/**
 * The daily activity report (ROADMAP-v2 V2-25): when the player says it was used. What is sent and
 * how is the host's (`src/activity.rs`); this side decides when.
 *
 * Two rules:
 *
 * - **In use means in front of somebody.** The window has the focus, at the start, when it gets it,
 *   or at the hourly look that a window left open over midnight needs. A player in the background or
 *   the tray is not being used, whatever it downloads.
 * - **Off means no request**, from the moment of the press: the host is told as well (`activityAllow`).
 *
 * The report is on from the first start; the switch, and the last report exactly as it went, are in
 * Settings → About. The home screen once carried a note about it, and gave it up for room (2.0.0-beta.117).
 *
 * A window another player opened is the same installation: it neither asks nor reports.
 */

import { getVersion } from '$host/app';
import { activityAllow, activityLast, activitySeen, type ActivityReport } from '$host/catalog';
import { isGuestWindow } from '$host/new-window';
import { mainWindow } from '$host/window';

export const STORE_KEY = 'frameplayer.activity';

/// How often a window that stays in front looks whether the day has changed.
const LOOK_EVERY_MS = 3600 * 1000;

export interface Stored {
  on: boolean;
  /// First started by a version that counts: a new installation, not one updated into this.
  fresh: boolean;
}

/** The record as it was kept; `usedBefore`: this player had run before the first version that counts. */
export function readStored(raw: string | null, usedBefore: boolean): Stored {
  let kept: Partial<Stored> | null = null;
  try {
    kept = JSON.parse(raw ?? 'null') as Partial<Stored> | null;
  } catch {
    // A broken record is read as none: the report is on, as it is from the first start.
  }
  if (!kept || typeof kept !== 'object') return { on: true, fresh: raw === null && !usedBefore };
  return { on: kept.on !== false, fresh: kept.fresh === true };
}

class Activity {
  on = $state(true);
  /// The last report as it was sent, for the settings.
  last = $state.raw<ActivityReport | null>(null);
}

export const activity = new Activity();

let fresh = false;

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ on: activity.on, fresh } satisfies Stored));
  } catch {
    // Kept for this run: the host has been told (`tellHost`), which is what holds a report back.
  }
}

/// What every version before this one left behind: the version it was (`whats-new.svelte.ts`), or an
/// onboarding that was finished.
const TRACES = ['frameplayer.last-seen-version', 'frameplayer.onboardingDone'];

/** Before the window is shown, and before this start leaves traces of its own. */
export function loadActivity() {
  let raw: string | null = null;
  let usedBefore = true;
  try {
    raw = localStorage.getItem(STORE_KEY);
    usedBefore = TRACES.some((key) => localStorage.getItem(key) !== null);
  } catch {
    // A storage that cannot be read cannot keep an "off" either: nothing is sent from here.
    activity.on = false;
    return;
  }
  const stored = readStored(raw, usedBefore);
  activity.on = stored.on;
  fresh = stored.fresh;
  if (isGuestWindow) return;
  save();
  tellHost();
}

/// The host's copy of the rules: it holds back a report it was already handed, and writes down the day
/// of a new installation at its first start.
function tellHost() {
  if (!isGuestWindow) void activityAllow({ on: activity.on, fresh }).catch(() => {});
}

/** The settings' switch. */
export function setActivity(on: boolean) {
  if (activity.on === on) return;
  activity.on = on;
  save();
  tellHost();
  void report();
}

export async function loadLastReport() {
  activity.last = await activityLast().catch(() => null);
}

async function report() {
  if (isGuestWindow || !activity.on) return;
  const focused = await mainWindow.isFocused().catch(() => false);
  const version = focused ? await getVersion().catch(() => '') : '';
  // Asked again after the waits: the switch may have been pressed meanwhile.
  if (!version || !activity.on) return;
  const last = await activitySeen({ version }).catch(() => null);
  if (last) activity.last = last;
}

/** Once at the start (boot.ts). Returns what ends it. */
export function watchActivity(): () => void {
  if (isGuestWindow) return () => {};
  void report();
  const off = mainWindow.onFocusChanged((focused) => {
    if (focused) void report();
  });
  const every = setInterval(() => void report(), LOOK_EVERY_MS);
  return () => {
    off();
    clearInterval(every);
  };
}
