<script lang="ts">
  /// The fade at the bottom of a box that has more below the fold.
  ///
  /// Rendered as the **last child of the scroll container itself** — that is
  /// the whole contract, and it is what lets a list opt in with one line and no
  /// wrapper. `parentElement` is the container.
  ///
  /// The shape is forced by how Skathi places a sticky box, measured in the
  /// settings' sheet (2026-12-17, `boxes:` and `scroll:` of `FPUI_GLASS_SEQ`)
  /// rather than reasoned about. Version 1's copy of this file was measured in
  /// WebKit, which places it otherwise; what is said there does not hold here.
  ///
  /// **`sticky`, not `absolute`.** An absolutely positioned child of a scroll
  /// container scrolls with the content. Sticky is the only way to stay on the
  /// viewport's edge without wrapping the container in a positioned parent.
  ///
  /// **The sticky box is held at the content's edge, and what it draws stands on
  /// the container's.** With `bottom: 0` Skathi puts it on the visible bottom
  /// edge of the box itself, the bottom padding not counted (the settings' page,
  /// 18px of padding: the box at 724 of a page whose edge is 724, the content
  /// ending at 706). But a sticky box is held inside its containing block, so
  /// over the last `padding-bottom` pixels of the scroll such a box rose with
  /// the content to its place in the flow, and after a fast scroll to the end
  /// the arrow was seen going up while it faded out (2026-12-18). With `bottom`
  /// equal to the padding (`--fade-pad`) the box's place at the end of the
  /// scroll is the place it has had all along, so it never moves, and the paint
  /// and the arrow reach back down over the padding to the visible edge. The
  /// top edge is the same, upside down. The sides: the box is as wide as the
  /// content, so the paint reaches out over the side padding too, or the rows'
  /// ends stay bright beside it. All of it is read from the container, not
  /// passed in.
  ///
  /// **Over that last stretch the fade is off**: nothing of the content is under
  /// the fold any more (only padding is), so "more" is counted past the padding
  /// (`slack`).
  ///
  /// **The gap is read from the container too.** A zero-height child of a flex
  /// column still takes a `row-gap` beside it — measured, 12px in the diagnosis
  /// dialog — and a fade that adds space to the box it describes is a poor
  /// trade.

  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { scrolledTo } from '$lib/scrolled';

  interface Props {
    /// False whenever the box fits, which is what keeps the fade off entirely.
    more?: boolean;
    /// The fade at the top edge, for what has been scrolled past: rendered as the container's
    /// **first** child instead of its last, and on while the box is scrolled at all. A long page
    /// says it at both ends (the settings' page, 2026-12-17: only the foot said it, so a page
    /// scrolled down showed its rows cut by the head's edge with nothing to say they went on).
    top?: boolean;
    /// Measure and draw nothing: on a see-through surface the paint is a darker
    /// band over a bright picture, and the caller fades its list with a mask.
    bare?: boolean;
  }

  let { more = $bindable(false), bare = false, top = false }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Suppresses the transition for one update — see `instant` below.
  let instant = $state(false);

  /// A pixel or two of slack, for the reason the recents rail carries the same:
  /// `scrollHeight` and the sum of the fractional row heights do not always
  /// agree to the last unit, and a fade that never goes away on a box already
  /// scrolled to its end is worse than one that leaves a hair early.
  const EDGE = 2;

  /// The chevron's click: just under a view, as the panels' chevrons and the
  /// recents rail's arrows do, so the line at the edge stays in sight.
  function page() {
    const box = el?.parentElement;
    box?.scrollBy({ top: box.clientHeight * (top ? -0.8 : 0.8), behavior: 'smooth' });
  }

  $effect(() => {
    const box = el?.parentElement;
    if (!el || !box) return;

    const fade = el;
    /// The stretch of the scroll at this end that is padding only (see the head of the file).
    let slack = EDGE;
    /// What the container's own style says: read at mount and again at every measure that is not a
    /// scroll, because a container may change its padding while it is up — the settings' menu goes
    /// from its icons-alone layout to the full one across a resize, with another inset.
    const readBox = () => {
      const cs = getComputedStyle(box);
      const padding = Number.parseFloat(top ? cs.paddingTop : cs.paddingBottom);
      const pad = Number.isFinite(padding) ? padding : 0;
      slack = pad + EDGE;
      fade.style.setProperty('--fade-pad', `${pad}px`);
      /// The sides: the sticky box is as wide as the content box, and a fade stopping at the
      /// container's side padding left the rows' ends uncovered beside it (the settings' menu, whose
      /// padding is its inset, 2026-12-17).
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
    /// How far the box can be scrolled, as it was last measured. **A scroll does not ask for it again**:
    /// `scrollHeight` lays the page out when anything in it has changed, and a list that draws only what is in
    /// view changes at every line of the scroll, so each of those frames was laid out twice (measured on a
    /// plugin's grid: 5 ms a read, up to 6, of a frame's 8.3 at 120 Hz). It is measured once more at rest.
    let end = 0;
    let at = 0;
    const REST_MS = 150;
    /// **Only a scroll earns the transition.** A fade that grows in over 140ms
    /// is right when it answers the viewer's own gesture — they are dragging
    /// the content and the hint arrives with it. It is wrong for everything
    /// else, because then nobody is moving anything and a shadow creeping up
    /// from the bottom edge a beat after the content landed reads as a flicker
    /// rather than as an answer: switching from a settings tab that fits to one
    /// that scrolls is the case that shows it, and opening the sheet on such a
    /// tab is the same thing at mount. So the mount and every content or size
    /// change land at their final value in the frame the content itself paints,
    /// and only the viewer's own scrolling is animated.
    ///
    /// Set before the measure rather than inside it, so `instant` and `more`
    /// are written in one synchronous block and reach the DOM in one flush —
    /// the transition has to be off *at the moment* the opacity changes, and a
    /// class arriving a flush later would animate the very change it exists to
    /// suppress.
    let jump = true;
    const measure = () => {
      raf = 0;
      /// Read into a local before anything else, and every decision below is
      /// made on **that** rather than on `instant`. Writing a `$state` from an
      /// effect is fine; *reading* one back subscribes the effect to what it
      /// just wrote, and this effect then re-runs, re-registers its observers,
      /// takes the `ResizeObserver`'s initial callback again — which re-arms
      /// `jump` — and does it all again next frame. Nothing reports that: it
      /// costs no error, no warning and no visible symptom beyond the flag
      /// never clearing, so the transition was silently dead everywhere.
      /// Measured on the idle probe: 95 class writes in 1.5s against zero
      /// mutations in the container.
      const now = jump;
      jump = false;
      instant = now;
      if (now) {
        readBox();
        read();
      }
      more = top ? at > slack : end - at > slack;
      /// Given back on the next frame, by which time the value is committed —
      /// restoring a transition never animates anything retroactively.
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
    // Not while the window is resized by hand: a measure lays the page out
    // again inside each of its steps. Once, at the release.
    const resized = () => {
      if (!deferWhileResizing(resized)) schedule(false);
    };
    const ro = new ResizeObserver(resized);
    ro.observe(box);
    /// A list drawn by its view gets longer with no change this element would take for one (below).
    /// What stands before this element may be put in later, or be another one after a change of page.
    let before: Element | null = null;
    const watchBefore = () => {
      const now = top ? null : fade.previousElementSibling;
      if (now === before) return;
      if (before) ro.unobserve(before);
      if ((before = now)) ro.observe(now as Element);
    };
    watchBefore();
    /// The container resizing is not enough on its own, and the case that
    /// proves it is the subtitle panel: results arrive into a box with a
    /// `max-height`, so the content grows while the container's own size never
    /// changes and no `ResizeObserver` fires. Attributes are deliberately not
    /// observed — this element's own `on` class lives inside `box`, and
    /// watching attributes would make every toggle schedule another measure.
    /// **The cards of a list drawn by its view come and go with the scroll and leave its length as it was**
    /// (`data-by-view`, `plugins/ui/Cards.svelte`): no measure for them.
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

<!-- Hidden from a screen reader, and deliberately so: "there is more below" is
     something it already knows from the scroll container itself, so
     announcing it here would be the same fact twice — and as a live region it
     would be that fact again on every scroll. The chevron is still a target
     for the pointer, because it looks like one: the panels over the control
     bar were reported for an arrow that "does nothing", and this is the same
     arrow. Out of the tab order for the same reason it is hidden. -->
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
    /* The container's own padding, so that the end of the scroll does not move
       the box (see the note in the script). */
    bottom: var(--fade-pad, 0px);
    /* No height of its own: both children paint upward out of a zero-height
       box, so the fade costs the content not one pixel and a box that does not
       scroll is laid out exactly as it was before. */
    height: 0;
    /* Above the rows it covers. A positioned element already paints over
       in-flow content, but a row that positions itself would otherwise win on
       source order alone — and this is also what makes the two children below
       a stacking context of their own, so the arrow's own layering cannot
       reach anything outside. */
    z-index: 2;
    /* The fade is a caption on the scroll position, not a target: a click on
       it is a click on the row underneath, exactly as it would be without the
       fade. The same rule the bars' gradient tails carry. The arrow alone
       takes the pointer back, below. */
    pointer-events: none;
    color: rgba(232, 232, 236, 0.66);
    opacity: 0;
    transition: opacity 140ms ease;
  }

  .scrollfade.on {
    opacity: 1;
  }

  /* Written to win rather than left to source order, which is the rule this
     project has now paid for twice: two classes of equal weight are decided by
     whichever rule sits later in the built stylesheet. */
  .scrollfade.instant {
    transition: none;
  }

  /* Opacity rather than color for the three-strength reason the torrent list's
     cross avoided it: that one is on screen the whole time, where taking a
     1.4px stroke off full opacity makes WebKit re-rasterise it and the glyph
     visibly twitches. This element appears and disappears, which is what
     opacity is for — the fade in is the only state change there is. */

  .scrollfade-paint {
    position: absolute;
    /* Out over the container's side padding, to its edges. */
    right: calc(-1 * var(--fade-right, 0px));
    /* From the container's visible edge, the padding's height under the
       sticky box (see the note in the script). */
    bottom: calc(-1 * var(--fade-pad, 0px));
    left: calc(-1 * var(--fade-left, 0px));
    /* Tall enough that the text under it goes from readable to gone across
       more than one line, which is what stops it reading as a bar. */
    height: 58px;
    /* The sheet's own fill, so the fade has no edges of its own — it is the
       surface coming back over the text rather than a shadow laid on it. Its
       last stop is where the text has to be unreadable, so the opaque end is
       reached before the very bottom rather than at it.
       `--fade-fill` is for a box whose own background is not the sheet's —
       the settings menu, a shade lighter — and is set on that box, so the
       fade is the surface the text is actually on.
       The paint is one colour and a mask says how much of it shows: Skathi mixes
       a gradient's stops without premultiplying, so a colour ramp to
       `transparent` (transparent black) passed through grey and the fade's far
       edge read as a dark band (KNOWN-ISSUES 116). A mask uses only the alpha,
       which mixes the same either way. Stops in per cent (KNOWN-ISSUES 68). */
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

  /* 8px above the container's visible bottom edge, whatever the container's
     padding. No optical nudge, unlike the
     rail's chevrons: a downward one is symmetric about the axis it is centered
     on. */
  .scrollfade-arrow {
    position: absolute;
    /* The button is the hit area, 48×27 like the panels' chevrons, with the
       glyph 6px above its bottom edge — so the glyph stays the 8px above the
       visible edge it always was. */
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

  /* A target only while it is shown — the rest of the fade stays a caption,
     and a faded-out arrow is a click on whatever is under it. */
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

  /* Shorter than the foot's: under a head, a row scrolled past needs only to be seen going under
     it, and the first row a search or a key brings to the top is not to be hidden. */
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
