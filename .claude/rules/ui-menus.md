---
paths:
  - "{src,src-skathi/app/src}/lib/components/*Menu.svelte"
  - "{src,src-skathi/app/src}/lib/components/*Dialog.svelte"
  - "{src,src-skathi/app/src}/lib/overlays.svelte.ts"
  - "src-skathi/app/src/lib/components/{ContextRows,MenuBody,MenuBack,MenuStill,Dialogs,OnboardingMenuLater}.svelte"
  - "src-skathi/app/src/lib/components/start/CardMenu.svelte"
  - "src-skathi/app/src/lib/{popup-material,menu-ends,menu-keys,menu-stills,field-edit,report-text}.ts"
  - "src-skathi/app/src/lib/{popup-menu,stills,report,report-draft}.svelte.ts"
  - "src-skathi/app/src/host/popup-menu.ts"
  - "src-skathi/app/src/dev/menu-drive.ts"
---

# Menus and dialogs

The context menu, the panels over the control bar, a field's menu, the dialogs. The whole of a rule that ends in → is in
[`docs/rules/ui-surfaces.md`](../../docs/rules/ui-surfaces.md); what holds for every surface is
[ui-surfaces](ui-surfaces.md).

## Both generations

- **A control's actions belong to the control, not to the list around it.** The delay stepper's reset is a cell of its pill, one word long: as a `.menu-item` under it, its highlight had another width and start. It is disabled, not hidden: the menu is anchored at its bottom edge, and a control appearing moves the row under the pointer. →
- **A panel's list is `MenuBody`; `.menu` is only the surface.** It fades at both ends by a mask, since paint over a see-through panel is a darker band, with the scrollbar outside the mask, the chevrons outside the list, and `scroll-padding` keeping the current entry clear of the fade. In version 1 only at full height (`--menu-cap`). Never in the context menu. →
- **A menu closes when the window stops being the one in front** (`blur` → `dismissMenus()`, `boot.ts`), unless the file dialog the menu opened took the focus (`chrome.fileDialogOpen`). Dialogs stay; in version 2 the queue does too, since files are dropped onto it from another app. →
- **In the track menus a choice is a name and an action is a verb with a mark**: tracks and "Off", a `menu-sep`, then `.track-action` rows with a glyph and a quieter, not disabled-looking, label. →
- **The context menu is grouped, not listed**: more than two related entries are a submenu. →

## Version 2

- **The context menu is one list of rows shown by two menus.** `ContextRows.svelte` is the list, and a row is added or reworded there alone. `ContextMenu.svelte` shows it inside the player's window, `PopupContextMenu.svelte` in windows of its own behind `popupMenu.on` (the default). In the popup the engine places and closes the levels (`host/popup-menu.ts`): nothing of `floating.ts` or the player's viewport is used, and a level's root names the page's font, which does not reach a window of its own. → [KNOWN-ISSUES 61](../../src-skathi/KNOWN-ISSUES.md)
- **The popup's material is the one table `popup-material.ts`**: the system's blur under an 80 % plate in glass (63 % on Windows, whose acrylic is darker: `WINDOWS_GLASS_PLATE`), solid in matte and minimal, its quieter text levels lighter so they keep 4.5:1 over a white picture. The outside-click test (`overlays`), the wheel's surfaces (`input`) and the text levels (`app.css`) name `.popmenu` beside `.ctxmenu`.
- **The in-page context menu scrolls only when it is taller than the window** (`pointAxis`, tested): under the point, over it, or slid up whole; cut, it ends in `ScrollFade`.
- **Rows are concentric with their menu's corner, counted in one place** (`app.css`, before `.menu-item`): `--menu-r` and `--menu-inset` per kind, `--row-r` their difference, never under 3px.
- **A panel's fade is a mask the script writes** (`MenuBody` `paintMask`), stops in percentages of the list's height: Skathi drew none with `calc()` stops and read px stops in device pixels (KNOWN-ISSUES 68).
- **A text field's menu is `FieldMenu.svelte`, one for every field, and an edit made for the viewer goes through `editField`** (`field-edit.ts`, tested; `clearField`): a value written by script empties Skathi's undo. A field adds a row with `pasteAnd`; a surface that closes on a press outside lets `.cardmenu` be. →
- **A dialog is `Dialog`: a head, a body that scrolls, a `footer` that does not**, and a list inside has no scroll of its own. It takes the keyboard and gives it back, Tab goes round inside, and what takes the focus is scrolled into view (`keepFocusInView`: Skathi leaves the box). Escape is `closeTopmost`'s, and every dialog is in it. The footer has a line only while the body has more under it (`more` of `ScrollFade`). The catalog hangs from the top (`top`), so its field never moves.
- **A row's picture is asked for by the rows on screen** (`MenuStill`, `menu-stills.ts`, `stills.svelte.ts`): local files only, one decode at a time, dropped with the menu. The overflow panel is inside `.controls`, so the bar's button sizes in `Overrides.svelte` are taken off there.
- **The report is built from what the page and `skathi:os` have**, says which logs are not in it, and does not offer what cannot be done (`managesYtdlp`). "Save" is one host call from the click itself (`saveText`): the panel opens only inside a user's gesture. An error is said in words, its text goes to the console.
