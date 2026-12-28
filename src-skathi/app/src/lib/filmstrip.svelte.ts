/**
 * The A–B filmstrip: the film around the marks as a row of frames over the seekbar, up while A is set. It is where a
 * mark is put on the frame it belongs to: the marks are dragged on it and take hold of the scene cuts.
 *
 * Its pictures come in two steps. The storyboard's cell stands in at once (`thumbGet`), and where the cells are closer
 * than its grid the exact frame follows from a decoder of the strip's own (`stripFrame`), one request at a time. A
 * link is never opened for a frame: it has the cells made of what playback has loaded, and no more.
 */

import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { command, getProperty, setProperty } from '$host/mpv';
import { stripChanges, stripEnd, stripFrame, thumbGet } from '$host/thumbs';
import { bars } from './bars.svelte';
import { cast } from './cast.svelte';
import { chrome, holdBarsUntilReleased } from './chrome.svelte';
import { bounded, cellsIn, clampView, cutsOf, gridCell, gridStep, leastSpan, snapped, strideFor, viewFor, zoomed, FRAME_H, STRIP_PX, type Change, type View } from './filmstrip';
import { player } from './player.svelte';
import { landAt, previewAt } from './seek.svelte';
import { snapFps } from './sub-speed';
import { wire } from './sync/wire.svelte';
import { gridAnswers, stripSource, thumbs } from './thumbs.svelte';
import { positionBuffered, spanBuffered, torrent } from './torrent.svelte';
import { whereNow } from './undo-log';
import { mini } from './window-prefs.svelte';

/// Lower than this the strip would leave no picture over itself.
const LEAST_WINDOW_H = 380;

class Filmstrip {
  view = $state.raw<View>({ from: 0, span: 60 });
  /// CSS px, written by the component.
  width = $state(0);
  fps = $state(24);
  /// The storyboard's cells by their number, and the exact frames by the number of the frame: blob addresses.
  grid = new SvelteMap<number, string>();
  exact = new SvelteMap<number, string>();
  /// The first frames of the shots found so far, s.
  cuts = $state.raw<number[]>([]);
  dragging = $state<'a' | 'b' | null>(null);
  /// The pointer is over it, written by the component.
  under = $state(false);

  open = $derived(
    player.loopA !== null && player.hasFile && player.duration > 0 && thumbs.available && !mini.on && !cast.remote && bars.windowPx >= LEAST_WINDOW_H,
  );
  /// A pinch is the strip's zoom now, and not the window's size.
  pinched = $derived(this.under && this.open && !chrome.idle && !chrome.oscAway);
  /// What the strip takes from the bar's height, CSS px.
  px = $derived(this.open ? STRIP_PX : 0);
  aspect = $derived(player.videoW > 0 && player.videoH > 0 ? player.videoW / player.videoH : 16 / 9);
  /// The width a cell aims at: a frame's own, and a phone's upright film is not made of slivers.
  ideal = $derived(Math.max(44, FRAME_H * this.aspect));
  /// A link has the storyboard's cells alone, so its strip comes no closer than one of them each.
  least = $derived(
    thumbs.stream ? (gridStep(player.duration) * this.width) / this.ideal : leastSpan(this.width, this.ideal, this.fps),
  );
  stride = $derived(strideFor(this.view.span, this.width, this.ideal, this.fps));
  cells = $derived(this.width > 0 ? cellsIn(this.view, this.stride, this.fps, player.duration) : []);
}

export const strip = new Filmstrip();

/// The viewer has moved the view: it follows playback no more, until B is set.
let touched = false;
/// The marks the view has been fitted to.
let fitted: 'a' | 'both' | null = null;
let source: string | null = null;
/// The film the strip opened over.
let film: string | null = null;
/// A link's cells appear as playback loads it, and nothing says so.
const LINK_MS = 2000;
let linkTimer: ReturnType<typeof setInterval> | undefined;
/// Moved when the strip closes or its film changes: an answer still on its way is nobody's.
let run = 0;
let busy = false;
/// Asked for and not to be had: not asked again while the strip is up.
const refused = new Set<string>();

/// The film's changes by the piece they were read in, `CUT_PIECE` s each.
const CUT_PIECE = 4;
/// The host reads this much before a piece (filmstrip.rs `LEAD_IN`), s.
const LEAD_IN = 0.25;
/// A closer view than this has its cuts looked for, s.
const CUT_SPAN = 45;
/// Slower than this many times the film's own pace, and a file has no cuts looked for: 4K60 in software would keep
/// three cores busy for half a minute.
const CUT_PACE = 2.5;
const pieces = new Map<number, Change[]>();
let cutsOff = false;

/// Exact frames kept, about 15 KB each.
const EXACT_MAX = 240;
/// The view has to stand still this long before the exact frames are asked for.
const STILL_MS = 120;
let stillAt = 0;
let stillTimer: ReturnType<typeof setTimeout> | undefined;

export function initFilmstrip() {
  $effect(() => {
    const path = player.filePath;
    if (!strip.open) {
      film = null;
      return;
    }
    untrack(() => begin(path));
    return close;
  });
  // The loop as it is set by a key or the menu: its ends in view.
  $effect(() => {
    const { loopA, loopB } = player;
    if (!strip.open || loopA === null || strip.width <= 0) return;
    untrack(() => {
      // Once for each mark as it appears: one that is moved leaves the view where the viewer has it.
      if (loopB === null ? fitted !== null : fitted === 'both') return;
      fitted = loopB === null ? 'a' : 'both';
      touched = false;
      show(viewFor(loopA, loopB, player.timePos, player.duration, strip.least));
    });
  });
  // With A alone the strip grows with what is played after it.
  $effect(() => {
    if (!strip.open || player.loopB !== null || player.loopA === null) return;
    const past = player.timePos > strip.view.from + strip.view.span * 0.92;
    if (!past) return;
    untrack(() => {
      if (!touched && !strip.dragging && player.loopA !== null) show(viewFor(player.loopA, null, player.timePos, player.duration, strip.least));
    });
  });
  $effect(() => {
    const on = new Set(strip.cells);
    for (const n of held.keys()) if (!on.has(n)) held.delete(n);
  });
  $effect(() => {
    void [strip.cells, chrome.idle, chrome.oscAway, thumbs.stream, thumbs.partial, thumbs.partial && torrent.buffered];
    if (strip.open) untrack(pump);
  });
}

function begin(path: string | null) {
  // The next film is loading, and the loop is still the last one's: nothing to show until it is cleared.
  if (film !== null && film !== path) return;
  film = path;
  touched = false;
  source = stripSource();
  if (thumbs.stream) linkTimer = setInterval(pump, LINK_MS);
  const mine = run;
  void getProperty('container-fps', 'double')
    .then((fps) => {
      if (mine !== run || !fps || fps < 1 || fps > 480 || snapFps(fps) === strip.fps) return;
      strip.fps = snapFps(fps);
      // Numbered by the rate that was assumed.
      drop([...strip.exact.values()]);
      strip.exact.clear();
      held.clear();
      refused.clear();
    })
    .catch(() => {});
}

function close() {
  run++;
  busy = false;
  if (source !== null) stripEnd();
  source = null;
  fitted = null;
  clearInterval(linkTimer);
  clearTimeout(stillTimer);
  const gone = [...strip.grid.values(), ...strip.exact.values()];
  strip.grid.clear();
  strip.exact.clear();
  held.clear();
  strip.cuts = [];
  strip.fps = 24;
  pieces.clear();
  refused.clear();
  cutsOff = false;
  drop(gone);
}

/// The pictures leave the page with this frame, and their addresses after it.
function drop(urls: string[]) {
  setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 500);
}

function show(v: View) {
  strip.view = v;
  stillAt = performance.now() + STILL_MS;
}

// ---- The pictures ------------------------------------------------------------

/// `far`: from outside its cell, so perhaps of another shot, and drawn as such.
export interface Picture {
  url: string;
  far: boolean;
}

/// What each cell on the strip was first drawn with. It stays under the frame's own: chosen anew with every frame
/// that arrives, a cell would change its picture several times over.
const held = new Map<number, Picture>();

/// The nearest picture there is to the frame `n`.
function nearest(n: number, cell: number, step: number): Picture | null {
  const { fps, stride } = strip;
  const drawn = strip.grid.get(cell);
  let best = drawn ? { url: drawn, off: Math.abs(cell * step - n / fps) } : null;
  for (const [k, url] of strip.exact) {
    const off = Math.abs(k - n) / fps;
    if (!best || off < best.off) best = { url, off };
  }
  return best && { url: best.url, far: best.off > stride / fps && stride / fps < step };
}

/// The cell's pictures, the lower first: the one it was first drawn with, and the frame's own once it is there.
export function picturesOf(n: number): Picture[] {
  const step = gridStep(player.duration);
  const cell = gridCell(n / strip.fps, step, player.duration);
  const own = strip.exact.get(n) ?? (strip.stride / strip.fps >= step ? strip.grid.get(cell) : undefined);
  let under = held.get(n) ?? null;
  if (!under || (under.far && !own)) {
    const found = own ? { url: own, far: false } : nearest(n, cell, step);
    if (found && (!under || !found.far)) held.set(n, (under = found));
  }
  if (!under) return [];
  return own && own !== under.url ? [under, { url: own, far: false }] : [under];
}

const there = (pos: number) => !thumbs.partial || positionBuffered(pos / Math.max(1e-9, player.duration));
/// A piece is decoded through: a hole inside it would be waited for.
const whole = (from: number, to: number) => !thumbs.partial || spanBuffered(from / Math.max(1e-9, player.duration), to / Math.max(1e-9, player.duration));

/// The next thing to ask for, the middle of the strip first: the storyboard's cells, then the exact frames, then the
/// cuts, which are read in the film's order.
function next(): (() => Promise<void>) | null {
  if (source === null) return null;
  const path = source;
  const { fps, stride, view } = strip;
  const mid = view.from + view.span / 2;
  const step = gridStep(player.duration);
  const byMiddle = strip.cells.map((n) => ({ n, off: Math.abs((n + stride / 2) / fps - mid) })).sort((a, b) => a.off - b.off);
  for (const { n } of byMiddle) {
    const cell = gridCell(n / fps, step, player.duration);
    if (strip.grid.has(cell) || refused.has(`g${cell}`) || !gridAnswers(cell * step)) continue;
    return () => fetchInto(strip.grid, cell, `g${cell}`, () => thumbGet({ path, pos: cell * step, exact: false }));
  }
  if (thumbs.stream) return null;
  if (performance.now() < stillAt) {
    clearTimeout(stillTimer);
    stillTimer = setTimeout(pump, stillAt - performance.now() + 1);
    return null;
  }
  if (stride / fps < step) {
    for (const { n } of byMiddle) {
      if (strip.exact.has(n) || refused.has(`e${n}`) || !there(n / fps)) continue;
      // A quarter of a frame early: a container's times are rounded, and past the frame's own the next one answers.
      return () => fetchInto(strip.exact, n, `e${n}`, () => stripFrame({ path, pos: Math.max(0, (n - 0.25) / fps) }));
    }
  }
  if (cutsOff || view.span > CUT_SPAN) return null;
  for (let p = Math.floor(view.from / CUT_PIECE); p * CUT_PIECE < Math.min(player.duration, view.from + view.span); p++) {
    if (pieces.has(p) || !whole(Math.max(0, p * CUT_PIECE - LEAD_IN), (p + 1) * CUT_PIECE)) continue;
    return () => readPiece(path, p);
  }
  return null;
}

function pump() {
  if (busy || !strip.open || chrome.idle || chrome.oscAway) return;
  const job = next();
  if (!job) return;
  busy = true;
  const mine = run;
  void job().finally(() => {
    if (mine !== run) return;
    busy = false;
    pump();
  });
}

async function fetchInto(into: SvelteMap<number, string>, key: number, name: string, ask: () => Promise<ArrayBuffer>) {
  const mine = run;
  try {
    const buf = await ask();
    if (mine !== run) return;
    if (buf.byteLength <= 8) return void refused.add(name);
    into.set(key, URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' })));
    if (into === strip.exact) prune();
  } catch (e) {
    if (mine !== run) return;
    refused.add(name);
    console.warn('filmstrip frame:', e);
  }
}

/// The oldest go first, never one that is on the strip.
function prune() {
  if (strip.exact.size <= EXACT_MAX) return;
  const seen = new Set(strip.cells);
  const drawn = new Set([...held.values()].map((p) => p.url));
  for (const [n, url] of strip.exact) {
    if (strip.exact.size <= EXACT_MAX) return;
    if (seen.has(n) || drawn.has(url)) continue;
    strip.exact.delete(n);
    URL.revokeObjectURL(url);
  }
}

async function readPiece(path: string, p: number) {
  const mine = run;
  const from = p * CUT_PIECE;
  const started = performance.now();
  try {
    const got = await stripChanges({ path, from, to: Math.min(player.duration, from + CUT_PIECE) });
    if (mine !== run) return;
    pieces.set(p, got);
    if ((performance.now() - started) / 1000 > CUT_PIECE / CUT_PACE) cutsOff = true;
    // One frame may be in two pieces: read at the end of one and at the start of the next.
    const all = [...pieces.keys()].sort((a, b) => a - b).flatMap((k) => pieces.get(k) ?? []);
    strip.cuts = cutsOf(all.filter((c, i) => i === 0 || c.at > all[i - 1].at));
  } catch (e) {
    if (mine !== run) return;
    cutsOff = true;
    console.warn('filmstrip cuts:', e);
  }
}

// ---- The gestures --------------------------------------------------------------

export function zoomStrip(times: number, share: number) {
  touched = true;
  show(zoomed(strip.view, times, share, player.duration, strip.least));
}

export function moveStrip(from: number) {
  touched = true;
  show(clampView({ from, span: strip.view.span }, player.duration, strip.least));
}

/// A click on the strip: the film goes there.
export function pickOnStrip(at: number) {
  landAt(snapped(at, [], 0, strip.fps));
}

/// A mark takes hold of a cut this near, px.
const HOLD_PX = 9;
/// Where playback goes once B is placed: this long before it, so that the loop's turn is seen.
const BEFORE_B = 1.5;

let resume = false;
let release: (() => void) | null = null;
/// Where playback was before the drag, for undo: by its end the film stands at the mark.
let before: ReturnType<typeof whereNow> | undefined;
let shown: number | null = null;
/// The held mark has been put somewhere else.
let moved = false;
let showing = false;

/// The film follows the mark while it is dragged: a room's film is not this viewer's alone, and stays.
const follows = () => !wire.shared;

export function grabMark(mark: 'a' | 'b') {
  if (strip.dragging) return;
  strip.dragging = mark;
  release = holdBarsUntilReleased();
  before = whereNow();
  shown = null;
  moved = false;
  resume = false;
  if (!follows()) return;
  // Asked of mpv: the mirror goes stale after an event queue overflow.
  void getProperty('pause', 'flag')
    .then((paused) => {
      if (paused || strip.dragging !== mark) return;
      resume = true;
      return setProperty('pause', true);
    })
    .catch(() => {});
}

/// The mark under the pointer, at `at` s of the film.
export function dragMark(at: number) {
  const mark = strip.dragging;
  if (!mark) return;
  const reach = (HOLD_PX / Math.max(1, strip.width)) * strip.view.span;
  const other = mark === 'a' ? player.loopB : player.loopA;
  const to = bounded(mark, snapped(at, strip.cuts, reach, strip.fps), other, player.duration, strip.fps);
  if (to !== (mark === 'a' ? player.loopA : player.loopB)) moved = true;
  place(mark, to);
  if (follows()) follow(to);
}

/// One frame at a time, the newest place next.
function follow(to: number) {
  shown = to;
  if (showing) return;
  showing = true;
  void previewAt(to).finally(() => {
    showing = false;
    if (strip.dragging && shown !== null && shown !== to) follow(shown);
  });
}

function place(mark: 'a' | 'b', at: number) {
  void command('set', [mark === 'a' ? 'ab-loop-a' : 'ab-loop-b', at.toFixed(6)]).catch(() => {});
  if (mark === 'a') player.loopA = at;
  else player.loopB = at;
}

/// Released, or taken from the pointer: the mark stays where it is, and the film goes on from it.
export function dropMark() {
  const mark = strip.dragging;
  if (!mark) return;
  strip.dragging = null;
  release?.();
  release = null;
  shown = null;
  if (moved) goFrom(mark, before);
  if (!resume) return;
  resume = false;
  void setProperty('pause', false).catch(() => {});
}

function goFrom(mark: 'a' | 'b', origin = whereNow()) {
  const { loopA, loopB } = player;
  if (loopA === null) return;
  landAt(mark === 'a' || loopB === null ? loopA : Math.max(loopA, loopB - BEFORE_B), origin);
}

/// The arrows on a mark: `frames` on or back.
export function nudgeMark(mark: 'a' | 'b', frames: number) {
  const at = mark === 'a' ? player.loopA : player.loopB;
  if (at === null) return;
  const other = mark === 'a' ? player.loopB : player.loopA;
  const to = bounded(mark, Math.round(at * strip.fps + frames) / strip.fps, other, player.duration, strip.fps);
  // Against the other mark: a loop set shorter than the strip allows would have it pushed back the other way.
  if ((to - at) * frames <= 0) return;
  place(mark, to);
  goFrom(mark);
}
