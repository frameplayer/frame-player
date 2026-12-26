<script lang="ts">
  /// The dark between two pictures, where the web view is what draws it: `curtain.svelte.ts` says when it comes down, what
  /// lifts it, and why macOS fades the picture itself instead.
  ///
  /// The first child of the player: every other surface comes later in DOM order and paints over it, so the bars, the
  /// loading plate and the dialogs stay lit with no `z-index`. A click during a change is still a click on the video.
  import { curtain } from '$lib/curtain.svelte';
</script>

{#if curtain.drawn}
  <div class="curtain" class:on={curtain.on} style:--curtain-ms="{curtain.ms}ms" aria-hidden="true"></div>
{/if}

<style>
  /* The transition in force is the one of the state being *entered*, so each direction has its curve. Coming off, it
     starts slowly: the bars beside the new picture are widest at the start of the window's morph. */
  .curtain {
    position: absolute;
    inset: 0;
    background: #000;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--curtain-ms, 0ms) cubic-bezier(0.4, 0, 1, 1);
  }

  .curtain.on {
    opacity: 1;
    transition-timing-function: ease-out;
  }
</style>
