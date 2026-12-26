<script lang="ts">
  /// The way back to the overflow panel, at the top of every OSC panel that can be reached from it. Only while the bar is
  /// folded (`overlays.folded`): otherwise each panel was opened from its own button.
  import { t } from '$lib/i18n.svelte';
  import { overlays, toggleMenu } from '$lib/overlays.svelte';
</script>

{#if overlays.folded}
  <!-- It scrolls with the list. Not sticky: the panel is translucent, and any background of the row's own to hide what
       passes under it lies on top of the panel's, darker however it is tinted. -->
  <button class="menu-item back" onclick={() => toggleMenu('more')}>
    <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span>{t('ctx.back')}</span>
  </button>
  <div class="menu-sep"></div>
{/if}

<style>
  /* The context menu's back row (ContextMenu.svelte), whose rules are scoped there: keep the two in step. */
  .menu-item.back {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--fg2);
  }

  .menu-item.back .caret {
    flex: none;
  }
</style>
