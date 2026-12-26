---
paths:
  - "src-skathi/app/src/lib/appearance*.ts"
  - "src-skathi/app/src/lib/window-look*.ts"
  - "src-skathi/app/src/lib/look-*.ts"
  - "src-skathi/app/src/lib/{bar-motion,parts}.ts"
  - "src-skathi/app/src/lib/glass-rim.svelte.ts"
  - "src-skathi/app/src/lib/title-align.svelte.ts"
  - "src-skathi/app/src/lib/components/{LookChoices,LookLive,Rounding,AccentPicker,Parts}.svelte"
  - "src-skathi/app/src/lib/components/settings/{LookPicture,LookTab}.svelte"
  - "src-skathi/src/macos/{corners.m,glass.rs}"
  - "src-skathi/src/windows/glass.rs"
---

# The look (version 2)

The linked choices of the appearance, their live editor, the corners, the picture in the settings. Tokens and the accent
are [v2-style](v2-style.md)'s, the islands and the preview's place [ui-bars](ui-bars.md)'s.

## Rules

- **The look is seven linked choices, only a pick is stored, and of two that cannot stand together the last one picked wins** (`appearance.ts`, tested): theme, the bar's style, width and density, the places of the transport, the seek preview and the title. `CLASHES` is the whole list of what cannot be together; `resolve` goes from the last pick back (the stored object's order is the order picked). A pick that gave way is kept, waits (`waiting`) and comes back by itself, and the row says so, so no value is disabled for another's sake.
- **Readers take `appearance.look`, never the picks; what draws the bar reads `appearance.drawn`**, the look it has now, or it changes before the fade has hidden it. The stylesheet reads the root's `data-theme`, `data-bar-style`, `data-glass`, `data-bar`, `data-transport`, `data-density`, written by one effect (`appearance.svelte.ts`).
- **A change of the bar's layout alone moves it; a change of material fades it out around the write.** Moving: the new layout is written at once and each part travels by the Web Animations API (`bar-motion.ts`), the material on `.oscplate`, an open seek preview along with it (`glideTip`). What measures inside the bar asks `barMoving()` first and registers with `onBarLaidOut`. Not `startViewTransition`: Skathi draws no glass in one.
- **A new value** is a row in the rule table, a name in `LookChoices.svelte` (the one implementation, in three forms: `settings`, `short` for onboarding, `live`), its change in the picture (`look-picture.ts`) and a string in three languages.
- **The look has a live editor** (`look-live.svelte.ts`): over a film `LookLive.svelte`, beside the picture with the bars held up (`overlays.look`); with no film, onboarding's panel with the look alone (`startOnboarding('look')`), which does not count as the setup done. "As it was" is `restoreLook` of the look at opening, so a choice added to the editor is added to `lookNow`.
- **The corners are concentric**: one slider for the window's (20 to 26), and the islands' and the bar's are that less the gap (`window-look.ts`, tested; `--win-r`, `--isl-r`, `--bar-r`), or each on its own. The window's is the host's (`corners.m`, macOS), square in fullscreen, at most 18 in the mini player, the system's under the classic bar.
- **On Windows the window's corners are the system's, and the slider sets the inside alone.** Tried and refused: the system's shadow stays square round a cut window, a shadow in a window of its own trails a resize, a window without the system's frame leaves a gap when snapped, `SetWindowRgn` has jagged edges. Open until Skathi can cut the window and its shadow to a radius.
- **The look has one picture in the settings, its parts placed by arithmetic** (`LookPicture.svelte`, `look-picture.ts`, tested): each is absolute, so a change moves it from where it was. The panel and the classic bar's shade are two layers that only fade: one box that was both dropped into the panel from the shade's size. It scrolls with the page.
