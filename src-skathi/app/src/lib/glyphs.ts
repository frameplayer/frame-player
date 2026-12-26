/**
 * The page's icons everywhere but on the control bar: the menus, the settings, the dialogs, the start screen,
 * the plugins. One drawing with the bar's (bar-icons.ts): round corners and ends, a line about as heavy as
 * the text beside it, small masses filled. What the bar draws too is the bar's own path, so a thing has one
 * picture wherever it is named; the viewer's choice of filled glyphs is for the bar alone.
 *
 * A glyph is at most two paths in a 24-unit box, one filled and one stroked.
 */
import { GLYPHS, type Glyph as Drawing } from './bar-icons';

const bar = GLYPHS.outline;

const DRAWINGS = {
  // The bar's own.
  gear: bar.more,
  audio: bar.volume,
  headphones: bar.audio,
  subs: bar.subs,
  cast: bar.cast,
  queue: bar.queue,
  list: bar.chapters,
  repeat: bar.loop,
  full: bar.fullscreen,

  folder: { line: 'M3.2 7.4A2.8 2.8 0 0 1 6 4.6h2.6a2 2 0 0 1 1.5.7l1.1 1.2a2 2 0 0 0 1.5.7H18a2.8 2.8 0 0 1 2.8 2.8v6.6a2.8 2.8 0 0 1-2.8 2.8H6a2.8 2.8 0 0 1-2.8-2.8z' },
  file: { line: 'M8.4 3.2h4.9a2 2 0 0 1 1.4.6l3.7 3.7a2 2 0 0 1 .6 1.4v8.7a3.2 3.2 0 0 1-3.2 3.2H8.4a3.2 3.2 0 0 1-3.2-3.2V6.4a3.2 3.2 0 0 1 3.2-3.2zM13.4 3.7v2.9a2 2 0 0 0 2 2h3' },
  magnet: { line: 'M6 3.8h2.2a1 1 0 0 1 1 1V12a2.8 2.8 0 0 0 5.6 0V4.8a1 1 0 0 1 1-1H18a1 1 0 0 1 1 1V12a7 7 0 0 1-14 0V4.8a1 1 0 0 1 1-1zM5.2 8.2h3.8M15 8.2h3.8' },
  link: { line: 'M10 13.5a4.6 4.6 0 0 0 6.9.5l2.7-2.7a4.6 4.6 0 0 0-6.5-6.5l-1.6 1.6M14 10.5a4.6 4.6 0 0 0-6.9-.5l-2.7 2.7a4.6 4.6 0 0 0 6.5 6.5l1.6-1.6' },
  grid: { line: 'M5.7 3.8h2.6a1.9 1.9 0 0 1 1.9 1.9v2.6a1.9 1.9 0 0 1-1.9 1.9h-2.6a1.9 1.9 0 0 1-1.9-1.9v-2.6a1.9 1.9 0 0 1 1.9-1.9zM15.7 3.8h2.6a1.9 1.9 0 0 1 1.9 1.9v2.6a1.9 1.9 0 0 1-1.9 1.9h-2.6a1.9 1.9 0 0 1-1.9-1.9v-2.6a1.9 1.9 0 0 1 1.9-1.9zM5.7 13.8h2.6a1.9 1.9 0 0 1 1.9 1.9v2.6a1.9 1.9 0 0 1-1.9 1.9h-2.6a1.9 1.9 0 0 1-1.9-1.9v-2.6a1.9 1.9 0 0 1 1.9-1.9zM15.7 13.8h2.6a1.9 1.9 0 0 1 1.9 1.9v2.6a1.9 1.9 0 0 1-1.9 1.9h-2.6a1.9 1.9 0 0 1-1.9-1.9v-2.6a1.9 1.9 0 0 1 1.9-1.9z' },
  people: {
    fill: 'M5.6 8.3a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0-6.8 0z',
    line: 'M3 19.4c.3-3.2 2.9-5.1 6-5.1s5.7 1.9 6 5.1M15.8 5.3a3.2 3.2 0 0 1 0 6M18.2 14.7c1.8.7 2.9 2.4 3 4.7',
  },
  search: { line: 'M4.2 10.8a6.6 6.6 0 1 0 13.2 0a6.6 6.6 0 1 0-13.2 0zM15.8 15.8l4.2 4.2' },
  // The wheel between the buttons.
  mouse: { line: 'M12 3a6 6 0 0 0-6 6v6a6 6 0 0 0 12 0V9a6 6 0 0 0-6-6zM12 7.2v3' },
  cross: { line: 'M6 6l12 12M18 6L6 18' },
  pin: { line: 'M9.6 3.6h4.8a1.2 1.2 0 0 1 1.2 1.4l-.6 3.7a2 2 0 0 0 .5 1.6l1.3 1.4a1.1 1.1 0 0 1-.8 1.9H8a1.1 1.1 0 0 1-.8-1.9l1.3-1.4a2 2 0 0 0 .5-1.6L8.4 5a1.2 1.2 0 0 1 1.2-1.4zM12 14v6.4' },
  back: { line: 'M15 5l-7 7 7 7' },
  next: { line: 'M9 5l7 7-7 7' },
  plus: { line: 'M12 5v14M5 12h14' },
  pencil: { line: 'M14.6 5.2l4.2 4.2M4.6 15.4L15.2 4.8a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L8.6 19.4l-3.4.8a1 1 0 0 1-1.4-1.4z' },
  trash: { line: 'M4.2 6.6h15.6M9 6.4V5.6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v.8M6.2 6.8l.7 11a2.8 2.8 0 0 0 2.8 2.6h4.6a2.8 2.8 0 0 0 2.8-2.6l.7-11' },
  hidden: { line: 'M4 4l16 16M9.5 5.8c.8-.2 1.6-.3 2.5-.3 6 0 9.5 6.5 9.5 6.5s-1.2 2.2-3.3 4M6.3 7.7C3.8 9.4 2.5 12 2.5 12S6 18.5 12 18.5c1.3 0 2.5-.3 3.6-.8' },
  disk: {
    fill: 'M15.55 15.9a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0-2.5 0z',
    line: 'M6.4 5.4h11.2a3.2 3.2 0 0 1 3.2 3.2v6.8a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-6.8a3.2 3.2 0 0 1 3.2-3.2zM3.6 13h16.8',
  },
  frame: {
    fill: 'M9.1 12a2.9 2.9 0 1 0 5.8 0a2.9 2.9 0 1 0-5.8 0z',
    line: bar.fullscreen.line,
  },
  shape: { line: 'M7 2.8v11.4a2.8 2.8 0 0 0 2.8 2.8h11.4M2.8 7h11.4a2.8 2.8 0 0 1 2.8 2.8v11.4' },
  color: {
    fill: 'M12 3.4a8.6 8.6 0 0 0 0 17.2z',
    line: 'M3.4 12a8.6 8.6 0 1 0 17.2 0a8.6 8.6 0 1 0-17.2 0z',
  },
  mini: {
    fill: 'M13 11.6h3.4a1.4 1.4 0 0 1 1.4 1.4v1.8a1.4 1.4 0 0 1-1.4 1.4h-3.4a1.4 1.4 0 0 1-1.4-1.4v-1.8a1.4 1.4 0 0 1 1.4-1.4z',
    line: 'M6.4 5h11.2a3.2 3.2 0 0 1 3.2 3.2v7.6a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-7.6a3.2 3.2 0 0 1 3.2-3.2z',
  },
  window: { line: 'M6.4 5h11.2a3.2 3.2 0 0 1 3.2 3.2v7.6a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-7.6a3.2 3.2 0 0 1 3.2-3.2zM3.6 9.6h16.8' },
  external: { line: 'M14.2 3.8h4a2 2 0 0 1 2 2v4M19.8 4.2l-8.6 8.6M18.2 14.4v2.8a3 3 0 0 1-3 3H6.8a3 3 0 0 1-3-3V8.8a3 3 0 0 1 3-3h2.8' },
  tv: { line: 'M6.4 4.2h11.2a3.2 3.2 0 0 1 3.2 3.2v6.2a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-6.2a3.2 3.2 0 0 1 3.2-3.2zM8.6 20.2h6.8' },
  film: { line: 'M6.4 4.4h11.2a3.2 3.2 0 0 1 3.2 3.2v8.8a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-8.8a3.2 3.2 0 0 1 3.2-3.2zM8 4.6v14.8M16 4.6v14.8M3.6 12H8M16 12h4.4' },
  keys: {
    fill: 'M6.05 10.2a1.15 1.15 0 1 0 2.3 0a1.15 1.15 0 1 0-2.3 0zM10.85 10.2a1.15 1.15 0 1 0 2.3 0a1.15 1.15 0 1 0-2.3 0zM15.65 10.2a1.15 1.15 0 1 0 2.3 0a1.15 1.15 0 1 0-2.3 0z',
    line: 'M5.8 5.8h12.4a3.2 3.2 0 0 1 3.2 3.2v6a3.2 3.2 0 0 1-3.2 3.2h-12.4a3.2 3.2 0 0 1-3.2-3.2v-6a3.2 3.2 0 0 1 3.2-3.2zM8.6 14.4h6.8',
  },
  copy: { line: 'M11.8 9h5.8a2.8 2.8 0 0 1 2.8 2.8v5.8a2.8 2.8 0 0 1-2.8 2.8h-5.8a2.8 2.8 0 0 1-2.8-2.8v-5.8a2.8 2.8 0 0 1 2.8-2.8zM15 5.2a2.2 2.2 0 0 0-1.8-1.6H6.4a2.8 2.8 0 0 0-2.8 2.8v6.8a2.2 2.2 0 0 0 1.6 1.8' },
  clock: { line: 'M3.4 12a8.6 8.6 0 1 0 17.2 0a8.6 8.6 0 1 0-17.2 0zM12 7.2V12l3.2 2' },
  warn: {
    fill: 'M10.75 16.7a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0-2.5 0z',
    line: 'M10 4.9a2.3 2.3 0 0 1 4 0l6.7 11.7a2.3 2.3 0 0 1-2 3.4H5.3a2.3 2.3 0 0 1-2-3.4zM12 9.6v3.6',
  },
  refresh: { line: 'M19.5 12a7.5 7.5 0 1 1-2.3-5.4l2.1 1.9M19.5 4.2v4.2h-4.2' },
  info: {
    fill: 'M10.75 7.9a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0-2.5 0z',
    line: 'M3.4 12a8.6 8.6 0 1 0 17.2 0a8.6 8.6 0 1 0-17.2 0zM12 11.6v4.6',
  },
  check: { line: 'M4.5 12.5l5 5 10-11' },
  // The settings' sections that no menu has. A palette: a card with a picture and a line was the subtitles' twin.
  look: {
    fill: 'M6.15 12.2a1.35 1.35 0 1 0 2.7 0a1.35 1.35 0 1 0-2.7 0zM8.25 8.2a1.35 1.35 0 1 0 2.7 0a1.35 1.35 0 1 0-2.7 0zM12.85 7.8a1.35 1.35 0 1 0 2.7 0a1.35 1.35 0 1 0-2.7 0z',
    line: 'M12 3.4a8.6 8.6 0 1 0 0 17.2c1.4 0 2.2-.9 2.2-2 0-1.4-1.1-1.7-1.1-2.9 0-1 .8-1.7 1.9-1.7h2.2a3.4 3.4 0 0 0 3.4-3.4c0-4-3.8-7.2-8.6-7.2z',
  },
  download: { line: 'M12 3.8v10.8M7.4 10.2l4.6 4.6 4.6-4.6M4.8 19.8h14.4' },
  plug: { line: 'M9 3.4v3.8M15 3.4v3.8M7 7.6h10a1 1 0 0 1 1 1v3a5.2 5.2 0 0 1-5.2 5.2h-1.6A5.2 5.2 0 0 1 6 11.6v-3a1 1 0 0 1 1-1zM12 17.2v3.4' },
  // As large in the box as the line drawings: a smaller one put the box's empty side on a button's padding.
  play: { fill: 'M6 5.2A1.9 1.9 0 0 1 8.9 3.6L19.4 10.4A1.9 1.9 0 0 1 19.4 13.6L8.9 20.4A1.9 1.9 0 0 1 6 18.8z' },
  // To the beginning: the triangle turned round and the line it goes back to.
  start: { fill: 'M5.6 5.45h.3a1.1 1.1 0 0 1 1.1 1.1v10.9a1.1 1.1 0 0 1-1.1 1.1h-.3a1.1 1.1 0 0 1-1.1-1.1V6.55a1.1 1.1 0 0 1 1.1-1.1zM17.2 5.7A1.4 1.4 0 0 1 19.4 6.85V17.15A1.4 1.4 0 0 1 17.2 18.3L9.5 13.15A1.4 1.4 0 0 1 9.5 10.85z' },
  // Past a stretch of the film (the skip button): not `next`, which is the next file's.
  ahead: { fill: 'M3.6 7.3A1.3 1.3 0 0 1 5.6 6.2L11.9 10.9A1.3 1.3 0 0 1 11.9 13.1L5.6 17.8A1.3 1.3 0 0 1 3.6 16.7zM12.8 7.3A1.3 1.3 0 0 1 14.8 6.2L21.1 10.9A1.3 1.3 0 0 1 21.1 13.1L14.8 17.8A1.3 1.3 0 0 1 12.8 16.7z' },
  // From the start once more (the end screen). Filled, as `play` is, and the drawing plugins put on a
  // title's button that starts it over.
  again: { fill: 'M12 4.4A8.4 8.4 0 1 1 3.6 12.8A1.1 1.1 0 0 1 5.8 12.8A6.2 6.2 0 1 0 12 6.6zM12.6 2.6V8.4A1.1 1.1 0 0 1 10.9 9.3L7.4 6.4A1.1 1.1 0 0 1 7.4 4.6L10.9 1.7A1.1 1.1 0 0 1 12.6 2.6z' },
  dots: { fill: 'M3.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0zM10.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0zM17.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0z' },
  // A screen with an arrow coming down into it: the picture comes back from the television.
  here: {
    line: 'M6.4 4.6h11.2a3.2 3.2 0 0 1 3.2 3.2v6.2a3.2 3.2 0 0 1-3.2 3.2H6.4a3.2 3.2 0 0 1-3.2-3.2V7.8a3.2 3.2 0 0 1 3.2-3.2zM8.6 20.6h6.8M12 8.2v5.4M9.8 11.6l2.2 2.2 2.2-2.2',
  },
  // A television's own settings, in its row of the cast menu.
  sliders: {
    line: 'M4 8h8.4M17.6 8H20M4 16h4.4M13.6 16H20M12.4 8a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0zM8.4 16a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0z',
  },
  // Filled when on (Glyph.svelte, `solid`).
  star: { line: 'M12 3.2l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1-5.4-3-5.4 3 1.1-6.1-4.5-4.3 6.1-.8z' },
  heart: { line: 'M12 20.3s-7.2-4.4-8.9-9.1C2 8 4 4.8 7.3 4.8c1.9 0 3.5 1 4.7 2.8 1.2-1.8 2.8-2.8 4.7-2.8 3.3 0 5.3 3.2 4.2 6.4-1.7 4.7-8.9 9.1-8.9 9.1z' },
  // The player's own thanks, not the plugins' `heart`: red by Glyph.svelte.
  love: { fill: 'M12 20.7s-7.6-4.6-9.4-9.5C1.4 7.9 3.6 4.4 7.1 4.4c2 0 3.6 1.1 4.9 2.9 1.3-1.8 2.9-2.9 4.9-2.9 3.5 0 5.7 3.5 4.5 6.8-1.8 4.9-9.4 9.5-9.4 9.5z' },
} satisfies Record<string, Drawing>;

export type GlyphName = keyof typeof DRAWINGS;
export const ICON_DRAWINGS: Record<GlyphName, Drawing> = DRAWINGS;

/// The line's thickness in the 24-unit box: the bar's, and lighter from 20px up, where the same share of a
/// larger box outweighs the words round it (an empty state's 28px glyph).
export const iconLine = (size: number): number => (size < 20 ? 2.1 : 1.8);
