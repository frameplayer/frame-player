<script lang="ts">
  /// The picture of a title's page, with how much of the title was watched: a line along its bottom edge, or the
  /// tick a card has. One of them at most, as on a card.
  import { Glyph } from './glyph';
  import { seenOf } from './marks';
  import Picture from './Picture.svelte';

  interface Props {
    src: string | null;
    width: number;
    ratio: string;
    progress?: number;
    watched?: boolean;
  }

  let { src, width, ratio, progress, watched }: Props = $props();
  const seen = $derived(seenOf(progress, watched));
</script>

<span class="poster">
  <Picture {src} {width} {ratio} />
  {#if seen.tick}
    <span class="poster-seen"><Glyph name="check" size={13} /></span>
  {:else if seen.line !== null}
    <span class="poster-cut"><span class="poster-track"><span class="poster-line" style="width: {seen.line}%"></span></span></span>
  {/if}
</span>

<style>
  .poster {
    position: relative;
    display: block;
    flex: none;
    /* The picture's own height: a row would stretch it to the words beside it. */
    align-self: flex-start;
  }

  /* The card's tick (`.pcard-seen`). */
  .poster-seen {
    position: absolute;
    right: 6px;
    bottom: 6px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.72);
    color: #ffffff;
  }

  /* The line is cut by the picture's corners. */
  .poster-cut {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: var(--r1);
    pointer-events: none;
  }

  /* Over a picture: the least every accent is 3:1 on. */
  .poster-track {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 4px;
    background: rgba(0, 0, 0, 0.8);
  }

  .poster-line {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }
</style>
