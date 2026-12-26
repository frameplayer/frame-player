<script lang="ts">
  /// The fade at the bottom of a box that has more below the fold. Rendered as the **last child of the
  /// scroll container itself**: `parentElement` is the container, and its padding and gap are read from it.
  ///
  /// `sticky`, because an absolute child of a scroll container scrolls with the content. The box is held at
  /// the content's edge (`bottom` equal to the padding, `--fade-pad`) and what it draws reaches back down over
  /// the padding: with `bottom: 0` a sticky box, which is held inside its containing block, would rise with
  /// the content over the last `padding-bottom` pixels of the scroll. The sides reach out the same way. Over
  /// that last stretch the fade is off, since nothing of the content is under the fold (`slack`).

  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { scrolledTo } from '$lib/scrolled';

  interface Props {
    /// False whenever the box fits.
    more?: boolean;
    /// The fade at the top edge, for what has been scrolled past: rendered as the container's **first** child,
    /// and on while the box is scrolled at all.
    top?: boolean;
    /// Measure and draw nothing: on a see-through surface the paint is a darker band, and the caller fades
    /// its list with a mask.
    bare?: boolean;
  }

  let { more = $bindable(false), bare = false, top = false }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Suppresses the transition for one update — see `instant` below.
  let instant = $state(false);

  /// `scrollHeight` and the sum of the fractional row heights do not always agree to the last unit, and a
  /// fade must go away on a box scrolled to its end.
  const EDGE = 2;

  /// The chevron's click: just under a view, so the line at the edge stays in sight.
  function page() {
    const box = el?.parentElement;
    box?.scrollBy({ top: box.clientHeight * (top ? -0.8 : 0.8), behavior: 'smooth' });
  }

  $effect(() => {
    const box = el?.parentElement;
    if (!el || !box) return;

    const fade = el;
    /// The stretch of the scroll at this end that is padding only.
    let slack = EDGE;
    /// Read again at every measure that is not a scroll: a container may change its padding while it is up.
    const readBox = () => {
      const cs = getComputedStyle(box);
      const padding = Number.parseFloat(top ? cs.paddingTop : cs.paddingBottom);
      const pad = Number.isFinite(padding) ? padding : 0;
      slack = pad + EDGE;
      fade.style.setProperty('--fade-pad', `${pad}px`);
      /// The sticky box is as wide as the content box, without the container's side padding.
      fade.style.setProperty('--fade-left', cs.paddingLeft || '0px');
      fade.style.setProperty('--fade-right', cs.paddingRight || '0px');
      const gap = /flex|grid/.test(cs.display) ? Number.parseFloat(cs.rowGap) : 0;
      fade.style[top ? 'marginBottom' : 'marginTop'] = Number.isFinite(gap) && gap ? `${-gap}px` : '';
    };

    const read = () => {
      at = box.scrollTop;
      if (!top) end = box.scrollHeight - box.clientHeight;
    };
    let raf = 0;
    let clear = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;
    /// How far the box can be scrolled, as last measured. **A scroll does not ask for it again**: `scrollHeight`
    /// lays the page out when anything in it has changed, and a list that draws only what is in view changes at
    /// every line (5 ms of a frame's 8.3 at 120 Hz). It is measured once more at rest.
    let end = 0;
    let at = 0;
    const REST_MS = 150;
    /// **Only the viewer's scroll earns the transition**: with nobody moving anything, a shadow growing in a
    /// beat after the content reads as a flicker. The mount and every content or size change land at their
    /// final value. Set before the measure, so that `instant` and `more` reach the DOM in one flush.
    let jump = true;
    const measure = () => {
      raf = 0;
      /// Every decision below is made on this local, never on `instant`: reading back a `$state` the effect
      /// has just written subscribes it to itself, and it re-runs every frame without an error.
      const now = jump;
      jump = false;
      instant = now;
      if (now) {
        readBox();
        read();
      }
      more = top ? at > slack : end - at > slack;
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
    const onScroll = (e: Event) => {
      at = scrolledTo(e, box);
      schedule(true);
      clearTimeout(rest);
      rest = setTimeout(atRest, REST_MS);
    };
    /// What the observers below do not see (a style that made the content longer), and what they put off.
    const atRest = () => {
      if (deferWhileResizing(atRest)) return;
      read();
      schedule(true);
    };

    measure();
    box.addEventListener('scroll', onScroll, { passive: true });
    // Not while the window is resized by hand: a measure lays the page out again inside each of its
    // steps. Once, at the release.
    const resized = () => {
      if (!deferWhileResizing(resized)) schedule(false);
    };
    const ro = new ResizeObserver(resized);
    ro.observe(box);
    /// A list drawn by its view gets longer with no change `mo` would take for one. What stands before
    /// this element may be put in later, or be another one after a change of page.
    let before: Element | null = null;
    const watchBefore = () => {
      const now = top ? null : fade.previousElementSibling;
      if (now === before) return;
      if (before) ro.unobserve(before);
      if ((before = now)) ro.observe(now as Element);
    };
    watchBefore();
    /// Content also grows in a container whose own size does not change (a `max-height`). No attributes: this
    /// element's own `on` class is one. **The cards of a list drawn by its view come and go with the
    /// scroll and leave its length as it was** (`data-by-view`, `plugins/ui/Cards.svelte`): no measure.
    const mo = new MutationObserver((changes) => {
      if (changes.some((c) => !(c.target instanceof Element ? c.target : c.target.parentElement)?.closest('[data-by-view]'))) {
        watchBefore();
        schedule(false);
      }
    });
    mo.observe(box, { childList: true, subtree: true, characterData: true });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (clear) cancelAnimationFrame(clear);
      clearTimeout(rest);
      forgetDeferred(atRest);
      box.removeEventListener('scroll', onScroll);
      ro.disconnect();
      mo.disconnect();
      forgetDeferred(resized);
    };
  });
</script>

<!-- Hidden from a screen reader and out of the tab order: the scroll container itself already says there is
     more. The chevron is a target for the pointer, because it looks like one. -->
<div class="scrollfade" class:on={more} class:instant class:top bind:this={el} aria-hidden="true">
  {#if !bare}
  <span class="scrollfade-paint"></span>
  <button class="scrollfade-arrow" tabindex="-1" aria-hidden="true" onclick={page}>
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
  {/if}
</div>

<style>
  .scrollfade {
    position: sticky;
    /* The container's own padding, so that the end of the scroll does not move the box (see the script). */
    bottom: var(--fade-pad, 0px);
    /* Both children paint out of a zero-height box, so the fade costs the content not one pixel. */
    height: 0;
    /* Above a row that positions itself, and a stacking context for the two children. */
    z-index: 2;
    /* A click on the fade is a click on the row underneath; the arrow alone takes the pointer, below. */
    pointer-events: none;
    color: rgba(232, 232, 236, 0.66);
    opacity: 0;
    transition: opacity 140ms ease;
  }

  .scrollfade.on {
    opacity: 1;
  }

  /* Two classes: of equal weight the later rule in the built stylesheet would win. */
  .scrollfade.instant {
    transition: none;
  }

  .scrollfade-paint {
    position: absolute;
    right: calc(-1 * var(--fade-right, 0px));
    /* From the container's visible edge, the padding's height under the sticky box. */
    bottom: calc(-1 * var(--fade-pad, 0px));
    left: calc(-1 * var(--fade-left, 0px));
    /* Over more than one line of text, or it reads as a bar. */
    height: 58px;
    /* The surface the text is on: the sheet's, or `--fade-fill`, set on a box with a background of its own.
       One color, and a mask says how much of it shows: Skathi mixes a gradient's stops without premultiplying,
       so a ramp to `transparent` passes through gray and its far edge reads as a dark band (KNOWN-ISSUES 116).
       Stops in percent (KNOWN-ISSUES 68). */
    background: var(--fade-fill, rgb(var(--sheet-rgb)));
    -webkit-mask-image: linear-gradient(
      to top,
      rgb(0 0 0 / 0.97) 0%,
      rgb(0 0 0 / 0.97) 24%,
      rgb(0 0 0 / 0.78) 52%,
      rgb(0 0 0 / 0) 100%
    );
    mask-image: linear-gradient(
      to top,
      rgb(0 0 0 / 0.97) 0%,
      rgb(0 0 0 / 0.97) 24%,
      rgb(0 0 0 / 0.78) 52%,
      rgb(0 0 0 / 0) 100%
    );
  }

  .scrollfade-arrow {
    position: absolute;
    /* The button is the hit area, 48×27 like the panels' chevrons; the glyph stands 6px above its bottom edge, 8px
       above the container's visible one. */
    bottom: calc(2px - var(--fade-pad, 0px));
    left: 50%;
    display: grid;
    place-items: end center;
    width: 48px;
    height: 27px;
    padding: 0 0 6px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    transform: translateX(-50%);
  }

  .scrollfade-arrow svg {
    display: block;
    width: 15px;
    height: 15px;
  }

  /* A faded-out arrow is a click on whatever is under it. */
  .scrollfade.on .scrollfade-arrow {
    pointer-events: auto;
  }

  .scrollfade.on .scrollfade-arrow:hover {
    color: #fff;
  }

  /* The top edge: the same shapes upside down. */
  .scrollfade.top {
    top: var(--fade-pad, 0px);
    bottom: auto;
  }

  /* Shorter than the foot's: the first row a search or a key brings to the top is not to be hidden. */
  .scrollfade.top .scrollfade-paint {
    top: calc(-1 * var(--fade-pad, 0px));
    bottom: auto;
    height: 40px;
    -webkit-mask-image: linear-gradient(
      to bottom,
      rgb(0 0 0 / 0.97) 0%,
      rgb(0 0 0 / 0.97) 24%,
      rgb(0 0 0 / 0.78) 52%,
      rgb(0 0 0 / 0) 100%
    );
    mask-image: linear-gradient(
      to bottom,
      rgb(0 0 0 / 0.97) 0%,
      rgb(0 0 0 / 0.97) 24%,
      rgb(0 0 0 / 0.78) 52%,
      rgb(0 0 0 / 0) 100%
    );
  }

  .scrollfade.top .scrollfade-arrow {
    top: calc(2px - var(--fade-pad, 0px));
    bottom: auto;
    place-items: start center;
    padding: 6px 0 0;
  }

  .scrollfade.top .scrollfade-arrow svg {
    transform: rotate(180deg);
  }
</style>
