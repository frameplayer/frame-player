/**
 * The mini player's geometry, pure (task 13): the size it opens at, and the frame the window goes back
 * to. Every number is in CSS px (the screen's points), which is what a window keeps from one display to
 * another: a frame kept in physical pixels and put back on a display of another scale came back at the
 * wrong place and size.
 */

export interface Box {
  w: number;
  h: number;
}

export interface Frame extends Box {
  x: number;
  y: number;
}

/** The mini player's width at its first opening, for a 16:9 picture. */
export const MINI_WIDTH = 420;
/** The least it may be: below this the seek row stops being usable. */
export const MINI_MIN_W = 240;
export const MINI_MIN_H = 135;
/** The most of the work area it may take, each way: it is a corner window. */
export const MINI_MAX_SHARE = 0.5;

/**
 * The size the mini player opens at: the area it last had (or the default's), at this picture's shape,
 * so a viewer's "a bit bigger" holds for a film of another shape; never more than half the work area
 * either way, never under the minimum (a picture too long or too tall for both gives up its shape to
 * the minimum), never more than the work area.
 */
export function miniSize(remembered: Box | null, aspect: number, work: Box): Box {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const base = remembered && remembered.w > 0 && remembered.h > 0 ? remembered : { w: MINI_WIDTH, h: (MINI_WIDTH * 9) / 16 };
  let w = Math.sqrt(base.w * base.h * a);
  let h = w / a;
  const down = Math.min(1, (work.w * MINI_MAX_SHARE) / w, (work.h * MINI_MAX_SHARE) / h);
  w *= down;
  h *= down;
  const up = Math.max(1, MINI_MIN_W / w, MINI_MIN_H / h);
  w = Math.min(work.w, w * up);
  h = Math.min(work.h, h * up);
  return { w: Math.round(w), h: Math.round(h) };
}

/** A frame read in physical pixels at a scale, kept in CSS px. */
export function toLogical(f: Frame, scale: number): Frame {
  return { x: f.x / scale, y: f.y / scale, w: f.w / scale, h: f.h / scale };
}

/** A kept frame in the physical pixels of the scale the window has now. */
export function toPhysical(f: Frame, scale: number): Frame {
  return {
    x: Math.round(f.x * scale),
    y: Math.round(f.y * scale),
    w: Math.round(f.w * scale),
    h: Math.round(f.h * scale),
  };
}

/**
 * The frame a way out of the mini player restores, kept whole on the screen it belongs to (the owner,
 * 2026-12-03: after leaving, the window grew and stood partly past the right edge). A frame whose center
 * is on another screen than `area` is left as it is: `area` is the screen the window is on now, and a
 * frame saved on a second display is not this one's to move. Larger than the area: as large as the area.
 * Then moved in, each axis on its own. All in physical pixels.
 */
export function fitFrame(f: Frame, area: Frame): Frame {
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  if (cx < area.x || cx > area.x + area.w || cy < area.y || cy > area.y + area.h) return f;
  const w = Math.min(f.w, area.w);
  const h = Math.min(f.h, area.h);
  const x = Math.min(Math.max(f.x, area.x), area.x + area.w - w);
  const y = Math.min(Math.max(f.y, area.y), area.y + area.h - h);
  return { x, y, w, h };
}

/** A frame no larger than `area` and moved whole into it, each axis on its own. Any one unit. */
export function insideArea(f: Frame, area: Frame): Frame {
  const w = Math.min(f.w, area.w);
  const h = Math.min(f.h, area.h);
  const x = Math.min(Math.max(f.x, area.x), area.x + area.w - w);
  const y = Math.min(Math.max(f.y, area.y), area.y + area.h - h);
  return { x, y, w, h };
}

/**
 * The mini player re-formed for a picture of another shape (a crop, the next file), in CSS px (task 15: Crop
 * Auto in the mini player re-formed it from its top-left corner, and the window could end past the screen's
 * edge). The same area at the new shape (`miniSize`, with its limits); on each axis the edge it is nearer to
 * stays where it is, so a mini player in a corner stays in that corner; then whole inside the work area.
 */
export function miniAtShape(now: Frame, aspect: number, area: Frame): Frame {
  const size = miniSize({ w: now.w, h: now.h }, aspect, { w: area.w, h: area.h });
  const right = area.x + area.w - (now.x + now.w) < now.x - area.x;
  const bottom = area.y + area.h - (now.y + now.h) < now.y - area.y;
  const x = right ? now.x + now.w - size.w : now.x;
  const y = bottom ? now.y + now.h - size.h : now.y;
  return insideArea({ x, y, w: size.w, h: size.h }, area);
}

// ---- Put away past an edge ----------------------------------------------

export type Side = 'left' | 'right';

/** How much of the put away mini player stays on the screen: the tab that brings it back. */
export const TAB_W = 30;
/** Its window while it is put away: the tab, and the far corners past the edge. Less than half of it there: the hosts
 *  name the screen most of a window is on, and a screen connected beside the edge must not become the tab's. */
export const TAB_BOX = { w: 56, h: 92 };
/** The share of its width past the edge, when let go of, that puts it away. */
export const STASH_SHARE = 0.4;
/** How far the tab has to be pulled off the edge to bring the mini player back; less is a move along the edge. */
export const PULL_OUT = 48;

/**
 * Which edge a mini player let go of at `f` is put away past, or null for none. `open`: the sides with nothing
 * beyond them (`windowOpenEdges`); `was`: the side it is put away past already, `f` then being the tab's own window.
 * CSS px, `f` the picture's frame, without the invisible border Windows has around it.
 */
export function stashSide(f: Frame, area: Frame, open: Record<Side, boolean>, was: Side | null): Side | null {
  const past = { left: area.x - f.x, right: f.x + f.w - (area.x + area.w) };
  if (was && open[was] && f.w - past[was] < TAB_W + PULL_OUT) return was;
  for (const side of ['left', 'right'] as const) {
    // Off the edge it was put away past it is being pulled out.
    if (side !== was && open[side] && past[side] >= f.w * STASH_SHARE) return side;
  }
  return null;
}

/** The tab's window past `side` of the screen, its middle at the height `midY` and whole inside the screen. */
export function tabFrame(midY: number, area: Frame, side: Side): Frame {
  const y = Math.min(Math.max(midY - TAB_BOX.h / 2, area.y), Math.max(area.y, area.y + area.h - TAB_BOX.h));
  return { x: side === 'right' ? area.x + area.w - TAB_W : area.x + TAB_W - TAB_BOX.w, y, ...TAB_BOX };
}

/**
 * Where a mini player of that size comes back to from a tab at `tab`: around it, no nearer to `side` than its
 * resting place beside that edge (`pad` in), and whole inside the screen.
 */
export function backFrom(tab: Frame, size: Box, area: Frame, side: Side, pad: number): Frame {
  const mid = tab.x + tab.w / 2 - size.w / 2;
  const x = side === 'right' ? Math.min(mid, area.x + area.w - size.w - pad) : Math.max(mid, area.x + pad);
  return insideArea({ x, y: tab.y + tab.h / 2 - size.h / 2, ...size }, area);
}
