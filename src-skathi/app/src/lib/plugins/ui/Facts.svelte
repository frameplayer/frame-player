<script lang="ts">
  /// The facts of a title's page: texts and marks on one line, the page's dot between them. What `Parts` with
  /// `wrap` draws, where a part may be more than a text.
  import Sep from '$lib/components/Sep.svelte';
  import MarkFace from './MarkFace.svelte';
  import type { Fact } from './schema';

  let { facts }: { facts: readonly Fact[] } = $props();
</script>

<span class="facts"
  >{#each facts as fact, i (i)}{#if i}<Sep />{/if}<span class="fact">{#if typeof fact === 'string'}{fact}{:else}<MarkFace mark={fact} />{/if}</span>{/each}</span
>

<style>
  .facts {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    min-width: 0;
    max-width: 100%;
  }

  .fact {
    flex: 0 1 auto;
    min-width: 0;
  }
</style>
