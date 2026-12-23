<script lang="ts">
  /// One of several: `fp-tabs`, and `fp-select` while its choices fit one row. A longer list folds behind
  /// its chosen value.
  ///
  /// The unfolded list stands at the document's root, over everything: inside the sheet it was cut by the box that
  /// scrolls the page, and a `position: fixed` box inside a blurred sheet is placed against the sheet. Its place is
  /// counted from the field's (`placeList`) when it opens and when anything around it scrolls; a resize of the
  /// window by hand closes it, since nothing reads a box while that goes on. A list longer than `LONG` unfolds with
  /// a field to filter it and draws only the rows in view (`rowsInView`): an episode list of a thousand.
  import { tick } from 'svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { t } from '$lib/i18n.svelte';
  import { Glyph, iconOf } from './glyph';
  import { filterChoices, LONG, placeList, rowsInView, scrollToRow, STEP, type Placed } from './choices';
  import type { Choice, TagProps } from './schema';
  import type { Surface } from './surface.svelte';
  import type { UiNode } from './tree.svelte';

  let { node, surface }: { node: UiNode; surface: Surface } = $props();

  /// As many characters and choices as a row of buttons carries on a phone-sized window.
  const ROW = { choices: 5, letters: 44 };
  /// How high the list may stand: a short one as it always did, a long one with room for its filter.
  const WANT = { short: 248, long: 360 };

  const p = $derived(node.props as TagProps<'fp-select'>);
  const tabs = $derived(node.tag === 'fp-tabs');
  const choices = $derived<readonly Choice[]>(p.choices ?? []);
  const value = $derived(String(node.owned?.value ?? ''));
  /// A small rounded button that unfolds the choices however few there are (`compact`); its list is wider than
  /// it, since the choices' names are longer than the value it shows.
  const compact = $derived(!tabs && p.compact === true);
  const icon = $derived(compact ? iconOf(p.icon) : null);
  const COMPACT_LIST = 300;
  const row = $derived(tabs || (!compact && choices.length <= ROW.choices && choices.reduce((n, c) => n + c.label.length, 0) <= ROW.letters));
  const long = $derived(!row && choices.length > LONG);
  const chosen = $derived(choices.find((c) => c.value === value));
  /// The Tab key comes to the chosen one, or to the first where nothing is chosen.
  const entry = $derived(chosen?.value ?? choices[0]?.value);

  let open = $state(false);
  let el = $state<HTMLElement | undefined>();
  let opener = $state<HTMLButtonElement | undefined>();
  let pop = $state<HTMLElement | undefined>();
  let listEl = $state<HTMLElement | undefined>();
  let place = $state.raw<Placed | null>(null);

  /// The long list: what the filter leaves, and the stretch of it in view.
  let typed = $state('');
  let top = $state(0);
  let height = $state(WANT.long);
  const left = $derived(long ? filterChoices(choices, typed) : choices.map((_, i) => i));
  const span = $derived(long ? rowsInView(left.length, top, height) : [0, left.length]);
  const drawn = $derived(left.slice(span[0], span[1]));

  function choose(to: string) {
    node.owned?.edit(to);
    if (!open) return;
    fold();
  }

  function fold(back = true) {
    open = false;
    if (back) opener?.focus({ preventScroll: true });
  }

  function measure() {
    if (!opener) return;
    const doc = opener.ownerDocument.documentElement;
    const box = opener.getBoundingClientRect();
    const placed = placeList(box, doc.clientWidth, doc.clientHeight, long ? WANT.long : WANT.short, compact ? COMPACT_LIST : undefined);
    // A compact field in the window's right half: its wider list hangs from its right edge, over the page.
    const hang = compact && box.left + box.width / 2 > doc.clientWidth / 2;
    place = hang ? { ...placed, left: Math.max(8, box.right - placed.width) } : placed;
  }

  async function unfold() {
    if (open) return fold();
    typed = '';
    top = 0;
    measure();
    open = true;
    await tick();
    if (long) {
      const at = Math.max(0, left.findIndex((i) => choices[i].value === value));
      if (listEl) listEl.scrollTop = top = scrollToRow(at, 0, listEl.clientHeight);
      pop?.querySelector<HTMLInputElement>('.choose-filter')?.focus({ preventScroll: true });
      return;
    }
    const first = pop?.querySelector<HTMLElement>('.segopt.sel') ?? pop?.querySelector<HTMLElement>('.segopt');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: 'nearest' });
  }

  /// Moves the list to the document's root while it stands; it goes with this component.
  function lift(node: HTMLElement) {
    (node.ownerDocument.body ?? node.ownerDocument.documentElement).append(node);
    return () => node.remove();
  }

  /// Something around the field scrolled: the list follows it, as long as the field is in sight.
  $effect(() => {
    if (!open) return;
    const doc = opener?.ownerDocument;
    if (!doc) return;
    const follow = (e: Event) => {
      if (pop?.contains(e.target as Node)) return;
      measure();
    };
    doc.addEventListener('scroll', follow, true);
    return () => doc.removeEventListener('scroll', follow, true);
  });

  $effect(() => {
    if (open && chrome.resizing) fold(false);
  });

  /// Kept on screen for the next isolate (`held`): the list lifted to the root goes, with its keys.
  $effect(() => {
    if (open && surface.held) fold(false);
  });

  /// The keyboard or a press went elsewhere.
  function onfocusout(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (open && !el?.contains(to) && !pop?.contains(to)) fold(false);
  }

  function onscroll() {
    if (!listEl) return;
    top = listEl.scrollTop;
    height = listEl.clientHeight;
  }

  /// Row `at` of what the filter left, brought into view and given the keyboard.
  async function focusRow(at: number) {
    if (long && listEl) {
      listEl.scrollTop = top = scrollToRow(at, listEl.scrollTop, listEl.clientHeight);
      await tick();
    }
    const button = pop?.querySelector<HTMLElement>(`[data-at="${at}"]`) ?? el?.querySelector<HTMLElement>(`[data-at="${at}"]`);
    button?.focus({ preventScroll: true });
    if (!long) button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    // A choice with the keyboard takes its own two keys. The unfolded list stands at the document's root, where
    // the surface does not keep them from the player (`SurfaceView`): Space was its pause.
    if (e.key === ' ' || e.key === 'Enter') return e.stopPropagation();
    if (e.key === 'Escape' && open) {
      fold();
    } else {
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      const at = Number((e.target as HTMLElement).dataset.at ?? NaN);
      if (!step || Number.isNaN(at)) return;
      const to = Math.min(left.length - 1, Math.max(0, at + step));
      if (long && at === 0 && step < 0) {
        pop?.querySelector<HTMLInputElement>('.choose-filter')?.focus({ preventScroll: true });
      } else {
        void focusRow(to);
        // In a row the arrows choose, as they do among radio buttons; in a list they look, and Enter chooses.
        if (row && to !== at) choose(choices[left[to]].value);
      }
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /// The filter: typed letters are its own, the arrow down goes into the list, Enter takes the first left.
  function onfilterkey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      fold();
    } else if (e.key === 'ArrowDown' && left.length) {
      e.preventDefault();
      void focusRow(0);
    } else if (e.key === 'Enter' && left.length) {
      e.preventDefault();
      choose(choices[left[0]].value);
    }
  }
</script>

{#snippet option(i: number, at: number)}
  {@const c = choices[i]}
  <button
    class="segopt"
    class:sel={c.value === value}
    role={tabs ? 'tab' : 'radio'}
    aria-selected={tabs ? c.value === value : undefined}
    aria-checked={tabs ? undefined : c.value === value}
    tabindex={c.value === entry ? 0 : -1}
    data-at={at}
    disabled={p.disabled}
    title={long ? c.label : undefined}
    onclick={() => choose(c.value)}
  >{c.label}</button>
{/snippet}

<!-- The arrows go from choice to choice; the box itself takes nothing. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="choose" class:choose-tabs={tabs} class:compact {onkeydown} {onfocusout} bind:this={el}>
  {#if p.label && !p.hidelabel && !tabs && !compact}<div class="choose-label">{p.label}</div>{/if}
  {#if row}
    <div class="choose-line">
      <div class="segmented choose-row" role={tabs ? 'tablist' : 'radiogroup'} aria-label={p.label}>
        {#each choices as c, i (c.value)}{@render option(i, i)}{/each}
      </div>
    </div>
  {:else}
    <button
      class="choose-open"
      class:compact
      bind:this={opener}
      aria-expanded={open}
      aria-label={[p.label, chosen?.label].filter(Boolean).join(': ')}
      data-tip={compact ? p.label : undefined}
      disabled={p.disabled}
      onclick={unfold}
    >
      {#if icon}<span class="choose-icon"><Glyph name={icon} size={15} /></span>{/if}
      <span class="choose-now">{chosen?.label ?? ''}</span>
      <span class="choose-mark" class:open><Glyph name="next" size={14} /></span>
    </button>
  {/if}
</div>

{#if open && place}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="choose-pop"
    class:long
    style:left="{place.left}px"
    style:width="{place.width}px"
    style:top={place.top === null ? null : `${place.top}px`}
    style:bottom={place.bottom === null ? null : `${place.bottom}px`}
    style:max-height="{place.maxHeight}px"
    {onkeydown}
    {onfocusout}
    bind:this={pop}
    {@attach lift}
  >
    {#if long}
      <input
        class="choose-filter"
        type="text"
        spellcheck="false"
        autocomplete="off"
        placeholder={t('plugin.select_filter')}
        aria-label={t('plugin.select_filter')}
        bind:value={typed}
        oninput={() => {
          top = 0;
          if (listEl) listEl.scrollTop = 0;
        }}
        onkeydown={onfilterkey}
      />
    {/if}
    <div class="segmented vertical choose-list" role="radiogroup" aria-label={p.label} bind:this={listEl} {onscroll}>
      {#if long}
        {#if left.length}
          <div class="choose-space" style:height="{span[0] * STEP}px"></div>
          {#each drawn as i, k (choices[i].value)}{@render option(i, span[0] + k)}{/each}
          <div class="choose-space" style:height="{(left.length - span[1]) * STEP}px"></div>
        {:else}
          <div class="choose-none">{t('plugin.select_none')}</div>
        {/if}
      {:else}
        {#each choices as c, i (c.value)}{@render option(i, i)}{/each}
      {/if}
    </div>
  </div>
{/if}

<style>
  .choose {
    position: relative;
    flex: none;
    min-width: 0;
  }

  /* Beside others it grows; in a column the same basis would be its height. */
  :global(.prow) > .choose:not(.choose-tabs) {
    flex: 1 1 200px;
  }

  /* As wide as its choices, where the column around it stretches what is in it. */
  .choose-line {
    display: flex;
  }

  .choose-label {
    margin-bottom: 6px;
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  .choose-row {
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .choose-row .segopt {
    flex: none;
  }

  .choose-open {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg);
    font-size: 14px;
    text-align: left;
    cursor: pointer;
  }

  .choose-open:hover:not(:disabled) {
    background: var(--card-hover);
  }

  .choose-open:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .choose-now {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .choose-mark {
    flex: none;
    color: var(--fg3);
    transform: rotate(90deg);
  }

  /* As wide as its value beside buttons; the row does not stretch it. */
  :global(.prow) > .choose.compact {
    flex: none;
  }

  .choose-open.compact {
    width: auto;
    max-width: 200px;
    /* A button's, which it stands beside. */
    height: 36px;
    gap: 8px;
    padding: 0 10px 0 12px;
    border-radius: 18px;
    font-size: 13px;
  }

  .choose-icon {
    display: flex;
    flex: none;
    color: var(--fg2);
  }

  .choose-mark.open {
    transform: rotate(-90deg);
  }

  /* Over the sheet and everything else, at the document's root; outside the page's root, so its face is said
     again. */
  .choose-pop {
    position: fixed;
    z-index: 90;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--plate-line);
    border-radius: var(--r1);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-family:
      var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI',
      'Microsoft YaHei', system-ui, sans-serif;
    overflow: hidden;
  }

  .choose-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    background: transparent;
  }

  .choose-filter {
    flex: none;
    height: 34px;
    margin: 4px 4px 0;
    padding: 0 10px;
    border: 1px solid var(--line-hi);
    border-radius: calc(var(--r1) - 3px);
    background: var(--card);
    color: var(--fg);
    font: inherit;
    font-size: 13px;
  }

  .choose-filter:focus-visible {
    outline: none;
    border-color: var(--accent-hi);
  }

  /* A long list's rows are one height each, which is what its arithmetic counts on (`choices.ts`). */
  .long .choose-list .segopt {
    height: 30px;
    min-height: 30px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .choose-space {
    flex: none;
  }

  .choose-none {
    padding: 10px 12px;
    color: var(--fg3);
    font-size: 13px;
  }
</style>
