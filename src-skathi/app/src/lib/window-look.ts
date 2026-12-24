/**
 * The corners of the window and of what floats in it, and the window buttons' shape on Windows, pure
 * (the state is window-look.svelte.ts).
 *
 * **The corners are concentric.** The islands at the top and the control bar stand `EDGE_GAP` in from the
 * window's edges, so their corners share the window's center when their radius is the window's less that
 * gap. One slider sets the window's, from 20 to 26, and the rest follow; a viewer who wants them apart
 * gives each its own (the owner, 2026-12-21). 26 is the default: an island 32 high is then a capsule, and
 * macOS 26 itself rounds a window with a toolbar by 26 (measured).
 */

/// What the islands and the bar keep from the window's edges, on every side.
export const EDGE_GAP = 10;
export const ISLAND_H = 32;

export const CORNER_KEYS = ['window', 'islands', 'bar'] as const;
export type CornerKey = (typeof CORNER_KEYS)[number];
export type Corners = Record<CornerKey, number>;

/// The one slider's range, in px of the window's radius.
export const ROUND_MIN = 20;
export const ROUND_MAX = 26;
export const ROUND_DEFAULT = 26;
/// Each on its own. An island is a capsule at 16; the bar goes no further than 24 (the owner, 2026-12-21).
export const CORNER_RANGE: Record<CornerKey, readonly [number, number]> = {
  window: [16, 26],
  islands: [4, ISLAND_H / 2],
  bar: [4, 24],
};

export interface Rounding {
  all: number;
  /// Set apart by the viewer; null while they follow `all`.
  own: Corners | null;
}
export const ROUNDING: Rounding = { all: ROUND_DEFAULT, own: null };

const within = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, Math.round(v)));

/** The three radii in force. */
export function corners(r: Rounding): Corners {
  if (r.own) return r.own;
  return { window: r.all, islands: r.all - EDGE_GAP, bar: r.all - EDGE_GAP };
}

export function withAll(r: Rounding, v: number): Rounding {
  return { ...r, all: within(v, [ROUND_MIN, ROUND_MAX]) };
}

export function withCorner(r: Rounding, key: CornerKey, v: number): Rounding {
  return { ...r, own: { ...corners(r), [key]: within(v, CORNER_RANGE[key]) } };
}

export function parseRounding(text: string | null): Rounding {
  try {
    const raw = JSON.parse(text ?? 'null') as { all?: unknown; own?: Partial<Record<CornerKey, unknown>> | null } | null;
    const all = typeof raw?.all === 'number' && Number.isFinite(raw.all) ? raw.all : ROUND_DEFAULT;
    let r = withAll(ROUNDING, all);
    if (raw?.own && typeof raw.own === 'object') {
      r = { ...r, own: corners(r) };
      for (const key of CORNER_KEYS) {
        const v = raw.own[key];
        if (typeof v === 'number' && Number.isFinite(v)) r = withCorner(r, key, v);
      }
    }
    return r;
  } catch {
    return ROUNDING;
  }
}

/// The window buttons on Windows: three round ones, each on its own glass, or one compact island.
export const WINDOW_BUTTONS = ['round', 'island'] as const;
export type WindowButtons = (typeof WINDOW_BUTTONS)[number];

export function parseWindowButtons(text: string | null): WindowButtons {
  return text === 'island' ? 'island' : 'round';
}
