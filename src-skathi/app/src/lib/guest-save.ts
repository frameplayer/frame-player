/// What an additional window changed, kept: its settings and its watch history.
///
/// A window opened by another is a process with a copy of the storage (`$host/new-window`), and
/// the copy goes with the window. What the viewer does there is not lost with it: this module
/// tells apart what changed since the copy and hands it to the first player, the one process that
/// writes the storage file (two would write it over each other); when no player has that file
/// open, the host writes it there (`src/guest_save.rs`).
///
/// **A change is a key, or the entries of one.** Most stores are a JSON object under one key (the
/// positions by file, the titles, a set of preferences), and two windows change different entries
/// of it: what is sent is the entries that changed and those removed, and the rest stays as the
/// first player has it. Anything else (a string, a list) is sent whole.
///
/// **The history's rules are not a value, they are an act.** A folder excluded in an additional
/// window is excluded in the first player the way it is excluded there by hand: what is held
/// about its videos goes, there too. And two windows may each exclude a folder, so the list
/// travels as what was added and what was removed (`GuestHistoryRules`).
///
/// **The first player's memory is not told, and is kept from undoing it.** It takes a changed
/// setting into its storage, so the next start has it; a window already open goes on with what it
/// read at its own start. Such a window writes a set of preferences whole, from memory, when one
/// of them is changed in it, and would put the old value back over the guest's: so what a guest
/// changed is held here beside the value this window still believes in, and put back after each
/// of this window's own writes that left that value as it was (`reassert`). A setting changed in
/// both windows is the later change's.
import { APPEARANCE_KEY } from './appearance';
import { PLAYLISTS_KEY } from './queue-items';
import {
  noteGuestWatch,
  saveGuestChanges,
  saveGuestChangesNow,
  takeGuestChanges,
} from '$host/new-window';
import {
  adoptGuestHistoryRules,
  history,
  historyListKeys,
  identifiedStoreKeys,
  keepsGuestEntry,
  screenGuestValue,
  loadRecent,
  recentStores,
  type GuestHistoryRules,
} from './history.svelte';

/**
 * A changed key: its new value (`null`: removed), the entries changed in it and those removed (`o`: the
 * changed ones go last, in their order), or
 * (the history's rules) what was added to them, removed and set.
 */
export type Change =
  | { k: string; v: string | null }
  | { k: string; e: Record<string, unknown>; r: string[]; o?: true }
  | { k: string; p: GuestHistoryRules };

/**
 * What a window hands over at once: its changes, which keys are stores about videos, and which are
 * lists of what was watched that have no video to be judged by and are kept only while the
 * history is on.
 */
export type Batch = {
  /** Counted by the window: the host never hands over an older batch after a newer one. */
  n: number;
  stores: string[];
  lists: string[];
  recent: { keys: string[]; cleared: string };
  changes: Change[];
};

/**
 * What a window keeps to itself: where it stands, what it was about to restore, and what happens
 * once per player and is the first player's to record (onboarding, the import, the default app,
 * the version last seen, the announcements read, the activity report).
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
  'frameplayer.activity',
  'fp.newWindow',
  // The torrents' folder this player last learned, and its mark of a purge to run at start: each
  // is about this player's own host and storage (privacy.ts, history.svelte.ts).
  'frameplayer.torrentRoot',
  'frameplayer.privacyPurge',
]);

const HISTORY_RULES = 'frameplayer.history';

/**
 * Objects whose order is part of what they say: the look's picks are kept in the order they were made, and
 * the last one wins (appearance.ts). Theirs travel as the entries made or made again since, in order, and go
 * in after what the other window has (`o`).
 */
const ORDERED = new Set([APPEARANCE_KEY]);

/** The entries of `next` from the first one that is not where `old` had it, or is another value. */
function madeSince(old: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const before = Object.keys(old);
  const all = Object.entries(next);
  let last = -1;
  let from = 0;
  for (; from < all.length; from++) {
    const [id, entry] = all[from];
    const at = before.indexOf(id);
    if (at <= last || JSON.stringify(old[id]) !== JSON.stringify(entry)) break;
    last = at;
  }
  return Object.fromEntries(all.slice(from));
}

function objectOf(raw: string | null | undefined): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const folders = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((dir): dir is string => typeof dir === 'string') : [];

/** How the history's rules in `is` differ from those in `was`, or null when they do not. */
function rulesChanged(was: string | undefined, is: string | undefined): GuestHistoryRules | null {
  const old = objectOf(was) ?? {};
  const next = objectOf(is) ?? {};
  const before = folders(old.excluded);
  const after = folders(next.excluded);
  const allowedBefore = folders(old.allowed);
  const allowedAfter = folders(next.allowed);
  const set: GuestHistoryRules['set'] = {};
  for (const field of ['enabled', 'linkPosters', 'seenLimit', 'allowLinks'] as const) {
    if (field in next && next[field] !== old[field]) (set as Record<string, unknown>)[field] = next[field];
  }
  const rules: GuestHistoryRules = { add: after.filter((dir) => !before.includes(dir)), del: before.filter((dir) => !after.includes(dir)), set };
  // The allowed folders only when they changed, so a change of anything else reads as it always has.
  const allowAdd = allowedAfter.filter((dir) => !allowedBefore.includes(dir));
  const allowDel = allowedBefore.filter((dir) => !allowedAfter.includes(dir));
  if (allowAdd.length) rules.allowAdd = allowAdd;
  if (allowDel.length) rules.allowDel = allowDel;
  const changed = rules.add.length || rules.del.length || allowAdd.length || allowDel.length || Object.keys(set).length;
  return changed ? rules : null;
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
    if (key === HISTORY_RULES) {
      const p = rulesChanged(was, is);
      if (p) changes.push({ k: key, p });
      continue;
    }
    if (is === undefined) {
      changes.push({ k: key, v: null });
      continue;
    }
    const next = objectOf(is);
    if (!next) {
      changes.push({ k: key, v: is });
      continue;
    }
    // A store that was something else before (a list of an older version, made a map by its
    // first write) is still its entries: each is then judged by the first player's rules, which a
    // value handed over whole would go round.
    const old = objectOf(was) ?? {};
    const ordered = ORDERED.has(key);
    const e: Record<string, unknown> = ordered ? madeSince(old, next) : {};
    for (const [id, entry] of ordered ? [] : Object.entries(next)) {
      if (!(id in old) || JSON.stringify(old[id]) !== JSON.stringify(entry)) e[id] = entry;
    }
    const r = Object.keys(old).filter((id) => !(id in next));
    // Written again the same: nothing to say.
    if (Object.keys(e).length || r.length) changes.push(ordered ? { k: key, e, r, o: true } : { k: key, e, r });
  }
  return changes;
}

/**
 * One change to a key or to its entries written into `storage` (the history's rules are not
 * written, they are adopted: `keepGuestChanges`). `keeps(key, id, entry)` is this player's say on
 * an entry, by its history's rules, which may be newer than the guest's copy of them; a change to
 * a whole key asks with an empty id. Whether anything was written.
 */
export function applyChange(
  storage: Storage,
  change: Change,
  keeps: (key: string, id: string, entry?: unknown) => boolean,
  screen: (key: string, value: string) => string = (_key, value) => value,
): boolean {
  if (OWN.has(change.k) || 'p' in change) return false;
  if ('e' in change) {
    const map = objectOf(storage.getItem(change.k)) ?? {};
    let touched = false;
    for (const [id, entry] of Object.entries(change.e ?? {})) {
      if (!keeps(change.k, id, entry)) continue;
      if (change.o) delete map[id];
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
  storage.setItem(change.k, screen(change.k, change.v));
  return true;
}

// ---- What a guest changed, against this window's memory ---------------------

/** A value a guest set, and the one this window's memory still has (`undefined`: none). JSON for an entry, the raw string for a key. */
type Held = { stale: string | undefined; value: string | undefined; unsaid?: boolean };
type HeldKey = { whole?: Held; entries: Map<string, Held> };

/**
 * What guests changed in a store of this window, key by key, for as long as this window may still
 * write the value it had before. Exported for its test.
 */
export class GuestValues {
  private held = new Map<string, HeldKey>();

  /** A change was written over `before`, the key's value until then. */
  note(change: Change, before: string | null): void {
    if ('p' in change) return;
    const key = this.held.get(change.k) ?? { entries: new Map<string, Held>() };
    this.held.set(change.k, key);
    if (!('e' in change)) {
      // The oldest value is the one this window's memory has, however many changes follow.
      key.whole = { stale: key.whole ? key.whole.stale : (before ?? undefined), value: change.v ?? undefined };
      key.entries.clear();
      return;
    }
    const old = objectOf(before) ?? {};
    const hold = (id: string, value: string | undefined) => {
      const had = key.entries.get(id);
      const stale = had ? had.stale : id in old ? JSON.stringify(old[id]) : undefined;
      // Not in the storage is not "nothing in this window's memory": a setting nobody changed
      // is its default there, and is written with the others the first time one of them changes.
      key.entries.set(id, { stale, value, unsaid: had ? had.unsaid : !(id in old) });
    };
    for (const [id, entry] of Object.entries(change.e ?? {})) hold(id, JSON.stringify(entry));
    for (const id of change.r ?? []) hold(id, undefined);
  }

  /**
   * This window wrote `key`. Where it wrote back the value it had before a guest's change, the
   * guest's stands again; where it wrote another, that is a change of its own, and the later one.
   * The value to store in place of what was written, `null` to remove the key, or `undefined`
   * when what was written stands.
   */
  /**
   * What was put back for `key` was screened to `value` (`screenGuestValue`): that is what is held
   * from here on, so a later putting back cannot bring in what the screening took out, even once
   * the rules would let it through again.
   */
  settle(key: string, value: string): void {
    const whole = this.held.get(key)?.whole;
    if (whole) whole.value = value;
  }

  reassert(key: string, written: string | null): string | null | undefined {
    const held = this.held.get(key);
    if (!held) return undefined;
    if (held.whole) {
      const { stale, value } = held.whole;
      const now = written ?? undefined;
      if (now === stale) return value ?? null;
      // Another value, or the guest's own written from this window: either way its memory has
      // moved on, so the stale value written later is a change of its own, not a rewrite.
      this.held.delete(key);
      return undefined;
    }
    const map = objectOf(written);
    if (!map) {
      this.held.delete(key);
      return undefined;
    }
    let restored = false;
    for (const [id, entry] of held.entries) {
      const { stale, value } = entry;
      const now = id in map ? JSON.stringify(map[id]) : undefined;
      if (now === value) {
        held.entries.delete(id);
        continue;
      }
      if (entry.unsaid && now !== undefined) {
        // The first time this window writes an entry the storage did not have: what it writes
        // is what its memory had all along (a default), not a change, and is the stale value
        // from here on.
        entry.stale = now;
        entry.unsaid = false;
      } else if (now !== stale) {
        held.entries.delete(id);
        continue;
      }
      if (value === undefined) delete map[id];
      else map[id] = JSON.parse(value);
      restored = true;
    }
    if (!held.entries.size) this.held.delete(key);
    return restored ? JSON.stringify(map) : undefined;
  }
}

// ---- The first player: what its guests hand over ---------------------------

const guestValues = new GuestValues();
/** This window's own writes are watched once a guest has changed something. */
let guarding = false;
/** A write of this module's own: a guest's change going in, or one put back. */
let ours = false;
let keeping: Promise<void> = Promise.resolve();

function guard(): void {
  if (guarding) return;
  guarding = true;
  watchWrites((name, key) => {
    if (ours || name === 'clear' || typeof key !== 'string') return;
    const held = guestValues.reassert(key, name === 'removeItem' ? null : localStorage.getItem(key));
    if (held === undefined) return;
    // Screened again, by the rules as they are now: a list held since may have become private.
    const stands = held === null ? null : screenGuestValue(key, held);
    if (stands !== null && stands !== held) guestValues.settle(key, stands);
    ours = true;
    try {
      if (stands === null) localStorage.removeItem(key);
      else localStorage.setItem(key, stands);
    } catch {
      // Storage that refuses this refused the write before it too.
    } finally {
      ours = false;
    }
  });
}

/** Writes what this player's guests changed into its storage. Called when the host announces a batch. */
export function keepGuestChanges(): Promise<void> {
  const batches = takeGuestChanges();
  if (!batches.length) return keeping;
  // One batch after another: the rules of one are adopted before the next is judged by them.
  keeping = keeping.then(async () => {
    for (const raw of batches) {
      try {
        await keepBatch(JSON.parse(raw) as Batch);
      } catch (e) {
        console.warn('a window\'s changes were not kept:', e);
      }
    }
  });
  return keeping;
}

async function keepBatch(batch: Batch): Promise<void> {
  const changes = Array.isArray(batch?.changes) ? batch.changes.filter((c) => c && typeof c.k === 'string') : [];
  const stores = new Set(identifiedStoreKeys());
  // The rules first: what else is in the batch is judged by them as they then are.
  for (const change of changes) {
    if ('p' in change && change.k === HISTORY_RULES && change.p) await adoptGuestHistoryRules(change.p);
  }
  let watched = false;
  for (const change of changes) {
    const before = localStorage.getItem(change.k);
    ours = true;
    let written = false;
    try {
      written = applyChange(localStorage, change, keepsGuestEntry, screenGuestValue);
    } catch {
      // Storage that refuses a write refuses the guest's as it would this window's own.
    } finally {
      ours = false;
    }
    if (!written) continue;
    // The saved playlists are read from the storage at each question too. Held, a list renamed there and back
    // here would read as this window's old copy of it, and be renamed again.
    if (stores.has(change.k) || change.k === PLAYLISTS_KEY) {
      watched = true;
      continue;
    }
    // A store about videos is read from the storage each time it is written; anything else this
    // window may hold in memory, and write back. A whole value is held as it was written, which
    // for a list of what was watched is the list as this player's rules screened it: the guest's
    // own copy put back later would bring in what they refused (`screenGuestValue`).
    const held = 'v' in change && typeof change.v === 'string' ? { ...change, v: localStorage.getItem(change.k) } : change;
    guestValues.note(held, before);
    guard();
  }
  // What was watched in the other window is on the start screen of this one, and what is read from
  // the stores on screen (a torrent's film) is read again (`history.stores`), whatever the window
  // wrote or erased there.
  if (watched) history.stores++;
  if (watched && history.prefs.enabled) void loadRecent();
}

// ---- A guest: what it hands over --------------------------------------------

/** How long after a write the changes are sent: a run of writes (a slider dragged) goes as one. */
const SOON = 1000;
/** Where a write cannot be seen as it happens, how often the storage is looked through. */
const LOOK = 3000;

let baseline: Map<string, string> | null = null;
let sending = false;
/**
 * What the first player may have besides the baseline: the storage as each send carried it that
 * is under way, or that was not answered and may have arrived all the same. One stays here until
 * a send that was worked out against it is answered.
 */
let perhaps: Map<string, string>[] = [];
/** More unanswered sends than this are a first player that is not there; the oldest are let go. */
const PERHAPS = 8;

/**
 * What to send so the first player has `now`, when it has `sure` and may also have any of
 * `perhaps`: a value changed and changed back while a send was under way differs from nothing in
 * `sure`, and would be left there as the send carried it. Exported for its test.
 */
export function changesFromEither(
  sure: ReadonlyMap<string, string>,
  perhaps: readonly ReadonlyMap<string, string>[],
  now: ReadonlyMap<string, string>,
): Change[] {
  const changes = changesBetween(sure, now);
  for (const maybe of perhaps) {
    for (const other of changesBetween(maybe, now)) {
      const at = changes.findIndex((change) => change.k === other.k);
      const same = at < 0 ? undefined : changes[at];
      if (!same) changes.push(other);
      else if ('e' in same && 'e' in other) {
        const r = [...new Set([...same.r, ...other.r])];
        // Each of two ordered ones is the end of the same object: the longer has the other in it.
        changes[at] = same.o
          ? { ...same, e: Object.keys(other.e).length > Object.keys(same.e).length ? other.e : same.e, r }
          : { k: same.k, e: { ...other.e, ...same.e }, r };
      } else if ('p' in same && 'p' in other) {
        // A folder one of them has excluded and `now` has not is removed, whichever had it.
        const p: GuestHistoryRules = {
          add: [...new Set([...same.p.add, ...other.p.add])],
          del: [...new Set([...same.p.del, ...other.p.del])],
          set: { ...other.p.set, ...same.p.set },
        };
        const allowAdd = [...new Set([...(same.p.allowAdd ?? []), ...(other.p.allowAdd ?? [])])];
        const allowDel = [...new Set([...(same.p.allowDel ?? []), ...(other.p.allowDel ?? [])])];
        if (allowAdd.length) p.allowAdd = allowAdd;
        if (allowDel.length) p.allowDel = allowDel;
        changes[at] = { k: same.k, p };
      }
    }
  }
  return changes;
}

let batches = 0;

type Unsent = { now: Map<string, string>; covers: Map<string, string>[]; batch: string };

function unsent(): Unsent | null {
  if (!baseline) return null;
  const now = snapshot();
  const changes = changesFromEither(baseline, perhaps, now);
  if (!changes.length) return null;
  const batch = { n: ++batches, stores: identifiedStoreKeys(), lists: historyListKeys(), recent: recentStores(), changes } satisfies Batch;
  return { now, covers: [...perhaps], batch: JSON.stringify(batch) };
}

/** A send was answered: the first player has `sent.now`, whatever it had of what the send covered. */
function answered(sent: Unsent): void {
  baseline = sent.now;
  perhaps = perhaps.filter((maybe) => maybe !== sent.now && !sent.covers.includes(maybe));
}

/** Sends what changed since the last time. Whether nothing is left unsent; one send at a time. */
async function sendGuestChanges(): Promise<boolean> {
  if (sending) return false;
  const next = unsent();
  if (!next) return true;
  sending = true;
  // Sent or not is the host's answer: what was not taken is sent with the next change, and what
  // this send carried stays in `perhaps`, since an answer that did not come is not a batch that
  // did not. Not twice the same (a first player that does not listen is asked again and again).
  const last = perhaps.at(-1);
  if (!last || changesBetween(last, next.now).length) perhaps = [...perhaps.slice(1 - PERHAPS), next.now];
  try {
    if (!(await saveGuestChanges(next.batch))) return false;
    // Unless the window closed meanwhile and sent it all (`sendGuestChangesNow`).
    if (baseline) answered(next);
  } finally {
    sending = false;
  }
  // What was written during the wait is not in what was sent.
  return unsent() === null;
}

/**
 * The same, now, as the window closes: the host's call is answered before this returns. A send
 * under way is not waited for; what it carries is sent again, and written twice is written once.
 */
export function sendGuestChangesNow(): void {
  const next = unsent();
  if (next && saveGuestChangesNow(next.batch)) answered(next);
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
      // Not taken (the first player is starting), or written to meanwhile: again in a while.
      void sendGuestChanges().then((sent) => {
        if (!sent && baseline) soon();
      });
    }, SOON);
  };
  const restore = watchWrites(soon);
  // Which of the two it is shows in a run's `calls`.
  noteGuestWatch(restore !== undefined);
  const look = restore ? undefined : setInterval(() => void sendGuestChanges(), LOOK);
  return () => {
    restore?.();
    if (look !== undefined) clearInterval(look);
    if (timer !== undefined) clearTimeout(timer);
    sendGuestChangesNow();
    baseline = null;
  };
}

/**
 * Calls `wrote` after each write to the storage, with the method's name and the key. `null`
 * where the storage's methods cannot be wrapped.
 */
function watchWrites(wrote: (name: 'setItem' | 'removeItem' | 'clear', key: unknown) => void): (() => void) | null {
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
          wrote(name, args[0]);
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
