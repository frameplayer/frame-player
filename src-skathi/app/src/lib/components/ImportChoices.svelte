<script lang="ts">
  /// Onboarding's import step: what the copy of version 1 found here would bring, one switch per
  /// kind, all on. The counts are what the merge would take against what is here now, so a second
  /// import offers only what is new. While version 1 is running nothing is read: the step says so
  /// and waits (`import-v1.svelte.ts` looks again by itself); version 1 is never asked to quit.
  import { untrack } from 'svelte';
  import { IS_WINDOWS } from '$lib/platform';
  import { chooseOrigin, onboarding } from '$lib/onboarding.svelte';
  import { t } from '$lib/i18n.svelte';
  import { chooseVersion1Folder, importV1 } from '$lib/import-v1.svelte';
  import type { Pick } from '$lib/import-v1/plan';
  import { fmtSize } from '$lib/units';

  interface Props {
    /// Under version 1's card of the `from` step, which says already that a copy was found: the
    /// line saying so again is left out.
    compact?: boolean;
  }
  let { compact = false }: Props = $props();

  // Onboarding's version 1 card (and the last step's retry after a failed import): its values
  // arrive after the store is read, change with the copy chosen, and leave with the settings'
  // switch. The preview follows all three, so what the Habits step showed is what is imported. Not
  // while the store is being read again (version 1 started, and is waited for): the preview stays
  // as it was, or the Habits choices made over it would be taken for the preset's and replaced.
  $effect(() => {
    if (!compact) return;
    const data = importV1.data;
    const settings = importV1.picked.settings;
    if (!data && settings) return;
    if (onboarding.active && onboarding.origin === 'v1') untrack(() => chooseOrigin('v1'));
  });

  /// The folder chosen was not a portable copy.
  let notACopy = $state(false);

  /// Compact (under version 1's card): the switches fold under one line saying what is brought, so
  /// the panel stays near the step's height and the line reads as a section, not as another card.
  /// A copy that failed opens them: what could not be copied is chosen there.
  let opened = $state(false);
  const expanded = $derived(!compact || opened || importV1.failed === 'copy');
  /// The line is there only with switches to fold: with none (nothing found, version 1 running, read
  /// or nothing new) nothing is folded, the folder chooser included.
  const foldable = $derived(
    compact &&
      !!importV1.source &&
      !importV1.waiting &&
      !importV1.reading &&
      !importV1.kept &&
      importV1.failed !== 'read' &&
      importV1.offered.length > 0,
  );

  const summary = $derived.by(() => {
    const total = importV1.offered.length;
    const n = importV1.offered.filter((pick) => importV1.picked[pick]).length;
    if (n === total) return t('onb.import_all');
    if (n === 0) return t('onb.import_none_picked');
    return t('onb.import_some', { n, total });
  });

  function label(pick: Pick): string {
    const n = importV1.counts[pick];
    if (pick === 'fonts') return t('onb.import_fonts', { n, size: fmtSize(importV1.data?.files.fontBytes ?? 0) });
    return t(`onb.import_${pick}`, { n });
  }

  async function choose() {
    notACopy = false;
    notACopy = (await chooseVersion1Folder().catch(() => 'cancelled')) === 'not-a-copy';
  }
</script>

<div class="im">
  {#if !importV1.source}
    <p class="im-line">{t('onb.import_none')}</p>
  {:else}
    {#if !compact || importV1.source.kind === 'portable'}<p class="im-line">
      {importV1.source.kind === 'portable' ? t('onb.import_found_portable', { folder: importV1.source.folder }) : t('onb.import_found')}
    </p>{/if}
    {#if importV1.waiting}
      <p class="im-wait" role="status">{t('onb.import_running')}</p>
    {:else if importV1.reading}
      <p class="im-wait" role="status">{t('onb.import_reading')}</p>
    {:else if importV1.kept}
      <p class="im-wait" role="status">{t('onb.import_kept')}</p>
    {:else if importV1.failed === 'read'}
      <p class="im-wait" role="status">{t('onb.import_failed')}</p>
    {:else if !importV1.offered.length}
      <p class="im-line">{t('onb.import_nothing_new')}</p>
      {#if importV1.torrents}
        <p class="im-note">{t('onb.import_torrents_stay', { n: importV1.torrents })}</p>
      {/if}
    {:else}
      {#if importV1.failed === 'copy'}
        <!-- The switches stay: what could not be copied can be left out and the rest brought. -->
        <p class="im-wait" role="status">{t('onb.import_copy_failed')}</p>
      {/if}
      {#if compact}
        <div class="im-sec">
          <span class="im-from">{t('onb.import_from')}</span>
          <button class="im-more" class:open={expanded} aria-expanded={expanded} onclick={() => (opened = !expanded)}>
            {summary}
            <svg class="im-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </button>
        </div>
      {/if}
      {#if expanded}
      <div class="im-switches">
        {#each importV1.offered as pick (pick)}
          <div class="im-switch">
            <span class="im-label">{label(pick)}</span>
            <button
              class="switch"
              class:on={importV1.picked[pick]}
              role="switch"
              aria-checked={importV1.picked[pick]}
              aria-label={label(pick)}
              disabled={importV1.busy}
              onclick={() => (importV1.picked[pick] = !importV1.picked[pick])}
            >
              <span class="switch-knob"></span>
            </button>
          </div>
        {/each}
      </div>
      {#if importV1.torrents}
        <p class="im-note">{t('onb.import_torrents_stay', { n: importV1.torrents })}</p>
      {/if}
      <p class="im-note">{t('onb.import_privacy')}</p>
      {/if}
      <!-- Folded or not: that the player restarts is to be read before the button is pressed. -->
      <p class="im-note">{t('onb.import_one_way')}</p>
    {/if}
  {/if}
  {#if IS_WINDOWS && !importV1.busy && (expanded || !foldable)}
    <button class="im-choose" onclick={() => void choose()}>{t('onb.import_choose')}</button>
    {#if notACopy}<p class="im-note" role="status">{t('onb.import_not_a_copy')}</p>{/if}
  {/if}
</div>

<style>
  .im {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .im-line,
  .im-wait,
  .im-note {
    margin: 0;
    font-size: 13px;
    line-height: 18px;
  }

  .im-line {
    color: var(--fg2);
    overflow-wrap: anywhere;
  }

  .im-wait {
    color: var(--fg);
    font-weight: 500;
  }

  .im-switches {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 2px 0;
  }

  .im-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 24px;
  }

  .im-label {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    line-height: 18px;
  }

  .im-note {
    color: var(--fg3);
    font-size: 12px;
    line-height: 16px;
  }

  .im-sec {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    white-space: nowrap;
  }

  .im-from {
    min-width: 0;
    overflow: hidden;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 18px;
    text-overflow: ellipsis;
  }

  .im-more {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 3px;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent-text);
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 18px;
    cursor: pointer;
  }

  .im-chev {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform 0.15s;
  }

  .im-more.open .im-chev {
    transform: rotate(180deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .im-chev {
      transition: none;
    }
  }

  .im-choose {
    align-self: flex-start;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent-text);
    font: inherit;
    font-size: 13px;
    line-height: 18px;
    cursor: pointer;
  }

  .im-choose:hover {
    text-decoration: underline;
  }
</style>
