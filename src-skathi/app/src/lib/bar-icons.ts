/**
 * The control bar's glyphs, in two sets, and which set a bar draws.
 *
 * `classic` is the set the bar has always had: Material's filled glyphs, each
 * filling most of its 24-unit box. Over the glass and matte panels they read
 * as heavy (the headphones and the subtitle card are solid blots of 150–200
 * square units, where a line glyph of the same size is about 60), so the panels
 * have a `thin` set beside it: line glyphs 1.75 units thick with round ends,
 * and the transport (previous, play, pause, next) still filled, because the
 * main action keeps its weight when everything around it gets lighter. The
 * owner chose it on 2026-12-12 from five sets drawn on the bar ("IINA" there);
 * every path here is drawn for this player and copied from no icon font.
 *
 * The minimal bar is version 1's, and its filled glyphs suit it: `auto`, the
 * choice nobody has to make, is `classic` there and `thin` on a panel. A
 * choice made by hand holds on every bar.
 *
 * A glyph is at most two paths, one filled and one stroked, so a component
 * draws any of them the same way and a mask (the track tag's hole) can be put
 * on the pair.
 */

import type { BarStyle } from './appearance';

export const BAR_ICON_CHOICES = ['auto', 'thin', 'classic'] as const;
export type BarIconChoice = (typeof BAR_ICON_CHOICES)[number];
export type BarIconSet = Exclude<BarIconChoice, 'auto'>;

/// Written only for a choice made by hand: absent is `auto`.
export const BAR_ICONS_KEY = 'frameplayer.barIcons';

export function parseBarIconChoice(text: string | null): BarIconChoice {
  return (BAR_ICON_CHOICES as readonly string[]).includes(text ?? '') ? (text as BarIconChoice) : 'auto';
}

export function resolveBarIcons(choice: BarIconChoice, bar: BarStyle): BarIconSet {
  if (choice !== 'auto') return choice;
  return bar === 'minimal' ? 'classic' : 'thin';
}

export interface Glyph {
  /// Filled with the text colour.
  fill?: string;
  /// Stroked with it, `.line` in the stylesheet that draws it (1.75 units, round ends and joins).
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

/// The speaker of the thin set, shared by the volume and the mute.
const SPEAKER = 'M3.6 9.5h2.8l4.2-3.6a.5.5 0 0 1 .8.4v11.4a.5.5 0 0 1-.8.4l-4.2-3.6H3.6a.6.6 0 0 1-.6-.6V10.1a.6.6 0 0 1 .6-.6z';

export const GLYPHS: Record<BarIconSet, Record<GlyphName, Glyph>> = {
  classic: {
    volume: { fill: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z' },
    muted: {
      fill: 'M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5v-.7zM19 12a7 7 0 0 1-1.2 3.9l1.5 1.5A9 9 0 0 0 21 12a9 9 0 0 0-7-8.8v2.1A7 7 0 0 1 19 12zM4.3 3L3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.2a6.9 6.9 0 0 1-2.3 1.2v2.1a9 9 0 0 0 3.7-1.8L20 21.7 21.3 20 4.3 3zM12 4L9.9 6.1 12 8.2V4z',
    },
    leveling: { fill: 'M3 4.5h18V6H3zM3 18h18v1.5H3zM5 9h2v6H5zm4-1.5h2v9H9zm4 0h2v9h-2zm4 1.5h2v6h-2z' },
    prev: { fill: 'M6 6h2v12H6zm3.5 6l8.5 6V6z' },
    play: { fill: 'M8 5v14l11-7z' },
    pause: { fill: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z' },
    next: { fill: 'M16 6h2v12h-2zM6 18l8.5-6L6 6z' },
    // Material's own settings glyph, which fills ~19 of the 24-unit box — the size its neighbours are drawn to.
    more: {
      fill: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
    },
    loop: { fill: 'M17 7H7v3l-4-4 4-4v3h12v6h-2V7zM7 17h10v-3l4 4-4 4v-3H5v-6h2v4z' },
    // The digit in the gap between the two arrows (y 7–17), where Material's repeat_one puts it, drawn
    // as a path rather than a "1" glyph, which has no dependable centre in the em square.
    loopOne: { fill: 'M17 7H7v3l-4-4 4-4v3h12v6h-2V7zM7 17h10v-3l4 4-4 4v-3H5v-6h2v4zM13 15V9h-1l-2 1v1h1.5v4H13z' },
    // Queue and chapters share their rows exactly (2.4 thick on 3.6 / 10.8 / 18, a 1.2-unit grid that
    // lands on whole pixels in a 20px box), so the two read as one family side by side. The queue's
    // play mark is narrow, so it does not read as a second arrowhead beside the loop's.
    queue: { fill: 'M2.4 3.6h19.2v2.4H2.4zM2.4 10.8h19.2v2.4H2.4zM2.4 18h13.2v2.4H2.4zM16.8 16.4v5.6l4.8-2.8z' },
    chapters: {
      fill: 'M8.4 3.6h13.2v2.4H8.4zM8.4 10.8h13.2v2.4H8.4zM8.4 18h13.2v2.4H8.4zM2.4 4.8a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0zM2.4 12a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0zM2.4 19.2a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0z',
    },
    audio: { fill: 'M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 1 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z' },
    subs: { fill: 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM6 10h2v2H6v-2zm8 6H6v-2h8v2zm4 0h-2v-2h2v2zm0-4H10v-2h8v2z' },
    cast: {
      fill: 'M21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11z',
    },
    fullscreen: { fill: 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z' },
    fullscreenExit: { fill: 'M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z' },
  },
  thin: {
    volume: { line: `${SPEAKER}M14.6 9.2a4 4 0 0 1 0 5.6M17.3 6.6a7.6 7.6 0 0 1 0 10.8` },
    muted: { line: `${SPEAKER}M15 9.5l5 5M20 9.5l-5 5` },
    leveling: { line: 'M3 5.25h18M3 18.75h18M6 9.75v4.5M10 8.25v7.5M14 8.25v7.5M18 9.75v4.5' },
    prev: {
      fill: 'M5.5 6.5a1 1 0 0 1 2 0v11a1 1 0 0 1-2 0zM18.5 6.9v10.2a.8.8 0 0 1-1.25.66l-7.4-5.1a.8.8 0 0 1 0-1.32l7.4-5.1a.8.8 0 0 1 1.25.66z',
    },
    // Starts at x 8 like the classic triangle and the pause bars at 6.5 like the classic's 6, so the
    // lone-file nudge of the triangle (`svg.tri`, Overrides.svelte) holds for both sets.
    play: { fill: 'M8 5.9v12.2a.7.7 0 0 0 1.07.6l9.6-6.1a.7.7 0 0 0 0-1.2l-9.6-6.1A.7.7 0 0 0 8 5.9z' },
    pause: {
      fill: 'M6.5 6.2a.7.7 0 0 1 .7-.7h1.4a.7.7 0 0 1 .7.7v11.6a.7.7 0 0 1-.7.7H7.2a.7.7 0 0 1-.7-.7zM14.7 6.2a.7.7 0 0 1 .7-.7h1.4a.7.7 0 0 1 .7.7v11.6a.7.7 0 0 1-.7.7h-1.4a.7.7 0 0 1-.7-.7z',
    },
    next: {
      fill: 'M18.5 6.5a1 1 0 0 0-2 0v11a1 1 0 0 0 2 0zM5.5 6.9v10.2a.8.8 0 0 0 1.25.66l7.4-5.1a.8.8 0 0 0 0-1.32l-7.4-5.1A.8.8 0 0 0 5.5 6.9z',
    },
    more: {
      line: 'M10.25 4.71L10.72 2.49L13.28 2.49L13.75 4.71A7.5 7.5 0 0 1 15.92 5.61L17.82 4.37L19.63 6.18L18.39 8.08A7.5 7.5 0 0 1 19.29 10.25L21.51 10.72L21.51 13.28L19.29 13.75A7.5 7.5 0 0 1 18.39 15.92L19.63 17.82L17.82 19.63L15.92 18.39A7.5 7.5 0 0 1 13.75 19.29L13.28 21.51L10.72 21.51L10.25 19.29A7.5 7.5 0 0 1 8.08 18.39L6.18 19.63L4.37 17.82L5.61 15.92A7.5 7.5 0 0 1 4.71 13.75L2.49 13.28L2.49 10.72L4.71 10.25A7.5 7.5 0 0 1 5.61 8.08L4.37 6.18L6.18 4.37L8.08 5.61A7.5 7.5 0 0 1 10.25 4.71ZM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0z',
    },
    loop: { line: 'M17 4.5l2.5 2.5L17 9.5M19.5 7H8a4 4 0 0 0-4 4v.5M7 19.5 4.5 17 7 14.5M4.5 17H16a4 4 0 0 0 4-4v-.5' },
    loopOne: {
      line: 'M17 4.5l2.5 2.5L17 9.5M19.5 7H8a4 4 0 0 0-4 4v.5M7 19.5 4.5 17 7 14.5M4.5 17H16a4 4 0 0 0 4-4v-.5M11.3 10.6l1.2-.8v4.4',
    },
    queue: {
      line: 'M4 6.5h16M4 12h16M4 17.5h9',
      fill: 'M16.5 14.8v5.4a.4.4 0 0 0 .6.34l4.2-2.7a.4.4 0 0 0 0-.68l-4.2-2.7a.4.4 0 0 0-.6.34z',
    },
    chapters: {
      line: 'M9.5 6.5H20M9.5 12H20M9.5 17.5H20M6.4 6.5a1.4 1.4 0 1 0-2.8 0 1.4 1.4 0 1 0 2.8 0zM6.4 12a1.4 1.4 0 1 0-2.8 0 1.4 1.4 0 1 0 2.8 0zM6.4 17.5a1.4 1.4 0 1 0-2.8 0 1.4 1.4 0 1 0 2.8 0z',
    },
    audio: {
      line: 'M4 16.5V12.5a8 8 0 0 1 16 0v4M4 14.5h2a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5.5A1.5 1.5 0 0 1 4 18.5zM20 14.5h-2a1 1 0 0 0-1 1V19a1 1 0 0 0 1 1h.5a1.5 1.5 0 0 0 1.5-1.5z',
    },
    subs: {
      line: 'M6 4.5h12A2.5 2.5 0 0 1 20.5 7v8a2.5 2.5 0 0 1-2.5 2.5h-6.5L7 20.5v-3H6A2.5 2.5 0 0 1 3.5 15V7A2.5 2.5 0 0 1 6 4.5zM7.5 9.5h9M7.5 13h6',
    },
    cast: {
      line: 'M3 8V6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5H14M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4',
      fill: 'M2.5 19.4a1.1 1.1 0 1 0 2.2 0 1.1 1.1 0 1 0-2.2 0z',
    },
    fullscreen: { line: 'M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3' },
    fullscreenExit: { line: 'M9 4v3a2 2 0 0 1-2 2H4M20 9h-3a2 2 0 0 1-2-2V4M15 20v-3a2 2 0 0 1 2-2h3M4 15h3a2 2 0 0 1 2 2v3' },
  },
};
