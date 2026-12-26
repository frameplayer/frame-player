---
paths:
  - "{src,src-skathi/app/src}/lib/components/StartScreen.svelte"
  - "{src,src-skathi/app/src}/lib/components/start/**"
  - "{src,src-skathi/app/src}/lib/components/announce/**"
  - "{src,src-skathi/app/src}/lib/start-screen.svelte.ts"
  - "{src,src-skathi/app/src}/lib/announce.svelte.ts"
  - "{src,src-skathi/app/src}/lib/announce/**"
  - "src-skathi/app/src/lib/{recents,home-layout,cover-edge,frame-poster,frame-poster-plan,step-glide,wheel,layout-preview,mark-home}.ts"
  - "src-skathi/app/src/lib/{home,black-ground}.svelte.ts"
  - "src-skathi/app/src/lib/covers/**"
  - "src-skathi/app/src/lib/holiday-hat*"
  - "src-skathi/app/src/lib/components/{Blurred,AudioGround}.svelte"
  - "src-skathi/app/src/lib/components/settings/Home*.svelte"
---

# The start screen

What stands there before a film: the recents, the torrents, the covers, the announcement. The whole of a rule that ends
in → is in [`docs/rules/ui-surfaces.md`](../../docs/rules/ui-surfaces.md); what holds for every surface is
[ui-surfaces](ui-surfaces.md).

## Both generations

- **Returning to the start screen is a destination, not a blank to wait out.** `showEmpty` is debounced by 300 ms because a playlist transition blanks `filename` for a moment; a deliberate close (`backToStart`) calls `enterStartScreen()` before it stops mpv, or a stopped picture stands under the bars. It flushes the position first and releases the torrent itself. →
- **The start screen is complete in its first frame**: the lists are awaited before `show()` (one batched `paths_exist`, version 2's `pathsExist`), the pictures fill in afterwards (`loadPosters`, version 2's `wantPosters`; not awaited). Awaiting the pictures would hold the window for a dozen decodes. → **Version 2 on Windows** has its window up from the first frame, so `startScreen.listed` does the hiding, and whatever raises the screen reads through `readLists`.
- **A dead file is never purged from the history**: an unplugged drive comes back. Version 1 shows the next candidate in its place (`RECENT_LIMIT` cards from a pool three times that); version 2 keeps the card and offers "Locate" (`relocateRecent`). A missing picture is no evidence of a missing file. Version 1's row that overflows is `safe center`: with a bare `center` its first cards cannot be reached. →
- **The layout does not depend on its content**: widths flow from the window to the cards, never back, so a picture arriving moves nothing. The padding is on the inner box, not on the one that scrolls. →
- **An announcement is drawn where the viewer is not watching anything, and a film always wins the room.** A title-bar button (folds first; version 1's `foldAnnouncement`), a badge over the name, a notification over the start screen only (once per launch, `autoClose` 15 s, paused under pointer or focus), the post as a dialog (`overlays.announcing`). Never over a film, fullscreen, the mini player, casting, a room, onboarding or the very first start. →

## Version 2: the screen

- **Three layouts, one set of parts.** `home.layout` (`center` by default, `columns`, `classic`) is drawn by `StartScreen` from `NameBlock`, `Rail`, `RecentCard`, `TorrentCard`. Every size, the fold of `columns` under 760px and the tab are arithmetic over the window's size (`home-layout.ts`, tested), never a measurement or the number of cards. The centered panel has one height for both tabs, so a tab moves nothing; the chosen one is remembered and falls back while empty (`tabIn`). The announcement's place over the name is kept whether there is one or not. Nothing that holds words grows in a row (KNOWN-ISSUES 56).
- **The recents are arranged in `recents.ts` (tested).** `history.recent` has missing files too (gray, "Locate"); `groupRecents` makes a series one card, `homeOrder` puts the pinned first and what is missing last, so a drive taken out cannot push the rest out of view. The disk is checked before publishing for what the screen can show, for the rest after.
- **A picture is asked for by what is on screen** (`wantPosters`, one decode at a time) at the width its card draws in device pixels (`posterWidth`), never larger: Skathi keeps every shown picture's decoded pixels, and one drawn under 0.8 of its size gets a second copy.
- **A torrent's card shows only what the page knows**: its picture is the last frame of one of its files in the history (`ofTorrent`), none is fetched. The picture's place is 16:9 at the card's full height (`TORRENT_PICTURE`); a narrower one stands whole over a blurred copy (`Blurred`), and where the card gives way the text does (`TORRENT_MIN`).
- **A cover's own thin border is not cut by the card's corners** (`cover-edge.ts`): it is measured in the cover's pixels before the cover shows, and the cover stands inside by what the border lacks; a thick one is left as it is.
- **In a link's card the middle is the play circle's and the top the actions'**, so its glyph and address are at the lower left (`Still`). Under 520px of height the large card lies on its side: the first card is whole in 480x320.
- **The progress line is under a card's frame, never over the picture** (`StillBar.svelte`), its room kept on a card with nothing watched (`CAPTION`) so captions stay level; a plugin's list is the exception (`.pcard-edge`). Under the pointer the picture goes to `scale(1.06)` from 1.001, never from 1 (a one-pixel jump), and the line from 3 to 5px; neither under reduced motion.
- **A card's actions are in one "…", always visible, which a right click opens too** (`CardMenu`), drawn outside `.overlay`, which scrolls, and taking keys in the capture phase, before the player's. Deleting a torrent asks what to delete in a second menu in the same place.
- **The way back is in the surface stack**: `home.svelte.ts` holds the state, `closeTopmost` calls `unwindHome` (episodes, search, whole list, in that order), and leaving the screen resets it.
- **A layout's card in the settings shows the home it gives** (`HomeLayoutCards`, `HomePreview`, `PreviewHover` in `layout-preview.ts`, tested): 350 ms under the pointer, at once from card to card and for the keyboard's focus, gone 120 ms after the pointer left (`HIDE_MS`), with the viewer's own recents or plain shapes. It is at the document's root: inside a blurred sheet a fixed box is placed against the sheet.
- **The ground is `--base`, a token of each theme.** Black is the viewer's switch over any theme (`black-ground.svelte.ts`, `html[data-black-ground]`): it changes `--base` alone and lifts the home's cards; a test holds the host's `startBase` to it. **The audio screen's ground is baked** (`Blurred.svelte`: 48px wide, blurred once), never `filter: blur()`, which is drawn with every frame; `AudioGround.svelte` draws it twice, so that it stays through a fullscreen change (KNOWN-ISSUES 113).

## Version 2: the rails

- **A rail is told its length and its visible width** (`railLength`, `homeSize`), so its fades and arrows are right before the first layout. Arrow keys walk the cards (`railStep`), and what takes the focus is scrolled into view by hand.
- **One router has the wheel of every rail and of the page** (`RailWheel`, `lib/wheel.ts`, tested). A gesture's direction is decided once and held: the page's stays the page's over a rail, a rail's stays that rail's, and a trackpad's `began` is a new one. Every event is canceled and what it moves written a frame later, because Skathi puts the boxes back after a canceled wheel and gave a swipe's rest to an arrow that appeared under the pointer (KNOWN-ISSUES 69). A mouse's notch glides (`StepGlide`, `lib/step-glide.ts`), a trackpad's delta is written whole.
- **Its ends fade under paint of the home's color (`ground`), not a mask**: a mask costs a layer in every frame of the window, even with the rail covered (KNOWN-ISSUES 124); only a shelf on a see-through sheet keeps one. The scrolling box stands 6px out, padded as much, so an end card's rings and zoom are whole.
