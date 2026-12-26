/**
 * The order of what undo can take back: seeks, and films opened over the one playing.
 *
 * Pure: no player, no clock, no storage. `undo-log.ts` says what happened, `undo.ts` carries an
 * entry out and moves it here.
 *
 * - An entry belongs to a source (`sourceId`), so a position is only ever given back to the file it
 *   was in. Entries of another file are stepped over, not applied.
 * - Moving an entry writes down where playback is at that moment, so the way back leads there and
 *   not to where the gesture once ended: undo at 55:00 a seek that landed at 50:00, and redo is 55:00.
 */

/** A gesture that moved the playhead. `run`: gestures of the same kind in quick succession are one entry. */
export interface SeekEntry {
  kind: 'seek';
  id: string;
  from: number;
  to: number;
  run: SeekRun | null;
  at: number;
}

/** A film opened over another. `P` is whatever it takes to open each again. */
export interface FilmEntry<P> {
  kind: 'film';
  from: P;
  to: P;
}

export type UndoEntry<P> = SeekEntry | FilmEntry<P>;
export type UndoDir = 'undo' | 'redo';

/** The gestures that come as a run: key and button steps, and wheel scrubs. */
export type SeekRun = 'step' | 'scrub';

/** Where a gesture began. */
export interface Origin {
  id: string;
  pos: number;
  at: number;
}

export const UNDO_LIMIT = 50;
/** The next gesture of a run joins the last one when it begins within this long of it. */
export const RUN_MS = 1000;
/** A gesture that ends this close to where it began moved nothing worth an entry. */
export const SAME_PLACE_S = 0.5;

export class UndoStack<P extends { id: string }> {
  private past: UndoEntry<P>[] = [];
  private future: UndoEntry<P>[] = [];
  /// The newest entry may still take the next gesture of its run.
  private open = false;

  get size(): { past: number; future: number } {
    return { past: this.past.length, future: this.future.length };
  }

  seek(origin: Origin, to: number, now: number, run: SeekRun | null = null) {
    const top = this.past.at(-1);
    if (
      run &&
      this.open &&
      top?.kind === 'seek' &&
      top.run === run &&
      top.id === origin.id &&
      origin.at - top.at <= RUN_MS
    ) {
      top.to = to;
      top.at = now;
      // Not dropped when the run is back where it began: it may go on from there.
      return;
    }
    if (Math.abs(to - origin.pos) < SAME_PLACE_S) return;
    this.push({ kind: 'seek', id: origin.id, from: origin.pos, to, run, at: now });
  }

  film(from: P, to: P) {
    this.push({ kind: 'film', from, to });
  }

  /** The film last opened turned out to be another one: it never loaded, and `to` was opened after it. */
  retarget(to: P) {
    const top = this.past.at(-1);
    if (top?.kind === 'film') top.to = to;
    this.future = [];
  }

  /** The film last opened never loaded, and the one before it is back. */
  unopened(is: (to: P) => boolean) {
    const top = this.past.at(-1);
    if (top?.kind === 'film' && is(top.to)) this.past.pop();
  }

  private push(entry: UndoEntry<P>) {
    this.settle();
    this.past.push(entry);
    if (this.past.length > UNDO_LIMIT) this.past.shift();
    this.future = [];
    this.open = true;
  }

  /// A run that came back to where it began is over: nothing to take back.
  private settle() {
    this.open = false;
    const top = this.past.at(-1);
    if (top?.kind === 'seek' && top.run && Math.abs(top.to - top.from) < SAME_PLACE_S) this.past.pop();
  }

  /**
   * The entry the key would carry out with `id` playing (null: nothing is). Seeks in another file
   * are passed over; without one that applies they stay, for when that file plays again.
   */
  find(dir: UndoDir, id: string | null): UndoEntry<P> | null {
    if (dir === 'undo') this.settle();
    const list = dir === 'undo' ? this.past : this.future;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.kind === 'film' || entry.id === id) return entry;
    }
    return null;
  }

  /**
   * The entry was carried out: it goes to the other side, with `here` (where playback was) as the
   * place that side leads to. What was passed over on the way to it is gone. False when it is no
   * longer in the list (forgotten meanwhile, or a newer gesture dropped it).
   */
  move(dir: UndoDir, entry: SeekEntry, here: number): boolean;
  move(dir: UndoDir, entry: FilmEntry<P>, here: P | null): boolean;
  move(dir: UndoDir, entry: UndoEntry<P>, here: number | P | null): boolean {
    const [list, other] = dir === 'undo' ? [this.past, this.future] : [this.future, this.past];
    const i = list.indexOf(entry);
    if (i < 0) return false;
    list.length = i;
    this.open = false;
    if (here !== null) {
      const end = dir === 'undo' ? 'to' : 'from';
      if (entry.kind === 'seek') entry[end] = here as number;
      else entry[end] = here as P;
    }
    if (entry.kind === 'seek') entry.run = null;
    other.push(entry);
    return true;
  }

  /** An entry that cannot be carried out, so that the key goes on to the one before it. */
  remove(entry: UndoEntry<P>) {
    this.past = this.past.filter((e) => e !== entry);
    this.future = this.future.filter((e) => e !== entry);
  }

  /** Everything that names a matching source, on either side. */
  drop(matches: (id: string) => boolean) {
    const keep = (e: UndoEntry<P>) => (e.kind === 'seek' ? !matches(e.id) : !matches(e.from.id) && !matches(e.to.id));
    this.past = this.past.filter(keep);
    this.future = this.future.filter(keep);
  }

  /** Every film the list keeps. */
  films(): P[] {
    return [...this.past, ...this.future].flatMap((e) => (e.kind === 'film' ? [e.from, e.to] : []));
  }

  clear() {
    this.past = [];
    this.future = [];
    this.open = false;
  }
}
