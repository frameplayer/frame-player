---
paths:
  - "{src,src-skathi/app/src}/lib/components/Osc.svelte"
  - "{src,src-skathi/app/src}/lib/components/Controls.svelte"
  - "{src,src-skathi/app/src}/lib/components/TopBar.svelte"
  - "{src,src-skathi/app/src}/lib/components/SeekBar.svelte"
  - "{src,src-skathi/app/src}/lib/components/SkipButton.svelte"
  - "{src,src-skathi/app/src}/lib/components/MiniButton.svelte"
  - "src-skathi/app/src/lib/components/{SpeedMenu,SpeedPill,MiniTab,NeuralHint,PreviewLayer,PreciseHint,StepOverlay,MoreMenu}.svelte"
  - "src-skathi/app/src/lib/{bars,bar-place,corner,title-align,seekbar}.svelte.ts"
  - "src-skathi/app/src/lib/{bar-fit,bar-place,bar-clear,bar-motion,pill-place,volume-osd,speed,drag-preview}.ts"
  - "src-skathi/app/src/shell/glass-content.ts"
  - "src-skathi/app/src/shell/Overrides.svelte"
  - "src-skathi/app/src/dev/{bar,bar-pin,seek-drag,vol-drag}.ts"
---

# The control bar, the title bar and what hangs on them

The bars, the seek preview, the pills, the mini player. The whole of a rule that ends in → is in
[`docs/rules/ui-surfaces.md`](../../docs/rules/ui-surfaces.md); what holds for every surface is
[ui-surfaces](ui-surfaces.md).

## Both generations

- **The panels are anchored to the bar, not to a number somebody added up**: `.menu`'s `bottom` is `calc(100% + 12px)` over `.osc`, the gap the timestamps keep above the seekbar. →
- **The right-hand cluster folds into one button by arithmetic, not a breakpoint.** How many buttons it has is a property of the file; `Controls` measures the row and folds when the cluster would push play off center (`rightFolds` in version 2, `collapsed` in version 1), from the same flags the buttons branch on (`showQueue`, `showChapters`, …), handed to `MoreMenu`. →
- **The hover preview keeps the video's own aspect** (`dwidth`/`dheight`, known before any frame), or the popup resizes under the pointer. What lies over it is sized `width/height: 100%`, not `auto`, which for an `<img>` is its intrinsic size. →

## Version 2: where things stand

- **Whatever stands against a bar is placed from where the bar is, measured in one place** (`bars.svelte.ts`): `--bar-reach` (the window's bottom to the bar's top, as laid out), `--bar-inset-x`, `--top-reach`; absent while the bar is not rendered, so every `var()` has a fallback. Never a number added up from paddings. →
- **A floating bar need not stand at the bottom, so ask which distance is meant.** Hung on the bar (the menus' room): `reach`, `--bar-inset-r`. Laid over the picture (the subtitles' lift, the end screen, the room's panel): `floor` / `--bar-floor`, 0 once the bar is above the window's lower 35 %. Beside a floating bar the skip button and the AnimeJaNai reminder stand in the window's lower right corner (`corner.svelte.ts`), so they do not move under the pointer that brings the bar back; with any other bar they hang on it by `--bar-reach`. The bar's place is `left`, `bottom`, `width` (`bar-place.svelte.ts`), never a transform, which `offset*` and the glass do not see; a move is announced at the release (`bars.moved`, `fp-bar-moved`).
- **The volume slider leaves a narrow row by the same arithmetic** (`sliderFolds` beside `rightFolds` in `bar-fit.ts`, tested) and stands over the mute button, drawn by hand, since a range control cannot be stood up: up on hover, a drag or a key's focus. →
- **The preview's place is the viewer's choice of three, and in none does the bar's edge run through a line of text**: `above` (default, 8px clear), `near` (on a plate of its own at the track), `overlap` (the frame on the edge, its lines inside the bar). A readout steps aside only where the preview comes within 4px of it (`previewCovers`), computed from the pointer, never read from the layout during input. With the preview off while dragging, it opens again only at the next hover (`seek.held`). →
- **With a panel for a control bar the title bar is islands, and nothing shades the top** (`TopBar.svelte`; the classic bar keeps `.topscrim`): the bar's material, 32 high, `EDGE_GAP` from the edges, each with a `--shading` rule of its own (`glass-content.ts`, `data-isle`). **Each island fades by itself**: glass inside a parent at less than full opacity has the parent for its backdrop, not the film. A round window button's light is an inset shadow: a background loses to the material, a `:hover` image is painted at rest (KNOWN-ISSUES 67); what takes the press reaches the window's edge. While islands are up the host gives the glass the whole picture, not its bottom strip.
- **Where the film's title starts is one setting for every place** (`title-align.svelte.ts`, `center` by default). At the left it gives way to its own side alone (`chrome.rightSide`); centered it leaves the wider cluster's width at both. In the bar it starts at the edge of the elapsed time's box, as wide as the longest time, so digits do not move it. →

## Version 2: the row, the pills, the mini player

- **The transport row frees what it does not show, and its quiet states are shapes, not grays** (`Controls.svelte`, `Overrides.svelte`). With one file previous and next are not drawn; centered, play stays in the middle; at the left the first glyph's ink stands on the seekbar's end (`--hang-l`, `.controls.lone svg.tri`). At a queue's end the button is disabled, its glyph white at 50 %. The speed looks the same at 1× and at any other, in a box of the widest rung (`--speed-em`), so nothing beside it moves. → [KNOWN-ISSUES 96](../../src-skathi/KNOWN-ISSUES.md)
- **The main speeds stand over the speed** (`SpeedMenu.svelte`) while the pointer or the keyboard is on either. A row sets its speed and the menu stays; the button's click is 1×, the wheel over either steps (`speedWheelAsked`), the player's keys stop at it. Its plate is the volume popup's (`.speedplate`).
- **A held speed is a state with a pill of its own** (`SpeedPill.svelte`, top center, under the title bar whether shown or not); precise seeking's hint has the same place and comes first. It stands under a subtitle or popup that reaches it (`pill-place.ts`, tested) and during one hold only moves down. Speed changed by steps is the popup's. → [mpv-playback](mpv-playback.md)
- **While the volume changes its number is on screen once**: the control's own tip over it (`raiseTip`), the OSD anywhere else (`osdVolume` and `castNudgeVolume` are silent while `volumeTipUp`). →
- **The mini player is the system's picture in picture**: `Osc.svelte` renders no `Controls` there (`.osc.pip`, restated at the end of `Overrides.svelte`); the seekbar is 12px from the sides and the bottom, with no knob, growing from 4 to 8px upwards under the pointer. The way back and play/pause are in the picture (`MiniButton.svelte`), both away while the seekbar is held, so its hint is clear down to 240x135. No close button. While casting, the casting screen stands for the picture.
