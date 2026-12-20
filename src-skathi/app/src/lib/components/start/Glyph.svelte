<script lang="ts" module>
  export type { GlyphName } from '$lib/glyphs';
</script>

<script lang="ts">
  import { ICON_DRAWINGS, iconLine, type GlyphName } from '$lib/glyphs';

  /// `path` is somebody else's drawing in the place of the named one: a plugin's own mark, the
  /// path data its manifest gives (held to path data by the host). It is drawn as every glyph
  /// here is, one stroke in the colour of the text around it, and cut to the box; without one the
  /// named glyph stands for it.
  /// A list is a drawing of filled shapes, each in its own colour or else the text's.
  /// `solid` fills a shape that can be filled (the star, the heart) as well as outlining it, so that on and off
  /// are one size: the star is filled unless said, as a rating is, the heart is not.
  let { name, size = 16, path = null, solid = name === 'star' }: { name: GlyphName; size?: number; path?: string | readonly { d: string; fill?: string }[] | null; solid?: boolean } = $props();

  const drawing = $derived(ICON_DRAWINGS[name]);
  const line = $derived(iconLine(size));
  const filled = $derived(solid && (name === 'star' || name === 'heart'));
</script>

<svg class="glyph" class:own={!!path} data-glyph={path ? 'own' : name} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
  {#if typeof path === 'object' && path}
    {#each path as shape, i (i)}<path d={shape.d} fill={shape.fill ?? 'currentColor'} />{/each}
  {:else if path}
    <path d={path} fill="none" stroke="currentColor" stroke-width={line} stroke-linecap="round" stroke-linejoin="round" />
  {:else}
    {#if drawing.fill}<path d={drawing.fill} fill={name === 'love' ? '#f43f5e' : 'currentColor'} />{/if}
    {#if drawing.line}<path d={drawing.line} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width={line} stroke-linecap="round" stroke-linejoin="round" />{/if}
  {/if}
</svg>

<style>
  .glyph {
    display: block;
    flex: none;
  }

  /* Whatever a drawing that is not ours draws outside its box is not shown. */
  .glyph.own {
    overflow: hidden;
  }
</style>
