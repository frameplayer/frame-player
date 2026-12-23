<script lang="ts">
  /**
   * The reminder that AnimeJaNai is chosen and not downloaded
   * (`neural-hint.svelte.ts`), where "skip intro" stands, which goes first.
   */
  import { corner, standsInCorner } from '$lib/corner.svelte';
  import { t } from '$lib/i18n.svelte';
  import { neural } from '$lib/neural.svelte';
  import { neuralHintGet, type NeuralSays } from '$lib/neural-hint.svelte';
  import Glyph from './start/Glyph.svelte';

  let { says, mini }: { says: NeuralSays; mini: boolean } = $props();

  const text = $derived(
    says === 'missing'
      ? t('upscale.neural_hint')
      : says === 'loading'
        ? t('upscale.neural_hint_loading', { percent: neural.progress ?? 0 })
        : t(says === 'done' ? 'upscale.neural_hint_done' : 'upscale.neural_hint_failed'),
  );
</script>

<!-- A press on it is not a press on the film: neither a pause nor fullscreen. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions, a11y_no_noninteractive_element_interactions -->
<div class="neural-hint afloat" class:mini use:standsInCorner={says} style:right={corner.spot && `${corner.spot.right}px`} style:bottom={corner.spot && `${corner.spot.bottom}px`} role="status" onclick={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}>
  <span class="words">{text}</span>
  {#if says === 'missing' || says === 'failed'}
    <button
      class="get"
      onclick={() => void neuralHintGet()}
    >
      <Glyph name="download" size={15} />
      {t(says === 'failed' ? 'upscale.neural_hint_again' : 'upscale.neural_hint_get')}
    </button>
  {/if}
</div>

<style>
  /* The place and the plate of the skip button (SkipButton.svelte), which says why each is so. */
  .neural-hint {
    position: absolute;
    right: max(20px, var(--bar-inset-r, 0px), var(--side-low, 0px));
    bottom: calc(var(--bar-reach, 98px) + 10px);
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 14px;
    max-width: calc(100% - 40px);
    padding: 8px 8px 8px 16px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 14px;
    animation: hint-in 0.18s ease;
  }

  .words {
    min-height: 34px;
    display: flex;
    align-items: center;
    padding-right: 8px;
  }

  .get {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 7px;
    min-height: 34px;
    padding: 6px 13px;
    border: none;
    border-radius: var(--r1);
    background: var(--accent-rest);
    color: var(--on-accent);
    font-size: 14px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .get:hover {
    background: var(--accent-hover);
  }

  .neural-hint.mini {
    right: max(12px, var(--bar-inset-r, 0px));
    bottom: calc(var(--bar-reach, 75px) + 13px);
    max-width: calc(100% - 24px);
    font-size: 13px;
  }

  @keyframes hint-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
