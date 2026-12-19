<script lang="ts">
  /// `fp-grid` and `fp-list`: every card has its place by arithmetic (`cards.ts`), and only those in view
  /// are in the page, with the one that has the keyboard wherever it is.
  import { tick, untrack } from 'svelte';
  import { fadeTo } from '$lib/loop';
  import Card from './Card.svelte';
  import { asShape, cardStep, Drawn, EndCalls, entryOf, gridCells, inView, lengthOf, listCells, nearEnd } from './cards';
  import type { TagProps } from './schema';
  import { putBack, reveal, watchView } from './scroller';
  import type { Surface } from './surface.svelte';
  import type { UiNode } from './tree.svelte';
  import { cardWith, type Return } from './way-back';

  let { node, surface }: { node: UiNode; surface: Surface } = $props();

  const p = $derived(node.props as TagProps<'fp-grid'>);
  const row = $derived(node.tag === 'fp-list');
  const list = $derived(row ? (node.props as TagProps<'fp-list'>) : null);
  const large = $derived(list?.size === 'l');
  /// A numbered list's column is as wide as its longest number.
  const digits = $derived(list?.numbered ? String(Math.max(1, node.kids.length)).length : 0);
  const cards = $derived(node.kids);

  let el = $state<HTMLElement | undefined>();
  let seen = $state.raw({ width: 0, from: 0, to: 0 });
  /// The card the Tab key comes to, and the one with the keyboard now.
  let current = $state.raw<UiNode | null>(null);
  let held = $state(false);

  /// A number of its own: from `seen` itself the cells would be new ones at every step of a scroll, and every
  /// card with them.
  const width = $derived(seen.width);
  const cells = $derived(row ? listCells(width, asShape(p.shape, 'wide'), large) : gridCells(width, asShape(p.shape, 'poster')));
  /// Placeholders: to the end of the last line and one line more, or two lines where there is nothing yet.
  const ghosts = $derived(p.busy ? (cells.columns - (cards.length % cells.columns)) % cells.columns + cells.columns * (cards.length ? 1 : 2) : 0);
  /// Two numbers and not the pair: a scroll that leaves the same cards in view goes no further than here.
  const span = $derived(inView(cells.stepY, cells.height, cells.columns, width ? cards.length + ghosts : 0, seen, 1));
  /// The cards seen, not the lines drawn beyond them: only those fetch ahead.
  const sight = $derived(inView(cells.stepY, cells.height, cells.columns, width ? cards.length : 0, seen, 0));
  const from = $derived(span[0]);
  const to = $derived(span[1]);
  const at = $derived(current?.live ? cards.indexOf(current) : -1);

  const shown = $derived.by(() => {
    const list: { card: UiNode; i: number }[] = [];
    if (held && at >= 0 && at < from) list.push({ card: cards[at], i: at });
    for (let i = from; i < Math.min(to, cards.length); i++) list.push({ card: cards[i], i });
    if (held && at >= to) list.push({ card: cards[at], i: at });
    return list;
  });
  const drawn = new Drawn<UiNode>();
  const placed = $derived(drawn.of(shown));
  const usable = (i: number) => (cards[i].props as TagProps<'fp-card'>).disabled !== true;
  const entry = $derived(entryOf(shown.map((s) => s.i), at, usable));
  const shownGhosts = $derived.by(() => {
    const list: number[] = [];
    for (let i = Math.max(from, cards.length); i < to; i++) list.push(i);
    return list;
  });

  $effect(() => {
    void surface.place;
    if (el) return watchView(el, (next) => (seen = next));
  });

  /// Told while `busy` too, which a plugin may keep on for as long as more exists: held back by it, the first
  /// page would be the last.
  const ends = new EndCalls();
  $effect(() => {
    if (ends.due(nearEnd(to, cards.length, cells.columns), cards.length, p.page)) surface.fire(node, 'end');
  });

  const downOf = (i: number) => Math.floor(i / cells.columns) * cells.stepY;

  /// The viewer came back to this list. Again when its width or its cards change, for as long as the surface
  /// holds it (`cameBack`): the sheet may turn wide after the page is drawn, and the card come with a later page.
  $effect(() => {
    const back = surface.returning;
    if (!back || back.list !== node || !width) return;
    const i = cardWith(cards.map((c) => (c.props as TagProps<'fp-card'>).id), back.id, back.index);
    void cells;
    untrack(() => comeBack(back, i));
  });

  async function comeBack(back: Return, i: number) {
    if (i >= 0) {
      current = cards[i];
      held = true;
    }
    // The list is as long as its cards now, and the card is in the page wherever it is.
    await tick();
    if (!el || surface.returning !== back) return;
    putBack(el, i < 0 ? null : downOf(i), back.place);
    if (i < 0) return;
    reveal(el, downOf(i), cells.height);
    if (!surface.takeFocus(el.querySelector<HTMLElement>(`[data-at="${i}"]`))) held = false;
    surface.cameBack();
  }

  async function onkeydown(e: KeyboardEvent) {
    const from = (e.target as HTMLElement).closest<HTMLElement>('[data-at]');
    if (!from || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !/^(Arrow|Home$|End$)/.test(e.key)) return;
    if (cells.columns === 1 && /^Arrow(Left|Right)$/.test(e.key)) return;
    // The arrows are the player's seek and volume: among cards they are the cards'.
    e.preventDefault();
    e.stopPropagation();
    const to = cardStep(e.key, Number(from.dataset.at), cards.length, cells.columns, usable);
    if (to === null) return;
    current = cards[to];
    held = true;
    await tick();
    if (!el) return;
    el.querySelector<HTMLElement>(`[data-at="${to}"]`)?.focus({ preventScroll: true });
    reveal(el, downOf(to), cells.height);
  }

  function onfocusin(e: FocusEvent) {
    const i = Number((e.target as HTMLElement).closest<HTMLElement>('[data-at]')?.dataset.at ?? NaN);
    if (!(i >= 0)) return;
    current = cards[i] ?? null;
    held = true;
  }

  function onfocusout(e: FocusEvent) {
    if (!el?.contains(e.relatedTarget as Node | null)) held = false;
  }
</script>

<!-- The list is what the keyboard walks; the div itself takes nothing. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="cells"
  data-by-view
  bind:this={el}
  role="list"
  aria-label={p.label}
  aria-busy={p.busy}
  style="height: {lengthOf(cells, cards.length + ghosts)}px"
  {onkeydown}
  {onfocusin}
  {onfocusout}
>
  {#each placed as { card, i } (card.id)}
    <Card
      node={card}
      {surface}
      {cells}
      {row}
      {large}
      {digits}
      index={i}
      tab={i === entry}
      sight={i >= sight[0] && i < sight[1]}
      x={(i % cells.columns) * cells.stepX}
      y={downOf(i)}
    />
  {/each}
  {#each shownGhosts as i (i)}
    <span
      class="ghost"
      aria-hidden="true"
      style="left: {(i % cells.columns) * cells.stepX + (row ? 8 : 0)}px; top: {Math.floor(i / cells.columns) * cells.stepY + (row ? 8 : 0)}px; width: {cells.picture.width}px; height: {cells.picture.height}px"
      {@attach fadeTo(0.45, 700, true)}
    ></span>
  {/each}
</div>

<style>
  .cells {
    position: relative;
    width: 100%;
  }

  .ghost {
    position: absolute;
    border-radius: var(--r1);
    background: rgba(255, 255, 255, 0.07);
  }
</style>
