<!-- Shutter window: covers the monitor while the main window is being resized,
     hiding DWM composition artifacts (see architecture.md, the fullscreen lesson) -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { emitTo, listen } from '@tauri-apps/api/event';

  import './veil.css';

  // The main window sends the color right before showing the shutter (start
  // screen — #101016, video — black): releasing the shutter relies on an
  // invisible seam with the veil, so the colors must match. Both html and
  // body are painted — body sits on top.
  onMount(() => {
    // Not shown before this: see `showShutter` in chrome.svelte.ts.
    const ready = () => void emitTo('main', 'veil-ready').catch(() => {});
    const unlisten = listen<string>('veil-color', (e) => {
      document.documentElement.style.background = e.payload;
      document.body.style.background = e.payload;
      ready();
    });
    void unlisten.then(ready);
    return () => {
      void unlisten.then((f) => f());
    };
  });
</script>
