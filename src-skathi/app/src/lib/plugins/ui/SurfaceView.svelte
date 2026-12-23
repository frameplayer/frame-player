<script lang="ts">
  /// What a plugin draws, inside the player's page.
  import { keepFocusInView } from '$lib/dom';
  import { t } from '$lib/i18n.svelte';
  import { Glyph } from './glyph';
  import Node from './Node.svelte';
  import type { Surface } from './surface.svelte';

  let { surface }: { surface: Surface } = $props();

  /// A button with the keyboard takes its own two keys: over the rest of the page Space is the pause
  /// and Enter what the player offers (`onKeydown`, input.svelte.ts), and neither leaves the button its press.
  function onkeydown(e: KeyboardEvent) {
    if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement).closest('button')) e.stopPropagation();
  }

  /// What the Tab key came to, brought into view (`keepFocusInView`). Not what was pressed: a page that moves
  /// under the pointer loses the press its release.
  function onfocusin(e: FocusEvent) {
    // A drawing kept for the next isolate takes no keyboard: Skathi does not honour `inert`.
    if (surface.held) {
      (e.target as HTMLElement).blur();
      return;
    }
    if ((e.target as HTMLElement).matches(':focus-visible')) keepFocusInView(e);
  }
</script>

<!-- Only keeps the player's keys off a focused button. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="plugin-ui" class:held={surface.held} bind:this={surface.host} {onkeydown} {onfocusin}>
  {#if surface.stopped}
    <div class="plugin-stopped" role="alert">
      <Glyph name="warn" size={22} />
      <span>{t('plugins.ui_stopped', { name: surface.plugin.name })}</span>
    </div>
  {:else}
    {#each surface.tree.root.kids as node (node.id)}<Node {node} {surface} />{/each}
  {/if}
</div>

<style>
  .plugin-ui {
    display: flex;
    flex-direction: column;
    gap: 16px;
    width: 100%;
    min-width: 0;
  }

  /* Kept on screen for the next isolate: shown as it was, and deaf to the pointer. */
  .plugin-ui.held {
    pointer-events: none;
  }

  .plugin-stopped {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 40px 16px;
    color: var(--fg2);
    font-size: 14px;
    line-height: 20px;
  }
</style>
