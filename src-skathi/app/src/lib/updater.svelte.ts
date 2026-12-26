/**
 * The update, as the title bar's button shows it: "Update 2.0.0-beta.N", then its download, then "Restart to
 * update". The host does the work (`src-skathi/src/update.rs`, through `$host/updater`) and checks the feed's
 * signature.
 *
 * The download and the restart are two: a film keeps playing while the update downloads. The resume snapshot is
 * written just before the restart. A copy macOS cannot let replace itself (run from the disk image, or translocated
 * by Gatekeeper) is still told that an update exists, and the button says to move the player to Applications.
 */

import { costlyConnection, onConnectionBetter } from '$host/network';
import { type UpdateState, downloading, updateApply, updateCheck, updateDownload, updateState } from '$host/updater';

import { t } from './i18n.svelte';
import { dropResumeSnapshot } from './history.svelte';
import { showOsd } from './osd.svelte';
import { keepPlaceForRestart } from './restart-place';

/** What the button announces: the version, and the notes for its tooltip. */
export interface Waiting {
  version: string;
  body?: string | null;
}

export interface Shown {
  available: Waiting | null;
  percent: number | null;
  /** Every byte is in; the host is patching and checking it. */
  preparing: boolean;
  ready: boolean;
}

/**
 * The host's state as the button shows it. A failed download leaves the release announced; a failed check announces
 * nothing.
 */
export function shown(s: UpdateState, before: Waiting | null): Shown {
  const waiting = s.version ? { version: s.version, body: s.notes } : null;
  switch (s.phase) {
    case 'available':
      return { available: waiting, percent: null, preparing: false, ready: false };
    case 'downloading':
      return { available: waiting ?? before, percent: s.percent ?? 0, preparing: false, ready: false };
    case 'preparing':
      return { available: waiting ?? before, percent: 100, preparing: true, ready: false };
    case 'ready':
      return { available: waiting ?? before, percent: null, preparing: false, ready: true };
    case 'failed':
      return { available: waiting ?? before, percent: null, preparing: false, ready: false };
    default:
      return { available: null, percent: null, preparing: false, ready: false };
  }
}

/** What decides whether a release found is downloaded without asking. */
export interface Quietly {
  /** Settings → About, "Download updates automatically". */
  auto: boolean;
  /** macOS: this copy cannot replace itself. */
  blocked: boolean;
  /** Windows: a portable copy. */
  portable: boolean;
  /** The OS says the connection is billed by use, roaming or over its limit. */
  costly: boolean;
}

/**
 * Whether a release found is downloaded in the background. Otherwise the button offers it and a press downloads it.
 */
export function quietDownload(q: Quietly): boolean {
  return q.auto && !q.blocked && !q.portable && !q.costly;
}

const AUTO_KEY = 'frameplayer.update-auto';

function readAuto(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== '0';
  } catch {
    return true;
  }
}

class Updater {
  /// Settings → About.
  auto = $state(readAuto());
  available = $state<Waiting | null>(null);
  percent = $state<number | null>(null);
  preparing = $state(false);
  ready = $state(false);
  /// macOS: why this copy cannot replace itself, or null.
  blocked = $state<string | null>(null);
  /// Windows: a portable copy.
  portable = $state(false);
  /// Settings → About: a check asked for by hand, and what the last one answered.
  checking = $state(false);
  checked = $state<CheckAnswer | null>(null);
}

export type CheckAnswer = 'latest' | 'found' | 'failed';

/** The answer of one check, as the settings row says it. */
export function checkAnswer(s: UpdateState | null, available: Waiting | null): CheckAnswer {
  // The feed was not read by this check. A release found earlier is still offered by its button.
  if (!s || s.phase === 'checking' || s.phase === 'failed') return 'failed';
  return available ? 'found' : 'latest';
}

export const updater = new Updater();

function take(s: UpdateState) {
  const next = shown(s, updater.available);
  updater.available = next.available;
  updater.percent = next.percent;
  updater.preparing = next.preparing;
  updater.ready = next.ready;
  updater.blocked = s.blocked;
  updater.portable = s.portable;
}

export function offered(): Waiting | null {
  return updater.available;
}

export function setAutoDownload(on: boolean) {
  updater.auto = on;
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0');
  } catch {
    // The choice holds for this run.
  }
  if (on) void checkForUpdate();
}

/// Ask the feed whether there is a newer release. While a download runs, or one is waiting for the restart, the
/// host answers with that state instead.
export async function checkForUpdate() {
  const s = await check();
  if (s) await downloadQuietly(s);
}

/// The check under way, shared by whoever asks meanwhile: a press gets that check's own answer, not a later state
/// of the host's.
let inFlight: Promise<UpdateState | null> | null = null;

/// Null when the host could not be asked.
function check(): Promise<UpdateState | null> {
  inFlight ??= (async () => {
    try {
      const s = await updateCheck();
      take(s);
      return s;
    } catch (e) {
      console.warn('update check failed:', e);
      return null;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** The settings row's button: a check now, answered on the row as soon as the feed is read. */
export async function checkNow() {
  if (updater.checking) return;
  updater.checking = true;
  updater.checked = null;
  let s: UpdateState | null = null;
  try {
    s = await waitChecked(await check());
    updater.checked = checkAnswer(s, updater.available);
  } finally {
    updater.checking = false;
  }
  if (s) await downloadQuietly(s);
}

/// How long a press waits for a check already under way (the one at launch) to end.
const CHECK_WAIT_MS = 30_000;

/// Should the host still answer `checking`, the press waits for that read to end.
async function waitChecked(s: UpdateState | null): Promise<UpdateState | null> {
  const until = Date.now() + CHECK_WAIT_MS;
  while (s?.phase === 'checking' && Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    try {
      s = await updateState();
    } catch {
      return null;
    }
  }
  if (s) take(s);
  return s;
}

async function downloadQuietly(s: UpdateState) {
  if (s.phase !== 'available' || updater.percent !== null) return;
  if (!quietDownload({ auto: updater.auto, blocked: !!s.blocked, portable: s.portable, costly: costlyConnection() })) return;
  try {
    const end = await follow(await updateDownload());
    // Failed: the next check, or the network coming back, tries again. The viewer asked for nothing, so nothing is
    // said.
    if (end.phase !== 'ready') console.warn('background update download failed:', end.error);
  } catch (e) {
    updater.percent = null;
    updater.preparing = false;
    console.warn('background update download failed:', e);
  }
}

/** How often the host's state is read while the download runs. */
const POLL_MS = 250;

/** Reads the host's state until the download ends, showing it as it goes. */
async function follow(s: UpdateState): Promise<UpdateState> {
  while (downloading(s)) {
    take(s);
    await new Promise((r) => setTimeout(r, POLL_MS));
    s = await updateState();
  }
  take(s);
  return s;
}

/** Checks again when the network comes back or stops being costly. Returns the unsubscribe. */
export function watchConnection(): () => void {
  return onConnectionBetter(() => void checkForUpdate());
}

/** The button: download what was found, or restart into what was downloaded. */
export async function installUpdate() {
  if (!offered() || updater.percent !== null) return;
  if (updater.blocked) {
    console.info('update: this copy cannot replace itself -', updater.blocked);
    showOsd(t('osd.update_move'));
    return;
  }
  if (updater.ready) return restartIntoUpdate();
  updater.percent = 0;
  try {
    const s = await follow(await updateDownload());
    if (s.phase !== 'ready') {
      console.warn('update download failed:', s.error);
      showOsd(t('osd.update_failed'));
    }
  } catch (e) {
    updater.percent = null;
    updater.preparing = false;
    showOsd(t('osd.update_failed'));
    console.warn('update download failed:', e);
  }
}

async function restartIntoUpdate() {
  try {
    // The new version opens this file at this place.
    keepPlaceForRestart();
    await updateApply();
  } catch (e) {
    // Do not leave the snapshot behind, or a later ordinary start would suddenly open a video.
    dropResumeSnapshot();
    showOsd(t('osd.update_failed'));
    console.warn('update failed:', e);
  }
}
