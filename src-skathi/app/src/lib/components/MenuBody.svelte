<script lang="ts" module>
  /// The button a panel was opened from with the keyboard, kept across the panels that follow it, and whether
  /// one that closed is waiting for the next.
  const keyboard: { opener: HTMLElement | null; handed: boolean } = { opener: null, handed: false };
</script>

<script lang="ts">
  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { menuEnds } from '$lib/menu-ends';
  /// The part of a control bar's panel that scrolls, and the edges that say the list goes on past them. The panel
  /// itself (`.menu`, app.css) keeps the shape, the fill and the border.
  ///
  /// **A mask, where the dialogs paint** (`ScrollFade`): the panel is see-through over an undimmed picture, and
  /// anything painted over it adds to its alpha, a darker band. A mask covers everything the masked element
  /// paints, its background included, so the list is a box of its own inside the panel.
  import { onMount, type Snippet } from 'svelte';

  import { keepFocusInView } from '$lib/dom';

  interface Props {
    children: Snippet;
  }

  let { children }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Something is past the bottom edge.
  let more = $state(false);
  /// Something is past the top one: often so on arrival, since a list opens at the entry being played.
  let above = $state(false);
  /// Suppresses the transition for one update (`jump` below).
  let instant = $state(false);

  /// A panel opened from the keyboard takes the keyboard: the chosen row, or the first. One panel replaced by
  /// another hands it over, and the last to close gives it back to the button it came from. Opened with the
  /// pointer, nothing is focused.
  onMount(() => {
    const at = document.activeElement as HTMLElement | null;
    if (at?.matches('.menu-toggle:focus-visible')) keyboard.opener = at;
    else if (!keyboard.handed) keyboard.opener = null;
    keyboard.handed = false;
    if (keyboard.opener) {
      (el?.querySelector<HTMLElement>('.sel:not(:disabled)') ?? el?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    }
    return () => {
      if (!keyboard.opener || !el?.contains(document.activeElement)) return;
      const opener = keyboard.opener;
      keyboard.handed = true;
      setTimeout(() => {
        if (!keyboard.handed) return;
        keyboard.handed = false;
        if (opener.isConnected) opener.focus();
      });
    };
  });

  /// `scrollHeight` and the sum of the fractional row heights do not always agree to the last unit, and an edge
  /// must go away on a list scrolled to its end.
  const EDGE = 2;

  /// How much of each end fades: a row and a third, or a quarter of a list too short for two of those.
  const FADE = 42;

  /// A chevron's click: just under a view, so the row at the edge stays in sight.
  function page(dir: -1 | 1) {
    el?.scrollBy({ top: dir * el.clientHeight * 0.8, behavior: 'smooth' });
  }

  /// The two ends' fade, as the list's mask: one layer of plain percentages of its height, written at every
  /// measure. Skathi draws no other kind here: a stop `calc(100% - 42px)` drops the whole layer, and a stop in px
  /// is read in device pixels, half the length at 2x. The height it is written for is watched for the panel's
  /// first half second, while the list grows. The scrollbar fades with the rows.
  let paintedH = 0;
  function paintMask(box: HTMLElement, top: number, bottom: number) {
    const h = box.offsetHeight;
    paintedH = h;
    const at = (px: number) => `${((px / h) * 100).toFixed(2)}%`;
    const image =
      h > 0 && (top || bottom)
        ? `linear-gradient(to bottom, transparent 0%, transparent ${at(top * 0.24)}, rgba(0, 0, 0, 0.22) ${at(top * 0.52)}, #000 ${at(top)}, ` +
          `#000 ${at(h - bottom)}, rgba(0, 0, 0, 0.22) ${at(h - bottom * 0.52)}, transparent ${at(h - bottom * 0.24)}, transparent 100%)`
        : '';
    box.style.setProperty('mask-image', image);
    box.style.setProperty('-webkit-mask-image', image);
  }

  $effect(() => {
    const box = el;
    const frame = box?.parentElement;
    const panel = frame?.parentElement;
    if (!box || !frame || !panel) return;

    let raf = 0;
    let clear = 0;
    /// **Only a scroll earns the transition**: an edge that creeps in after the panel opened or its content
    /// changed reads as a flicker. Set before the measure, so the flag and the two states reach the DOM in one
    /// flush.
    let jump = true;
    const measure = () => {
      raf = 0;
      /// Decided on the local, never on `instant`: reading back a `$state` this effect writes would
      /// subscribe the effect to itself.
      const now = jump;
      jump = false;
      /// First, because it decides the panel's width and so everything read below. `scroll` rather than `auto`
      /// while there is something to scroll, so that the bar is counted in that width from the first layout. No
      /// slack: one pixel too many raises a bar.
      box.style.overflowY = box.scrollHeight > box.clientHeight ? 'scroll' : '';
      /// The bar's width, which the chevrons' centering leaves out.
      frame.style.setProperty('--menu-bar', `${box.offsetWidth - box.clientWidth}px`);
      /// Straight on the element rather than through a class: the panel that owns this list scrolls to its entry
      /// in the same tick, and `scroll-padding` has to be in force by then.
      const fade = Math.min(FADE, box.offsetHeight / 4);
      frame.style.setProperty('--menu-fade', `${fade}px`);
      instant = now;
      more = box.scrollHeight - box.scrollTop - box.clientHeight > EDGE;
      above = box.scrollTop > EDGE;
      paintMask(box, above ? fade : 0, more ? fade : 0);
      /// Given back on the next frame, by which time the value is committed.
      if (now) {
        cancelAnimationFrame(clear);
        clear = requestAnimationFrame(() => (instant = false));
      }
    };
    const schedule = (animated: boolean) => {
      if (!animated) jump = true;
      if (!raf) raf = requestAnimationFrame(measure);
    };
    /// A scroll is the viewer's own only once the panel has been on screen: the lists scroll themselves to the
    /// entry being played as they open. Two frames, because which side of the first frame's callbacks a scroll
    /// event lands on is the engine's business.
    let settled = false;
    let settle = requestAnimationFrame(() => {
      settle = requestAnimationFrame(() => (settled = true));
    });
    let watched = 0;
    let watch = requestAnimationFrame(function again() {
      if (box.offsetHeight !== paintedH) schedule(false);
      watch = ++watched < 30 ? requestAnimationFrame(again) : 0;
    });
    const onScroll = () => schedule(settled);

    measure();
    box.addEventListener('scroll', onScroll, { passive: true });
    // Not while the window is resized by hand: a measure lays the page out again inside each of its
    // steps. Once, at the release.
    const resized = () => {
      if (!deferWhileResizing(resized)) schedule(false);
    };
    const ro = new ResizeObserver(resized);
    ro.observe(box);
    /// Rows come and go under a `max-height` without changing the size of the box. Attributes are not observed:
    /// the rows' classes and styles change on every hover and every drag.
    const mo = new MutationObserver(() => schedule(false));
    mo.observe(box, { childList: true, subtree: true, characterData: true });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (clear) cancelAnimationFrame(clear);
      cancelAnimationFrame(settle);
      if (watch) cancelAnimationFrame(watch);
      box.removeEventListener('scroll', onScroll);
      ro.disconnect();
      mo.disconnect();
      forgetDeferred(resized);
    };
  });
</script>

<div class="menu-frame">
  <div class="menu-body scrollable" use:menuEnds class:above class:more class:instant bind:this={el} onfocusin={keepFocusInView}>
    {@render children()}
  </div>
  <!-- Outside the list, whose mask would cover them. A click turns the page: a chevron that looks like a button
       gets clicked. Hidden from a screen reader and out of the tab order, since the scroll container already says
       there is more. -->
  <button
    class="menu-edge up"
    class:on={above}
    class:instant
    tabindex="-1"
    aria-hidden="true"
    onclick={() => page(-1)}
  >
    <svg viewBox="0 0 16 16">
      <path
        d="M3.5 10 8 5.5 12.5 10"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
  <button
    class="menu-edge down"
    class:on={more}
    class:instant
    tabindex="-1"
    aria-hidden="true"
    onclick={() => page(1)}
  >
    <svg viewBox="0 0 16 16">
      <path
        d="M3.5 6 8 10.5 12.5 6"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
</div>

<style>
  /* The panel's one flex item: it takes what is left of the panel's `max-height`. Positioned, for the chevrons. */
  .menu-frame {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .menu-body {
    /* Without this the list is as tall as its rows: a flex item does not shrink below its content. */
    min-height: 0;
    overflow-y: auto;
    /* Left `visible` beside a scrolling axis it computes to `auto`. */
    overflow-x: hidden;
    /* The panel's own inset; it scrolls with the content. */
    padding: 6px;
    /* The list scrolls itself to the entry being played (`nearest`), which must not land under the fade. */
    scroll-padding-block: var(--menu-fade, 42px);

    /* The ends' fade is the list's mask, written by `paintMask` in plain pixels. */
  }

  /* Centered on the rows rather than on the panel, which differ by half a scrollbar. The button is the hit area:
     48×27, wide and short as the rows under it are, its glyph 8px from the list's edge. */
  .menu-edge {
    position: absolute;
    left: calc((100% - var(--menu-bar, 0px)) / 2);
    display: grid;
    place-items: center;
    width: 48px;
    height: 27px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    transform: translateX(-50%);
    color: var(--fg2);
    cursor: pointer;
    /* A target only while it is shown: a faded-out chevron is a click on the row underneath. */
    pointer-events: none;
    opacity: 0;
    transition: opacity 140ms ease;
  }

  .menu-edge svg {
    width: 15px;
    height: 15px;
  }

  .menu-edge.up {
    top: 2px;
    align-items: start;
    padding-top: 6px;
  }

  .menu-edge.down {
    bottom: 2px;
    align-items: end;
    padding-bottom: 6px;
  }

  .menu-edge.on {
    pointer-events: auto;
    opacity: 1;
  }

  /* Color, not a fill: paint over the see-through panel is a dark band. */
  .menu-edge.on:hover {
    color: #fff;
  }

  .menu-edge.instant {
    transition: none;
  }
</style>
