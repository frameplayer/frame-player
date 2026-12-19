<script lang="ts">
  /// The pictures fetched ahead of the pages cards open (`ahead.ts`), each in an element of its own until it has
  /// loaded or failed: one place for all cards, so that what was begun goes on whatever became of the card that
  /// wanted it, and no more than `AT_ONCE` are ever under way. One of these draws, the first that finds none.
  import { ahead, drawing, underWay } from './ahead.svelte';

  const me = Symbol('ahead');
  $effect(() => {
    if (drawing.free()) drawing.claim(me);
  });
  $effect(() => () => drawing.release(me));
  const list = $derived(drawing.is(me) ? underWay() : []);
</script>

{#each list as src (src)}
  <img class="ahead" {src} alt="" aria-hidden="true" draggable="false" referrerpolicy="no-referrer" onload={() => ahead.done(src)} onerror={() => ahead.done(src)} />
{/each}

<style>
  /* Never drawn: fetched for the gate to keep. */
  .ahead {
    position: fixed;
    left: 0;
    top: 0;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
</style>
