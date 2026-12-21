<script lang="ts">
  /// Settings → Plugins: the installed plugins, each a row with its switch (`PluginHead`), or the page
  /// of one of them (`PluginPage`), in the list's place.
  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import PluginHead from '$lib/components/settings/PluginHead.svelte';
  import PluginPage from '$lib/components/settings/PluginPage.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { t } from '$lib/i18n.svelte';
  import { devMode, setPluginDevMode } from '$lib/plugins/dev-mode.svelte';
  import { installPluginFromFile, loadDevFolder, plugins, refreshPlugins } from '$lib/plugins/runtime.svelte';
  import { checkable, checkPluginUpdates, pluginUpdates, setPluginAutoUpdate, updateOf } from '$lib/plugins/updates.svelte';

  interface Props {
    /// The plugin whose page is open. The dialog's: its head has the way back.
    shown: string | null;
    onopen: (id: string, byKey: boolean) => void;
  }

  let { shown = $bindable(), onopen }: Props = $props();

  const plugin = $derived(plugins.list.find((p) => p.manifest.id === shown) ?? null);

  // Removed, from its page or elsewhere: the list again.
  $effect(() => {
    if (shown && plugins.loaded && !plugin) shown = null;
  });

  const waiting = $derived(plugins.list.filter((p) => updateOf(p)).length);
  /// Under the row's name: the check under way, what it found, or what is looked at and when.
  const updateLine = $derived(
    pluginUpdates.checking ? t('set.update_checking')
    : pluginUpdates.checked === 'failed' ? t('set.update_check_failed')
    : waiting ? t('set.plugins_update_found', { n: waiting })
    : pluginUpdates.checked ? t('set.plugins_update_none')
    : t('set.plugins_update_check_hint', { app: APP_NAME }),
  );

  // A folder put into the plugins folder while the player runs shows up when the page is opened.
  void refreshPlugins();
</script>

{#if plugin}
  {#key plugin.manifest.id}<PluginPage {plugin} />{/key}
{:else}
<div class="set-group">{t('sec.plugins')}</div>
<div class="set-panel">
  <SettingRow id="set.plugins_install" hint={plugins.available ? t('set.plugins_install_hint') : t('set.plugins_unavailable')}>
    <button class="btn-outline btn-sm" disabled={plugins.busy || !plugins.available} onclick={() => void installPluginFromFile()}>
      {t('set.plugins_install_btn')}
    </button>
    {#snippet more()}
      {#if plugins.error}<ErrorLine text={plugins.error} />{/if}
    {/snippet}
  </SettingRow>
</div>

<div class="set-group">{t('sec.plugins_installed')}</div>
<div class="set-panel plug-list">
  {#if plugins.unreadable}
    <div class="plug-unread"><ErrorLine text={plugins.unreadable.includes('later version') ? t('plugin.unreadable') : plugins.unreadable} /></div>
  {/if}
  {#each plugins.list as plugin (plugin.manifest.id)}
    <div class="plug-row" data-plugin={plugin.manifest.id}>
      <PluginHead {plugin} onopen={(byKey) => onopen(plugin.manifest.id, byKey)} />
    </div>
  {:else}
    <div class="plug-none">{t('set.plugins_none')}</div>
  {/each}
</div>

<div class="set-group">{t('sec.plugins_updates')}</div>
<div class="set-panel">
  <SettingRow id="set.plugins_update_check" hint={updateLine}>
    <button class="btn-outline btn-sm" disabled={pluginUpdates.checking || !checkable()} onclick={() => void checkPluginUpdates()}>
      {t('set.update_check_btn')}
    </button>
  </SettingRow>
  <SwitchRow
    id="set.plugins_update_auto"
    hint={t('set.plugins_update_auto_hint')}
    on={pluginUpdates.auto}
    disabled={!plugins.available}
    onclick={() => setPluginAutoUpdate(!pluginUpdates.auto)}
  />
</div>

<div class="set-group">{t('sec.plugins_dev')}</div>
<div class="set-panel">
  <SwitchRow
    id="set.plugins_dev_mode"
    hint={t('set.plugins_dev_mode_hint')}
    on={devMode.on}
    disabled={!plugins.available}
    onclick={() => setPluginDevMode(!devMode.on)}
  />
  <SettingRow id="set.plugins_dev" hint={t('set.plugins_dev_hint')}>
    <button class="btn-outline btn-sm" disabled={plugins.busy || !plugins.available} onclick={() => void loadDevFolder()}>
      {t('set.plugins_dev_btn')}
    </button>
  </SettingRow>
</div>
{/if}

<style>
  /* A plugin's row is lit whole under the pointer, so it stands as far from the panel's top and bottom as from its sides. */
  .plug-list {
    padding: 6px;
  }

  .plug-unread {
    padding: 10px;
  }

  /* The line between two plugins, as between two rows of a card. */
  .plug-row {
    position: relative;
  }

  .plug-row + .plug-row::before {
    content: '';
    position: absolute;
    top: 0;
    left: 10px;
    right: 10px;
    height: 1px;
    background: var(--line);
  }

  .plug-none {
    padding: 14px 10px;
    color: var(--fg3);
    font-size: 13px;
  }
</style>
