/**
 * The control bar moving from one layout to another: the transport's place, the density, the width
 * (appearance.svelte.ts `apply`; a change of the bar's material is a fade there, not this).
 *
 * The new layout is the bar's at once, and what is drawn travels to it from where it was: each button
 * and readout by a transform of its own, the two sliders and the panel by their width as well. So
 * everything that measures the bar (bars.svelte.ts, the pointer's targets) has the final numbers from
 * the first frame, and nothing is laid out again for the page around it.
 *
 * Three things are not plain moves:
 * - the panel. Its material is on `.osc`, whose box must not be animated, so for the length of the move
 *   `.oscplate` has it (Overrides.svelte, `data-moving`) and `.osc` has none. At rest the plate is not
 *   drawn at all.
 * - a slider. Scaled, its knob would be an oval, so its width is animated: the seekbar's track hangs out
 *   of its own row (`flex: none`), the volume's gives its margin what its width takes, and neither moves
 *   a neighbour.
 * - a glyph of another size. The button is scaled by the two glyphs' ratio.
 *
 * A second choice half-way starts from what is on screen: the boxes read are the drawn ones. A script
 * that reads boxes inside the bar would read the travel too: it asks `barMoving()` and is called by
 * `onBarLaidOut` when there is a layout to read.
 *
 * `document.startViewTransition` was measured and is not this: Skathi draws the glass out of it
 * (2026-12-14).
 */
import { BAR_DRAG_EVENT, BAR_MOVED_EVENT, BAR_MOVING_EVENT } from './bar-place';

export const BAR_MOTION_MS = 420;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** What is drawn at one moment, in the window's CSS px. `glyph`: the width of the part's icon, 0 without one. */
export interface PartBox {
  x: number;
  y: number;
  w: number;
  h: number;
  glyph: number;
}

/** How a part travels: whole about its middle, by its left edge and width, by its whole box, or (the seek
 *  preview) by the middle of its bottom edge, where it stands on the bar. */
export type PartKind = 'whole' | 'slider' | 'plate' | 'shade' | 'tip';

const px = (v: number): string => `${Math.round(v * 100) / 100}px`;

/** The keyframes that take a part from one box to another, null when there is nothing to see. `margin` is
 *  a slider's own right margin, which keeps the sum of the two constant; null leaves it alone. */
export function partFrames(kind: PartKind, from: PartBox, to: PartBox, margin: number | null = null): Keyframe[] | null {
  if (kind === 'whole') {
    const dx = from.x + from.w / 2 - to.x - to.w / 2;
    const dy = from.y + from.h / 2 - to.y - to.h / 2;
    const k = from.glyph > 0 && to.glyph > 0 ? from.glyph / to.glyph : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(k - 1) < 0.01) return null;
    return [
      { transform: `translate(${px(dx)}, ${px(dy)}) scale(${Math.round(k * 1000) / 1000})` },
      { transform: 'translate(0px, 0px) scale(1)' },
    ];
  }
  if (kind === 'tip') {
    // The preview is centred on its place by a transform of its own (SeekBar.svelte), which stays.
    const dx = from.x + from.w / 2 - to.x - to.w / 2;
    const dy = from.y + from.h - to.y - to.h;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return null;
    return [{ transform: `translateX(-50%) translate(${px(dx)}, ${px(dy)})` }, { transform: 'translateX(-50%) translate(0px, 0px)' }];
  }
  if (kind === 'shade') {
    if (to.h <= 0 || Math.abs(from.h - to.h) < 0.5) return null;
    return [{ transform: `scaleY(${Math.round((from.h / to.h) * 10000) / 10000})` }, { transform: 'scaleY(1)' }];
  }
  // A slider stays on its line's middle, whatever its box's height; the plate goes by its corner.
  const dx = from.x - to.x;
  const dy = kind === 'plate' ? from.y - to.y : from.y + from.h / 2 - to.y - to.h / 2;
  const still = Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(from.w - to.w) < 0.5;
  if (still && (kind !== 'plate' || Math.abs(from.h - to.h) < 0.5)) return null;
  const a: Keyframe = { transform: `translate(${px(dx)}, ${px(dy)})`, width: px(from.w) };
  const b: Keyframe = { transform: 'translate(0px, 0px)', width: px(to.w) };
  if (kind === 'plate') {
    a.height = px(from.h);
    b.height = px(to.h);
  } else if (margin !== null) {
    a.marginRight = px(margin + to.w - from.w);
    b.marginRight = px(margin);
  }
  return [a, b];
}

/** The parts that travel, by selector under `.osc`. A popup's and a folded panel's own buttons are not among them. */
const PARTS: [string, PartKind][] = [
  ['.seekrow > .time', 'whole'],
  ['.controls > .cluster > button', 'whole'],
  ['.controls > .cluster > .speedwrap', 'whole'],
  ['.controls > .cluster > .volumebar', 'slider'],
  ['.seekrow .seektrack', 'slider'],
  ['.oscscrim', 'shade'],
  // Open over the bar (the set-up holds it open to show its place): where it points is kept, a time, and
  // SeekBar.svelte places it for the new track before the boxes are read.
  ['.seekwrap > .hovertip:not(.closed):not([data-place="mini"])', 'tip'],
];

type Shot = Map<Element, PartBox>;

interface Move {
  osc: HTMLElement;
  running: Animation[];
}

let move: Move | null = null;
const readers = new Set<() => void>();

/** Whether the bar is on its way: a box read inside it now is not where the layout has it. */
export function barMoving(): boolean {
  // A bar taken out of the page on its way (back to the start screen) holds up nothing of the next one.
  return move !== null && move.osc.isConnected;
}

/** Calls `read` when a new layout is in place and nothing moves yet, and again when the move is over. */
export function onBarLaidOut(read: () => void): () => void {
  readers.add(read);
  return () => void readers.delete(read);
}

function box(el: Element): PartBox {
  const r = el.getBoundingClientRect();
  const glyph = el.tagName === 'BUTTON' ? (el.querySelector('svg')?.getBoundingClientRect().width ?? 0) : 0;
  return { x: r.left, y: r.top, w: r.width, h: r.height, glyph };
}

function parts(osc: HTMLElement): [Element, PartKind][] {
  return PARTS.flatMap(([selector, kind]) => [...osc.querySelectorAll(selector)].map((el): [Element, PartKind] => [el, kind]));
}

/** Whether the seekbar is held, in the player (SeekBar.svelte) or over the set-up's demo (Onboarding.svelte's
 *  shield): the track must not travel under a pointer that seeks by it. */
export function seekHeld(osc: HTMLElement): boolean {
  return osc.querySelector('.seekwrap.held') !== null || document.querySelector('[data-scrubbing]') !== null;
}

/** The control bar when it is on screen; null while it is away or has no place on the page. */
export function barOnScreen(): HTMLElement | null {
  const osc = document.querySelector<HTMLElement>('.osc');
  return osc && !osc.classList.contains('hidden') && !osc.classList.contains('gone') ? osc : null;
}

/** Where everything is drawn now, a move under way included. The panel is under the bar's own element. */
function shoot(osc: HTMLElement): Shot {
  const shot: Shot = new Map();
  for (const [el] of parts(osc)) shot.set(el, box(el));
  const plate = move?.osc === osc ? osc.querySelector('.oscplate') : null;
  const drawn = plate ? box(plate) : null;
  shot.set(osc, drawn && drawn.w > 0 ? drawn : box(osc));
  return shot;
}

/** Ends a move where it stands: everything is drawn at its place. Does nothing without one. */
export function stopBarMotion(): void {
  if (!move) return;
  const { osc, running } = move;
  move = null;
  window.removeEventListener('resize', stopBarMotion);
  window.removeEventListener(BAR_DRAG_EVENT, stopBarMotion);
  for (const a of running) a.cancel();
  osc.removeAttribute('data-moving');
  for (const read of readers) read();
  window.dispatchEvent(new Event(BAR_MOVED_EVENT));
}

/**
 * Takes the bar to the layout `write` puts in place. `laidOut` resolves when the page has rendered for it,
 * before anything is painted (Svelte's `tick`).
 */
export async function moveBar(osc: HTMLElement, write: () => void, laidOut: () => Promise<void>): Promise<void> {
  const from = shoot(osc);
  stopBarMotion();
  write();
  const mine: Move = { osc, running: [] };
  await laidOut();
  // What fits the row is decided from its boxes (Controls.svelte), and may take a slider out of it; and
  // the seekbar's track has its place only once that is laid out, so the readers are asked twice: the
  // open preview is placed on the track (SeekBar.svelte), and placed on the old one the first time.
  for (let pass = 0; pass < 2; pass++) {
    for (const read of readers) read();
    await laidOut();
  }
  // Another choice, or the bar's removal, between the two.
  if (move || !osc.isConnected) return;

  const opts: KeyframeAnimationOptions = { duration: BAR_MOTION_MS, easing: EASE };
  const todo: [Element, Keyframe[], KeyframeAnimationOptions][] = [];
  for (const [el, kind] of parts(osc)) {
    const was = from.get(el);
    const to = box(el);
    if (to.w <= 0) continue;
    if (!was || was.w <= 0) {
      // Not in the old row (a slider that has room again): it comes up in its place.
      if (kind !== 'shade') todo.push([el, [{ opacity: 0 }, { opacity: getComputedStyle(el).opacity || '1' }], { duration: BAR_MOTION_MS / 2 }]);
      continue;
    }
    const margin = kind === 'slider' && el.classList.contains('volumebar') ? parseFloat(getComputedStyle(el).marginRight) || 0 : null;
    const frames = partFrames(kind, was, to, margin);
    if (frames) todo.push([el, frames, opts]);
  }
  const panel = from.get(osc)!;
  const target = box(osc);
  const plate = osc.querySelector('.oscplate');
  const plateFrames = plate ? partFrames('plate', panel, target) : null;
  if (plate && plateFrames) todo.push([plate, plateFrames, opts]);
  if (!todo.length) return;

  move = mine;
  osc.setAttribute('data-moving', '');
  // The glass is given the picture as far up as the panel passes (shell/glass-content.ts).
  window.dispatchEvent(new CustomEvent(BAR_MOVING_EVENT, { detail: Math.min(panel.y, target.y) }));
  window.addEventListener('resize', stopBarMotion);
  window.addEventListener(BAR_DRAG_EVENT, stopBarMotion);
  mine.running = todo.map(([el, frames, o]) => el.animate(frames, o));
  const over = Promise.allSettled(mine.running.map((a) => a.finished));
  // A part taken out of the page may never say it is finished.
  const late = new Promise((r) => setTimeout(r, BAR_MOTION_MS + 250));
  await Promise.race([over, late]);
  if (move === mine) stopBarMotion();
}

/** Where the seek preview is drawn now. */
export function tipBox(tip: HTMLElement): PartBox {
  return box(tip);
}

/**
 * Takes the seek preview from where it was drawn to where its new place has it (the place is a choice,
 * SeekBar.svelte). Its plate, which one place has and another not, comes and goes by the stylesheet's
 * own transition (Overrides.svelte): Skathi reports no colour in a computed style to animate from.
 * Null when it stands where it stood.
 */
export function glideTip(tip: HTMLElement, was: PartBox): Animation | null {
  const frames = partFrames('tip', was, box(tip));
  return frames ? tip.animate(frames, { duration: BAR_MOTION_MS, easing: EASE }) : null;
}
