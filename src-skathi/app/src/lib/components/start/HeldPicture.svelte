<script lang="ts">
  /// A picture whose address can change while it is on screen (a card's, at each card width): the one that was there stays
  /// under the new one until that has been drawn. Skathi draws an `<img>` whose `src` changed as nothing for a frame, even
  /// after its `load` has fired.
  ///
  /// The old picture stays the same element (the list is keyed by address), so it is not read again: its blob address may
  /// already be revoked. `picture` draws one layer, placed absolutely by its own rule, the last one on top; `drawn` calls
  /// back once that layer's picture is in.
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
    // The frame the `load` arrives in still draws the new picture as nothing.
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
