<script lang="ts">
  /// How far a card was watched: a line under its frame, never over the picture, where it would be lost on a dark frame
  /// or a film's black bars. One piece for a film, one per episode of the season for a series (`segments`). A card with
  /// nothing watched keeps the line's room, so the captions of a rail stay level (`CAPTION`, `home-layout.ts`).
  import type { Segment } from '$lib/covers/covers.svelte';
  import type { RecentItem } from '$lib/recents';

  let { item, segments = null }: { item: RecentItem; segments?: Segment[] | null } = $props();

  const done = $derived(item.dur > 0 ? Math.min(1, item.pos / item.dur) : 0);
  const pieces = $derived<Segment[]>(
    item.missing ? [] : segments?.length ? segments : done > 0 ? [{ fill: done, dim: false }] : [],
  );
</script>

<span class="sbar">
  {#each pieces as piece, i (i)}
    <span class="sbar-seg" class:dim={piece.dim}><span style="width: {piece.fill * 100}%"></span></span>
  {/each}
</span>

<style>
  /* 5px drawn at 3, and the whole 5 under the pointer: thickened with `scaleY`, never with `height`, so nothing is laid
     out again. Its width is the card's (`--w`; KNOWN-ISSUES 60). */
  .sbar {
    display: flex;
    gap: 2px;
    box-sizing: border-box;
    width: var(--w, 100%);
    height: 5px;
    margin-top: 6px;
    transform: scaleY(0.6);
    transform-origin: top;
    transition: transform 140ms ease;
  }

  .sbar-seg {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    border-radius: 2px;
    background: var(--line-hi);
  }

  /* Not aired yet: a fainter track. */
  .sbar-seg.dim {
    background: var(--line);
  }

  .sbar-seg span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--accent-hi);
  }

  :global(.card-open:hover) .sbar,
  :global(.card-open:focus-visible) .sbar {
    transform: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .sbar {
      transition: none;
    }
  }
</style>
