/**
 * Lift the subtitles clear of the control bar while it is on screen (docs/rules/tracks-and-subtitles.md), with
 * `sub-pos`. The lift is a **ceiling**, not a distance: a line the viewer has put higher stays put.
 *
 * `sub-pos` is the viewer's own setting as well, so the base is **re-read from mpv on every apply**, and this module
 * **stands down while a dialog is up** (`chrome.sheetOpen`), or the settings slider would be dragged against a
 * shifted value. The move is instant: mpv has no animation for a property.
 */

import { untrack } from 'svelte';
import { command, getProperty } from '$host/mpv';

import { mpvConfSet } from '$host/mpv';

import { clearOf, parseRoom, sameRule, underRule, type Band, type Rule } from './bar-clear';
import { serializePlace } from './bar-place';
import { barPlace } from './bar-place.svelte';
import { bars } from './bars.svelte';
import { chrome } from './chrome.svelte';
import { DEFAULT_SUB_MARGIN_Y, liftCeiling, mainSides } from './main-line';
import { player } from './player.svelte';

/// mpv's own default, and the value assumed when it declines to answer.
const DEFAULT_SUB_POS = 100;

/// Clearance between the subtitles and the top of the bar, in CSS pixels. About the text not touching the controls,
/// not about clearing the bar's scrim, which dims it slightly at this height and would cost 44 px more.
const SUB_GAP = 8;

/// Smallest change worth a property write: a window resize moves the percentage continuously, and each write
/// re-renders the subtitle on mpv's core thread.
const MIN_STEP = 0.2;

/// How far into the bars' fade out the lines step back, as a share of it: at 0.5 the line lands on glass at
/// 0.11–0.17 of its strength (docs/rules/tracks-and-subtitles.md).
const RETURN_SHARE = 0.5;

const ENABLED_KEY = 'frameplayer.subLift';

function loadEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== '0';
  } catch {
    return true;
  }
}

const DROPPED_KEY = 'frameplayer.subDropped';

/// For each line, where it was last dropped (`sub-pos`, or the second line's `y`) and the bar's place then.
export type Line = 'main' | 'second';
interface Drop {
  bar: string;
  pos: number;
}
type Dropped = Partial<Record<Line, Drop>>;

function validDrop(value: unknown): value is Drop {
  const d = value as Partial<Drop> | null;
  return typeof d === 'object' && d !== null && typeof d.bar === 'string' && typeof d.pos === 'number';
}

function loadDropped(): Dropped {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DROPPED_KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    const { main, second } = raw as Record<string, unknown>;
    return {
      ...(validDrop(main) ? { main } : {}),
      ...(validDrop(second) ? { second } : {}),
    };
  } catch {
    return {};
  }
}

class SubShift {
  /// The viewer's switch (Settings → Subtitles). Off, the bar covers the subtitles while it is up.
  enabled = $state(loadEnabled());

  /// mpv's `sub-margin-y`, in 720-high units, read once the player is up.
  marginY = $state(DEFAULT_SUB_MARGIN_Y);

  /// The bars are far enough into their fade out (`RETURN_SHARE` of `chrome.fadeMs`) for the lines to step back.
  faded = $state(false);

  /// Where the viewer last dropped each line clear of the bar. While neither has moved the drop is taken at its
  /// word: room for one line is enough, though a two-line cue may then reach the bar.
  dropped = $state<Dropped>(loadDropped());

  /// How tall lines of text are, or null until sublines.lua has measured.
  room = $derived(parseRoom(player.lineRoom));

  /// The band the bar covers, whether or not it is on screen.
  band = $derived.by((): Band | null =>
    bars.reach && bars.windowPx ? { top: bars.windowPx - bars.reach, bottom: bars.windowPx - bars.below } : null,
  );

  /// Where the line was dropped, while the bar stands where it stood then.
  dropOf(line: Line): number | null {
    const drop = this.dropped[line];
    return drop && drop.bar === serializePlace(barPlace.pos) ? drop.pos : null;
  }

  /// While the pointer is over the main line or drags it (MainSubLine.svelte): the rule in force when it arrived.
  /// The pointer raises the bar, which would move the line out from under it, and the line would flicker.
  held = $state<{ rule: Rule | null } | null>(null);

  /// Where the main line may stand, as `sub-pos`, or null when mpv holds the viewer's own value.
  rule = $derived.by((): Rule | null => {
    if (this.held) return this.held.rule;
    if (!this.enabled) return null;
    if (!this.band) return null;
    if (this.faded) return null;
    // The bar behind a dialog covers nothing the viewer is reading, and the settings slider writes against an
    // unshifted `sub-pos`.
    if (chrome.sheetOpen || chrome.fileDialogOpen) return null;
    if (this.room?.plain) {
      const { band, room } = this;
      const sides = mainSides(bars.windowPx, band, room, room.two, SUB_GAP);
      const pos = this.dropOf('main');
      const one = pos === null ? null : mainSides(bars.windowPx, band, room, room.one, SUB_GAP);
      const lowest = ((1 - room.top) / room.range) * 100;
      return sides && { lowest, sides, drop: pos !== null && one ? { pos, sides: one } : null };
    }
    // A line whose place and height are its own (ASS, an image): over the bar while the bar is in the window's lower
    // part. The bar's top edge, not its height: it may stand off the window's edge.
    if (!bars.floor) return null;
    const above = liftCeiling(bars.windowPx, bars.floor, this.marginY, SUB_GAP);
    return above === null ? null : { lowest: 100, sides: { above, under: null }, drop: null };
  });
}

export const subShift = new SubShift();

export function setSubLift(on: boolean) {
  subShift.enabled = on;
  try {
    localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
  } catch {
    // the choice simply will not survive a restart
  }
}

/// The viewer dropped a line at `pos`, or (null) where a single line of text does not stand clear of the bar.
export function noteDrop(line: Line, pos: number | null) {
  const { [line]: _, ...rest } = subShift.dropped;
  subShift.dropped = pos === null ? rest : { ...rest, [line]: { bar: serializePlace(barPlace.pos), pos } };
  try {
    localStorage.setItem(DROPPED_KEY, JSON.stringify(subShift.dropped));
  } catch {
    // the drop simply will not be remembered after a restart
  }
}

/// The viewer's own `sub-pos` while ours is in force; null: nothing to restore.
let base: number | null = null;
/// The rule last handed to `setRule`; `undefined` forces the next one through.
let applied: Rule | null | undefined = null;
/// Writes are serialized: a restore still in flight would be read as the base by the apply that follows it, and the
/// shift would compound.
let chain: Promise<unknown> = Promise.resolve();

function setRule(rule: Rule | null) {
  if (applied !== undefined && sameRule(rule, applied, MIN_STEP)) return;
  applied = rule;
  chain = chain.then(() => write(rule)).catch(() => {});
}

async function write(rule: Rule | null) {
  if (rule === null) {
    const previous = base;
    base = null;
    if (previous !== null) await command('set', ['sub-pos', String(previous)]);
    return;
  }
  if (base === null) {
    const value = await getProperty('sub-pos', 'double').catch(() => null);
    base = typeof value === 'number' ? value : DEFAULT_SUB_POS;
  }
  await command('set', ['sub-pos', String(underRule(base, rule))]);
}

/// Hold the subtitles where they are while the pointer is over the main line.
export function holdSubtitles(on: boolean) {
  if (on) {
    subShift.held = { rule: subShift.rule };
    return;
  }
  subShift.held = null;
  // The rule may come back as it was held, which would be no news, but the line may have been dragged onto the bar.
  applied = undefined;
  setRule(subShift.rule);
}

/// The viewer moved the subtitles: `pos` becomes the base the bar's sides are applied to.
export function moveSubtitles(pos: number) {
  chain = chain
    .then(async () => {
      if (base !== null) base = pos;
      await command('set', ['sub-pos', String(pos)]);
    })
    .catch(() => {});
}

/// …and, once a drag is over, kept in mpv.conf, where the settings slider keeps the same value. `released` is false
/// for a drag the system canceled, which is nobody's word that the line belongs there.
export function keepSubtitlesPos(pos: number, released: boolean) {
  const { band, room } = subShift;
  const one = released && band && room?.plain ? mainSides(bars.windowPx, band, room, room.one, SUB_GAP) : null;
  noteDrop('main', one && clearOf(pos, one) === pos ? pos : null);
  void mpvConfSet({ key: 'sub-pos', value: String(pos) }).catch((e) => {
    console.warn('mpv_conf_set failed:', e);
  });
}

function marginEffect() {
  // As soon as mpv is up: read on the first apply, it would make the bar's first appearance a two-step move.
  $effect(() => {
    if (!player.ready) return;
    void getProperty('sub-margin-y', 'int64')
      .then((v) => {
        if (typeof v === 'number' && v >= 0) subShift.marginY = v;
      })
      .catch(() => {});
  });
}

function applyEffect() {
  // A block body: a returned value would be taken for a cleanup function.
  $effect(() => {
    setRule(subShift.rule);
  });
}

function fadedEffect() {
  $effect(() => {
    if (!chrome.idle) {
      subShift.faded = false;
      return;
    }
    const done = setTimeout(() => (subShift.faded = true), untrack(() => chrome.fadeMs) * RETURN_SHARE);
    return () => clearTimeout(done);
  });
}

/** Start the three standing effects. **Must be called from a component's initialization**, as `initChrome`. */
export function initSubShift() {
  marginEffect();
  fadedEffect();
  applyEffect();
}
