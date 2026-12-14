/**
 * The floating control bar's place: the kept position, where it puts the bar
 * in this window, and the drag that moves it. The rules are bar-place.ts.
 *
 * The bar is dragged by its own background: a press on a button, the seekbar,
 * the volume or a menu is theirs, and a press anywhere else on the bar moves
 * the bar once the pointer has gone 4px (a click stays a click). The window is
 * still moved by the picture. A double click on the background, and the
 * context menu's "Put the bar back", return it home.
 *
 * Over a drag only the bar's own `left` and `bottom` change. What is placed
 * against the bar (bars.svelte.ts) and the glass's picture rectangle
 * (shell/glass-content.ts, the `fp-bar-moved` event) are brought up to date at
 * the release: each of them restyles more than the bar, and the skip button a
 * frame behind the bar is not worth a style sheet compiled per pointer move.
 */

import { alignmentTick } from '$host/haptics';
import { appearance } from './appearance.svelte';
import { BAR_DRAG_EVENT, BAR_MOVED_EVENT, BAR_PLACE_KEY, HOME, floatWidth, fromDrag, isHome, parsePlace, place, serializePlace, type BarPos, type Placed, type Win } from './bar-place';
import { bars } from './bars.svelte';
import { chrome, holdBarsUntilReleased } from './chrome.svelte';
import { mini } from './window-prefs.svelte';

/// How far the pointer goes before a press on the bar is a drag of it.
const DRAG_FROM = 4;
/// The floating bar's height until it has been measured: the compact one.
const DEFAULT_H = 66;

function load(): BarPos {
  try {
    return parsePlace(localStorage.getItem(BAR_PLACE_KEY));
  } catch {
    return HOME;
  }
}

function store(pos: BarPos) {
  try {
    localStorage.setItem(BAR_PLACE_KEY, serializePlace(pos));
  } catch {
    // the place simply will not survive a restart
  }
}

function win(): Win {
  return { w: bars.windowW || window.innerWidth, h: bars.windowPx || window.innerHeight, top: chrome.topBarPx };
}

class BarPlace {
  pos = $state<BarPos>(load());
  /// Where a drag under way has the bar; null otherwise.
  live = $state<Placed | null>(null);
  dragging = $state(false);

  /// Whether the bar floats: the floating width in force, on a panel bar, not in the mini player, and
  /// no developer's switch drawing a layout of its own (`data-width` is not written then).
  on = $derived(
    appearance.drawn.width === 'floating' && appearance.panel && appearance.host.env?.bar === undefined && !mini.on,
  );

  width = $derived(floatWidth(appearance.drawn.density, bars.windowW || window.innerWidth));

  /// Where the bar stands, or null while it does not float (it is the panel across the window then).
  placed = $derived.by((): Placed | null => {
    if (!this.on) return null;
    if (this.live) return this.live;
    return place(this.pos, win(), this.width, bars.height || DEFAULT_H);
  });

  /// Whether the menus that open from the bar open under it: a bar dragged high has less room above
  /// than under, and a menu above it would be cut to a few rows.
  menusBelow = $derived.by((): boolean => {
    const p = this.placed;
    if (!p) return false;
    const h = bars.height || DEFAULT_H;
    const above = win().h - p.bottom - h - chrome.topBarPx;
    return above < 300 && p.bottom > above;
  });

  /// Whether it stands anywhere but home (the context menu offers the way back then).
  get away(): boolean {
    return this.on && !isHome(this.pos);
  }
}

export const barPlace = new BarPlace();

function settle() {
  bars.moved++;
  window.dispatchEvent(new Event(BAR_MOVED_EVENT));
}

/** Home: the middle of the window, 16px over its bottom. */
export function resetBarPlace() {
  barDragCancel();
  barPlace.pos = HOME;
  store(HOME);
  settle();
}

/// A press on the bar's background, not on anything of its own.
function onBackground(e: Event): boolean {
  const t = e.target as Element | null;
  return !t?.closest('button, input, a, [role="slider"], .seekwrap, .menu, .volpop, .moremenu, .speedplate');
}

let drag: {
  id: number;
  x: number;
  y: number;
  left: number;
  bottom: number;
  moved: boolean;
  pos: BarPos | null;
  release: (() => void) | null;
  /// The guides holding the bar at the last move, so that a tick marks taking hold, not holding.
  snaps: { x: boolean; y: boolean };
} | null = null;

export function barPointerDown(e: PointerEvent) {
  const p = barPlace.placed;
  // One drag at a time: a second pointer's press waits for the first one's release.
  if (drag || !p || e.button !== 0 || !onBackground(e)) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: p.left, bottom: p.bottom, moved: false, pos: null, release: null,
    // where it starts counts as held already: a bar picked up at home ticks only on coming back
    snaps: fromDrag(p.left, p.bottom, win(), barPlace.width, bars.height || DEFAULT_H).snaps };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

export function barPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return;
  // the bar stopped floating under the drag (the mini player by a key, a switch of look): dropped
  if (!barPlace.on) return barDragCancel();
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < DRAG_FROM) return;
    drag.moved = true;
    window.dispatchEvent(new Event(BAR_DRAG_EVENT));
    // held until this drag's own pointer ends (barPointerUp, barDragCancel), not any pointer's release;
    // a window that loses the focus mid-drag drops the drag, as the sliders' hold lets go then
    const unhold = holdBarsUntilReleased();
    window.addEventListener('blur', barDragCancel);
    drag.release = () => {
      unhold();
      window.removeEventListener('blur', barDragCancel);
    };
    barPlace.dragging = true;
  }
  const r = fromDrag(drag.left + dx, drag.bottom - dy, win(), barPlace.width, bars.height || DEFAULT_H);
  barPlace.live = r.placed;
  drag.pos = r.pos;
  // a tick as a guide takes hold, as macOS's own windows and IINA's bar give one
  if ((r.snaps.x && !drag.snaps.x) || (r.snaps.y && !drag.snaps.y)) alignmentTick(drag.id);
  drag.snaps = r.snaps;
}

export function barPointerUp(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return;
  if (!barPlace.on) return barDragCancel();
  const done = drag;
  drag = null;
  if (done.moved && done.pos && e.type === 'pointerup') {
    barPlace.pos = done.pos;
    store(done.pos);
  }
  barPlace.live = null;
  barPlace.dragging = false;
  done.release?.();
  if (done.moved) settle();
}

/** A drag that will not be released: dropped, the kept place untouched. Does nothing without one. */
export function barDragCancel() {
  const done = drag;
  drag = null;
  if (!done && !barPlace.live && !barPlace.dragging) return;
  barPlace.live = null;
  barPlace.dragging = false;
  done?.release?.();
  if (done?.moved) settle();
}

export function barDoubleClick(e: MouseEvent) {
  if (barPlace.on && onBackground(e)) resetBarPlace();
}
