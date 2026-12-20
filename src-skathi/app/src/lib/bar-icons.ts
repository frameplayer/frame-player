/**
 * The control bar's glyphs: one drawing in two styles, and how thick its line is.
 *
 * `outline` is the style of every bar: a line about as heavy as what stands beside it (the 6px seekbar, its
 * knob, the filled transport), with round ends and joins, and the small masses filled. `solid` is the same
 * drawing with the large shapes (the subtitle card, the screen of the cast glyph, the gear) and the repeat's
 * arrowheads filled. The viewer picks one in Settings → Appearance, and it holds on every bar.
 *
 * There were two unrelated sets before 2026-12-14: Material's filled glyphs on the minimal bar, and thin
 * lines (1.75 units) on the panels, which read as weaker than everything round them. The owner chose this
 * drawing from five on the bar. Every path is drawn for this player and copied from no icon font.
 *
 * A glyph is at most two paths, one filled and one stroked, so a component draws any of them the same way
 * and a mask (the track tag's hole) can be put on the pair. A hole inside a filled path winds against it:
 * the paths need no fill rule.
 *
 * The rest of the page draws the outline too, with the glyphs the bar has none of (glyphs.ts).
 */

export const BAR_ICON_STYLES = ['outline', 'solid'] as const;
export type BarIconStyle = (typeof BAR_ICON_STYLES)[number];

/// Written only for `solid`: absent is the default.
export const BAR_ICONS_KEY = 'frameplayer.barIcons';

/// `thin` and `classic` are what the two sets before these were stored as: a picked `classic`, the filled
/// set, is `solid` now, and `thin` the outline.
export function parseBarIconStyle(text: string | null): BarIconStyle {
  return text === 'solid' || text === 'classic' ? 'solid' : 'outline';
}

/// The line's thickness in the glyph's 24-unit box. Thinner on the floating bar, a lighter panel with
/// 20px glyphs: 1.5px there, 1.9 on the bar across the window. The filled style's is a step heavier, to
/// stand beside its shapes.
const LINE: Record<BarIconStyle, number> = { outline: 2.1, solid: 2.2 };
const FLOATING_LIGHTER = 0.3;
export function barIconLine(style: BarIconStyle, floating: boolean): number {
  return Math.round((LINE[style] - (floating ? FLOATING_LIGHTER : 0)) * 100) / 100;
}

export interface Glyph {
  /// Filled with the text colour.
  fill?: string;
  /// Stroked with it, `barIconLine` thick, round ends and joins.
  line?: string;
}

export type GlyphName =
  | 'volume'
  | 'muted'
  | 'leveling'
  | 'prev'
  | 'play'
  | 'pause'
  | 'next'
  | 'more'
  | 'loop'
  | 'loopOne'
  | 'queue'
  | 'chapters'
  | 'audio'
  | 'subs'
  | 'cast'
  | 'fullscreen'
  | 'fullscreenExit';

/// What the two styles draw alike: small masses (the speaker, the headphones' cups, the transport) are
/// filled in both, since at 20px their outlines fall apart into hairlines.
const SHARED = {
  leveling: {
    fill: 'M6 9.4h0a1.1 1.1 0 0 1 1.1 1.1v3a1.1 1.1 0 0 1-1.1 1.1h-0a1.1 1.1 0 0 1-1.1-1.1v-3a1.1 1.1 0 0 1 1.1-1.1zM10 7.6h0a1.1 1.1 0 0 1 1.1 1.1v6.6a1.1 1.1 0 0 1-1.1 1.1h-0a1.1 1.1 0 0 1-1.1-1.1v-6.6a1.1 1.1 0 0 1 1.1-1.1zM14 7.6h0a1.1 1.1 0 0 1 1.1 1.1v6.6a1.1 1.1 0 0 1-1.1 1.1h-0a1.1 1.1 0 0 1-1.1-1.1v-6.6a1.1 1.1 0 0 1 1.1-1.1zM18 9.4h0a1.1 1.1 0 0 1 1.1 1.1v3a1.1 1.1 0 0 1-1.1 1.1h-0a1.1 1.1 0 0 1-1.1-1.1v-3a1.1 1.1 0 0 1 1.1-1.1z',
    line: 'M3.6 4.4h16.8M3.6 19.6h16.8',
  },
  prev: {
    fill: 'M5.85 5.6h0a1.05 1.05 0 0 1 1.05 1.05v10.7a1.05 1.05 0 0 1-1.05 1.05h-0a1.05 1.05 0 0 1-1.05-1.05v-10.7a1.05 1.05 0 0 1 1.05-1.05zM17.04 6.66A1.36 1.36 0 0 1 19.2 7.77L19.2 16.23A1.36 1.36 0 0 1 17.04 17.34L11.2 13.1A1.36 1.36 0 0 1 11.2 10.9z',
  },
  play: {
    fill: 'M7.81 7.24A1.6 1.6 0 0 1 10.28 5.89L17.66 10.66A1.6 1.6 0 0 1 17.66 13.34L10.28 18.11A1.6 1.6 0 0 1 7.81 16.76z',
  },
  pause: {
    fill: 'M7.85 4.9h0.9a1.4 1.4 0 0 1 1.4 1.4v11.4a1.4 1.4 0 0 1-1.4 1.4h-0.9a1.4 1.4 0 0 1-1.4-1.4v-11.4a1.4 1.4 0 0 1 1.4-1.4zM15.25 4.9h0.9a1.4 1.4 0 0 1 1.4 1.4v11.4a1.4 1.4 0 0 1-1.4 1.4h-0.9a1.4 1.4 0 0 1-1.4-1.4v-11.4a1.4 1.4 0 0 1 1.4-1.4z',
  },
  next: {
    fill: 'M18.15 5.6h0a1.05 1.05 0 0 1 1.05 1.05v10.7a1.05 1.05 0 0 1-1.05 1.05h-0a1.05 1.05 0 0 1-1.05-1.05v-10.7a1.05 1.05 0 0 1 1.05-1.05zM4.8 7.77A1.36 1.36 0 0 1 6.96 6.66L12.8 10.9A1.36 1.36 0 0 1 12.8 13.1L6.96 17.34A1.36 1.36 0 0 1 4.8 16.23z',
  },
  queue: {
    fill: 'M15 15.85A1.1 1.1 0 0 1 16.67 14.91L20.24 17.06A1.1 1.1 0 0 1 20.24 18.94L16.67 21.09A1.1 1.1 0 0 1 15 20.15z',
    line: 'M4 5.8h16M4 12h16M4 18.2h7.4',
  },
  chapters: {
    fill: 'M2.7 5.8a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0zM2.7 12a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0zM2.7 18.2a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0z',
    line: 'M9.8 5.8h10.4M9.8 12h10.4M9.8 18.2h10.4',
  },
  audio: {
    fill: 'M5.3 12.8h0.8a2.1 2.1 0 0 1 2.1 2.1v4a2.1 2.1 0 0 1-2.1 2.1h-0.8a2.1 2.1 0 0 1-2.1-2.1v-4a2.1 2.1 0 0 1 2.1-2.1zM17.9 12.8h0.8a2.1 2.1 0 0 1 2.1 2.1v4a2.1 2.1 0 0 1-2.1 2.1h-0.8a2.1 2.1 0 0 1-2.1-2.1v-4a2.1 2.1 0 0 1 2.1-2.1z',
    line: 'M4.3 14.5V12a7.7 7.7 0 0 1 15.4 0v2.5',
  },
} satisfies Partial<Record<GlyphName, Glyph>>;

export const GLYPHS: Record<BarIconStyle, Record<GlyphName, Glyph>> = {
  outline: {
    ...SHARED,
    volume: {
      fill: 'M3 9.8A1.2 1.2 0 0 1 4.2 8.6L6.38 8.6A0.6 0.6 0 0 0 6.77 8.46L10.23 5.55A1.2 1.2 0 0 1 12.2 6.47L12.2 17.53A1.2 1.2 0 0 1 10.23 18.45L6.77 15.54A0.6 0.6 0 0 0 6.38 15.4L4.2 15.4A1.2 1.2 0 0 1 3 14.2z',
      line: 'M15.6 9a4.3 4.3 0 0 1 0 6M18.3 5.9a8.6 8.6 0 0 1 0 12.2',
    },
    muted: {
      fill: 'M3 9.8A1.2 1.2 0 0 1 4.2 8.6L6.38 8.6A0.6 0.6 0 0 0 6.77 8.46L10.23 5.55A1.2 1.2 0 0 1 12.2 6.47L12.2 17.53A1.2 1.2 0 0 1 10.23 18.45L6.77 15.54A0.6 0.6 0 0 0 6.38 15.4L4.2 15.4A1.2 1.2 0 0 1 3 14.2z',
      line: 'M16.2 9.5l5 5M21.2 9.5l-5 5',
    },
    // Six soft teeth and a filled hub: eight sharp ones round a ring were the busiest glyph of the bar.
    more: {
      fill: 'M9.3 12a2.7 2.7 0 1 0 5.4 0a2.7 2.7 0 1 0-5.4 0z',
      line: 'M8.1 5.2A2.43 2.43 0 0 0 9.21 3.81L9.29 3.53A1.63 1.63 0 0 1 10.85 2.38L13.15 2.38A1.63 1.63 0 0 1 14.71 3.53L14.79 3.81A2.43 2.43 0 0 0 15.9 5.2L15.94 5.22A2.43 2.43 0 0 0 17.69 5.49L17.98 5.42A1.63 1.63 0 0 1 19.75 6.19L20.9 8.19A1.63 1.63 0 0 1 20.69 10.11L20.49 10.33A2.43 2.43 0 0 0 19.84 11.98L19.84 12.02A2.43 2.43 0 0 0 20.49 13.67L20.69 13.89A1.63 1.63 0 0 1 20.9 15.81L19.75 17.81A1.63 1.63 0 0 1 17.98 18.58L17.69 18.51A2.43 2.43 0 0 0 15.94 18.78L15.9 18.8A2.43 2.43 0 0 0 14.79 20.19L14.71 20.47A1.63 1.63 0 0 1 13.15 21.62L10.85 21.62A1.63 1.63 0 0 1 9.29 20.47L9.21 20.19A2.43 2.43 0 0 0 8.1 18.8L8.06 18.78A2.43 2.43 0 0 0 6.31 18.51L6.02 18.58A1.63 1.63 0 0 1 4.25 17.81L3.1 15.81A1.63 1.63 0 0 1 3.31 13.89L3.51 13.67A2.43 2.43 0 0 0 4.16 12.02L4.16 11.98A2.43 2.43 0 0 0 3.51 10.33L3.31 10.11A1.63 1.63 0 0 1 3.1 8.19L4.25 6.19A1.63 1.63 0 0 1 6.02 5.42L6.31 5.49A2.43 2.43 0 0 0 8.06 5.22z',
    },
    loop: {
      line: 'M16.6 3.4l3.2 3.2-3.2 3.2M19.4 6.6H8a4 4 0 0 0-4 4v1M7.4 14.2l-3.2 3.2 3.2 3.2M4.6 17.4H16a4 4 0 0 0 4-4v-1',
    },
    loopOne: {
      line: 'M16.6 3.4l3.2 3.2-3.2 3.2M19.4 6.6H8a4 4 0 0 0-4 4v1M7.4 14.2l-3.2 3.2 3.2 3.2M4.6 17.4H16a4 4 0 0 0 4-4v-1M11.1 11.1l1.5-1.1v4.3',
    },
    subs: {
      line: 'M6.4 5h11.2a3.2 3.2 0 0 1 3.2 3.2v7.6a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-7.6a3.2 3.2 0 0 1 3.2-3.2zM7 10.3h2.2M12.2 10.3H17M7 14.2h5M15.2 14.2H17',
    },
    cast: {
      fill: 'M2.2 16a4 4 0 0 1 4 4h-3a1 1 0 0 1-1-1z',
      line: 'M3.2 8.2V7a3 3 0 0 1 3-3h11.6a3 3 0 0 1 3 3v8.95a3 3 0 0 1-3 3h-3.6M3.2 12.4a7.7 7.7 0 0 1 6.55 6.55',
    },
    fullscreen: {
      line: 'M4 9v-2.6a2.4 2.4 0 0 1 2.4-2.4h2.6M15 4h2.6a2.4 2.4 0 0 1 2.4 2.4v2.6M20 15v2.6a2.4 2.4 0 0 1-2.4 2.4h-2.6M9 20h-2.6a2.4 2.4 0 0 1-2.4-2.4v-2.6',
    },
    fullscreenExit: {
      line: 'M8.8 3.6v3.2a2 2 0 0 1-2 2h-3.2M20.4 8.8h-3.2a2 2 0 0 1-2-2v-3.2M15.2 20.4v-3.2a2 2 0 0 1 2-2h3.2M3.6 15.2h3.2a2 2 0 0 1 2 2v3.2',
    },
  },
  solid: {
    ...SHARED,
    volume: {
      fill: 'M3 10A1.4 1.4 0 0 1 4.4 8.6L6.38 8.6A0.6 0.6 0 0 0 6.77 8.46L9.9 5.83A1.4 1.4 0 0 1 12.2 6.9L12.2 17.1A1.4 1.4 0 0 1 9.9 18.17L6.77 15.54A0.6 0.6 0 0 0 6.38 15.4L4.4 15.4A1.4 1.4 0 0 1 3 14z',
      line: 'M15.6 9a4.3 4.3 0 0 1 0 6M18.3 5.9a8.6 8.6 0 0 1 0 12.2',
    },
    muted: {
      fill: 'M3 10A1.4 1.4 0 0 1 4.4 8.6L6.38 8.6A0.6 0.6 0 0 0 6.77 8.46L9.9 5.83A1.4 1.4 0 0 1 12.2 6.9L12.2 17.1A1.4 1.4 0 0 1 9.9 18.17L6.77 15.54A0.6 0.6 0 0 0 6.38 15.4L4.4 15.4A1.4 1.4 0 0 1 3 14z',
      line: 'M16.2 9.5l5 5M21.2 9.5l-5 5',
    },
    more: {
      fill: 'M7.73 4.29A3 3 0 0 0 9.07 2.68L9.12 2.54A1.71 1.71 0 0 1 10.73 1.39L13.27 1.39A1.71 1.71 0 0 1 14.88 2.54L14.93 2.68A3 3 0 0 0 16.27 4.29L16.54 4.45A3 3 0 0 0 18.6 4.8L18.75 4.77A1.71 1.71 0 0 1 20.56 5.6L21.82 7.79A1.71 1.71 0 0 1 21.64 9.77L21.54 9.88A3 3 0 0 0 20.81 11.84L20.81 12.16A3 3 0 0 0 21.54 14.12L21.64 14.23A1.71 1.71 0 0 1 21.82 16.21L20.56 18.4A1.71 1.71 0 0 1 18.75 19.23L18.6 19.2A3 3 0 0 0 16.54 19.55L16.27 19.71A3 3 0 0 0 14.93 21.32L14.88 21.46A1.71 1.71 0 0 1 13.27 22.61L10.73 22.61A1.71 1.71 0 0 1 9.12 21.46L9.07 21.32A3 3 0 0 0 7.73 19.71L7.46 19.55A3 3 0 0 0 5.4 19.2L5.25 19.23A1.71 1.71 0 0 1 3.44 18.4L2.18 16.21A1.71 1.71 0 0 1 2.36 14.23L2.46 14.12A3 3 0 0 0 3.19 12.16L3.19 11.84A3 3 0 0 0 2.46 9.88L2.36 9.77A1.71 1.71 0 0 1 2.18 7.79L3.44 5.6A1.71 1.71 0 0 1 5.25 4.77L5.4 4.8A3 3 0 0 0 7.46 4.45zM8.8 12a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0-6.4 0z',
    },
    loop: {
      fill: 'M15.8 4.4A1 1 0 0 1 17.4 3.6L20.33 5.8A1 1 0 0 1 20.33 7.4L17.4 9.6A1 1 0 0 1 15.8 8.8zM8.2 15.2A1 1 0 0 0 6.6 14.4L3.67 16.6A1 1 0 0 0 3.67 18.2L6.6 20.4A1 1 0 0 0 8.2 19.6z',
      line: 'M15.5 6.6H8a4 4 0 0 0-4 4v1M8.5 17.4H16a4 4 0 0 0 4-4v-1',
    },
    loopOne: {
      fill: 'M15.8 4.4A1 1 0 0 1 17.4 3.6L20.33 5.8A1 1 0 0 1 20.33 7.4L17.4 9.6A1 1 0 0 1 15.8 8.8zM8.2 15.2A1 1 0 0 0 6.6 14.4L3.67 16.6A1 1 0 0 0 3.67 18.2L6.6 20.4A1 1 0 0 0 8.2 19.6z',
      line: 'M15.5 6.6H8a4 4 0 0 0-4 4v1M8.5 17.4H16a4 4 0 0 0 4-4v-1M11.1 11.1l1.5-1.1v4.3',
    },
    subs: {
      fill: 'M6.2 4.4h11.6a3.8 3.8 0 0 1 3.8 3.8v7.6a3.8 3.8 0 0 1-3.8 3.8h-11.6a3.8 3.8 0 0 1-3.8-3.8v-7.6a3.8 3.8 0 0 1 3.8-3.8zM6.95 9.7a1.05 1.05 0 0 0-1.05 1.05v0a1.05 1.05 0 0 0 1.05 1.05h1.1a1.05 1.05 0 0 0 1.05-1.05v-0a1.05 1.05 0 0 0-1.05-1.05zM11.65 9.7a1.05 1.05 0 0 0-1.05 1.05v0a1.05 1.05 0 0 0 1.05 1.05h5.4a1.05 1.05 0 0 0 1.05-1.05v-0a1.05 1.05 0 0 0-1.05-1.05zM6.95 13.7a1.05 1.05 0 0 0-1.05 1.05v0a1.05 1.05 0 0 0 1.05 1.05h5a1.05 1.05 0 0 0 1.05-1.05v-0a1.05 1.05 0 0 0-1.05-1.05zM15.55 13.7a1.05 1.05 0 0 0-1.05 1.05v0a1.05 1.05 0 0 0 1.05 1.05h1.5a1.05 1.05 0 0 0 1.05-1.05v-0a1.05 1.05 0 0 0-1.05-1.05z',
    },
    cast: {
      fill: 'M2.4 9V7.8A3.8 3.8 0 0 1 6.2 4h11.6a3.8 3.8 0 0 1 3.8 3.8v8.4a3.8 3.8 0 0 1-3.8 3.8h-4.4A11 11 0 0 0 2.4 9zM2.4 16a4 4 0 0 1 4 4h-3a1 1 0 0 1-1-1z',
      line: 'M3.5 12.4a7.7 7.7 0 0 1 6.5 6.5',
    },
    fullscreen: {
      line: 'M4 9.2v-2.4a2.8 2.8 0 0 1 2.8-2.8h2.4M14.8 4h2.4a2.8 2.8 0 0 1 2.8 2.8v2.4M20 14.8v2.4a2.8 2.8 0 0 1-2.8 2.8h-2.4M9.2 20h-2.4a2.8 2.8 0 0 1-2.8-2.8v-2.4',
    },
    fullscreenExit: {
      line: 'M8.8 3.4v3a2.4 2.4 0 0 1-2.4 2.4h-3M20.6 8.8h-3a2.4 2.4 0 0 1-2.4-2.4v-3M15.2 20.6v-3a2.4 2.4 0 0 1 2.4-2.4h3M3.4 15.2h3a2.4 2.4 0 0 1 2.4 2.4v3',
    },
  },
};
