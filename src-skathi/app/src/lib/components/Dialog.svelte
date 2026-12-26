<script lang="ts">
  /// The shell every dialog in the player shares: backdrop, sheet, head, close. The body is the caller's snippet
  /// and keeps that component's style scope.
  ///
  /// The variant is a named prop rather than a class string: Svelte prunes selectors it cannot see used in the
  /// template, and a class passed in from outside would leave `.link-dialog` out of the bundle.
  import { onMount, untrack, type Snippet } from 'svelte';
  import Parts from '$lib/components/Parts.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import { blockContextMenu, inOwnWindow, keepFocusInView, observedSize } from '$lib/dom';
  import { chrome, dragFromTitleStrip } from '$lib/chrome.svelte';
  import { reducedMotion } from '$lib/loop';
  import { t } from '$lib/i18n.svelte';
  import { parts, type Part } from '$lib/parts';
  import { unstashMini } from '$lib/window-prefs.svelte';

  interface Props {
    /// Shown in the head. Also the accessible name unless `label` overrides it.
    title: string;
    /// A second line of the head: what the list in the body is, or where it is from. A list is the parts of a line,
    /// drawn with `Parts`; a snippet is a line its caller draws.
    sub?: string | readonly Part[] | Snippet;
    label?: string;
    /// Sheet geometry. `settings` is the default width. `split` is a frame alone, with no head and nothing that
    /// scrolls: two columns the caller fills (the settings).
    variant?: 'settings' | 'link' | 'subs' | 'diag' | 'catalog' | 'split';
    /// A catalog sheet whose page is a form (a plugin's sign-in): as wide as the diagnosis sheet, and hung
    /// from the same place, so a page that turns wide grows to the right and left and down, never moves up.
    compact?: boolean;
    /// Between two pages of its content: while it is not 0 the sheet is no lower than it was when the number
    /// came, or last changed (a plugin's section, `lib/plugins/frame.ts`). A resize of the window lets go of it.
    held?: number;
    /// The body begins with a picture drawn to the sheet's edges (a title's page of a plugin): the head has as much
    /// room under its content as over it. Elsewhere the page's own space makes up for what the head lacks.
    art?: boolean;
    /// Not shown yet, though laid out: its width is still to be decided (a plugin's section before its page's
    /// first batch). The width it is first shown at is no turn.
    pending?: boolean;
    /// Marks a sheet whose content scrolls; it changes nothing (the scrollbar skin in app.css is universal).
    scrollable?: boolean;
    /// A picture slider inside is being dragged: the backdrop and the sheet go transparent, and so does every
    /// child of a `split` sheet but the one marked `peek-keep`. What shows *inside* that child is the caller's.
    peek?: boolean;
    /// While set, neither the backdrop nor the × closes the dialog (a download under way).
    closeDisabled?: boolean;
    /// The sheet is hidden while the window is resized by hand, and fades back at the release; the dimmed backdrop
    /// stays. Drawing the sheet at every step is the cost, and on Windows a step waits for the page's frame: 26 ms
    /// with the settings open against 14.6 without (KNOWN-ISSUES 72). `visibility: hidden` saves it, `display: none`
    /// lays the sheet out again at the release.
    hideWhileResizing?: boolean;
    onclose: () => void;
    children: Snippet;
    /// What stands in the head before the title: a way back.
    lead?: Snippet;
    /// Between the title and the ×, always in sight: a plugin's search field.
    tools?: Snippet;
    /// The dialog's actions, under the part that scrolls: secondary ones left,
    /// `.dlg-space`, then the primary one.
    footer?: Snippet;
  }

  let {
    title,
    sub,
    label,
    variant = 'settings',
    scrollable = false,
    compact = false,
    held,
    art = false,
    pending = false,
    closeDisabled = false,
    hideWhileResizing = false,
    peek = false,
    onclose,
    children,
    lead,
    tools,
    footer,
  }: Props = $props();

  let sheetEl = $state<HTMLElement | undefined>();

  /// The way back is a Web Animation of the opacity alone: the class switches `visibility` at once both ways (a
  /// delayed `visibility` hangs while the app is not in front), and a CSS transition on `.settings` would also
  /// animate `pending`.
  const resizingAway = $derived(hideWhileResizing && chrome.resizing);
  let wasAway = false;
  $effect(() => {
    const away = resizingAway;
    if (wasAway && !away && sheetEl && !reducedMotion())
      sheetEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: 'ease-out' });
    wasAway = away;
  });

  /// A sheet that turns narrow or wide while open (a plugin's section, from its sign-in to its library)
  /// comes in again, as a sheet that opens, rather than jumping: opacity and scale, which lay nothing out.
  /// Two like animations by turns, since one restarts only when its name changes (in a browser, and in
  /// Skathi's animator). The width it opens at is no turn.
  let turns = $state(0);
  let widthWas: boolean | null = null;
  let pendingWas = false;
  $effect.pre(() => {
    if (widthWas !== null && widthWas !== compact && !pending && !pendingWas) untrack(() => turns++);
    widthWas = compact;
    pendingWas = pending;
  });
  /// The sheet's height as last drawn, from its observer: by the time a page has gone it is too late to ask.
  /// Numbers of their own: the caller's reading may be made anew with the same number in it.
  const holds = $derived(held !== undefined);
  const hold = $derived(held ?? 0);
  let height = 0;
  let floor = $state(0);
  $effect(() => {
    if (!holds || !sheetEl) return;
    const observer = new ResizeObserver((entries) => (height = observedSize(entries[entries.length - 1]).height));
    const letGo = () => (floor = 0);
    observer.observe(sheetEl);
    window.addEventListener('resize', letGo);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', letGo);
    };
  });
  $effect.pre(() => {
    floor = hold ? height : 0;
  });

  /// The body has more under the footer: only then a line stands over the footer.
  let more = $state(false);

  /// The keyboard goes into the dialog and back to where it was when the dialog leaves. The sheet itself takes
  /// it, not a control, so nothing is pressed by the key that led here. A dialog that puts it into a field of its
  /// own does so after this.
  // In a mini player put away past the edge of the screen it would open out of sight.
  onMount(() => {
    if (!inOwnWindow(sheetEl ?? null)) void unstashMini();
  });

  onMount(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!sheetEl?.contains(before)) sheetEl?.focus({ preventScroll: true });
    return () => {
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    };
  });

  const STOPS = 'button, input, select, textarea, a[href], summary, [tabindex="0"]';

  /// Tab goes round inside the sheet.
  function onSheetKey(e: KeyboardEvent) {
    if (e.code !== 'Tab' || !sheetEl) return;
    const stops = [...sheetEl.querySelectorAll<HTMLElement>(STOPS)].filter(
      (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.getClientRects().length > 0,
    );
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const end = e.shiftKey ? at <= 0 : at === stops.length - 1;
    if (!end) return;
    e.preventDefault();
    stops[e.shiftKey ? stops.length - 1 : 0].focus();
  }

  function requestClose() {
    if (closeDisabled) return;
    onclose();
  }

  /// The press went to moving the window (`dragFromTitleStrip`): the click it may still produce closes nothing.
  let pressMovedWindow = false;
  /// Where the press began. A click whose press or release was on the sheet is not one on the backdrop, though the
  /// browser sends it there, the nearest element the two have in common: a drag out of a slider would close the
  /// dialog.
  let pressedOnBackdrop = false;
</script>

<!-- The keyboard's equivalent is Escape (`closeTopmost`), not a keydown here: a `role="presentation"` scrim would
     become a tab stop. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="settings-backdrop"
  class:plain={variant !== 'split'}
  class:top={variant === 'catalog'}
  class:peeking={peek}
  role="presentation"
  onmousedown={(e) => {
    pressedOnBackdrop = e.target === e.currentTarget;
    pressMovedWindow = dragFromTitleStrip(e);
  }}
  onclick={(e) => {
    const close = pressedOnBackdrop && !pressMovedWindow && e.target === e.currentTarget;
    pressedOnBackdrop = false;
    pressMovedWindow = false;
    if (close) requestClose();
  }}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
>
  <div
    class="settings"
    class:link-dialog={variant === 'link'}
    class:subs-dialog={variant === 'subs'}
    class:catalog-dialog={variant === 'catalog' && !compact}
    class:diag-dialog={variant === 'diag' || (variant === 'catalog' && compact)}
    class:split={variant === 'split'}
    class:turn-a={turns % 2 === 1}
    class:turn-b={turns > 0 && turns % 2 === 0}
    class:pending
    class:held={floor > 0}
    style:--held={floor > 0 ? `${floor}px` : undefined}
    class:resizing-away={resizingAway}
    role="dialog"
    aria-label={label ?? title}
    aria-modal="true"
    tabindex="-1"
    bind:this={sheetEl}
    onkeydown={onSheetKey}
    onclick={(e) => e.stopPropagation()}
  >
    {#if variant === 'split'}
      {@render children()}
    {:else}
      <!-- Outside what scrolls, so the × is always in reach. -->
      <div class="settings-head" class:tooled={!!tools} class:led={!!lead} class:art>
        {#if lead}{@render lead()}{/if}
        <div class="settings-heads">
          <div class="settings-title">{title}</div>
          {#if typeof sub === 'function'}
            <div class="settings-sub">{@render sub()}</div>
          {:else if typeof sub === 'string'}
            {#if sub}<div class="settings-sub">{sub}</div>{/if}
          {:else if sub && parts(...sub).length}
            <div class="settings-sub"><Parts line={sub} wrap /></div>
          {/if}
        </div>
        {#if tools}<div class="settings-tools">{@render tools()}</div>{/if}
        <button
          class="settings-close"
          data-tip={t('set.close')}
          aria-label={t('bar.close')}
          disabled={closeDisabled}
          onclick={requestClose}
        >
          <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10"/></svg>
        </button>
      </div>
      <div class="settings-body" class:scrollable class:footed={!!footer} onfocusin={keepFocusInView}>
        {@render children()}
        <!-- Last on purpose: the contract is "final child of the box that scrolls". -->
        <ScrollFade bind:more={more} />
      </div>
      {#if footer}
        <div class="settings-footer" class:lined={more}>{@render footer()}</div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .settings-backdrop {
    transition: background-color 0.15s ease;
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    /* The dialog's inset from the window; the top clears the title bar (48px of content). The sheet's sizes are
       counted from the window with these numbers: a percent inside `min()` is of the whole backdrop, padding and all,
       and `min(940px, 100%)` would run past the window's right edge. */
    padding: 52px 24px 24px;
    z-index: 70;
  }

  /* Hung from the top: the sheet grows downward as results arrive, and the field at its top never moves while the
     viewer types. */
  .settings-backdrop.top {
    place-items: start center;
  }

  /* A column: the head, and the body that scrolls under it. */
  .settings {
    width: min(598px, calc(var(--win-w) - 48px));
    max-height: calc(var(--win-h) - 52px - 24px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--sheet);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    box-shadow: var(--shade);
    color: var(--fg);
  }

  .settings.pending {
    opacity: 0;
  }

  /* Never over its own cap (`max-height`), which a minimum would win against. */
  .settings.held {
    min-height: min(var(--held), calc(var(--win-h) - 52px - 24px));
  }

  /* `visibility` saves the drawing, `opacity` hides what it leaves: Skathi draws positioned boxes (a setting's
     row, a scroll fade) after the flow and does not ask their hidden ancestor, but keeps them in its opacity. */
  .settings.resizing-away {
    visibility: hidden;
    opacity: 0;
  }

  .settings.turn-a {
    animation: sheet-turn-a 0.2s ease-out;
  }

  .settings.turn-b {
    animation: sheet-turn-b 0.2s ease-out;
  }

  @keyframes sheet-turn-a {
    from {
      opacity: 0;
      transform: scale(0.98);
    }
  }

  @keyframes sheet-turn-b {
    from {
      opacity: 0;
      transform: scale(0.98);
    }
  }

  /* It holds one field. */
  .link-dialog {
    width: min(558px, calc(var(--win-w) - 48px));
  }

  /* A row here carries a release name, which must not be cut: it is how one rip is told from another. */
  .subs-dialog {
    width: min(680px, calc(var(--win-w) - 48px));
  }

  /* Five poster columns of 150px with a 16px gap (814px), the body's 40px of padding and the border. */
  .catalog-dialog {
    width: min(856px, calc(var(--win-w) - 48px));
  }

  /* A large window gives the catalog's sheets three quarters of its width, up to nine posters a row. From the
     window at which three quarters pass 856px; `max()` is avoided in a width that a media query can decide. The
     catalog's own grid has its steps (`.cat-grid`), a plugin's counts its columns. */
  @media (min-width: 1142px) {
    .catalog-dialog {
      width: min(calc(var(--win-w) * 0.75), 1560px);
    }
  }

  .diag-dialog {
    width: min(500px, calc(var(--win-w) - 48px));
  }

  /* One height whatever the page in it, so the sheet does not jump between the settings' sections. */
  .split {
    flex-direction: row;
    width: min(940px, calc(var(--win-w) - 48px));
    height: min(690px, calc(var(--win-h) - 52px - 24px));
  }

  /* 20px from the sheet's edge for the text, the body and the footer's buttons; the × is 16px in, so its glyph
     stands on the text's edge. */
  .settings-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 16px 16px 8px 20px;
  }

  /* 16 over the content and the sheet's border. */
  .settings-head.art {
    padding-bottom: 17px;
  }

  .settings-heads {
    flex: 1;
    min-width: 0;
  }

  .settings-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 17px;
    font-weight: 600;
  }

  .settings-sub {
    margin-top: 2px;
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
  }

  /* Under what scrolls, so the actions are in reach. Wraps rather than squeezes a button in a narrow window. */
  .settings-footer {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    padding: 16px 20px 20px;
    border-top: 1px solid transparent;
  }

  /* Only while there is more of the body under it. */
  .settings-footer.lined {
    border-top-color: var(--line);
  }

  .settings-footer > :global(.dlg-space) {
    flex: 1;
    min-width: 0;
  }

  .settings-footer > :global(.dlg-note) {
    flex: 1;
    min-width: 120px;
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
  }

  /* A low window gives the height to the body. Not the settings', which lay themselves out. */
  @media (max-height: 420px) {
    .settings-backdrop.plain {
      padding-top: 48px;
      padding-bottom: 8px;
    }

    .plain .settings {
      max-height: calc(var(--win-h) - 56px);
    }

    .plain .settings.held {
      min-height: min(var(--held), calc(var(--win-h) - 56px));
    }

    .plain .settings-head {
      padding: 6px 8px 4px 16px;
    }

    .plain .settings-head.art {
      padding-bottom: 7px;
    }

    .plain .settings-body {
      padding: 2px 16px 10px;
    }

    .plain .settings-body.footed {
      padding-bottom: 2px;
    }

    .plain .settings-footer {
      padding: 8px 16px;
    }
  }

  /* Beside a control the title keeps at least half the head: the line under it must not be cut to nothing. */
  .settings-head.tooled .settings-heads {
    min-width: 45%;
  }

  /* As wide as it may be up to 280px, and no narrower than a field that still shows a word. */
  .settings-tools {
    flex: 0 1 280px;
    min-width: 150px;
    display: flex;
  }

  /* With a way back before the title as well, the narrowest window (480px) has room for less of both: the ×
     must stay inside the sheet. */
  .settings-head.tooled.led .settings-heads {
    min-width: 30%;
  }

  .settings-head.led .settings-tools {
    min-width: 110px;
  }

  /* The scrollbar is drawn over the padding and takes no width of its own. */
  .settings-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 20px 20px;
  }

  /* With a footer the 16px over its buttons is the space under the body. */
  .settings-body.footed {
    padding-bottom: 4px;
  }

  .settings-close {
    flex: none;
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    background: transparent;
    border: none;
    border-radius: var(--r1);
    color: var(--fg2);
    cursor: pointer;
  }

  .settings-close svg {
    width: 10px;
    height: 10px;
  }

  .settings-close:hover {
    background: var(--hover);
    color: var(--fg);
  }

  /* See-through while a picture slider is dragged (`peek`). */
  .settings-backdrop.peeking {
    background: transparent;
  }

  .settings-backdrop.peeking .settings {
    background: transparent;
    backdrop-filter: none;
    border-color: transparent;
    box-shadow: none;
  }

  .split > :global(*) {
    transition: opacity 0.15s ease;
  }

  .settings-backdrop.peeking .split > :global(:not(.peek-keep)) {
    opacity: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .settings-backdrop,
    .split > :global(*) {
      transition: none;
    }

    .settings.turn-a,
    .settings.turn-b {
      animation: none;
    }
  }
</style>
