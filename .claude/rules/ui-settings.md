---
paths:
  - "{src,src-skathi/app/src}/lib/settings/**"
  - "{src,src-skathi/app/src}/lib/components/settings/**"
  - "{src,src-skathi/app/src}/lib/components/SettingsDialog.svelte"
  - "{src,src-skathi/app/src}/lib/components/Dialog.svelte"
  - "src-skathi/app/src/lib/components/SettingsHost.svelte"
  - "src-skathi/app/src/lib/settings-place*.ts"
  - "src-skathi/app/src/host/settings-window.ts"
  - "src-skathi/app/src/dev/settings-drive.ts"
---

# The settings

The settings sheet, its rows, and version 2's settings in a window of their own. The whole of a rule that ends in → is
in [`docs/rules/ui-surfaces.md`](../../docs/rules/ui-surfaces.md); what holds for every surface is
[ui-surfaces](ui-surfaces.md).

## Both generations

- **A dialog's backdrop does not take the title bar away.** A press in its top `TITLEBAR_STRIP` starts a window drag (`dragFromTitleStrip` in `chrome.svelte.ts`), and its click is let go (`pressMovedWindow` in `Dialog`); not in fullscreen or the mini player.
- **A click closes the dialog only when pressed and released on the backdrop** (`pressedOnBackdrop`): a click whose ends are on different elements goes to their common ancestor, so a drag out of a slider used to close it.
- **Escape does not close the settings on the shortcuts tab** (`overlays.settingsOnKeys`): there it is the key recorder's.
- **A slider whose effect is on the picture turns the sheet see-through while dragged.** `peek` on `Dialog` keeps the panel marked `peek-keep`, that panel its `live` row, and `chrome.tuning` takes the bars away. Version 2: `peek-keep` is a direct child of the settings' page, and only over a film (`filmBehind`).
- **mpv's options**: defaults are `initialOptions` in `initPlayer` (`player/session.ts`), the viewer's come from the data folder's `mpv.conf` (`wid` filtered out). A new one is a `SettingDef` in `settings/mpv-settings.svelte.ts`: applied live, written by a surgical line edit. →
- **Two control shapes, chosen by the value**: a pill (`.segmented`) picks one of several *named* values, a slider covers a range; a `.switch` is on or off. The write is debounced (`CONF_WRITE_MS`) with one timer per key, or a second slider cancels the first one's write. The step divides the distance from `min` to mpv's default exactly, or the default is unreachable and its line never clears. →
- Version 1: a new tab, or a wider label, means measuring the sheet's width again: a tab past the edge is simply gone. →

## Version 2

- **A row is `SettingRow` (or `SwitchRow`), named by its label's dictionary key, and `settings/sections.ts` lists it** for the search (`sections.test.ts` fails on a difference). What viewers call it besides goes into `settings/search-words.ts`. A control that does not fit goes under its label by itself; a control that is a list has its label at the list's top (`top`).
- **A field is `SetField`: a text field has no `change` event in Skathi**, so it is saved on Enter and on blur. The search never focuses a found row's control: the Enter that led there may repeat, and the control may erase something.
- **The sheet takes the window, and the control bar is away while it is up** (`chrome.oscAway`; `SHEET_INSET`, `settings-place.ts`: 52 at the top, 24 elsewhere). Standing over the bar it changed its height with every setting that moved the bar. Its size is counted from the window: in Skathi a percent inside `min()` in the padded grid is of the whole backdrop.
- **The sheet is hidden while the window is resized by hand** (`hideWhileResizing` on `Dialog`: `visibility: hidden`, the dimming kept): drawing it was the cost (Windows: 26 against 14.6 ms a step), and `display: none` did not win it back. Its width for the narrow layout is read at the release.
- **Where the settings open is decided once, as they open**: `openSettings` (`overlays.svelte.ts`) is the one way in, `choosePlace` (`settings-place.ts`, tested) says `sheet` or `window`. The mini player always a window, fullscreen always the sheet, otherwise whether the sheet gets `SETTINGS_NEED.min` (`settings/need.ts`, 532x414, measured by the `audit` step of `FPUI_GLASS_SETTINGS_SEQ`). The place holds until they close, except that macOS fullscreen takes them into the sheet (`FULLSCREEN_TAKES_SETTINGS`) with section, search and scroll (`takeCarried`). → [KNOWN-ISSUES 62, 103](../../src-skathi/KNOWN-ISSUES.md)
- **The settings' window is an ordinary one, never the player's child** (`taskbar={false}`): a child on macOS was dragged at the pace of the player's main thread. Over a floating player it floats and is raised again after the mini player's swap (`windowRaise`); on macOS it hides while the player is minimized (`onPlayerMinimized`), and asking for the settings then brings the player back.
- **What is drawn in that window** (`SettingsHost.svelte`): the family is named again, since inherited text style does not reach a window of its own; `innerWidth` is still the player's, so a layout reads `settingsAt.width`; a tooltip belongs to the window of its anchor (`tips.host`). Everything else asks `overlays.settingsApart`: then they hold no bars, make nothing see-through, and Escape belongs to the window with the keyboard (`settingsHaveKey`). The player's `blur` it causes is not the player being left. The report's draft lives outside the dialog (`report-draft.svelte.ts`).
