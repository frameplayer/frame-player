/**
 * The daily activity report (ROADMAP-v2 V2-25): when the player says it was used, and what the viewer
 * is told of it. What is sent and how is the host's (`src/activity.rs`); this side decides when.
 *
 * Three rules:
 *
 * - **Nothing is sent before the viewer was told.** The home screen shows a note with its switch
 *   (StartScreen.svelte) once; the report begins when the note has been answered, or passed: the home
 *   screen left for a film, or the player started again after showing it.
 * - **In use means in front of somebody.** The window has the focus, at the start, when it gets it,
 *   or at the hourly look that a window left open over midnight needs. A player in the background or
 *   the tray is not being used, whatever it downloads.
 * - **Off means no request**, from the moment of the press: the host is told as well (`activityAllow`).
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

/// What the viewer knows: nothing, the note is or was on screen, or it was answered or passed.
export type Told = 'no' | 'shown' | 'yes';

export interface Stored {
  on: boolean;
  told: Told;
  /// First started by a version that counts: a new installation, not one updated into this.
  fresh: boolean;
}

/** The record as it was kept; `usedBefore`: this player had run before the first version that counts. */
export function readStored(raw: string | null, usedBefore: boolean): Stored {
  let kept: Partial<Stored> | null = null;
  try {
    kept = JSON.parse(raw ?? 'null') as Partial<Stored> | null;
  } catch {
    // A broken record is read as one that was never told, so nothing is sent on its word.
  }
  if (!kept || typeof kept !== 'object') return { on: true, told: 'no', fresh: raw === null && !usedBefore };
  const told: Told = kept.told === 'yes' || kept.told === 'shown' ? kept.told : 'no';
  // Shown in a run before this one, and left as it was.
  return { on: kept.on !== false, told: told === 'shown' ? 'yes' : told, fresh: kept.fresh === true };
}

class Activity {
  /// The record has been read (`loadActivity`). The home screen is mounted before that at a start, and
  /// what it says then must neither be drawn nor written over the record.
  ready = $state(false);
  on = $state(true);
  told = $state<Told>('no');
  /// The last report as it was sent, for the settings.
  last = $state.raw<ActivityReport | null>(null);
}

export const activity = new Activity();

let fresh = false;

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ on: activity.on, told: activity.told, fresh } satisfies Stored));
  } catch {
    // The note is shown again at the next start.
  }
}

/// What every version before this one left behind: the version it was (`whats-new.svelte.ts`), or an
/// onboarding that was finished.
const TRACES = ['frameplayer.last-seen-version', 'frameplayer.onboardingDone'];

/** Before the window is shown, and before this start leaves traces of its own. */
export function loadActivity() {
  activity.ready = true;
  let raw: string | null = null;
  let usedBefore = true;
  try {
    raw = localStorage.getItem(STORE_KEY);
    usedBefore = TRACES.some((key) => localStorage.getItem(key) !== null);
  } catch {
    // A storage that cannot be read cannot keep an "off" either: nothing is sent from here.
    activity.on = false;
    activity.told = 'yes';
    return;
  }
  const stored = readStored(raw, usedBefore);
  activity.on = stored.on;
  activity.told = stored.told;
  fresh = stored.fresh;
  if (isGuestWindow) return;
  save();
  tellHost();
}

/// The host's copy of the rules: it holds back a report it was already handed, and writes down the day
/// of a new installation at its first start.
function tellHost() {
  if (!isGuestWindow) void activityAllow({ on: activity.on && activity.told === 'yes', fresh }).catch(() => {});
}

/** The home screen's note is due: once, and never in a window another player opened. */
export const activityNoteDue = (): boolean => activity.ready && !isGuestWindow && activity.told !== 'yes';

/// How long the note has to be in front of the viewer before it counts as shown. The home screen is
/// also mounted for a moment under a start that goes elsewhere: onboarding, a film, a restored window.
export const NOTE_SEEN_MS = 2000;

/** The home screen is up with the note on it. Returns what ends the wait when the screen goes first. */
export function watchNote(): () => void {
  if (activity.told !== 'no' || isGuestWindow) return () => {};
  let seen = 0;
  const step = 250;
  const timer = setInterval(() => {
    // In front: a window behind others, or minimised, shows nobody anything.
    if (activity.told !== 'no') clearInterval(timer);
    else if (activity.ready && document.hasFocus() && (seen += step) >= NOTE_SEEN_MS) {
      clearInterval(timer);
      activity.told = 'shown';
      save();
    }
  }, step);
  return () => clearInterval(timer);
}

/** The home screen is left: a note that was on it has been passed. */
export function notePassed() {
  if (activity.told === 'shown') noteDone();
}

/** The note was answered, by its button or by the settings' switch. */
export function noteDone(on = activity.on) {
  if (activity.told === 'yes' && activity.on === on) return;
  activity.told = 'yes';
  activity.on = on;
  save();
  tellHost();
  void report();
}

export async function loadLastReport() {
  activity.last = await activityLast().catch(() => null);
}

async function report() {
  if (isGuestWindow || !activity.on || activity.told !== 'yes') return;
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
