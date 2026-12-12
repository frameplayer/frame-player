/// What an additional window changed, kept: its settings and its watch history.
///
/// A window opened by another is a process with a copy of the storage (`$host/new-window`), and
/// the copy goes with the window. What the viewer does there is not lost with it: this module
/// tells apart what changed since the copy and hands it to the first player, the one process that
/// writes the storage file (two would write it over each other); with no first player running, the
/// host writes it into that file (`src/guest_save.rs`).
///
/// **A change is a key, or the entries of one.** Most stores are a JSON object under one key (the
/// positions by file, the titles, a set of preferences), and two windows change different entries
/// of it: what is sent is the entries that changed and those removed, and the rest stays as the
/// first player has it. Anything else (a string, a list) is sent whole.
///
/// **The first player's memory is not told.** It takes a changed setting into its storage, so the
/// next start has it; a window already open goes on with what it read at its own start. Each
/// module writes only its own key, so nothing it writes later takes a guest's change back, save a
/// change to the same setting, where the later one stands. The exceptions are what the first
/// player re-reads here because being stale would be wrong, not just old: the history's rules
/// (a folder excluded in the other window is excluded at once) and the list of what was watched.
import { saveGuestChanges, takeGuestChanges } from '$host/new-window';
import { history, keepsGuestEntry, loadHistoryPrefs, loadRecent } from './history.svelte';

/** A changed key: its new value (`null`: removed), or the entries changed in it and those removed. */
export type Change = { k: string; v: string | null } | { k: string; e: Record<string, unknown>; r: string[] };

/**
 * What a window keeps to itself: where it stands, what it was about to restore, and what happens
 * once per player and is the first player's to record (onboarding, the import, the default app,
 * the version last seen, the announcements read).
 */
const OWN = new Set([
  'frameplayer.window',
  'frameplayer.resume',
  'frameplayer.onboardingDone',
  'frameplayer.onboardingResume',
  'frameplayer.importPending',
  'frameplayer.imported',
  'frameplayer.handler',
  'frameplayer.last-seen-version',
  'frameplayer.announce',
  'fp.newWindow',
]);

const HISTORY_PREFS = 'frameplayer.history';

function objectOf(raw: string | undefined): Record<string, unknown> | null {
  if (raw === undefined) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The storage as it is: every key and its value. */
export function snapshot(storage: Storage = localStorage): Map<string, string> {
  const all = new Map<string, string>();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    const value = key === null ? null : storage.getItem(key);
    if (key !== null && value !== null) all.set(key, value);
  }
  return all;
}

/** What differs in `now` from `before`, for the keys that are shared. */
export function changesBetween(before: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): Change[] {
  const changes: Change[] = [];
  for (const key of new Set([...before.keys(), ...now.keys()])) {
    if (OWN.has(key)) continue;
    const was = before.get(key);
    const is = now.get(key);
    if (was === is) continue;
    if (is === undefined) {
      changes.push({ k: key, v: null });
      continue;
    }
    const old = objectOf(was);
    const next = objectOf(is);
    if (!old || !next) {
      changes.push({ k: key, v: is });
      continue;
    }
    const e: Record<string, unknown> = {};
    for (const [id, entry] of Object.entries(next)) {
      if (!(id in old) || JSON.stringify(old[id]) !== JSON.stringify(entry)) e[id] = entry;
    }
    const r = Object.keys(old).filter((id) => !(id in next));
    // Written again the same: nothing to say.
    if (Object.keys(e).length || r.length) changes.push({ k: key, e, r });
  }
  return changes;
}

/**
 * One change written into `storage`. `keeps(key, id)` is this player's say on an entry (its
 * history's rules, which may be newer than the guest's copy of them); a change to a whole key asks
 * with an empty id. Whether anything was written.
 */
export function applyChange(storage: Storage, change: Change, keeps: (key: string, id: string) => boolean): boolean {
  if (OWN.has(change.k)) return false;
  if ('e' in change) {
    const map = objectOf(storage.getItem(change.k) ?? undefined) ?? {};
    let touched = false;
    for (const [id, entry] of Object.entries(change.e ?? {})) {
      if (!keeps(change.k, id)) continue;
      map[id] = entry;
      touched = true;
    }
    for (const id of change.r ?? []) {
      if (!(id in map)) continue;
      delete map[id];
      touched = true;
    }
    if (touched) storage.setItem(change.k, JSON.stringify(map));
    return touched;
  }
  if (change.v === null) {
    storage.removeItem(change.k);
    return true;
  }
  if (typeof change.v !== 'string' || !keeps(change.k, '')) return false;
  storage.setItem(change.k, change.v);
  return true;
}

// ---- The first player: what its guests hand over ---------------------------

/** Writes what this player's guests changed into its storage. Called when the host announces a batch. */
export function keepGuestChanges(): void {
  const touched = new Set<string>();
  for (const batch of takeGuestChanges()) {
    let changes: unknown;
    try {
      changes = JSON.parse(batch);
    } catch {
      continue;
    }
    if (!Array.isArray(changes)) continue;
    for (const change of changes as Change[]) {
      if (!change || typeof change.k !== 'string') continue;
      try {
        // The rules first, when they are in the batch: what follows is judged by them.
        if (applyChange(localStorage, change, keepsGuestEntry)) touched.add(change.k);
        if (change.k === HISTORY_PREFS) loadHistoryPrefs();
      } catch {
        // Storage that refuses a write refuses the guest's as it would this window's own.
      }
    }
  }
  // What was watched in the other window is on the start screen of this one.
  if ([...touched].some((key) => key !== HISTORY_PREFS) && history.prefs.enabled) void loadRecent();
}

// ---- A guest: what it hands over --------------------------------------------

/** How long after a write the changes are sent: a run of writes (a slider dragged) goes as one. */
const SOON = 1000;
/** Where a write cannot be seen as it happens, how often the storage is looked through. */
const LOOK = 3000;

let baseline: Map<string, string> | null = null;

/**
 * Sends what changed since the last time, now. Whether there is nothing left unsent. Synchronous,
 * the host's call included: it is also the last thing a closing window does.
 */
export function sendGuestChanges(): boolean {
  if (!baseline) return true;
  const now = snapshot();
  const changes = changesBetween(baseline, now);
  if (!changes.length) return true;
  // Sent or not is the host's answer: what was not taken is sent with the next change.
  if (!saveGuestChanges(JSON.stringify(changes))) return false;
  baseline = now;
  return true;
}

/**
 * A guest window starts telling the first player what it changes. The storage is watched through
 * its own `setItem` and `removeItem` where they can be wrapped, and looked through on a timer
 * where they cannot. Returns what stops it.
 */
export function startGuestSaving(): () => void {
  baseline = snapshot();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      // Not taken (the first player is busy starting, the file is locked): again in a while.
      if (!sendGuestChanges()) soon();
    }, SOON);
  };
  const restore = watchWrites(soon);
  const look = restore ? undefined : setInterval(() => void sendGuestChanges(), LOOK);
  return () => {
    restore?.();
    if (look !== undefined) clearInterval(look);
    if (timer !== undefined) clearTimeout(timer);
    sendGuestChanges();
    baseline = null;
  };
}

/** Calls `wrote` after each write to the storage. `null` where the storage's methods cannot be wrapped. */
function watchWrites(wrote: () => void): (() => void) | null {
  const storage = localStorage as Storage & Record<'setItem' | 'removeItem' | 'clear', (...args: never[]) => void>;
  const names = ['setItem', 'removeItem', 'clear'] as const;
  const own = names.map((name) => Object.getOwnPropertyDescriptor(storage, name));
  let seen = false;
  try {
    for (const name of names) {
      const inner = storage[name] as (...args: unknown[]) => void;
      Object.defineProperty(storage, name, {
        configurable: true,
        writable: true,
        value(...args: unknown[]) {
          inner.apply(storage, args);
          seen = true;
          wrote();
        },
      });
    }
    // Wrapped in name only is not wrapped: a removal that changes nothing shows which it is.
    storage.removeItem('fp.guestSaveProbe' as never);
  } catch {
    seen = false;
  }
  const restore = () => {
    names.forEach((name, i) => {
      try {
        const was = own[i];
        if (was) Object.defineProperty(storage, name, was);
        else delete (storage as unknown as Record<string, unknown>)[name];
      } catch {
        // left wrapped: the wrapper calls through
      }
    });
  };
  if (seen) return restore;
  restore();
  return null;
}
