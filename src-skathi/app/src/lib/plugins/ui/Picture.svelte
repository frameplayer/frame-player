<script lang="ts">
  /// A plugin's picture in a box whose size is known before it arrives, and what stands there without it.
  /// `src` is where the page loads it from (`Surface.pictureAt`), not the plugin's word for it.
  import { untrack } from 'svelte';
  import { ahead } from './ahead.svelte';
  import { Glyph, type GlyphName } from './glyph';

  interface Props {
    src: string | null;
    width: number | string;
    height?: number;
    /// Instead of a fixed height.
    ratio?: string;
    alt?: string;
    /// In the place of a picture that is not there.
    name?: string;
    glyph?: GlyphName;
  }

  let { src, width, height, ratio, alt = '', name = '', glyph = 'film' }: Props = $props();

  let failed = $state<unknown>(null);
  const shown = $derived(failed !== src ? src : null);
  const px = (v: number | string) => (typeof v === 'number' ? `${v}px` : v);

  /// While it loads, nothing is fetched ahead for other pages (`ahead.ts`): what is on screen comes first.
  let img = $state<HTMLImageElement | undefined>();
  let loaded: (() => void) | null = null;
  $effect(() => {
    if (!shown) return;
    ahead.busy(1);
    let open = true;
    const end = () => {
      if (!open) return;
      open = false;
      ahead.busy(-1);
    };
    loaded = end;
    // Already in (from the gate's memory) before this ran: its `load` has come and gone.
    if (untrack(() => img?.complete)) end();
    return end;
  });
</script>

<span class="pic" style="width: {px(width)}; {height === undefined ? `aspect-ratio: ${ratio}` : `height: ${height}px`}">
  {#if shown}
    <img
      bind:this={img}
      src={shown}
      {alt}
      draggable="false"
      decoding="async"
      referrerpolicy="no-referrer"
      onload={() => loaded?.()}
      onerror={() => {
        loaded?.();
        failed = shown;
      }}
    />
  {:else if name}
    <span class="pic-name">{name}</span>
  {:else}
    <span class="pic-glyph"><Glyph name={glyph} size={24} /></span>
  {/if}
</span>

<style>
  .pic {
    position: relative;
    display: block;
    flex: none;
    overflow: hidden;
    border-radius: var(--r1);
    background: var(--card-hi);
  }

  .pic img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .pic-name,
  .pic-glyph {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 10px;
    overflow: hidden;
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
    text-align: center;
  }
</style>
