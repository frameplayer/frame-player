<script lang="ts">
  /// A plugin's surface on screen: its element, lent here for as long as this stands, and in its
  /// place what there is to say while it shows nothing (starting, ended, not drawn).
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { endWords } from '$lib/plugins/end-words';
  import { manager, noteGesture, plugins } from '$lib/plugins/runtime.svelte';
  import { redraw, type Surface } from '$lib/plugins/surfaces.svelte';

  let { surface }: { surface: Surface } = $props();

  const state = $derived(plugins.states[surface.plugin]);
  const failed = $derived(state?.phase === 'failed' ? state : null);
  const waiting = $derived(!failed && !surface.error && !surface.drawn);

  function lend(node: HTMLElement) {
    node.appendChild(surface.el);
    // Another box scrolls it from here on.
    surface.view?.moved();
    return () => {
      // Another slot may have taken it already.
      if (surface.el.parentNode === node) surface.el.remove();
    };
  }

  function restart() {
    noteGesture(surface.plugin);
    void manager.restart(surface.plugin).catch(() => {});
  }
</script>

{#if failed}
  <div class="slot-say" role="status">
    {#if failed.again}
      <span class="slot-turn" {@attach spin}><Glyph name="refresh" size={18} /></span>
      <div>{t('plugin.restarting')}</div>
    {:else}
      <div class="slot-bad"><Glyph name="warn" size={20} /></div>
      <div>{t(endWords(failed.end.reason))}</div>
      {#if failed.end.reason !== 'stuck'}<button class="btn-outline" onclick={restart}>{t('plugin.restart')}</button>{/if}
    {/if}
  </div>
{:else if surface.error}
  <div class="slot-say" role="status">
    <div class="slot-bad"><Glyph name="warn" size={20} /></div>
    <div>{t('plugin.failed')}</div>
    {#if surface.error !== t('plugin.failed')}<div class="slot-detail" data-selectable>{surface.error}</div>{/if}
    <button class="btn-outline" onclick={() => redraw(surface)}>{t('plugin.retry')}</button>
  </div>
{:else if waiting}
  <div class="slot-say" role="status">
    <span class="slot-turn" {@attach spin}><Glyph name="refresh" size={18} /></span>
    <div>{t('plugin.loading')}</div>
  </div>
{/if}
{#key surface}
  <div class="slot" hidden={!!failed || !!surface.error || waiting} aria-busy={surface.busy} {@attach lend}></div>
{/key}

<style>
  .slot[hidden] {
    display: none;
  }

  .slot-say {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    min-height: 160px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
    text-align: center;
  }

  .slot-bad {
    color: var(--warn);
  }

  .slot-detail {
    max-width: 520px;
    color: var(--fg3);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .slot-turn {
    display: grid;
    place-items: center;
    color: var(--fg3);
  }
</style>
