/**
 * The look of the interface as seven linked choices, pure.
 *
 * A theme, the control bar's style, how wide the bar is, where the seek
 * preview sits, where the bar's transport stands, how dense the bar is and
 * where the film's title is shown. Each is either **picked** by the viewer or
 * **follows**: until somebody picks a value by hand, a choice takes whichever
 * value fits the ones above it, and moves when they move. Picking the minimal
 * theme takes the bar and the preview with it; a preview picked by hand stays
 * where it was put through every later change of theme.
 *
 * What follows goes one way: the theme has a constant default and the bar
 * follows the theme; the rest have a default of their own. The density does
 * not follow the width: a floating bar has the times above the seekbar as the
 * wide one has (the owner, 2026-12-21; it was compact until then).
 *
 * The transport's place and the density were one choice of three (`centered`,
 * `left`, `compact`) until they were seen to be two questions: a compact bar
 * has a transport too, and it can stand in the middle or first. A profile
 * stored with the one choice is read as the two (`parsePicks`).
 *
 * Only picks are stored. A value that follows is not written anywhere, so a
 * later version may change what follows what without overriding anybody.
 *
 * Some values cannot be together (`CLASHES`): the classic bar has no edge for a
 * preview to sit across, a compact bar has no line for the title. **The last
 * pick wins** and the one in its way waits: it is kept, is not in force, and
 * comes back by itself once nothing is in its way (the owner, 2026-12-21; the
 * choice higher in the chain won until then, and the lower one's button was
 * disabled). So the picks are kept in the order they were made, which is the
 * order of the object's keys.
 */

export const THEMES = ['glass', 'matte', 'minimal'] as const;
export type Theme = (typeof THEMES)[number];

/// What the start screen stands on in each theme: app.css `--base` under `:root` (glass) and under
/// `html[data-theme=…]`. The macOS host paints it natively over the video layer through a fullscreen change
/// made from the start screen (bridge.svelte.ts, `windowPictureCovered`), where the page is hidden, and the Windows
/// host over the whole window until the page is drawn at the window's new size; a change in
/// app.css is a change here (appearance.test.ts holds the two together).
export const START_BASE: Record<Theme, string> = {
  glass: '#0e0e13',
  matte: '#17171c',
  minimal: '#0b0b0d',
};

/// The same on black (black-ground.svelte.ts), whatever the theme: app.css `html[data-black-ground]`.
export const BLACK_BASE = '#000000';

export function startBase(theme: Theme, black: boolean): string {
  return black ? BLACK_BASE : START_BASE[theme];
}

export const BAR_STYLES = ['glass', 'matte', 'minimal'] as const;
export type BarStyle = (typeof BAR_STYLES)[number];

/// How wide a panel bar is. `full`: across the window, 10px in from its sides;
/// `floating`: a narrower panel of its own width, in the middle of the window
/// until the viewer drags it elsewhere (bar-place.ts). The classic bar is
/// always across the window.
export const WIDTHS = ['full', 'floating'] as const;
export type Width = (typeof WIDTHS)[number];

export const PREVIEW_PLACES = ['above', 'near', 'overlap'] as const;
export type PreviewPlace = (typeof PREVIEW_PLACES)[number];

/// Where previous / play / next stand. `centered`: in the middle of the row,
/// the volume to their left; `left`: first, the volume after them.
export const TRANSPORTS = ['centered', 'left'] as const;
export type Transport = (typeof TRANSPORTS)[number];

/// How much room the bar takes. `regular`: the times on a line of their own
/// above the seekbar; `compact`: the times at the seekbar's two ends and the
/// row of controls closer under it.
export const DENSITIES = ['regular', 'compact'] as const;
export type Density = (typeof DENSITIES)[number];

/// Where the film's title is shown: at the top of the window, in the control
/// bar between the two times, or in both.
export const TITLES = ['top', 'bar', 'both'] as const;
export type TitlePlace = (typeof TITLES)[number];

export interface Appearance {
  theme: Theme;
  bar: BarStyle;
  width: Width;
  preview: PreviewPlace;
  transport: Transport;
  density: Density;
  title: TitlePlace;
}

export type AppearanceKey = keyof Appearance;
export const APPEARANCE_KEYS = [
  'theme',
  'bar',
  'width',
  'preview',
  'transport',
  'density',
  'title',
] as const satisfies readonly AppearanceKey[];

/// What the viewer picked by hand, in the order of picking; a key that is absent follows.
export type Picks = Partial<Appearance>;

export const VALUES: { [K in AppearanceKey]: readonly Appearance[K][] } = {
  theme: THEMES,
  bar: BAR_STYLES,
  width: WIDTHS,
  preview: PREVIEW_PLACES,
  transport: TRANSPORTS,
  density: DENSITIES,
  title: TITLES,
};

/// What the host can draw. Without a panel bar (version 1's window, or a host
/// started with the glass off) there is one look, and everything resolves to it.
export interface Caps {
  panel: boolean;
}

export const DEFAULT_THEME: Theme = 'glass';

// ---- The rule table ---------------------------------------------------------

const BAR_FOR_THEME: Record<Theme, BarStyle> = {
  glass: 'glass',
  matte: 'matte',
  minimal: 'minimal',
};

/// What the rest are until somebody picks: no theme or bar implies a value of its own today.
/// The preview above the bar on every bar: the owner, task 14 (`near` was the panels' until then).
const REST: Omit<Appearance, 'theme' | 'bar'> = {
  width: 'full',
  preview: 'above',
  transport: 'centered',
  density: 'regular',
  title: 'top',
};

/// Whether the title is shown in the control bar.
export function titleInBar(title: TitlePlace | undefined): boolean {
  return title === 'bar' || title === 'both';
}

/// Pairs that cannot be together, each named by why (the dictionaries' `look.clash_*`).
export type Clash = 'classic_width' | 'classic_preview' | 'classic_title' | 'compact_title' | 'compact_preview';
const CLASHES: readonly { why: Clash; keys: readonly [AppearanceKey, AppearanceKey]; bad: (l: Picks) => boolean }[] = [
  // The classic bar is a shade along the window's whole bottom: there is no panel to make narrower,
  // no edge for a preview to sit on, and the title keeps the shade at the top.
  { why: 'classic_width', keys: ['width', 'bar'], bad: (l) => l.bar === 'minimal' && l.width === 'floating' },
  { why: 'classic_preview', keys: ['preview', 'bar'], bad: (l) => l.bar === 'minimal' && l.preview !== undefined && l.preview !== 'above' },
  { why: 'classic_title', keys: ['title', 'bar'], bad: (l) => l.bar === 'minimal' && titleInBar(l.title) },
  // The compact bar has the times at the seekbar's ends, and no line above it.
  { why: 'compact_title', keys: ['title', 'density'], bad: (l) => l.density === 'compact' && titleInBar(l.title) },
  { why: 'compact_preview', keys: ['preview', 'density'], bad: (l) => l.density === 'compact' && l.preview === 'overlap' },
];
const clashes = (l: Picks): boolean => CLASHES.some((c) => c.bad(l));

/// Whether the host can draw this value at all. What another choice stands in the way of is still
/// offered: picking it moves that choice aside.
export function offered<K extends AppearanceKey>(key: K, value: Appearance[K], caps: Caps): boolean {
  if (caps.panel) return true;
  return key === 'theme' || key === 'bar' ? value === 'minimal' : value === REST[key as keyof typeof REST];
}

function pick<K extends AppearanceKey>(picks: Picks, key: K): Appearance[K] | undefined {
  const v = picks[key];
  return v !== undefined && (VALUES[key] as readonly string[]).includes(v) ? v : undefined;
}

/** The values in force, from the picks: the last one first, each that nothing already in force clashes with. */
export function resolve(picks: Picks, caps: Caps = { panel: true }): Appearance {
  if (!caps.panel) return { theme: 'minimal', bar: 'minimal', ...REST };
  let l: Picks = {};
  const keys = (Object.keys(picks) as AppearanceKey[]).filter((k) => pick(picks, k) !== undefined).reverse();
  for (const key of keys) {
    const next: Picks = { ...l, [key]: picks[key] };
    // A theme brings its bar with it, unless the bar was picked; where that bar cannot be, the default one.
    if (key === 'theme' && pick(picks, 'bar') === undefined) {
      next.bar = BAR_FOR_THEME[picks.theme!];
      if (clashes(next)) next.bar = BAR_FOR_THEME[DEFAULT_THEME];
    }
    if (!clashes(next)) l = next;
  }
  const theme = l.theme ?? DEFAULT_THEME;
  let bar = l.bar ?? BAR_FOR_THEME[theme];
  if (clashes({ ...l, bar })) bar = BAR_FOR_THEME[DEFAULT_THEME];
  return { ...REST, ...l, theme, bar };
}

/** The picks that are not in force, each with what is in its way. */
export function waiting(picks: Picks, caps: Caps = { panel: true }): Partial<Record<AppearanceKey, Clash | null>> {
  const look = resolve(picks, caps);
  const out: Partial<Record<AppearanceKey, Clash | null>> = {};
  for (const key of APPEARANCE_KEYS) {
    const v = pick(picks, key);
    if (v === undefined || v === look[key]) continue;
    const would = { ...look, [key]: v };
    out[key] = CLASHES.find((c) => c.keys.includes(key) && c.bad(would))?.why ?? null;
  }
  return out;
}

/** What a pick changed besides itself: which picks began to wait, and which came back. */
export function movedBy(before: Picks, after: Picks, caps: Caps = { panel: true }): { aside: AppearanceKey[]; back: AppearanceKey[] } {
  const was = waiting(before, caps);
  const now = waiting(after, caps);
  return {
    aside: APPEARANCE_KEYS.filter((k) => k in now && !(k in was)),
    back: APPEARANCE_KEYS.filter((k) => k in was && !(k in now) && after[k] === before[k]),
  };
}

/** What a choice would be if it followed: the value its reset returns it to. */
export function followed<K extends AppearanceKey>(picks: Picks, key: K, caps: Caps = { panel: true }): Appearance[K] {
  const rest = { ...picks };
  delete rest[key];
  return resolve(rest, caps)[key];
}

/** Whether a choice follows (nothing picked for it). */
export function follows(picks: Picks, key: AppearanceKey): boolean {
  return pick(picks, key) === undefined;
}

/** The picks with one more, the last. Picking never changes another key's value. */
export function withPick<K extends AppearanceKey>(picks: Picks, key: K, value: Appearance[K]): Picks {
  return { ...withoutPick(picks, key), [key]: value };
}

/** The picks with one returned to following. */
export function withoutPick(picks: Picks, key: AppearanceKey): Picks {
  const rest = { ...picks };
  delete rest[key];
  return rest;
}

// ---- Storage ----------------------------------------------------------------

export const APPEARANCE_KEY = 'frameplayer.appearance';
/// The seek preview's place as the build before the linked choices kept it:
/// written only on a click, so its presence was already a pick.
export const LEGACY_PREVIEW_KEY = 'frameplayer.previewPlace';

/** Stored text to picks; anything that is not a known value is no pick. */
export function parsePicks(text: string | null): Picks {
  if (!text) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object') return {};
  const out: Picks = splitLayout((raw as Record<string, unknown>).layout);
  // In the order they were picked, which is the order they were written in.
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(APPEARANCE_KEYS as readonly string[]).includes(key)) continue;
    if (typeof v !== 'string' || !(VALUES[key as AppearanceKey] as readonly string[]).includes(v)) continue;
    delete out[key as AppearanceKey];
    (out as Record<string, string>)[key] = v;
  }
  return (raw as Record<string, unknown>).v === ORDERED ? out : reorder(out);
}

/// Written with the picks since they are kept in the order of picking.
const ORDERED = 2;
/// The order that gives a profile from before that what it showed: the choice higher in the chain won.
const OLD_ORDER: readonly AppearanceKey[] = ['preview', 'transport', 'width', 'density', 'theme', 'bar'];

/**
 * The picks of a profile from before the last pick won. What such a viewer sees must not change, so they
 * are put in the order of the old chain, and a bar that floats keeps the density it followed the width to
 * (the owner, 2026-12-21: the new default is for who turns it on from now on).
 */
function reorder(picks: Picks): Picks {
  const out: Picks = {};
  for (const key of OLD_ORDER) if (picks[key] !== undefined) (out as Record<string, string>)[key] = picks[key] as string;
  if (out.density === undefined && resolve(out).width === 'floating') return withPick(out, 'density', 'compact');
  return out;
}

/**
 * The one layout choice of the first builds with looks, as the two it became.
 * What the viewer saw stays: `compact` was a compact bar with the transport
 * in the middle, and the middle is where the transport follows to, so only
 * the density is a pick; `left` and `centered` were picks of the transport on
 * a regular bar, which is where the density follows to. A key of the new
 * shape beside it wins (the caller spreads it over this).
 */
export function splitLayout(layout: unknown): Picks {
  if (layout === 'compact') return { density: 'compact' };
  if (layout === 'left' || layout === 'centered') return { transport: layout };
  return {};
}

export function serializePicks(picks: Picks): string {
  const out: Record<string, string | number> = { v: ORDERED };
  for (const key of Object.keys(picks) as AppearanceKey[]) {
    const v = pick(picks, key);
    if (v !== undefined) out[key] = v;
  }
  return JSON.stringify(out);
}

/**
 * The picks of a profile written before the linked choices.
 *
 * What such a viewer sees must not change: each value they had becomes a pick
 * **only where it differs** from what the choice would resolve to anyway, so
 * a viewer on the defaults keeps following and one who moved something keeps
 * it. `legacy` is whatever the old keys held; unknown values are no value.
 */
export function migrate(legacy: Partial<Record<AppearanceKey, string | null>>, caps: Caps = { panel: true }): Picks {
  let picks: Picks = {};
  // In the chain's own order: whether a later value differs depends on the
  // earlier picks.
  for (const key of APPEARANCE_KEYS) {
    const v = legacy[key];
    if (typeof v !== 'string' || !(VALUES[key] as readonly string[]).includes(v)) continue;
    if (offered(key, v as never, caps) && resolve(picks, caps)[key] !== v) picks = withPick(picks, key, v as never);
  }
  return picks;
}
