<script lang="ts">
  /// A plugin's picture in a box whose size is known before it arrives, and what stands there without it.
  /// `src` is where the page loads it from (`Surface.pictureAt`), not the plugin's word for it.
  import { loading } from './ahead-pictures';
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
</script>

<span class="pic" style="width: {px(width)}; {height === undefined ? `aspect-ratio: ${ratio}` : `height: ${height}px`}">
  {#if shown}
    <img
      src={shown}
      {alt}
      draggable="false"
      decoding="async"
      referrerpolicy="no-referrer"
      onerror={() => (failed = shown)}
      {@attach loading(shown)}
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
