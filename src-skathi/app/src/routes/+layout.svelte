<script lang="ts">
  // Only to pull in the document-level stylesheet.
  import '../app.css';

  let { children } = $props();
</script>

{@render children()}
