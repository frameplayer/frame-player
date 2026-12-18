<script lang="ts">
  /// One mark, on a card and among the facts of a title's page: a short text in the colour of its meaning, with a
  /// drawing before it. Its neighbours' distance is whoever's draws the line.
  import { Glyph } from './glyph';
  import { inkOf, yellowStar } from './marks';
  import type { Mark } from './schema';

  /// `plain`: the colour of a mark without a meaning, the line's own unless said.
  let { mark, plain = 'inherit' }: { mark: Mark; plain?: string } = $props();
</script>

<span
  class="pmark"
  class:yellow={yellowStar(mark)}
  style="color: {inkOf(mark.tone, plain)}"
  data-tip={mark.label}
  role={mark.label ? 'img' : undefined}
  aria-label={mark.label ? `${mark.label} ${mark.text}` : undefined}
  >{#if mark.glyph}<svg class="pmark-glyph" class:wide={mark.wide} viewBox="0 0 {mark.wide ? 36 : 24} 24" aria-hidden="true"
      ><path d={mark.glyph} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg
    >{:else if mark.icon}<Glyph name={mark.icon} size={15} />{/if}{mark.text}</span
>

<style>
  .pmark {
    font-weight: 500;
  }

  /* Whose rating it is, drawn in the rating's colour just before it: as a glyph of the player's (24 by 24, its
     stroke), or half as wide again for a plaque (`wide`, 36 by 24), at the same height. */
  .pmark-glyph,
  .pmark > :global(.glyph) {
    display: inline-block;
    width: 15px;
    height: 15px;
    margin-right: 3px;
    vertical-align: -3px;
  }

  .pmark-glyph.wide {
    width: 22.5px;
  }

  .pmark.yellow > :global(.glyph) {
    color: var(--star);
  }
</style>
