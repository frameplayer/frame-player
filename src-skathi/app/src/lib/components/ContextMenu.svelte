<script lang="ts">
  import { menuEnds } from '$lib/menu-ends';
  /// The right-click menu inside the player's window. Anything with more than two related entries is a
  /// submenu; the top level holds what has no group and is reached often. What reaches into the player
  /// arrives in `actions`.
  import { filmBehind } from '$lib/start-screen.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import ContextRows, { type CtxSub, type MenuActions } from '$lib/components/ContextRows.svelte';
  import Glyph, { type GlyphName } from '$lib/components/start/Glyph.svelte';
  import { onMount, tick } from 'svelte';

  import { flipAxis, pointAxis, shiftAxis } from '$lib/floating';
  import { t } from '$lib/i18n.svelte';
  import { keepFocusInView, blockContextMenu, holdSlider, observedSize } from '$lib/dom';
  import { dismissAdjustConflict, type AdjustParam } from '$lib/picture-adjust.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { firstMenuOfSession, menuLog, menuLogOn } from '$lib/menu-log';

  interface Props {
    /// Where the right-click landed. `sub` opens with a submenu already out (the picture panel's key).
    at: { x: number; y: number; sub?: 'picture' };
    fullscreen: boolean;
    close: () => void;
    /// ContextRows.svelte has the list.
    actions: MenuActions;
  }

  let { at, fullscreen, close, actions }: Props = $props();

  /// The menu's own root, measured to place both the menu and its submenus.
  let ctxEl = $state<HTMLDivElement | undefined>();

  /// The place counted from the menu's real size: render, measure, correct, all before paint. With a height
  /// cap, since in the mini window the menu is taller than the whole player and has to scroll.
  let placed = $state<{ x: number; y: number; maxH: number } | null>(null);

  /// The raw click point for the one frame before the measurement. Derived: right-clicking while the menu is
  /// up hands this component a new point rather than remounting it.
  const at_ = $derived(placed ?? { x: at.x, y: at.y, maxH: window.innerHeight });

  $effect(() => {
    const point = at;
    placed = null;
    void tick().then(() => {
      if (!ctxEl) return;
      const v = pointAxis(point.y, ctxEl.offsetHeight, window.innerHeight);
      placed = {
        x: shiftAxis(point.x, ctxEl.offsetWidth, window.innerWidth),
        y: v.pos,
        maxH: v.room,
      };
      if (point.sub) openSubmenu(point.sub);
    });
  });

  /// The keyboard goes to the menu itself (no ring), and back where it was when the menu leaves.
  onMount(() => {
    // The verbose log (menu-log.ts).
    if (menuLogOn()) {
      if (firstMenuOfSession()) menuLog(`session: menu inside the player's window, fullscreen ${fullscreen}`);
      menuLog('level top shown in the page');
    }
    const before = document.activeElement as HTMLElement | null;
    ctxEl?.focus({ preventScroll: true });
    return () => {
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    };
  });

  /// Opened by the keyboard: the panel's first row has it next.
  async function enterSubmenu() {
    await tick();
    ctxSubEl?.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
  }

  /// Which submenu is open, one at a time, so the panel needs a single ref. The anchors need one each: every
  /// head is always in the DOM.
  let ctxSubmenu = $state<CtxSub | null>(null);
  let ctxSubEl = $state<HTMLDivElement | undefined>();
  /// A plain object: read by placeSubmenu after a tick, never rendered.
  const ctxWraps: Partial<Record<CtxSub, HTMLDivElement>> = {};
  /// Counted after render from the actual size, as the menu's own place.
  let ctxSubPos = $state<{ left: number; top: number; maxH: number } | null>(null);

  /// Below this window width a menu and its submenu cannot stand side by side.
  const SIDE_BY_SIDE_MIN = 600;

  /// Drill-down mode: the submenu takes the parent's place instead of standing beside it. Decided once: the
  /// component mounts afresh on every right-click.
  const ctxDrill = window.innerWidth < SIDE_BY_SIDE_MIN;

  let ctxSubTimer: ReturnType<typeof setTimeout> | undefined;

  function openSubmenu(id: CtxSub) {
    clearTimeout(ctxSubTimer);
    if (ctxSubmenu === id) return;
    ctxSubmenu = id;
    void placeSubmenu();
  }

  /// The path from the item to the submenu is diagonal and crosses the gap between them, which belongs to
  /// neither. Entering either area cancels the close.
  function closeSubmenuSoon() {
    clearTimeout(ctxSubTimer);
    ctxSubTimer = setTimeout(() => (ctxSubmenu = null), 220);
  }

  /// In drill-down a submenu that opens on hover covers the parent at every pointer move across it.
  function hoverSubmenu(which: CtxSub) {
    if (!ctxDrill) openSubmenu(which);
  }

  function hoverLeaveSubmenu() {
    // A slider drag routinely leaves the panel, and closing it would take the slider away mid-gesture.
    if (!ctxDrill && !peeking) closeSubmenuSoon();
  }

  /// The picture slider being dragged. While one is, both menus go almost transparent except for its own row,
  /// so the adjustment is judged against the whole frame.
  let peeking = $state<AdjustParam | null>(null);

  function startPeek(k: AdjustParam, e: PointerEvent) {
    if (e.button !== 0) return;
    // See-through only over a film (`filmBehind`): over the start screen nothing is hidden.
    if (filmBehind()) {
      peeking = k;
      chrome.tuning = true;
    }
    holdSlider(e, () => (peeking = null));
  }

  /// The bars stay away from the first touch of a slider until the picture panel closes: between drags the
  /// pointer moves too. A question the panel asked is dropped with it.
  $effect(() => {
    if (ctxSubmenu === 'picture') return;
    chrome.tuning = false;
    dismissAdjustConflict();
  });
  $effect(() => () => {
    chrome.tuning = false;
    dismissAdjustConflict();
  });

  function closeSubmenuNow() {
    clearTimeout(ctxSubTimer);
    ctxSubmenu = null;
  }

  async function placeSubmenu() {
    ctxSubPos = null;
    await tick();
    const wrapEl = ctxSubmenu ? ctxWraps[ctxSubmenu] : undefined;
    if (!ctxSubEl || !wrapEl) return;
    const sub = ctxSubEl.getBoundingClientRect();
    const wrap = wrapEl.getBoundingClientRect();

    // Viewport coordinates and fixed positioning: the parent menu scrolls, and `overflow` would clip a
    // submenu inside it. The parent closes it on scroll rather than dragging it along.
    const h = flipAxis({
      near: wrap.left,
      far: wrap.right,
      size: sub.width,
      limit: window.innerWidth,
      // The parent's padding and border, and 3px between the two plates. The bridge (`.submenu::before`)
      // is wider than that.
      gap: 9,
      preferBefore: false,
    });
    // Neither side had room (the mini player): the submenu covers the parent, aligned to it, rather than
    // overlap it by half. `room` is what the chosen side could give.
    const menu = ctxEl?.getBoundingClientRect();
    const cramped = (ctxDrill || h.room < sub.width) && !!menu;
    ctxSubPos = {
      left: cramped ? shiftAxis(menu.left, sub.width, window.innerWidth) : h.pos,
      // Level with the item, or with the parent's own top when standing in for it, slid up to fit.
      top: shiftAxis(cramped ? menu.top : wrap.top - 6, sub.height, window.innerHeight),
      maxH: window.innerHeight - 16,
    };
  }

  /// A panel that grew while it is open slides up to stay in the window. It never slides back: the rows would
  /// move from under the pointer.
  $effect(() => {
    const el = ctxSubEl;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      if (!ctxSubPos) return;
      const top = shiftAxis(ctxSubPos.top, observedSize(entries[entries.length - 1]).height, window.innerHeight);
      if (top < ctxSubPos.top) ctxSubPos.top = top;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });
</script>

<!-- `stopPropagation`, so a click inside the menu does not reach the handler that closes it. Nothing to
     activate: the rows are buttons. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="ctxmenu scrollable afloat"
  use:menuEnds
  class:masked={ctxDrill && !!ctxSubmenu}
  class:peek={!!peeking}
  bind:this={ctxEl}
  style="left: {at_.x}px; top: {at_.y}px; max-height: {at_.maxH}px"
  role="menu"
  tabindex="-1"
  onscroll={closeSubmenuNow}
  onfocusin={keepFocusInView}
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
>
  <ContextRows part="top" {close} {actions} head={submenuHead} {peeking} onpeek={startPeek} closeSubmenu={closeSubmenuNow} />
  <ScrollFade />
</div>
<!-- OUTSIDE the menu: it scrolls when it is taller than the window, and a scroll container is a clip. -->
{@render submenuPanel('file')}
{@render submenuPanel('frame')}
{@render submenuPanel('playback')}
{@render submenuPanel('geometry')}
{@render submenuPanel('picture')}
{@render submenuPanel('window')}

{#snippet submenuHead(key: CtxSub, glyph: GlyphName, label: string, disabled: boolean)}
  <!-- The click is for the keyboard and for trackpads without hover, and the ONLY way in when the window is too
       narrow for a panel beside the menu (see hoverSubmenu). -->
  <div
    class="submenu-wrap"
    role="presentation"
    bind:this={ctxWraps[key]}
    onmouseenter={() => hoverSubmenu(key)}
    onmouseleave={hoverLeaveSubmenu}
  >
    <button
      class="menu-item submenu-head"
      class:open={ctxSubmenu === key}
      {disabled}
      onclick={(e) => {
        if (ctxSubmenu === key) closeSubmenuNow();
        else openSubmenu(key);
        // Enter: a click with no presses of the button in it.
        if (e.detail === 0 && e.currentTarget === document.activeElement && ctxSubmenu === key) void enterSubmenu();
      }}
    >
      <Glyph name={glyph} />
      <span class="label">{label}</span>
      <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path
          d="M6 3.5 10.5 8 6 12.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
  </div>
{/snippet}

{#snippet submenuPanel(key: CtxSub)}
  {#if ctxSubmenu === key}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="ctxmenu submenu scrollable"
      use:menuEnds
      class:peek={!!peeking}
      role="menu"
      tabindex="-1"
      onfocusin={keepFocusInView}
      bind:this={ctxSubEl}
      onmouseenter={() => hoverSubmenu(key)}
      onmouseleave={hoverLeaveSubmenu}
      onclick={(e) => e.stopPropagation()}
      ondblclick={(e) => e.stopPropagation()}
      oncontextmenu={blockContextMenu}
      style={ctxSubPos
        ? `left: ${ctxSubPos.left}px; top: ${ctxSubPos.top}px; max-height: ${ctxSubPos.maxH}px`
        : 'left: 0; top: 0; visibility: hidden'}
    >
      {@render submenuBack()}
      <ContextRows part={key} {close} {actions} {peeking} onpeek={startPeek} closeSubmenu={closeSubmenuNow} />
      <ScrollFade />
    </div>
  {/if}
{/snippet}

{#snippet submenuBack()}
  <!-- Only in drill-down, where the parent is hidden behind this panel. -->
  {#if ctxDrill}
    <button class="menu-item back" onclick={closeSubmenuNow}>
      <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>{t('ctx.back')}</span>
    </button>
    <div class="menu-sep"></div>
  {/if}
{/snippet}

<style>  .ctxmenu {
    position: fixed;
    z-index: 60;
    /* One minimum for every menu in the app, wide enough for the five-option speed row. */
    min-width: 256px;
    /* The cap comes from the placement (floating.ts) and means the whole box. `overflow-x` must be set too: left
       `visible` beside a scrolling axis it computes to `auto`, and a row a fraction of a pixel too wide raises a
       horizontal bar that eats a row's height. */
    overflow-y: auto;
    overflow-x: hidden;
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    box-shadow: var(--shade);
    padding: 5px;
  }

  .submenu-wrap {
    position: relative;
  }

  /* Two classes: `.menu-item` is `display: block`, and at equal weight the order would decide. */
  .menu-item.back {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--fg2);
  }

  .menu-item.back .caret {
    flex: none;
  }

  .menu-item.submenu-head {
    display: flex;
    align-items: center;
    gap: 11px;
  }

  .menu-item > .label {
    flex: 1;
    min-width: 0;
  }

  .menu-item.submenu-head .caret {
    flex: none;
    color: var(--fg3);
    transition: color 0.12s ease;
  }

  .menu-item.submenu-head:hover .caret,
  .menu-item.submenu-head.open .caret {
    color: var(--fg);
  }

  .menu-item.submenu-head.open {
    background: var(--fill);
  }

  /* Drill-down. `visibility` and not `display`, because the placement still measures it. */
  .ctxmenu.masked {
    visibility: hidden;
  }

  .ctxmenu.submenu {
    /* Fixed: a scroll container clips what sticks out of it. */
    position: fixed;
    /* Wide enough for three named scopes in one row of cells. */
    min-width: 300px;
  }

  /* An invisible bridge across the gap, on both sides since the submenu may open to the left, so ordinary pointer
     movement never leaves the submenu. Under the block itself, so it does not intercept clicks on the items. */
  .ctxmenu.submenu::before {
    content: '';
    position: absolute;
    inset: 0 -10px;
    z-index: -1;
  }

  /* See-through while a picture slider is dragged (`peeking`). The live row keeps a backing of its own: over a
     bright frame a white track on nothing would be lost. */
  .ctxmenu {
    transition: background-color 0.15s ease, border-color 0.15s ease;
  }

  .ctxmenu > :global(*) {
    transition: opacity 0.15s ease;
  }

  .ctxmenu.peek {
    background: transparent;
    backdrop-filter: none;
    border-color: transparent;
    box-shadow: none;
  }

  .ctxmenu.peek > :global(:not(.adjust)),
  .ctxmenu.peek > :global(.scrollfade),
  .ctxmenu.peek :global(.adj-row:not(.live)) {
    opacity: 0;
  }

  .ctxmenu.peek :global(.adj-row.live) {
    background: rgba(var(--sheet-rgb), 0.9);
  }

  @media (prefers-reduced-motion: reduce) {
    .ctxmenu,
    .ctxmenu > :global(*) {
      transition: none;
    }
  }

  </style>
