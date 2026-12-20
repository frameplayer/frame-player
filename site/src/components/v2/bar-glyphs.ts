/*
  The control bar's glyphs, as version 2 draws them: the `outline` style of
  src-skathi/app/src/lib/bar-icons.ts on the v2 branch, every path copied from
  it as written. The app has a filled style too (Settings → Appearance); the
  page draws only this one, the default on every bar, the minimal one included.

  A glyph is at most two paths, as there: `fill` in the text colour, `line`
  stroked with it, round ends and joins. Two names differ from the app's:
  `gear` is its `more`, `full` its `fullscreen`.

  The line is 2.1 units of the glyph's 24 on a bar across the window and 1.8
  on the floating one (`barIconLine` there): `--bar-line` in v2.css, which
  reaches the paths through `<use>` because a custom property inherits into
  the copy where a `stroke-width` attribute inside a `<symbol>` could not be
  changed from outside.
*/
export interface BarGlyphPaths {
  fill?: string
  line?: string
}

export const BAR_GLYPHS = {
  volume: {
    fill: 'M3 9.8A1.2 1.2 0 0 1 4.2 8.6L6.38 8.6A0.6 0.6 0 0 0 6.77 8.46L10.23 5.55A1.2 1.2 0 0 1 12.2 6.47L12.2 17.53A1.2 1.2 0 0 1 10.23 18.45L6.77 15.54A0.6 0.6 0 0 0 6.38 15.4L4.2 15.4A1.2 1.2 0 0 1 3 14.2z',
    line: 'M15.6 9a4.3 4.3 0 0 1 0 6M18.3 5.9a8.6 8.6 0 0 1 0 12.2',
  },
  prev: {
    fill: 'M5.85 5.6h0a1.05 1.05 0 0 1 1.05 1.05v10.7a1.05 1.05 0 0 1-1.05 1.05h-0a1.05 1.05 0 0 1-1.05-1.05v-10.7a1.05 1.05 0 0 1 1.05-1.05zM17.04 6.66A1.36 1.36 0 0 1 19.2 7.77L19.2 16.23A1.36 1.36 0 0 1 17.04 17.34L11.2 13.1A1.36 1.36 0 0 1 11.2 10.9z',
  },
  pause: {
    fill: 'M7.85 4.9h0.9a1.4 1.4 0 0 1 1.4 1.4v11.4a1.4 1.4 0 0 1-1.4 1.4h-0.9a1.4 1.4 0 0 1-1.4-1.4v-11.4a1.4 1.4 0 0 1 1.4-1.4zM15.25 4.9h0.9a1.4 1.4 0 0 1 1.4 1.4v11.4a1.4 1.4 0 0 1-1.4 1.4h-0.9a1.4 1.4 0 0 1-1.4-1.4v-11.4a1.4 1.4 0 0 1 1.4-1.4z',
  },
  next: {
    fill: 'M18.15 5.6h0a1.05 1.05 0 0 1 1.05 1.05v10.7a1.05 1.05 0 0 1-1.05 1.05h-0a1.05 1.05 0 0 1-1.05-1.05v-10.7a1.05 1.05 0 0 1 1.05-1.05zM4.8 7.77A1.36 1.36 0 0 1 6.96 6.66L12.8 10.9A1.36 1.36 0 0 1 12.8 13.1L6.96 17.34A1.36 1.36 0 0 1 4.8 16.23z',
  },
  gear: {
    fill: 'M9.3 12a2.7 2.7 0 1 0 5.4 0a2.7 2.7 0 1 0-5.4 0z',
    line: 'M8.1 5.2A2.43 2.43 0 0 0 9.21 3.81L9.29 3.53A1.63 1.63 0 0 1 10.85 2.38L13.15 2.38A1.63 1.63 0 0 1 14.71 3.53L14.79 3.81A2.43 2.43 0 0 0 15.9 5.2L15.94 5.22A2.43 2.43 0 0 0 17.69 5.49L17.98 5.42A1.63 1.63 0 0 1 19.75 6.19L20.9 8.19A1.63 1.63 0 0 1 20.69 10.11L20.49 10.33A2.43 2.43 0 0 0 19.84 11.98L19.84 12.02A2.43 2.43 0 0 0 20.49 13.67L20.69 13.89A1.63 1.63 0 0 1 20.9 15.81L19.75 17.81A1.63 1.63 0 0 1 17.98 18.58L17.69 18.51A2.43 2.43 0 0 0 15.94 18.78L15.9 18.8A2.43 2.43 0 0 0 14.79 20.19L14.71 20.47A1.63 1.63 0 0 1 13.15 21.62L10.85 21.62A1.63 1.63 0 0 1 9.29 20.47L9.21 20.19A2.43 2.43 0 0 0 8.1 18.8L8.06 18.78A2.43 2.43 0 0 0 6.31 18.51L6.02 18.58A1.63 1.63 0 0 1 4.25 17.81L3.1 15.81A1.63 1.63 0 0 1 3.31 13.89L3.51 13.67A2.43 2.43 0 0 0 4.16 12.02L4.16 11.98A2.43 2.43 0 0 0 3.51 10.33L3.31 10.11A1.63 1.63 0 0 1 3.1 8.19L4.25 6.19A1.63 1.63 0 0 1 6.02 5.42L6.31 5.49A2.43 2.43 0 0 0 8.06 5.22z',
  },
  audio: {
    fill: 'M5.3 12.8h0.8a2.1 2.1 0 0 1 2.1 2.1v4a2.1 2.1 0 0 1-2.1 2.1h-0.8a2.1 2.1 0 0 1-2.1-2.1v-4a2.1 2.1 0 0 1 2.1-2.1zM17.9 12.8h0.8a2.1 2.1 0 0 1 2.1 2.1v4a2.1 2.1 0 0 1-2.1 2.1h-0.8a2.1 2.1 0 0 1-2.1-2.1v-4a2.1 2.1 0 0 1 2.1-2.1z',
    line: 'M4.3 14.5V12a7.7 7.7 0 0 1 15.4 0v2.5',
  },
  subs: {
    line: 'M6.4 5h11.2a3.2 3.2 0 0 1 3.2 3.2v7.6a3.2 3.2 0 0 1-3.2 3.2h-11.2a3.2 3.2 0 0 1-3.2-3.2v-7.6a3.2 3.2 0 0 1 3.2-3.2zM7 10.3h2.2M12.2 10.3H17M7 14.2h5M15.2 14.2H17',
  },
  loop: {
    line: 'M16.6 3.4l3.2 3.2-3.2 3.2M19.4 6.6H8a4 4 0 0 0-4 4v1M7.4 14.2l-3.2 3.2 3.2 3.2M4.6 17.4H16a4 4 0 0 0 4-4v-1',
  },
  loopOne: {
    line: 'M16.6 3.4l3.2 3.2-3.2 3.2M19.4 6.6H8a4 4 0 0 0-4 4v1M7.4 14.2l-3.2 3.2 3.2 3.2M4.6 17.4H16a4 4 0 0 0 4-4v-1M11.1 11.1l1.5-1.1v4.3',
  },
  chapters: {
    fill: 'M2.7 5.8a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0zM2.7 12a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0zM2.7 18.2a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0z',
    line: 'M9.8 5.8h10.4M9.8 12h10.4M9.8 18.2h10.4',
  },
  cast: {
    fill: 'M2.2 16a4 4 0 0 1 4 4h-3a1 1 0 0 1-1-1z',
    line: 'M3.2 8.2V7a3 3 0 0 1 3-3h11.6a3 3 0 0 1 3 3v8.95a3 3 0 0 1-3 3h-3.6M3.2 12.4a7.7 7.7 0 0 1 6.55 6.55',
  },
  full: {
    line: 'M4 9v-2.6a2.4 2.4 0 0 1 2.4-2.4h2.6M15 4h2.6a2.4 2.4 0 0 1 2.4 2.4v2.6M20 15v2.6a2.4 2.4 0 0 1-2.4 2.4h-2.6M9 20h-2.6a2.4 2.4 0 0 1-2.4-2.4v-2.6',
  },
} satisfies Record<string, BarGlyphPaths>

export type BarGlyphName = keyof typeof BAR_GLYPHS
