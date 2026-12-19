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
  class:drawn={!!(mark.glyph || mark.icon)}
  class:wide={!!mark.glyph && mark.wide}
  class:yellow={yellowStar(mark)}
  style="color: {inkOf(mark.tone, plain)}"
  data-tip={mark.label}
  role={mark.label ? 'img' : undefined}
  aria-label={mark.label ? `${mark.label} ${mark.text}` : undefined}
  >{#if mark.glyph}<svg class="pmark-glyph" class:wide={mark.wide} viewBox="0 0 {mark.wide ? 36 : 24} 24" aria-hidden="true"
      >{#if typeof mark.glyph === 'string'}<path d={mark.glyph} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />{:else}{#each mark.glyph as shape, i (i)}<path
            d={shape.d}
            fill={shape.fill ?? 'currentColor'}
          />{/each}{/if}</svg
    >{:else if mark.icon}<Glyph name={mark.icon} size={15} />{/if}{mark.text}</span
>

<style>
  .pmark {
    position: relative;
    display: inline-block;
    font-weight: 500;
  }

  /* The drawing's room is kept by the padding and it stands outside the line: in it, by `vertical-align` or as a
     flex item, Skathi took the line's height or baseline from it and drew the mark over its neighbours. */
  .pmark.drawn {
    padding-left: 18px;
  }

  .pmark.drawn.wide {
    padding-left: 25.5px;
  }

  /* Whose rating it is, drawn in the rating's colour just before it: as a glyph of the player's (24 by 24, its
     stroke), or half as wide again for a plaque (`wide`, 36 by 24), at the same height. */
  .pmark-glyph,
  .pmark > :global(.glyph) {
    position: absolute;
    left: 0;
    top: 50%;
    width: 15px;
    height: 15px;
    margin-top: -7.5px;
  }

  .pmark-glyph.wide {
    width: 22.5px;
  }

  .pmark.yellow > :global(.glyph) {
    color: var(--star);
  }
</style>
