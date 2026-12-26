<script lang="ts">
  /// The window's resize strips, Windows only.
  import { chrome, startResize } from '$lib/chrome.svelte';
  import { IS_MAC } from '$lib/platform';
</script>

<!-- Not on macOS: AppKit resizes the window from edges and corners the page cannot reach, and the strips would lie over
     its band. -->
{#if !IS_MAC && !chrome.fullscreen && !chrome.isMaximized}
  <div class="rz rz-n" role="presentation" onpointerdown={() => startResize('North')}></div>
  <div class="rz rz-s" role="presentation" onpointerdown={() => startResize('South')}></div>
  <div class="rz rz-e" role="presentation" onpointerdown={() => startResize('East')}></div>
  <div class="rz rz-w" role="presentation" onpointerdown={() => startResize('West')}></div>
  <div class="rz rz-ne" role="presentation" onpointerdown={() => startResize('NorthEast')}></div>
  <div class="rz rz-nw" role="presentation" onpointerdown={() => startResize('NorthWest')}></div>
  <div class="rz rz-se" role="presentation" onpointerdown={() => startResize('SouthEast')}></div>
  <div class="rz rz-sw" role="presentation" onpointerdown={() => startResize('SouthWest')}></div>
{/if}

<style>
  .rz {
    position: fixed;
    z-index: 50;
  }

  .rz-n { top: 0; left: 10px; right: 10px; height: 5px; cursor: n-resize; }
  .rz-s { bottom: 0; left: 10px; right: 10px; height: 5px; cursor: s-resize; }
  .rz-e { right: 0; top: 10px; bottom: 10px; width: 5px; cursor: e-resize; }
  .rz-w { left: 0; top: 10px; bottom: 10px; width: 5px; cursor: w-resize; }
  .rz-ne { top: 0; right: 0; width: 10px; height: 10px; cursor: ne-resize; }
  .rz-nw { top: 0; left: 0; width: 10px; height: 10px; cursor: nw-resize; }
  .rz-se { bottom: 0; right: 0; width: 10px; height: 10px; cursor: se-resize; }
  .rz-sw { bottom: 0; left: 0; width: 10px; height: 10px; cursor: sw-resize; }

  /* The top-right corner belongs to the window buttons: a flick of the cursor into the corner of a snapped window must hit
     the close button. Corner resizing stays on the native rim (~7px) just outside the window. 144px = three 48px
     buttons. */
  :global(.player:not(.mac)) .rz-n { right: 144px; }
  :global(.player:not(.mac)) .rz-e { top: 48px; }
  :global(.player:not(.mac)) .rz-ne { display: none; }
</style>
