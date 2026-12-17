<script lang="ts">
  /// A plugin's own settings, in its row of Settings → Plugins: a surface for as long as it is open.
  import { onDestroy, untrack } from 'svelte';

  import SurfaceSlot from '$lib/components/plugins/SurfaceSlot.svelte';
  import { noteGesture } from '$lib/plugins/runtime.svelte';
  import { closeSurface, openSurface } from '$lib/plugins/surfaces.svelte';

  let { id }: { id: string } = $props();

  const surface = untrack(() => {
    noteGesture(id);
    return openSurface(id, { kind: 'settings' });
  });
  onDestroy(() => closeSurface(surface));
</script>

<SurfaceSlot {surface} />
