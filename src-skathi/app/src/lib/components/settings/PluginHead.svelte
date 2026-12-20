<script lang="ts">
  /// A plugin at a glance: its mark, name, state and switch. A row of Settings → Plugins, which opens
  /// the plugin's page wherever it is pressed but on the switch, or the top of that page (`page`).
  ///
  /// What it says comes from the manifest and the host's record, read without running any of the
  /// plugin's code.
  import PluginMark from '$lib/components/plugins/PluginMark.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { endWords } from '$lib/plugins/end-words';
  import { tintOf } from '$lib/plugins/look';
  import { endOfRun, mayRun, plugins, setPluginEnabled } from '$lib/plugins/runtime.svelte';
  import type { PluginRecord } from '$lib/plugins/types';
  import { updateOf, updatePlugin } from '$lib/plugins/updates.svelte';
  import { pluginDescription, pluginName } from '$lib/plugins/words';

  interface Props {
    plugin: PluginRecord;
    page?: boolean;
    /// A row's press. `byKey` when the keyboard's focus was on it.
    onopen?: (byKey: boolean) => void;
  }

  let { plugin, page = false, onopen }: Props = $props();

  const name = $derived(pluginName(plugin, locale()));
  const description = $derived(pluginDescription(plugin, locale()));
  const on = $derived(mayRun(plugin));
  const failed = $derived(endOfRun(plugin));
  const update = $derived(plugins.available ? updateOf(plugin) : null);
</script>

<div class="plug" class:off={!on} class:page>
  {#if onopen}
    <!-- The whole row, under its text and its switch: a button cannot hold another. -->
    <button
      class="plug-open"
      aria-label={t('plugin.open_page', { name })}
      onclick={(e) => onopen(e.currentTarget.matches(':focus-visible'))}
    ></button>
  {/if}
  <div class="plug-front">
    <span class="plug-tile" style:background={tintOf(plugin.manifest.accent ?? null)}>
      <PluginMark icon={plugin.manifest.icon} glyph={plugin.manifest.glyph} size={page ? 36 : 26} glyphSize={page ? 28 : 20} />
    </span>
    <div class="plug-text">
      <div class="plug-name">
        <span>{name}</span>
        {#if plugin.manifest.version}<span class="plug-ver">{plugin.manifest.version}</span>{/if}
        {#if plugin.dev}<span class="tag wait">{t('plugin.dev')}</span>{/if}
        {#if plugins.states[plugin.manifest.id]?.phase === 'ready'}<span class="tag ok">{t('plugin.running')}</span>{/if}
      </div>
      {#if page && plugin.manifest.author}<div class="plug-sub">{t('plugin.author', { author: plugin.manifest.author })}</div>{/if}
      {#if description}<div class="plug-sub">{description}</div>{/if}
      {#if plugin.problem}
        <div class="plug-state bad">{t('plugin.state_broken')}</div>
      {:else if !plugin.approved}
        <div class="plug-state">{t('plugin.state_unapproved')}</div>
      {:else if failed}
        <div class="plug-state bad">{t(endWords(failed.reason))}</div>
      {/if}
      {#if update}<div class="plug-state new">{t('plugin.update_found', { version: update.version })}</div>{/if}
    </div>
    {#if update}
      <button
        class="btn-outline btn-sm plug-update"
        aria-label={t('plugin.update_to', { name, version: update.version })}
        disabled={plugins.busy}
        onclick={() => void updatePlugin(plugin.manifest.id)}
      >{t('plugin.ask_update')}</button>
    {/if}
    <button
      class="switch"
      class:on
      role="switch"
      aria-checked={on}
      aria-label={name}
      disabled={!!plugin.problem || plugins.busy || !plugins.available}
      onclick={() => void setPluginEnabled(plugin, !on)}
    >
      <span class="switch-knob"></span>
    </button>
    {#if onopen}
      <svg class="plug-go" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M6.25 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    {/if}
  </div>
</div>

<style>
  .plug {
    position: relative;
  }

  .plug-open {
    position: absolute;
    inset: 0;
    width: 100%;
    border-radius: var(--r1);
    cursor: pointer;
  }

  .plug-open:hover {
    background: var(--hover);
  }

  /* Over the row's button, which takes every press but the switch's. */
  .plug-front {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px;
    pointer-events: none;
  }

  .plug.page .plug-front {
    align-items: flex-start;
    gap: 14px;
    pointer-events: auto;
  }

  .plug-front > .switch,
  .plug-update {
    pointer-events: auto;
  }

  .plug-tile {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg2);
  }

  .plug.page .plug-tile {
    width: 56px;
    height: 56px;
    border-radius: var(--r2);
  }

  .plug-text {
    flex: 1;
    min-width: 0;
  }

  .plug-name {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    column-gap: 8px;
    color: var(--fg);
    font-size: 13.5px;
    line-height: 20px;
  }

  .plug.off .plug-name {
    color: var(--fg2);
  }

  .plug-ver {
    color: var(--fg3);
    font-size: 12px;
  }

  .plug-sub,
  .plug-state {
    margin-top: 2px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
    overflow-wrap: anywhere;
  }

  .plug-state {
    margin-top: 2px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
    overflow-wrap: anywhere;
  }

  .plug-state.bad {
    color: var(--error);
  }

  .plug-state.new {
    color: var(--accent-text);
  }

  .plug-update {
    flex: none;
  }

  .plug-go {
    flex: none;
    width: 16px;
    height: 16px;
    margin-left: -2px;
    color: var(--fg3);
  }
</style>
