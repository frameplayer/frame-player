<script lang="ts">
  /// `fp-shelf`: the home screen's rail with a plugin's cards, of which only those in view are in the page.
  import { tick, untrack } from 'svelte';
  import Rail from '$lib/components/start/Rail.svelte';
  import { railLength } from '$lib/home-layout';
  import { fadeTo } from '$lib/loop';
  import Card from './Card.svelte';
  import { asShape, cardStep, Drawn, EndCalls, GAP, inView, shelfCells } from './cards';
  import type { TagProps } from './schema';
  import { putBack, reveal, watchView } from './scroller';
  import type { Surface } from './surface.svelte';
  import type { UiNode } from './tree.svelte';
  import { cardWith, type Return } from './way-back';

  let { node, surface }: { node: UiNode; surface: Surface } = $props();

  const p = $derived(node.props as TagProps<'fp-shelf'>);
  const cards = $derived(node.kids);
  const cells = $derived(shelfCells(asShape(p.shape, 'poster')));

  let el = $state<HTMLElement | undefined>();
  let view = $state(0);
  /// The stretch of the page in view, from the shelf's own top.
  let upright = $state.raw({ from: 0, to: 0 });
  let x = $state(0);
  let held = $state.raw<UiNode | null>(null);

  $effect(() => {
    void surface.place;
    if (el)
      return watchView(el, (seen) => {
        view = Math.floor(seen.width);
        upright = { from: seen.from, to: seen.to };
      });
  });

  const ghosts = $derived(p.busy ? (cards.length ? 2 : Math.ceil(view / cells.stepX)) : 0);
  const length = $derived(railLength(cards.length + ghosts, cells.width, GAP, { left: 0, right: 0 }));
  const span = $derived(inView(cells.stepX, cells.width, 1, cards.length + ghosts, { from: x, to: x + view }, 2));
  /// The cards seen: in the rail's own view, and the rail in the page's (under its head, `.shelf-head`: 34 + 8).
  const HEAD = 42;
  const rowSeen = $derived(upright.to > HEAD && upright.from < HEAD + cells.height);
  const sight = $derived(rowSeen ? inView(cells.stepX, cells.width, 1, cards.length, { from: x, to: x + view }, 0) : ([0, 0] as const));
  const from = $derived(span[0]);
  const to = $derived(span[1]);
  const at = $derived(held?.live ? cards.indexOf(held) : -1);
  const shown = $derived.by(() => {
    const list: { card: UiNode; i: number }[] = [];
    if (at >= 0 && at < from) list.push({ card: cards[at], i: at });
    for (let i = from; i < Math.min(to, cards.length); i++) list.push({ card: cards[i], i });
    if (at >= to) list.push({ card: cards[at], i: at });
    return list;
  });

  const drawn = new Drawn<UiNode>();
  const placed = $derived(drawn.of(shown));

  /// The rail walks the cards it finds in the page, which are those in view: the way over all of them is here.
  async function onkeydown(e: KeyboardEvent) {
    const from = (e.target as HTMLElement).closest<HTMLElement>('[data-at]');
    if (!from || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !/^(Arrow|Home$|End$)/.test(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const to = cardStep(e.key, Number(from.dataset.at), cards.length, Infinity, (i) => (cards[i].props as TagProps<'fp-card'>).disabled !== true);
    if (to === null) return;
    held = cards[to];
    await tick();
    // The rail brings into view what the keyboard came to.
    el?.querySelector<HTMLElement>(`[data-at="${to}"]`)?.focus({ preventScroll: true });
  }

  const ends = new EndCalls();
  $effect(() => {
    if (ends.due(to >= cards.length - 2, cards.length, p.page)) surface.fire(node, 'end');
  });

  /// The viewer came back to this shelf (`comeBack`, Cards.svelte).
  $effect(() => {
    const back = surface.returning;
    if (!back || back.list !== node || !view) return;
    const i = cardWith(cards.map((c) => (c.props as TagProps<'fp-card'>).id), back.id, back.index);
    untrack(() => comeBack(back, i));
  });

  async function comeBack(back: Return, i: number) {
    if (i >= 0) held = cards[i];
    await tick();
    const row = el?.querySelector('.shelf-cells');
    if (!row || surface.returning !== back) return;
    putBack(row, i < 0 ? null : 0, back.place);
    if (i < 0) return;
    reveal(row, 0, cells.height);
    if (!surface.takeFocus(row.querySelector<HTMLElement>(`[data-at="${i}"]`))) held = null;
    surface.cameBack();
  }
</script>

<section class="shelf" bind:this={el}>
  <div class="shelf-head">
    <h3 class="shelf-name">{p.title ?? ''}</h3>
    {#if p.more}
      <button class="btn-quiet btn-sm shelf-more" onclick={() => surface.fire(node, 'more')}>{p.more}</button>
    {/if}
  </div>
  {#if view > 0 && (cards.length || ghosts)}
    <Rail label={p.title ?? ''} height={cells.height} {view} {length} pad={{ left: 0, right: 0 }} gap={0} arrow={cells.picture.height / 2} bind:x>
      <!-- The rail's row is one box as long as all of them, and each card stands at its place in it. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="shelf-cells"
        data-by-view
        {onkeydown}
        style="width: {length}px; height: {cells.height}px"
        onfocusin={(e) => (held = cards[Number((e.target as HTMLElement).closest<HTMLElement>('[data-at]')?.dataset.at)] ?? null)}
        onfocusout={() => (held = null)}
      >
        {#each placed as { card, i } (card.id)}
          <Card node={card} {surface} {cells} index={i} x={i * cells.stepX} y={0} sight={i >= sight[0] && i < sight[1]} />
        {/each}
        {#each { length: Math.max(0, to - Math.max(from, cards.length)) } as _, g (g)}
          {@const i = Math.max(from, cards.length) + g}
          <span
            class="shelf-ghost"
            aria-hidden="true"
            style="left: {i * cells.stepX}px; width: {cells.picture.width}px; height: {cells.picture.height}px"
            {@attach fadeTo(0.45, 700, true)}
          ></span>
        {/each}
      </div>
    </Rail>
  {/if}
</section>

<style>
  .shelf {
    width: 100%;
    min-width: 0;
  }

  .shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    height: 34px;
    margin-bottom: 8px;
  }

  .shelf-name {
    min-width: 0;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
    font-weight: 500;
  }

  .shelf-more {
    flex: none;
    margin-right: -12px;
  }

  .shelf-cells {
    position: relative;
    flex: none;
  }

  .shelf-ghost {
    position: absolute;
    top: 0;
    border-radius: var(--r1);
    background: rgba(255, 255, 255, 0.07);
  }
</style>
