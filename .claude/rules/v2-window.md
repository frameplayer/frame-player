---
paths:
  - "src-skathi/app/src/host/{window,fullscreen,glide-end,awake,app,input}.ts"
  - "src-skathi/app/src/lib/{before-close,before-quit,app-menu,window-fit,window-size,window-stored,window-transition,mini-geometry,keep-awake,fullscreen-request}.ts"
  - "src-skathi/app/src/lib/{chrome,keep-awake,window-prefs}.svelte.ts"
  - "src-skathi/app/src/lib/components/{ResizeEdges,MiniTab,Curtain}.svelte"
  - "src-skathi/src/macos/{app,app_menu,fullscreen,live_resize,morph,quit,sys,velo,pinch,scroll_phase,menu_watch}.rs"
  - "src-skathi/src/macos/{app_menu,corners,edges,fullscreen,mini_drag,morph,pinch,quit,menu_watch}.m"
  - "src-skathi/src/windows/{app,morph,rz,shell,sys,velo}.rs"
---

# Version 2: the window

The window on both systems, its resizing, the macOS menu bar and quitting. In `window.md` the transparent window, the
veil and `src-tauri/` are version 1's.

## Rules

- **The display is held on only while there is a film to watch.** mpv does it for its own windows and here has none, so `lib/keep-awake.svelte.ts` asks for Skathi's wake lock (`host/awake.ts`): not on pause, for a sound file, for a film on a television or with the window out of sight, where Skathi drops it and it is asked for again at `visibilitychange`. A film on a television holds the machine awake instead ([casting](casting.md)).
- **A macOS quit waits for the page, and never for long.** `macos/quit.rs` holds the first one, hides the player, pauses mpv and sends `quit`; the page answers through `onQuitAsked` (`host/app.ts`) after `beforeQuit`. What must be said before the player goes is an `onBeforeQuit` hook with a bound under 1.5 s; the host's deadline is 2 s. The system's own quits (logout, restart) are never held. → [KNOWN-ISSUES 26, 119](../../src-skathi/KNOWN-ISSUES.md)
- **The macOS menu bar is ours, built into Skathi's** (`src/macos/app_menu.{m,rs}`). Skathi's bar is English and fixed, so the host retitles its items by their actions and puts the player's between them, each sending `menu` `{id}` to `runMenuAction`; a rebuild takes out what it put in (by tag) and keeps the check marks. No Edit menu: Skathi's fields take the editing chords. A key equivalent arrives only when the page did not take the keydown, so the hotkey editor refuses these chords (`MAC_MENU_ACCELERATORS`) and Cmd+comma is let go while "Settings…" is there (`menuTakesSettings`), or it opens twice. During onboarding `runMenuAction` runs only full screen. `FPUI_FS_TEST` `menusettings`, `cmdcomma`, `menuitems` drive it.
- **A mouse-up after a drag reaches Skathi as a release** although AppKit gives it a click count of 0; when Skathi took it for a canceled press, a slider went back and the seekbar sent no seek. A pin move is checked with `hptr:dragup` and `evlog:<selector>` of `FPUI_GLASS_SEQ`. → [KNOWN-ISSUES 65](../../src-skathi/KNOWN-ISSUES.md)
- **A glide of the window answers at its real end.** Skathi's animated `setBounds` says nothing when it ends, and ends late: `windowFrameGlide` waits for the window itself (`host/glide-end.ts`), never a timer. A hold of the old shape is let go before the window moves to a new one, and a limit or ratio told while it moves is fitted to the size of that moment. → [KNOWN-ISSUES 59](../../src-skathi/KNOWN-ISSUES.md)
- **Nothing reads a box from script while the window is resized by hand, and no stylesheet uses a viewport unit.** A window step waits for the page's frame: a `getBoundingClientRect`, `offset*`, `client*` or `scroll*` there lays the page out and draws it again, a viewport unit restyles all of it. Put a measurement off with `deferWhileResizing` (`chrome.svelte.ts`); an observer takes its entry's size (`observedSize`, `borderHeight`); the window's size in CSS is `var(--win-w)` / `var(--win-h)`. → [KNOWN-ISSUES 75](../../src-skathi/KNOWN-ISSUES.md)
