<script lang="ts">
  /// What the audio screen stands on: the player's dark with the cover's blur over it. Drawn twice, the same:
  /// under the audio screen's words (AudioScreen.svelte) and under the whole interface (shell/Root.svelte),
  /// where it stays while the interface is away for a fullscreen change. The second hands the blur on
  /// (`onbaked`) for the host to draw where the page is not.
  import Blurred from '$lib/components/Blurred.svelte';
  import { audioScreen } from '$lib/audio-screen.svelte';
  import { WASH_OPACITY } from '$lib/wash';

  let { onbaked }: { onbaked?: (pixels: Uint8ClampedArray) => void } = $props();
</script>

<div class="audio-ground">
  {#if audioScreen.cover}
    <div class="audio-wash" style:opacity={WASH_OPACITY}><Blurred src={audioScreen.cover} {onbaked} /></div>
  {/if}
</div>

<style>
  /* Opaque: with no picture mpv paints only its black field, and the blurred
     wash is the whole of the background — and where there is no cover, the
     player's own dark (gotcha 10 holds either way). */
  .audio-ground {
    position: absolute;
    inset: 0;
    background: var(--base);
  }

  .audio-wash {
    position: absolute;
    inset: 0;
  }
</style>
