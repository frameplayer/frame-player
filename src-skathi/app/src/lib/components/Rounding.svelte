<script lang="ts">
  /// The corners: one slider for all of them (window-look.ts keeps them concentric), or each on its own.
  /// On Windows the window's own corners are the system's, so only what is inside is set here.
  import { IS_MAC } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import { CORNER_KEYS, CORNER_RANGE, ROUND_MAX, ROUND_MIN } from '$lib/window-look';
  import { resetRounding, setCorner, setCornersApart, setRoundingAll, windowLook } from '$lib/window-look.svelte';

  let { wide = false }: { wide?: boolean } = $props();

  const keys = $derived(CORNER_KEYS.filter((k) => IS_MAC || k !== 'window'));
  const apart = $derived(windowLook.rounding.own !== null);
  const progress = (v: number, lo: number, hi: number) => `--progress: ${((v - lo) / (hi - lo)) * 100}%`;
</script>

{#snippet slider(label: string, v: number, lo: number, hi: number, set: (v: number) => void)}
  <span class="slider-row">
    <input
      type="range"
      class="set-slider"
      min={lo}
      max={hi}
      step="1"
      value={v}
      aria-label={label}
      aria-valuetext="{v} px"
      style={progress(v, lo, hi)}
      oninput={(e) => set(+e.currentTarget.value)}
      onchange={(e) => e.currentTarget.blur()}
      ondblclick={resetRounding}
    />
    <span class="slider-value">{v} px</span>
  </span>
{/snippet}

<div class="rounding" class:stretch={wide}>
  {#if apart}
    {#each keys as key (key)}
      <div class="round-row">
        <span class="round-name">{t(`look.corner_${key}`)}</span>
        {@render slider(t(`look.corner_${key}`), windowLook.corners[key], CORNER_RANGE[key][0], CORNER_RANGE[key][1], (v) => setCorner(key, v))}
      </div>
    {/each}
  {:else}
    {@render slider(t('look.rounding'), windowLook.rounding.all, ROUND_MIN, ROUND_MAX, setRoundingAll)}
  {/if}
  <button class="linklike" onclick={() => setCornersApart(!apart)}>{t(apart ? 'look.together' : 'look.apart')}</button>
</div>

<style>
  .rounding {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
  }

  .round-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
  }

  .round-name {
    color: var(--fg2);
    font-size: 13px;
  }

  .linklike {
    padding: 2px 0;
    border: none;
    background: transparent;
    color: var(--accent-text);
    font-size: 12px;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .linklike:hover {
    color: var(--fg);
  }

  /* The live editor's panel: the slider takes the width there is. */
  .stretch {
    align-items: stretch;
  }

  .stretch .linklike {
    align-self: flex-start;
  }

  .stretch .slider-row {
    flex: 1 1 auto;
  }

  .stretch .set-slider {
    flex: 1 1 60px;
    width: 60px;
    min-width: 0;
  }

  .stretch .slider-value {
    flex-basis: 38px;
  }

  .stretch .round-name {
    flex: 0 0 96px;
  }
</style>
