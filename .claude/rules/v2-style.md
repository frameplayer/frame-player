---
paths:
  - "src-skathi/app/src/app.css"
  - "src-skathi/app/src/lib/components/**"
  - "src-skathi/app/src/routes/*.svelte"
  - "src-skathi/app/src/shell/*.svelte"
  - "src-skathi/app/src/shell/{fonts,look}.ts"
  - "src-skathi/fonts/**"
  - "src-skathi/scripts/make-{faces,font,icons}.*"
  - "src-skathi/app/src/lib/{glyphs,bar-icons,accent,face,format}.ts"
  - "src-skathi/app/src/lib/{accent,face,bar-icons}.svelte.ts"
  - "src-skathi/src/{macos,windows}/accent.rs"
---

# Version 2: the page's drawing

Tokens, icons, faces, and what Skathi draws differently from a browser. For every component of version 2.

## Tokens and states

- **The interface's materials are tokens, and a theme changes tokens only.** `app.css` (`:root` is glass, `html[data-theme='matte']`, `html[data-theme='minimal']`) holds the text levels (`--fg`, `--fg2`, `--fg3`), hairlines, fills, corners (`--r1` a control, `--r2` a group, `--r3` a sheet) and the plate of what floats (`--plate`, `--plate-blur`, `--plate-line`). A component writes no gray, corner or plate of its own. A plate is filled 90 % at least, because it may stand over a white picture; the popup menu is the measured exception (`popup-material.ts`). The two bars keep measures of their own. A new plate joins the list in `app.css` that lightens `--fg2` and `--fg3` on it.
- **No color of the accent or of a state is written in a component.** `--accent` fills what is primary (at rest `--accent-rest`, then `--accent-hover`, `--accent-press`), `--accent-hi` is a line or a glyph, `--accent-text` text, `--accent-bar` a glyph that is on, on the bar, `--on-accent` what stands on the fill. The viewer's choice (`lib/accent.ts`, its contrast tested over every hue) is written on the root by a call from `shell/look.ts` before the first paint, and on a change by a call too, never an effect: every window has it in the same frame.
- **The accent is used little**: a switch, a slider, a checkbox and a segmented choice are neutral (`--control-on`, `--on-control`, `--selected`), the seekbar is pale and its knob white, with no ring. Progress over a picture has a track of black at 80 %, the least every accent is 3:1 on. `--ok`, `--warn`, `--error` give way beside an accent near them (`statesFor`), so a state always has a glyph and a word too. The app's mark (`AppMark.svelte`) never follows accent or theme.
- **Under the pointer everything lightens, by one rule**: white at 10 %, 16 % pressed, as colors per rest: `--hover`/`--press` over nothing, `--fill-hover`/`--fill-press` over a fill, `--card-hover`/`--card-press` over a card. Not a gradient layer: Skathi paints one from a `:hover` rule at rest (KNOWN-ISSUES 67). The press rules are one list in `app.css`, heavier than a component's own `:hover`.
- **Text over the picture is 4.5:1 on white without help from the frame**: 60 % of black under the minimal bar's times and the title, a plate under the hover preview's lines.

## Icons, faces, digits

- **The page has one set of icons, and a thing has one picture.** `lib/glyphs.ts` holds what is not the control bar's, in the bar's drawing (`lib/bar-icons.ts`: round corners, a line of 2.1 units in the 24-unit box, 1.8 from 20px up); what the bar draws too is taken from the bar. A component uses `Glyph`, not a path of its own; small chevrons and crosses, Windows' window buttons, the top bar's chips and `CastIcon` stay apart.
- **The face is the viewer's choice, and its digits may be another's** (`lib/face.ts`): every stack begins `var(--face-digits), var(--face)`, written on the root before the first paint. A new face goes through `scripts/make-faces.py` with measured numbers: it rescales the file to Onest's x-height, line metrics and stems, because Skathi reads no `size-adjust`. Chinese is the system's face.
- **`fonts/onest.woff2` is one file** (`scripts/make-font.sh`): split by `unicode-range`, Skathi drew weights 500 and 600 with another subset's glyphs, while 400 looked right.
- **No tabular digits, anywhere**: not `tabular-nums`, not `tnum`, not a monospaced face (`lib/digits.test.ts`). Where a changing number would push its neighbors, the readout gets a width of its own (`timeEm` in `lib/format.ts`).

## What Skathi does differently

- **A form control starts bare**: one `:where()` rule at the end of `shell/Overrides.svelte` takes off Skathi's default padding, border, fill and font. A new control gets everything it shows from its own rule, its family through `font: inherit`. Compare builds with the `forms` step of `FPUI_GLASS_SEQ`. → [KNOWN-ISSUES 52](../../src-skathi/KNOWN-ISSUES.md)
- **`Overrides.svelte` is held to the page's classes**: its rules are `:global()`, and `css-orphans` reports a class no file writes any more.
- **No percentage width in a keyframe** (it is 0 from the first frame): `transform`. No `<span>` inside a clamped text. → [KNOWN-ISSUES 54](../../src-skathi/KNOWN-ISSUES.md)
- **A clamped text that keeps its line breaks has `text-overflow: ellipsis`**, or each paragraph after the first is one clipped line (`lib/clamped-paragraphs.test.ts`). → [KNOWN-ISSUES 120](../../src-skathi/KNOWN-ISSUES.md)
- **A rule for one language is written against `html[data-lang]`**: Skathi drops `:lang()`. Negative tracking is `--tight1` / `--tight2`, 0 in Chinese. A flex item that grows beside translated buttons keeps its old width after a change of language: such a pair is `space-between`. → [KNOWN-ISSUES 56](../../src-skathi/KNOWN-ISSUES.md)
- **What stands over the page says its own cursor** (`cursor: default`; fields `text`): Skathi asks every painted box under the pointer, and a card's `pointer` shows through the settings.
- **No viewport unit, and no box read from script during a resize by hand** → [v2-window](v2-window.md).
