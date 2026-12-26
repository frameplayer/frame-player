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

# The interface's surfaces: what holds for all of them

The rules of one surface are in the file of its own, each with version 1's and version 2's paths:
[settings](ui-settings.md), [start screen](ui-start-screen.md), [menus and dialogs](ui-menus.md),
[bars, seek preview, mini player](ui-bars.md); version 2 alone: [the look](ui-look.md),
[onboarding](ui-onboarding.md), [tokens and Skathi's drawing](v2-style.md). The whole of a rule that ends in → is in
[`docs/rules/ui-surfaces.md`](../../docs/rules/ui-surfaces.md).

**Two generations.** What is not marked "version 2" holds for both pages. Paths are version 1's; version 2's file has
the same name under `src-skathi/app/src/`, and a change made in one is not made in the other by itself.

**One component per surface, and a rule and the markup it styles live in the same file.** Svelte scopes `<style>`, and
its unused-selector warning does not see a rule left behind when markup moves into a child. `bun run css-orphans`
does, both ways: also a class whose base rule stayed in another component, which is how `.speedopt` and four other
controls came out as unstyled native widgets.

## Rules

- **A slow operation says so before it starts.** Opening a URL and encoding a screenshot used to pass in silence, which reads as a click that missed. `showOsd`'s `sticky` raises a popup that cannot fade first; whoever raises one owes it a replacement on every exit path. →
- **Placing a floating box is `floating.ts`'s two functions** (`flipAxis`, `shiftAxis`, tested): flip to the other side when there is no room, shift along the other axis, cap the size (`room`) when the box is bigger than the space; a cap is not a clamp, so what is capped scrolls. A panel is not rendered inside a scroll container it must escape. →
- **Each side of the window has one edge, 20px in, measured to the glyph, not the box** (hence `.controls { margin-inline: -11px }`): the seekbar, the bar's end glyphs, the menus, the skip button, the readouts, the OSD. The traffic lights and the Windows close glyph are already there and cannot move. →
- **A link promises navigation; an action gets a button.** `.settings-link` is for "show mpv.conf in Finder" alone; the website and the repository are `<a href>`s given to the system browser (`src/lib/links.ts`). Destructive is `.btn-danger`, secondary beside a `.primary` is `.btn-outline`.
- **A scrolling box says it has more below: `ScrollFade`, the last child of the container that scrolls.** Not `position: absolute`, which resolves against the content and scrolls away. → In version 2 its `bottom` is the container's padding (`--fade-pad`), since Skathi counts from the padding edge, and a long page has one at each end (`top`: the first child).
- **Tooltips: `data-tip="…"` and a matching `aria-label`, never `title`.** A tip is cleared by the pointer not being over an anchor, never by being told it left: `pointerout` is not delivered when the hovered node is removed, and a detached node's box is all zeros, so check `isConnected`. → Moving inside an anchor is neither a leaving nor a new hover (version 2's `onTipOut` asks `relatedTarget`, `hovered`), or the tip blinks.
- **Version 2: a tip on screen says what its anchor says now.** `place(el)` (`tooltip.svelte.ts`) follows `data-tip` with one `MutationObserver`, disconnected by `clearTip()`. Where it stands is CSS anchor positioning (`data-tip-anchor`, `--tip` in `app.css`), so neither the tip nor its anchor is measured, only the window's width for a tip in another window (`tips.maxWidth`); each window draws its `Tooltip` last, because an anchor in a fixed box is found only by a box after it. →
- **OSD: `showOsd(text, { sub, progress, sticky })`**: a label, an optional bar and a smaller second line, 1.2 s, no icons. It is at `z-index: 80`, above the dialogs' backdrop, which is safe only because it takes no clicks. →
