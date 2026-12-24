<script lang="ts">
  /// A picture whose address can change while it is on screen, drawn so that the change never shows
  /// the ground under it: the picture that was there stays, under the new one, until the new one has
  /// been drawn.
  ///
  /// Why: Skathi draws an `<img>` whose `src` changed as nothing for a frame, even after its `load`
  /// has fired (measured 2026-12-17, a window resize across a card size: every card of the start
  /// screen was its plain gray ground for one frame, one card after another, as each new width
  /// arrived). A card's frame is asked again at each card width (`posterWidth`) and a corner poster
  /// at each of the catalog's sizes, so a resize swapped every picture of the screen.
  ///
  /// The old picture stays the same element (the list is keyed by address), so it keeps its decoded
  /// pixels and is not read again: its blob address may already be revoked. `picture` draws one
  /// layer; every layer stands over the same box, the last one on top, so the snippet's element is
  /// placed absolutely by its own rule. `drawn` calls back once that layer's picture is in.
  import type { Snippet } from 'svelte';

  interface Props {
    src: string;
    picture: Snippet<[src: string, drawn: (e: Event) => void]>;
  }

  let { src, picture }: Props = $props();

  /// The last address whose picture is on screen; while `src` is another, it is held under it.
  let shown = $state<string | null>(null);
  const layers = $derived(shown && shown !== src ? [shown, src] : [src]);

  function drawn(at: string) {
    // The frame the `load` arrives in still draws the new picture as nothing: the old one goes
    // two frames later, when the new one is there.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (src === at) shown = at;
      }),
    );
  }
</script>

{#each layers as layer (layer)}
  {@render picture(layer, () => drawn(layer))}
{/each}
