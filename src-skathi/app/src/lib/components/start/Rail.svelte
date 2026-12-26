<script lang="ts" module>
  import { scrollSource } from '$host/input';
  import { scrollerOf } from '$lib/plugins/ui/scroller';
  import { isNotch, StepGlide } from '$lib/step-glide';
  import { RailWheel } from '$lib/wheel';

  /// A rail as the gesture that moves it across sees it.
  interface Across {
    across(by: number): void;
  }

  /// The one gesture under way, whichever rails it passes (`RailWheel`).
  const wheel = new RailWheel<Across>();

  /// A mouse's notches up and down over a rail, paid to the page as the engine glides them elsewhere on it.
  const steps = new StepGlide();
  /// A notch that lands beside the rails while such a step is under way joins it: the engine would begin its own from
  /// where the page is, and the rest of ours would be lost.
  function join(e: WheelEvent) {
    const over = e.target as HTMLElement | null;
    const box = steps.box;
    if (!box || e.ctrlKey || e.shiftKey || !over || !box.contains(over) || over.closest('.rail')) return;
    if (!isNotch(scrollSource(), e.deltaX, e.deltaY) || (over !== box && scrollerOf(over) !== box)) return;
    e.preventDefault();
    steps.by(box, e.deltaY);
  }

  /// The wheel outside the rails, so that a gesture under way on the page stays the page's when it brings a rail under
  /// the pointer. One listener for all rails, and it comes before a rail's own handler.
  let mounted = 0;
  function outside(e: WheelEvent) {
    if (e.ctrlKey || (e.target as Element | null)?.closest?.('.rail')) return;
    wheel.elsewhere(performance.now(), scrollSource() === 'began');
  }
  function listen(): () => void {
    if (mounted++ === 0) {
      window.addEventListener('wheel', outside, { capture: true, passive: true });
      window.addEventListener('wheel', join, { capture: true, passive: false });
    }
    return () => {
      if (--mounted) return;
      window.removeEventListener('wheel', outside, { capture: true });
      window.removeEventListener('wheel', join, { capture: true });
      steps.stop();
    };
  }
</script>

<script lang="ts">
  /// One row of cards (or two, filled a column at a time) that scrolls across. How long it is and how wide it is seen
  /// are its caller's arithmetic (`home-layout.ts`), so the fades and the arrows are right in the first frame.
  import type { Snippet } from 'svelte';
  import { t } from '$lib/i18n.svelte';
  import { railStep } from '$lib/home-layout';
  import Glyph from './Glyph.svelte';

  interface Props {
    label: string;
    /// Its height, whatever is in it.
    height: number;
    /// How much of it is seen, and how long it is, its margins included.
    view: number;
    length: number;
    /// Margins inside it: a rail that reaches the window's edge starts on the page's line.
    pad: { left: number; right: number };
    rows?: 1 | 2;
    gap: number;
    rowGap?: number;
    /// Where an arrow stands, down from the top: the middle of what it moves.
    arrow: number;
    /// The middle of the rail when everything fits.
    centered?: boolean;
    /// The one opaque color the rail stands on, as `r, g, b`: its ends then fade under paint of it. Without it (a
    /// see-through sheet) they fade by a mask, which costs a layer in every frame of the window, even with the rail
    /// covered (KNOWN-ISSUES 124).
    ground?: string;
    x?: number;
    children: Snippet;
  }

  let { label, height, view, length, pad, rows = 1, gap, rowGap = 0, arrow, centered = false, ground, x = $bindable(0), children }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();

  /// Room for an end card's focus ring (2px at 1px out) and its hover ring, which the box that scrolls would clip: it
  /// stands this much out and its row is padded by as much. Where a side has a margin of its own (`pad`), that
  /// margin is the room.
  const RING = 6;
  const outL = $derived(pad.left > 0 ? 0 : RING);
  const outR = $derived(pad.right > 0 ? 0 : RING);

  const span = $derived(Math.max(0, length - view));
  const at = $derived(Math.min(x, span));
  const before = $derived(at > 1);
  const after = $derived(at < span - 1);

  function page(dir: -1 | 1) {
    // Just under a full view, so the card at the edge stays and carries the eye across.
    el?.scrollBy({ left: dir * view * 0.8, behavior: 'smooth' });
  }

  /// Up and down is the page's where the page scrolls, and the rail's where nothing else would move; across is the
  /// rail's, by the direction the gesture took as it began (`RailWheel`). None of it is left to the engine, which:
  /// - gives a box that scrolls only sideways the vertical wheel too, so a rail held the page under the pointer;
  /// - moves the rail by the up-and-down part of a swipe's momentum too, up to 22px backwards;
  /// - hands the rest of a swipe to an arrow that appears under the pointer (so the handler is on the whole rail).
  /// What a canceled event moves is moved in the frames after it (`pay`): Skathi puts every box under the pointer back
  /// where it found them after a canceled wheel.
  $effect(listen);
  /// The box the page scrolls in: the start screen, or for a rail in another sheet (a plugin's shelf) the nearest box
  /// that scrolls up and down.
  const pageOf = (rail: HTMLElement): HTMLElement => rail.closest<HTMLElement>('.start') ?? scrollerOf(rail);
  /// Up and down, a trackpad's wheel is paid whole in the next frame: the page is the engine's to scroll as soon as the
  /// pointer leaves the rail, and easing would hold it back there. A mouse's notch goes the engine's way (`StepGlide`).
  /// Across is eased, each frame going `EASE` of the way left: a trackpad's events and the screen's frames are not in
  /// step, and written whole the rail stands and jumps (steps of 0 to 18px in a steady swipe). A rail moved by anything
  /// else meanwhile (its arrows, the keyboard) is let go of where it is.
  const EASE = 0.5;
  let owedPage = 0;
  /// The sideways wheel not yet added to the aim. Added in the frame: inside a wheel event the engine reports the rail
  /// already moved by that event's own delta, which looks like another mover and lets the aim go.
  let owedRail = 0;
  let aimRail: number | null = null;
  /// Where this rail last put itself, to tell its own movement from another's.
  let wrote: number | null = null;
  /// The page's box, kept from the first wheel event of a frame until that frame pays: `pageOf` may read the style of
  /// every box up the tree, and a fast swipe sends several events a frame.
  let owedTo: HTMLElement | null = null;
  let paying = 0;
  function pay() {
    paying = 0;
    if (owedTo && owedPage) owedTo.scrollTop += owedPage;
    owedPage = 0;
    owedTo = null;
    if (!el) return;
    const from = el.scrollLeft;
    if (owedRail) {
      // A gesture goes on from where the rail stands when there is no aim yet, or when something else moved it since.
      if (aimRail === null || wrote === null || Math.abs(from - wrote) > 1) aimRail = wrote = from;
      const end = Math.max(0, el.scrollWidth - el.clientWidth);
      aimRail = Math.min(end, Math.max(0, aimRail + owedRail));
      owedRail = 0;
    }
    if (aimRail === null) return;
    if (wrote !== null && Math.abs(from - wrote) > 1) {
      aimRail = wrote = null;
      return;
    }
    const left = aimRail - from;
    if (Math.abs(left) < 0.5) {
      el.scrollLeft = aimRail;
      aimRail = wrote = null;
      return;
    }
    el.scrollLeft = from + left * EASE;
    // A step the engine rounds to nothing: the rail has arrived.
    if (Math.abs(el.scrollLeft - from) < 0.25) {
      el.scrollLeft = aimRail;
      aimRail = wrote = null;
      return;
    }
    wrote = el.scrollLeft;
    paying = requestAnimationFrame(pay);
  }
  function payLater() {
    if (!paying && (owedPage || owedRail || aimRail !== null)) paying = requestAnimationFrame(pay);
  }
  const self: Across = {
    across(by) {
      owedRail += by;
      payLater();
    },
  };
  $effect(() => () => wheel.leave(self));
  function onwheel(e: WheelEvent) {
    if (!el || e.ctrlKey) return;
    const screen = (owedTo ??= pageOf(el));
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view : 1;
    const { way, by, rail } = wheel.route(self, e.deltaX * k, e.deltaY * k, performance.now(), scrollSource() === 'began');
    if (way === 'across') rail.across(by);
    else if (way === 'down') {
      if (!e.shiftKey && screen.scrollHeight > screen.clientHeight + 1) {
        if (isNotch(scrollSource(), e.deltaX, e.deltaY)) steps.by(screen, by);
        else owedPage += by;
      }
      else owedRail += by;
    }
    payLater();
  }

  /// The cards in order, by the control that has the keyboard: what opens one, or its menu.
  function stops(of: Element): HTMLElement[] {
    const kind = of.matches('.card-more') ? '.card-more' : '.card-open';
    return [...(el?.querySelectorAll<HTMLElement>(kind) ?? [])];
  }

  function onkeydown(e: KeyboardEvent) {
    const from = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !from.matches('.card-open, .card-more')) return;
    const list = stops(from);
    const to = railStep(e.key, list.indexOf(from), list.length, rows);
    if (!/^(Arrow|Home|End)/.test(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (to !== null) list[to].focus();
  }

  /// Skathi moves the focus and leaves the box where it was.
  function onfocusin(e: FocusEvent) {
    const card = (e.target as HTMLElement).closest('[data-card]');
    if (!el || !card) return;
    const r = el.getBoundingClientRect();
    const box = { left: r.left + outL, right: r.right - outR };
    const c = card.getBoundingClientRect();
    const edge = Math.max(pad.left, 12);
    if (c.left < box.left + edge) el.scrollBy({ left: c.left - box.left - edge });
    else if (c.right > box.right - edge) el.scrollBy({ left: c.right - box.right + edge });
  }
</script>

<!-- The wheel is the rail's, over its arrows too (`onwheel`). -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="rail" style="width: {view}px; height: {height}px" {onwheel}>
  <!-- The list is what the keyboard walks; the div itself takes nothing. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="rail-view"
    style:margin-left="{-outL}px"
    style:margin-right="{-outR}px"
    class:faded={!ground && (before || after)}
    style:--fade-a={before ? '36px' : '0px'}
    style:--fade-b={after ? '36px' : '0px'}
    bind:this={el}
    onscroll={() => (x = el?.scrollLeft ?? 0)}
    {onkeydown}
    {onfocusin}
  >
    <div
      class="rail-row"
      class:two={rows === 2}
      class:centered={centered && span === 0}
      role="list"
      aria-label={label}
      style="column-gap: {gap}px; row-gap: {rowGap}px; padding: 0 {pad.right + outR}px 0 {pad.left + outL}px; width: {Math.max(length, view) + outL + outR}px; height: {height}px"
    >
      {@render children()}
    </div>
  </div>
  <!-- Over the box that scrolls, its room for the rings included, and under the arrows. -->
  {#if ground && before}<span class="rail-fade prev" style="left: {-outL}px; --ground: {ground}"></span>{/if}
  {#if ground && after}<span class="rail-fade" style="right: {-outR}px; --ground: {ground}"></span>{/if}
  {#if before}
    <button class="rail-arrow prev" style="top: {arrow - 17}px; left: {pad.left > 0 ? 10 : -16}px" tabindex="-1" aria-label={t('start.rail_prev')} onclick={() => page(-1)}>
      <Glyph name="back" size={16} />
    </button>
  {/if}
  {#if after}
    <button class="rail-arrow" style="top: {arrow - 17}px; right: {pad.right > 0 ? 10 : -16}px" tabindex="-1" aria-label={t('start.rail_next')} onclick={() => page(1)}>
      <Glyph name="next" size={16} />
    </button>
  {/if}
</div>

<style>
  /* A flex box, so the view's margins below stay inside the rail: in a block the top one collapses through it and takes
     the rail up 5px, away from the arrows. */
  .rail {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: none;
  }

  /* The margin is the focus ring's: what scrolls clips (the sides' are written by the script, `RING`). */
  .rail-view {
    flex: none;
    margin-top: -5px;
    margin-bottom: -5px;
    padding: 5px 0;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
  }

  .rail-view.faded {
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--fade-a), #000 calc(100% - var(--fade-b)), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 var(--fade-a), #000 calc(100% - var(--fade-b)), transparent 100%);
  }

  /* 18px is what the mask's 36 come to on a 2x display (KNOWN-ISSUES 68). */
  .rail-fade {
    position: absolute;
    top: -5px;
    bottom: -5px;
    width: 18px;
    background: linear-gradient(to left, rgb(var(--ground)), rgba(var(--ground), 0));
    pointer-events: none;
  }

  .rail-fade.prev {
    background: linear-gradient(to right, rgb(var(--ground)), rgba(var(--ground), 0));
  }

  .rail-row {
    display: flex;
    align-items: flex-start;
  }

  .rail-row.centered {
    justify-content: center;
  }

  .rail-row.two {
    flex-direction: column;
    flex-wrap: wrap;
    align-content: flex-start;
  }

  .rail-arrow {
    position: absolute;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border: 1px solid var(--plate-line);
    border-radius: 50%;
    background: var(--plate);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
    color: var(--fg);
    opacity: 0;
    cursor: pointer;
  }

  .rail:hover .rail-arrow,
  .rail:focus-within .rail-arrow {
    opacity: 1;
  }

  .rail-arrow:hover {
    background: rgba(44, 44, 50, 0.94);
  }
</style>
