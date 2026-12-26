<script lang="ts">
  /// A folder's path in one line. Too long, it loses the end of the part before the last name, never that name:
  /// Skathi has no `direction` to cut the start with. `title` has the path whole.
  import { splitPath } from '$lib/format';

  let { path }: { path: string } = $props();
  const [before, name] = $derived(splitPath(path));
</script>

<span class="path" title={path}><span class="before">{before}</span><span class="name">{name}</span></span>

<style>
  .path {
    flex: 1;
    min-width: 0;
    display: flex;
    text-align: left;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
  }

  .before,
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Cut only when it does not fit by itself. */
  .name {
    flex: none;
    max-width: 100%;
  }
</style>
