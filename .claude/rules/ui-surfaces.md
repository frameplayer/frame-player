---
paths:
  - "{src,src-skathi/app/src}/lib/components/**"
  - "{src,src-skathi/app/src}/lib/osd.svelte.ts"
  - "{src,src-skathi/app/src}/lib/overlays.svelte.ts"
  - "{src,src-skathi/app/src}/lib/floating.ts"
  - "{src,src-skathi/app/src}/lib/tooltip.svelte.ts"
  - "{src,src-skathi/app/src}/lib/faded.svelte.ts"
  - "{src,src-skathi/app/src}/lib/links.ts"
---

# ui-surfaces — the short form

The short form of [`docs/rules/ui-surfaces.md`](../../docs/rules/ui-surfaces.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** The surfaces and the arithmetic that places them hold for both pages. Version 2 has surfaces version 1 does not (the look and onboarding, the glass bar, the bars measured in one place): they are under "Version 2 only". The paths in the tables below are version 1's; version 2's file has the same name under `src-skathi/app/src/`. A change made in one page is not made in the other by itself (`CLAUDE.md`, "Two generations").

## Modules

| Path | What lives there |
|---|---|
| `src/lib/components/` | The UI, one file per surface: `Dialog` (the shell all seven dialogs share), `SettingsDialog` (the sheet and its tab row; each tab is its own component under `settings/` — `GeneralTab`, `VideoTab`, `PlaybackTab`, `AudioTab`, `SubsTab`, `TorrentsTab`, `TvTab`, `KeysTab` — and the three mpv-backed ones share `MpvRows` and `ConfFoot`, with the mpv.conf values in `src/lib/settings/mpv-settings.svelte.ts`, one instance per opening), `SubsDialog`, `LinkDialog`, `MediaInfoDialog`, `DiagnosisDialog`, `TorrentPickDialog`, `TorrentUpdateDialog`, `ReportDialog`, `StartScreen` (the frame and the torrent rows' delete menu, which is drawn outside the scrolling overlay; its parts are under `start/` — `OpenPanel` with `CatalogButton`, `RecentRail`, `TorrentList`), `EndScreen`, `ContextMenu`, `CastMenu` with `CastIcon` (the row's device kind, from `deviceKind` — only what the device announces), `TopBar`, `Osd`, `Tooltip`, `SkipButton`, `LoadingOverlay`, `CastScreen`, `StepOverlay`, `Curtain`. **A rule and the markup it styles must live in the same file** — Svelte scopes `<style>`, and the compiler's `unused CSS selector` warning does *not* catch a rule left behind, because a `<Child />` tag is opaque to that analysis. `bun run css-orphans` is what catches it, in both directions — a rule left behind, and the mirror image, a class whose **base** rule stayed in another component while one of its users moved out. The second half is the one a diff of the built stylesheet structurally cannot see, because such a comparison has to normalize the scope hash away to be readable at all, and to it `.speedopt.svelte-a` and `.speedopt.svelte-b` are the same rule — which is how five controls (the delay stepper's −/+, three dialog footers, the external-subtitle rows) came to render as unstyled native widgets under a clean report |

## Rules

- **A slow operation must say so before it starts, not after it finishes.** Opening a URL and encoding a screenshot both used to pass in silence; `showOsd`'s `sticky` is what raises a popup that cannot fade before the work ends, and anything raising one owes it a replacement on every exit path. → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **Placing a floating box is three rules, and they belong in one place.** Flip to the other side of the anchor when the preferred one has no room, shift along the other axis to stay inside, cap the size when the box is simply … → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **Each side of the window has one edge, 20px in, measured to the glyph.** The seekbar, the end glyphs of the control row (hence `.controls { margin-inline: -11px }`), the logo, the track menus, the skip button, the readouts and the OSD all end on it, because the traffic lights and the Windows close glyph already do and cannot move. → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **A link promises navigation; an action gets a button.** `.settings-link` is for "show mpv.conf in Finder" and nothing else; the website and the repository in Settings → About are real `<a href>`s handed to the system browser (`src/lib/links.ts`), because they do go somewhere. Destructive actions are `.btn-danger`, and secondary actions next to a `.primary` — "open a link", "install yt-dlp" — are `.btn-outline`: they open a dialog or download a binary, which is not navigating anywhere.
- **A scrolling box says it has more below it, and the shape of that is forced rather than chosen.** `ScrollFade` is a bottom gradient with a chevron, rendered as the **last child of the container that scrolls** — one line per list … → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **Tooltips**: put `data-tip="..."` (+ matching `aria-label`) on any element — a delegated handler renders the custom tooltip. → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **OSD**: `showOsd(text, { sub, progress, sticky })` — a label, an optional bar and an optional smaller second line, up for 1.2 s. No icons, and it sits at `z-index: 80`, above the dialog backdrop, which is safe only because it takes no clicks. → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **A tip on screen says what its anchor says now.** `place(el)` (`tooltip.svelte.ts`) shows a tip and shows it again when the anchor's `data-tip` changes while it is up (the volume slider under the wheel); one `MutationObserver` with `attributeFilter`, created in `initTooltips` and only re-pointed by `place`, disconnected by `clearTip()` on every way a tip goes. `place` finds the window (`tips.host`, the width it may take) on every pass. **Where a tip stands is the engine's**: `place` puts `data-tip-anchor` on its anchor (`anchor-name: --tip`, app.css) and `Tooltip.svelte` is placed by CSS anchor positioning (`position-area`, `flip-block`), so it moves with a row that moves under it in the same frame and neither the tip nor its anchor is measured (only a window of its own has its width read, for `maxWidth`); version 1's `tick`, `flipAxis` and `shiftAxis` are not used here; each window draws its `Tooltip` last, because an anchor inside a fixed or absolute box is found only by a box after it. → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **The pointer moving about inside an anchor is neither a leaving nor a new hover.** `pointerout`/`pointerover` bubble from the anchor's children: `onTipOut` asks `relatedTarget`, and `hovered` keeps `onTipOver` from starting the delay again; without them the tip blinked at every step from a row's name to the line under it. → [ui-surfaces](../../docs/rules/ui-surfaces.md)
- **`ScrollFade`'s sticky box is held at the content's edge and draws from the container's** (version 2; Skathi counts `bottom: 0` from the padding edge, measured 2026-12-17, version 1's WebKit is the other way): its `bottom` is the container's padding (`--fade-pad`), so the end of the scroll does not move it, and the fade and its arrow reach back over the padding. At `bottom: 0` it rose with the content over the last stretch, and the arrow was seen going up as it faded. It covers the side padding, and is off over the stretch that is padding only. A long page carries one at each end (`top`: the first child).
