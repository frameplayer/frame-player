<script lang="ts">
  /// One of several: `fp-tabs`, and `fp-select` while its choices fit one row. A longer list folds behind
  /// its chosen value.
  import { tick } from 'svelte';
  import { Glyph } from './glyph';
  import type { Choice, TagProps } from './schema';
  import type { Surface } from './surface.svelte';
  import type { UiNode } from './tree.svelte';

  let { node, surface }: { node: UiNode; surface: Surface } = $props();

  /// As many characters and choices as a row of buttons carries on a phone-sized window.
  const ROW = { choices: 5, letters: 44 };

  const p = $derived(node.props as TagProps<'fp-select'>);
  const tabs = $derived(node.tag === 'fp-tabs');
  const choices = $derived<readonly Choice[]>(p.choices ?? []);
  const value = $derived(String(node.owned?.value ?? ''));
  const row = $derived(tabs || (choices.length <= ROW.choices && choices.reduce((n, c) => n + c.label.length, 0) <= ROW.letters));
  const chosen = $derived(choices.find((c) => c.value === value));
  /// The Tab key comes to the chosen one, or to the first where nothing is chosen.
  const entry = $derived(chosen?.value ?? choices[0]?.value);

  let open = $state(false);
  let el = $state<HTMLElement | undefined>();
  let opener = $state<HTMLButtonElement | undefined>();

  function choose(to: string) {
    node.owned?.edit(to);
    if (!open) return;
    open = false;
    opener?.focus({ preventScroll: true });
  }

  async function unfold() {
    open = !open;
    if (!open) return;
    await tick();
    const first = el?.querySelector<HTMLElement>('.segopt.sel') ?? el?.querySelector<HTMLElement>('.segopt');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: 'nearest' });
  }

  /// The keyboard or a press went elsewhere.
  function onfocusout(e: FocusEvent) {
    if (open && !el?.contains(e.relatedTarget as Node | null)) open = false;
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === 'Escape' && open) {
      open = false;
      opener?.focus({ preventScroll: true });
    } else {
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      const at = Number((e.target as HTMLElement).dataset.at ?? NaN);
      if (!step || Number.isNaN(at)) return;
      const to = Math.min(choices.length - 1, Math.max(0, at + step));
      const button = el?.querySelector<HTMLElement>(`[data-at="${to}"]`);
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      // In a row the arrows choose, as they do among radio buttons; in a list they look, and Enter chooses.
      if (row && to !== at) choose(choices[to].value);
    }
    e.preventDefault();
    e.stopPropagation();
  }
</script>

{#snippet options()}
  {#each choices as c, i (c.value)}
    <button
      class="segopt"
      class:sel={c.value === value}
      role={tabs ? 'tab' : 'radio'}
      aria-selected={tabs ? c.value === value : undefined}
      aria-checked={tabs ? undefined : c.value === value}
      tabindex={c.value === entry ? 0 : -1}
      data-at={i}
      disabled={p.disabled}
      onclick={() => choose(c.value)}
    >{c.label}</button>
  {/each}
{/snippet}

<!-- The arrows go from choice to choice; the box itself takes nothing. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="choose" class:choose-tabs={tabs} {onkeydown} {onfocusout} bind:this={el}>
  {#if p.label && !p.hidelabel && !tabs}<div class="choose-label">{p.label}</div>{/if}
  {#if row}
    <div class="choose-line">
      <div class="segmented choose-row" role={tabs ? 'tablist' : 'radiogroup'} aria-label={p.label}>{@render options()}</div>
    </div>
  {:else}
    <button class="choose-open" bind:this={opener} aria-expanded={open} aria-label={[p.label, chosen?.label].filter(Boolean).join(': ')} disabled={p.disabled} onclick={unfold}>
      <span class="choose-now">{chosen?.label ?? ''}</span>
      <span class="choose-mark" class:open><Glyph name="next" size={14} /></span>
    </button>
    {#if open}
      <div class="segmented vertical choose-list" role="radiogroup" aria-label={p.label}>{@render options()}</div>
    {/if}
  {/if}
</div>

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

  .choose-mark.open {
    transform: rotate(-90deg);
  }

  /* Over what stands under it, so that nothing moves when it opens. */
  .choose-list {
    position: absolute;
    z-index: 5;
    top: calc(100% + 6px);
    left: 0;
    right: 0;
    max-height: 248px;
    overflow-y: auto;
    border: 1px solid var(--plate-line);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
  }
</style>
