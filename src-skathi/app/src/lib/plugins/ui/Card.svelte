<script lang="ts">
  /// One `fp-card`: in a shelf or a grid a picture over two lines, in a list a row. It is given its size
  /// and says it to its caption in px (KNOWN-ISSUES 60).
  import { tick } from 'svelte';
  import CardMenu, { type CardMenuState } from '$lib/components/start/CardMenu.svelte';
  import StartGlyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import { IS_MAC } from '$lib/platform';
  import { ahead } from './ahead-pictures';
  import { menuAsked, menuOf, menuPoint, offerOf } from './card-menu';
  import type { Cells } from './cards';
  import { Glyph, iconOf } from './glyph';
  import MarkFace from './MarkFace.svelte';
  import { inkOf } from './marks';
  import Picture from './Picture.svelte';
  import type { TagProps } from './schema';
  import { standsAt } from './scroller';
  import type { Surface } from './surface.svelte';
  import type { UiNode } from './tree.svelte';

  interface Props {
    node: UiNode;
    surface: Surface;
    cells: Cells;
    row?: boolean;
    /// Where it stands in its box.
    x: number;
    y: number;
    index: number;
    /// One card of a grid takes the Tab key, and the arrows go on from it.
    tab?: boolean;
    /// A row of a large list (`size="l"`).
    large?: boolean;
    /// A numbered list: the digits of its longest number; its column is as wide as that, two at the least.
    digits?: number;
    /// Seen, not only drawn: a list draws a line or two beyond its view. Only a card in sight fetches ahead.
    sight?: boolean;
  }

  let { node, surface, cells, row = false, x, y, index, tab = true, large = false, digits = 0, sight = false }: Props = $props();

  const p = $derived(node.props as TagProps<'fp-card'>);
  const done = $derived(p.watched ? 1 : (p.progress ?? 0));
  const marks = $derived(p.marks ?? []);
  /// A large row has room for its facts on a line of their own, under its words, where they close what is said
  /// of the film; elsewhere they open the second line.
  const ownLine = $derived(row && large && marks.length > 0);
  /// A play button over the picture's middle, where the plugin hears `play`: in a shelf or a grid, where the
  /// picture is the card's top-left corner. A button inside the card's own would be a button in a button. The Tab
  /// key comes to it after its card, and the arrows go on from it to the next card (`data-at`).
  const playable = $derived(!row && !p.disabled && node.hears('play'));

  /// The pictures of the page this card opens (`prefetch`), wanted from the one queue while the card is in sight
  /// (`ahead.ts`). Followed by their addresses alone, one string: a change of the card's other props (its progress)
  /// leaves its place in the queue as it was.
  const me = {};
  const aheadOf = $derived((p.prefetch ?? []).map((src) => surface.pictureAt(src)).filter((src): src is string => !!src).join('\n'));
  $effect(() => {
    if (sight && aheadOf) return ahead.want(me, aheadOf.split('\n'));
  });

  /// The plugin's own items (`menu`), in the start screen's card menu, lifted over the sheet. Its "…" opens it, as
  /// do a right click, a Control-click, the menu key or Shift+F10 (`menuAsked`); a card that offers none has no "…", and
  /// they do there what they did.
  const items = $derived(menuOf(node));
  let menu = $state.raw<CardMenuState | null>(null);
  /// The film and the items it was opened for (`offerOf`).
  let offered = '';
  let box = $state<HTMLElement | undefined>();
  let opens = $state<HTMLButtonElement | undefined>();

  function askMenu(e: MouseEvent | KeyboardEvent) {
    const how = items.length ? menuAsked(e) : null;
    if (!how || !box) return;
    e.preventDefault();
    e.stopPropagation();
    // The menu key's own `keydown`, then the `contextmenu` an engine makes of it: one menu.
    if (how.by === 'keyboard' && menu?.keyboard) return;
    const keyboard = how.by === 'keyboard';
    show(how.by === 'pointer' ? { point: { x: how.x, y: how.y } } : { point: menuPoint(box.getBoundingClientRect()) }, keyboard);
  }

  /// The "…" again closes the menu that hangs from it.
  function pressMore(e: MouseEvent & { currentTarget: HTMLElement }) {
    if (secondary(e)) return;
    if (menu?.anchor) menu = null;
    else show({ anchor: e.currentTarget }, e.detail === 0);
  }

  function show(at: Pick<CardMenuState, 'point' | 'anchor'>, keyboard: boolean) {
    if (!box) return;
    const focused = document.activeElement as HTMLElement | null;
    const next: CardMenuState = {
      label: p.title,
      rows: items.map((item) => ({ key: item.id, name: item.label, glyph: iconOf(item.icon) ?? undefined, path: item.glyph, act: () => chooseItem(item.id) })),
      ...at,
      // Escape gives the keyboard back to the card: to the button that had it, or to the card's own.
      opener: at.anchor ?? (keyboard && focused && box.contains(focused) ? focused : opens ?? undefined),
      keyboard,
      // A card in the settings' window has its menu there, not in the player's.
      root: box.closest<HTMLElement>('.sk-window-root') ?? undefined,
    };
    const film = offerOf(node);
    const put = () => ([offered, menu] = [film, next]);
    if (!menu) put();
    else {
      // One that was open goes first, with its own way back.
      menu = null;
      void tick().then(put);
    }
  }

  $effect(() => {
    if (menu && offerOf(node) !== offered) menu = null;
  });

  function chooseItem(id: string) {
    menu = null;
    surface.menu(node, id);
  }

  /// On a Mac a Control-click is the secondary click: on a card with a menu it opens the menu (`contextmenu`), and is
  /// not its press as well.
  const secondary = (e: MouseEvent): boolean => IS_MAC && e.ctrlKey && items.length > 0;
</script>

{#snippet bar()}
  <span class="pcard-bar">
    {#if done > 0 && !p.watched}<span class="pcard-bar-seg"><span style="width: {Math.max(2, done * 100)}%"></span></span>{/if}
  </span>
{/snippet}
{#snippet facts()}{#each marks as mark, i (i)}<MarkFace {mark} plain="var(--fg2)" />{/each}{/snippet}

<!-- The menu is asked for on the card, from either of its buttons. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="pcard"
  class:row
  class:large
  class:menued={items.length > 0}
  role="listitem"
  data-card
  style="--w: {cells.width}px; width: {cells.width}px; height: {cells.height}px; left: {x}px; top: {y}px"
  bind:this={box}
  oncontextmenu={askMenu}
  onkeydown={askMenu}
>
  <button
    class="pcard-open card-open"
    data-at={index}
    tabindex={tab ? 0 : -1}
    disabled={p.disabled}
    aria-label={[digits ? String(index + 1) : '', p.title, p.subtitle, ...marks.map((m) => (m.label ? `${m.label} ${m.text}` : m.text)), p.badge, p.corner].filter(Boolean).join(', ')}
    bind:this={opens}
    onclick={(e) => secondary(e) || surface.open(node, index, standsAt(e.currentTarget, y))}
  >
    {#if digits}<span class="pcard-place" style="min-width: {Math.max(2, digits)}ch" aria-hidden="true">{index + 1}</span>{/if}
    <span class="pcard-pic" style="width: {cells.picture.width}px; height: {cells.picture.height}px">
      <Picture src={surface.pictureAt(p.image)} width={cells.picture.width} height={cells.picture.height} name={row ? '' : p.title} />
      {#if p.badge}<span class="pcard-badge">{p.badge}</span>{/if}
      {#if p.corner}<span class="pcard-corner" style="color: {inkOf(p.cornertone, '#d6d6de')}">{p.corner}</span>{/if}
      {#if row && done > 0 && !p.watched}<span class="pcard-edge">{@render bar()}</span>{/if}
      {#if p.watched}<span class="pcard-seen"><Glyph name="check" size={13} /></span>{/if}
    </span>
    <!-- How far it was watched: in a grid or a shelf a line under the picture, as the home screen's card
         has it (`StillBar`), its room kept when there is nothing to draw so the captions of a row stay
         level (`CAPTION`, cards.ts). In a list nothing stands under the picture, and under the words it
         read as an underline of them: there it lies along the picture's bottom edge. -->
    {#if !row}{@render bar()}{/if}
    <span class="pcard-text">
      <span class="pcard-title">{p.title ?? ''}</span>
      {#if p.subtitle || (marks.length && !ownLine)}
        <span class="pcard-sub">{#if !ownLine}{@render facts()}{/if}{p.subtitle ?? ''}</span>
      {/if}
      {#if row && p.text}<span class="pcard-more">{p.text}</span>{/if}
      {#if ownLine}<span class="pcard-marks">{@render facts()}</span>{/if}
    </span>
  </button>
  {#if playable}
    <button
      class="pcard-play"
      data-at={index}
      tabindex={tab ? 0 : -1}
      aria-label={t('plugin.card_play', { title: p.title ?? '' })}
      style="left: {cells.picture.width / 2}px; top: {cells.picture.height / 2}px"
      onclick={(e) => secondary(e) || surface.fire(node, 'play')}><Glyph name="play" size={21} /></button
    >
  {/if}
  {#if items.length}
    <button
      class="card-more pcard-menu"
      class:open={!!menu}
      data-at={index}
      tabindex={tab ? 0 : -1}
      aria-label={t('start.card_more', { name: p.title ?? '' })}
      aria-haspopup="menu"
      aria-expanded={!!menu}
      onclick={pressMore}><StartGlyph name="dots" /></button
    >
  {/if}
  <!-- A drawing kept for the next isolate (`held`) keeps no menu over the sheet, nor its keys. -->
  {#if menu && !surface.held}<CardMenu {menu} lifted onclose={() => (menu = null)} />{/if}
</div>

<style>
  .pcard {
    position: absolute;
  }

  .pcard-open {
    display: block;
    width: var(--w);
    border-radius: var(--r1);
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .pcard-open:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .pcard-pic {
    position: relative;
    display: block;
    flex: none;
    border-radius: var(--r1);
  }

  .pcard:hover .pcard-open:not(:disabled) .pcard-pic {
    box-shadow: 0 0 0 2px var(--line-hi);
  }

  /* Round, see-through, in the picture's middle, always there. */
  .pcard-play {
    position: absolute;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 60px;
    height: 60px;
    margin: -30px 0 0 -30px;
    /* A triangle's weight is at its left: 1px to the right of the middle it looks centered. */
    padding: 0 0 0 2px;
    border: 1px solid rgba(255, 255, 255, 0.3);
    border-radius: 50%;
    background: rgba(12, 12, 16, 0.42);
    backdrop-filter: blur(8px);
    color: #fff;
    cursor: pointer;
    transition:
      background 0.15s ease,
      transform 0.15s ease;
  }

  .pcard:hover .pcard-play {
    background: rgba(12, 12, 16, 0.62);
  }

  /* Three classes: over the card's own hover above. */
  .pcard .pcard-play:hover {
    background: var(--accent-hover);
    border-color: transparent;
    color: var(--on-accent);
    transform: scale(1.08);
  }

  /* Under the progress line: 2px past its 5, which is drawn at 3. */
  .pcard-text {
    display: block;
    width: var(--w);
    margin-top: 2px;
  }

  .pcard-title,
  .pcard-sub {
    display: block;
    width: var(--w);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pcard-title {
    color: var(--fg);
    font-size: 13.5px;
    line-height: 20px;
    font-weight: 500;
  }

  .pcard-sub {
    color: var(--fg3);
    font-size: 13px;
    line-height: 17px;
  }

  /* The "…" at the end of the title's line, as on the home screen's cards: the line's 20 are over the second line's 17,
     and the button is 26 high. */
  .pcard-menu {
    position: absolute;
    right: -4px;
    bottom: 14px;
  }

  .pcard.menued:not(.row) .pcard-title {
    width: calc(var(--w) - 26px);
  }

  .pcard-badge {
    position: absolute;
    left: 6px;
    top: 6px;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(0, 0, 0, 0.72);
    color: #d6d6de;
    font-size: 11px;
    line-height: 14px;
  }

  /* One thing to a corner: the badge top left, `corner` top right, the tick bottom right; a film seen
     to the end has no progress line. On a poster of 80 the three did not fit two to the top. */
  .pcard-corner {
    position: absolute;
    right: 6px;
    top: 6px;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(0, 0, 0, 0.72);
    font-size: 11px;
    line-height: 14px;
    font-weight: 600;
    white-space: nowrap;
  }

  .pcard-seen {
    position: absolute;
    right: 6px;
    bottom: 6px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.72);
    color: #ffffff;
  }

  /* 5px drawn at 3 and the whole 5 under the pointer, from its top edge, as the home's (`StillBar`). */
  .pcard-bar {
    display: flex;
    box-sizing: border-box;
    width: var(--w);
    height: 5px;
    margin-top: 6px;
    transform: scaleY(0.6);
    transform-origin: top;
    transition: transform 140ms ease;
    pointer-events: none;
  }

  .pcard-bar-seg {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    border-radius: 2px;
    background: var(--line-hi);
  }

  .pcard-bar-seg span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--accent-hi);
  }

  .pcard-open:hover:not(:disabled) .pcard-bar,
  .pcard-open:focus-visible .pcard-bar {
    transform: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .pcard-bar {
      transition: none;
    }
  }

  /* In a list: on the picture's bottom edge, from side to side and cut by its corners, never a track floating
     inside it. The badge and the corner are at the top, and a card with the tick has no line. */
  .pcard-edge {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: var(--r1);
    pointer-events: none;
  }

  .pcard-edge .pcard-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    margin: 0;
    transform-origin: bottom;
  }

  .pcard-edge .pcard-bar-seg {
    border-radius: 0;
    background: rgba(0, 0, 0, 0.8);
  }

  /* Long enough to be seen past the corner, however little was watched. */
  .pcard-edge .pcard-bar-seg span {
    min-width: 10px;
    border-radius: 0;
  }

  /* A row: 8 around the picture, the words beside it. */
  .pcard.row .pcard-open {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 100%;
    padding: 8px;
  }

  /* At a row's end, in its middle, with room of its own: the words end before it. */
  .pcard.row .pcard-menu {
    top: calc(50% - 13px);
    right: 8px;
    bottom: auto;
  }

  .pcard.row.menued .pcard-open {
    padding-right: 44px;
  }

  .pcard.row .pcard-open:hover:not(:disabled) {
    background: var(--card-hover);
  }

  .pcard.row .pcard-open:hover:not(:disabled) .pcard-pic {
    box-shadow: none;
  }

  .pcard.row .pcard-text {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-self: stretch;
    flex: 1;
    width: auto;
    min-width: 0;
    margin: 0;
  }

  /* Never squeezed below their lines (Skathi shrinks a flex item past its content). */
  .pcard.row .pcard-text > * {
    flex-shrink: 0;
  }

  .pcard.row .pcard-title,
  .pcard.row .pcard-sub {
    width: auto;
  }

  .pcard-text :global(.pmark) {
    margin-right: 8px;
  }

  .pcard-marks {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-top: 4px;
    font-size: 13px;
    line-height: 18px;
  }

  /* Two digits wide at the least, so that a list of nine has the column of a list of ninety, and held
     close to its picture: the number is the row's, not a column of its own. */
  .pcard-place {
    flex: none;
    margin-right: -4px;
    color: var(--fg3);
    font-size: 14px;
    line-height: 20px;
    font-weight: 500;
    text-align: center;
  }

  .pcard-more {
    white-space: pre-line;
    display: -webkit-box;
    max-height: 34px;
    margin-top: 1px;
    overflow: hidden;
    /* Without it each paragraph after the first is one line, cut at the edge (`.ptext.cut`, Node.svelte). */
    text-overflow: ellipsis;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 17px;
  }

  /* A large row: a poster of a title's page (`LARGE`, cards.ts) and the words of a page rather than of a list
     beside a film, standing from the poster's top as they do on that page. */
  .pcard.row.large .pcard-open {
    gap: 18px;
  }

  .pcard.row.large .pcard-text {
    justify-content: flex-start;
  }

  .pcard.large .pcard-title {
    font-size: 16px;
    line-height: 22px;
  }

  .pcard.large .pcard-sub {
    font-size: 13.5px;
    line-height: 19px;
  }

  .pcard.large .pcard-more {
    max-height: 40px;
    margin-top: 6px;
    font-size: 13.5px;
    line-height: 20px;
  }

  .pcard.large .pcard-place {
    margin-right: -8px;
    font-size: 18px;
    line-height: 24px;
  }
</style>
