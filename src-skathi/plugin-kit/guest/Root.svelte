<script>
  // Over every component the plugin draws with: an error while drawing ends that surface and is told to
  // the player, and the plugin's other surfaces go on.
  import { setContext } from 'svelte';
  import { VIEW } from './index.js';

  let { component: Component, props, view, onerror } = $props();
  // svelte-ignore state_referenced_locally
  setContext(VIEW, view);
</script>

<svelte:boundary onerror={(error) => onerror(error)}>
  <Component {...props} />
  {#snippet failed()}{/snippet}
</svelte:boundary>
