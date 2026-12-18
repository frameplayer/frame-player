<script lang="ts">
  /// Settings → Plugins: each installed plugin with its switch, and under it what it may do, where it
  /// runs, the addresses it was given, its own settings, its log and its removal.
  ///
  /// What a row says comes from the manifest and the host's record, read without running any of the
  /// plugin's code. Only a plugin that is on is asked for its own settings (`PluginSettings`).
  import { onDestroy, tick, untrack } from 'svelte';

  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import ConsentLines from '$lib/components/plugins/ConsentLines.svelte';
  import PluginMark from '$lib/components/plugins/PluginMark.svelte';
  import PluginSettings from '$lib/components/plugins/PluginSettings.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { joinList, locale, t, type MessageKey } from '$lib/i18n.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { devMode, setPluginDevMode } from '$lib/plugins/dev-mode.svelte';
  import { endWords } from '$lib/plugins/end-words';
  import { onLog, pluginLog } from '$lib/plugins/log';
  import { consentLines } from '$lib/plugins/permissions';
  import {
    canIsolate, installPluginFromFile, loadDevFolder, manager, mayRun, noteGesture, plugins, refreshPlugins, removePlugin,
    revokePluginOrigin, setPluginEnabled, setPluginLevel, setPluginPermission,
    logRefusals, spacedFingerprint,
  } from '$lib/plugins/runtime.svelte';
  import type { Permission, PluginRecord } from '$lib/plugins/types';
  import { pluginDescription, pluginName } from '$lib/plugins/words';

  /// The plugin whose details are open, one at a time.
  let open = $state<string | null>(null);
  /// The plugin whose removal waits for a second press.
  let removing = $state<string | null>(null);
  let logShown = $state<string | null>(null);
  let log = $state('');
  let copied = $state(false);

  let rows = $state<HTMLElement | undefined>();
  /// Sent here for one plugin (`openPluginSettings`): its page is unfolded and brought into sight.
  $effect(() => {
    const id = overlays.settingsPlugin;
    if (!id || !rows) return;
    untrack(() => {
      overlays.settingsPlugin = null;
      if (open !== id) toggle(id);
    });
    void tick().then(() => {
      const row = [...(rows?.querySelectorAll<HTMLElement>('[data-plugin]') ?? [])].find((r) => r.dataset.plugin === id);
      const box = row?.closest<HTMLElement>('.set-body');
      if (!row || !box) return;
      // Clear of the fade at the list's top, which the first of the rows in sight stands under.
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 56;
    });
  });

  // A folder put into the plugins folder while the player runs shows up when the page is opened.
  void refreshPlugins();

  onDestroy(onLog((id) => {
    if (id === logShown) log = pluginLog(id);
  }));

  const OPTIONAL: Record<Permission, MessageKey> = {
    net: 'plugin.perm_hosts',
    storage: 'plugin.perm_storage',
    'storage.synced': 'plugin.perm_synced',
    secrets: 'plugin.opt_secrets',
    'player.open': 'plugin.perm_open',
    playback: 'plugin.perm_playback',
    'catalog.open': 'plugin.perm_catalog',
    toast: 'plugin.perm_toast',
    image: 'plugin.perm_image',
    browser: 'plugin.perm_browser',
  };

  const idOf = (plugin: PluginRecord) => plugin.manifest.id;
  const failedOf = (plugin: PluginRecord) => {
    const state = plugins.states[idOf(plugin)];
    return mayRun(plugin) && state?.phase === 'failed' && !state.again ? state.end : null;
  };

  function toggle(id: string) {
    open = open === id ? null : id;
    removing = null;
    logShown = null;
  }

  function showLog(id: string) {
    logShown = logShown === id ? null : id;
    log = logShown ? pluginLog(id) : '';
    copied = false;
    // What the host refused it since: there once the host has answered.
    if (logShown) void logRefusals(id).then(() => logShown === id && (log = pluginLog(id)));
  }

  async function copyLog() {
    try {
      await navigator.clipboard.writeText(log);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch (e) {
      console.warn('clipboard write failed:', e);
    }
  }
</script>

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
<div class="set-panel" bind:this={rows}>
  {#if plugins.unreadable}
    <div class="plug"><ErrorLine text={plugins.unreadable.includes('later version') ? t('plugin.unreadable') : plugins.unreadable} /></div>
  {/if}
  {#each plugins.list as plugin (idOf(plugin))}
    {@const id = idOf(plugin)}
    {@const name = pluginName(plugin, locale())}
    {@const description = pluginDescription(plugin, locale())}
    {@const on = mayRun(plugin)}
    {@const failed = failedOf(plugin)}
    {@const lines = consentLines(plugin.manifest)}
    <div class="plug" class:off={!on} data-plugin={id}>
      <div class="plug-head">
        <div class="plug-text">
          <div class="plug-name">
            {#if plugin.manifest.icon || plugin.manifest.glyph}<span class="plug-mark"><PluginMark icon={plugin.manifest.icon} glyph={plugin.manifest.glyph} size={20} glyphSize={16} /></span>{/if}
            <span>{name}</span>
            {#if plugin.manifest.version}<span class="plug-ver">{plugin.manifest.version}</span>{/if}
            {#if plugin.dev}<span class="tag wait">{t('plugin.dev')}</span>{/if}
            {#if plugins.states[id]?.phase === 'ready'}<span class="tag ok">{t('plugin.running')}</span>{/if}
          </div>
          {#if plugin.manifest.author}<div class="plug-sub">{t('plugin.author', { author: plugin.manifest.author })}</div>{/if}
          {#if description}<div class="plug-sub">{description}</div>{/if}
          {#if plugin.problem}
            <div class="plug-state bad">{t('plugin.state_broken')}</div>
          {:else if !plugin.approved}
            <div class="plug-state">{t('plugin.state_unapproved')}</div>
          {:else if failed}
            <div class="plug-state bad">{t(endWords(failed.reason))}</div>
          {/if}
        </div>
        <button
          class="iconbtn sm plug-more"
          class:open={open === id}
          aria-expanded={open === id}
          aria-label={t('plugin.details')}
          data-tip={t('plugin.details')}
          onclick={() => toggle(id)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 6.25 8 10.25l4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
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
      </div>

      {#if open === id}
        <div class="plug-body">
          {#if plugin.problem}
            <ErrorLine text={plugin.problem} />
          {:else}
            {#if plugin.manifest.settings && on}
              <div class="plug-own"><PluginSettings {id} /></div>
            {/if}

            <div class="plug-row">
              <div class="plug-label">{t('plugin.may')}</div>
              <div class="plug-value"><ConsentLines of={plugin} {lines} flat /></div>
            </div>

            {#each plugin.manifest.permissions.filter((p) => p.optional) as ask (ask.name)}
              {@const given = !plugin.refused?.includes(ask.name)}
              <div class="plug-row middle">
                <div class="plug-value">{t(OPTIONAL[ask.name])}</div>
                <button class="switch" class:on={given} role="switch" aria-checked={given} aria-label={t(OPTIONAL[ask.name])} disabled={plugins.busy || !on} onclick={() => void setPluginPermission(plugin, ask.name, !given)}>
                  <span class="switch-knob"></span>
                </button>
              </div>
            {/each}

            {#if plugin.manifest.userHosts}
              <div class="plug-row" class:tall={plugin.origins.length > 0}>
                <div class="plug-label">{t('plugin.addresses')}</div>
                <div class="plug-value">
                  {#each plugin.origins as origin (origin)}
                    {@const leads = plugin.addresses?.[origin] ?? []}
                    {@const pinned = plugin.pins?.[origin]?.[0]}
                    <div class="plug-origin">
                      <span data-selectable>{origin}</span>
                      <button class="btn-outline btn-sm" data-tip={t('plugin.revoke_tip')} disabled={plugins.busy} onclick={() => void revokePluginOrigin(plugin, origin)}>
                        {t('plugin.revoke')}
                      </button>
                    </div>
                    {#if leads.length}<div class="plug-hint" data-selectable>{joinList(leads)}</div>{/if}
                    {#if pinned}<div class="plug-hint" data-tip={spacedFingerprint(pinned)}>{t('plugin.trusted_certificate')}</div>{/if}
                  {:else}
                    <div class="plug-note">{t('plugin.reaches_ask')}</div>
                  {/each}
                </div>
              </div>
            {/if}

            <div class="plug-row middle">
              <div class="plug-value">
                <div>{t('plugin.process')}</div>
                <div class="plug-hint">{t(canIsolate() || plugin.level === 'process' ? 'plugin.process_hint' : 'plugin.process_unavailable')}</div>
              </div>
              <button
                class="switch"
                class:on={plugin.level === 'process'}
                role="switch"
                aria-checked={plugin.level === 'process'}
                aria-label={t('plugin.process')}
                disabled={plugins.busy || (plugin.level !== 'process' && !canIsolate())}
                onclick={() => void setPluginLevel(plugin, plugin.level === 'process' ? 'vm' : 'process')}
              >
                <span class="switch-knob"></span>
              </button>
            </div>

            {#if plugin.from}
              <div class="plug-row">
                <div class="plug-label">{t('plugin.from')}</div>
                <div class="plug-value" data-selectable>{plugin.from}</div>
              </div>
            {/if}

            {#if logShown === id}
              <pre class="plug-log" data-selectable>{log || t('plugin.log_empty')}</pre>
            {/if}
          {/if}

          <div class="plug-actions">
            {#if removing === id}
              <span class="plug-confirm">{t('plugin.remove_confirm')}</span>
              <button class="btn-danger" disabled={plugins.busy} onclick={() => void removePlugin(plugin)}>{t('plugin.remove')}</button>
              <button class="btn-outline btn-sm" onclick={() => (removing = null)}>{t('plugin.cancel')}</button>
            {:else}
              {#if failed}
                <button
                  class="btn-outline btn-sm"
                  onclick={() => {
                    noteGesture(id);
                    void manager.restart(id).catch(() => {});
                  }}>{t('plugin.restart')}</button>
              {/if}
              {#if !plugin.problem}
                <button class="btn-outline btn-sm" aria-expanded={logShown === id} onclick={() => showLog(id)}>{t('plugin.log')}</button>
                {#if logShown === id && log}
                  <button class="btn-outline btn-sm" onclick={() => void copyLog()}>{t(copied ? 'plugin.log_copied' : 'plugin.copy_log')}</button>
                {/if}
              {/if}
              <span class="plug-space"></span>
              <button class="btn-outline btn-sm" onclick={() => (removing = id)}>{t('plugin.remove')}</button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {:else}
    <div class="plug-none">{t('set.plugins_none')}</div>
  {/each}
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

<style>
  .plug {
    position: relative;
    padding: 10px;
  }

  /* The line between two plugins, as between two rows of a card. */
  .plug + .plug::before {
    content: '';
    position: absolute;
    top: 0;
    left: 10px;
    right: 10px;
    height: 1px;
    background: var(--line);
  }

  .plug-head {
    display: flex;
    align-items: center;
    gap: 10px;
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

  /* The plugin's own mark; a line glyph is quieter than its name, as a glyph beside a label is. */
  .plug-mark {
    flex: none;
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
    color: var(--warn);
  }

  .plug-state.bad {
    color: var(--error);
  }

  .plug-more svg {
    width: 16px;
    height: 16px;
    transition: transform 0.15s;
  }

  .plug-more.open svg {
    transform: rotate(180deg);
  }

  .plug-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 10px;
    padding: 12px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .plug-own {
    padding-bottom: 12px;
    border-bottom: 1px solid var(--line);
  }

  .plug-row {
    display: flex;
    gap: 16px;
    font-size: 13px;
    line-height: 19px;
  }

  .plug-row.middle {
    align-items: center;
  }

  .plug-label {
    flex: none;
    width: 132px;
    color: var(--fg3);
  }

  .plug-value {
    flex: 1;
    min-width: 0;
    color: var(--fg);
    overflow-wrap: anywhere;
  }

  .plug-note {
    color: var(--fg2);
  }

  .plug-hint {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  /* An address and the button that takes it back: the address on the row's first line, level
     with the label, whatever the button's height. */
  .plug-origin {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 30px;
  }

  .plug-origin > span {
    min-width: 0;
  }

  .plug-origin > button {
    flex: none;
  }

  .plug-row.tall .plug-label {
    line-height: 30px;
  }

  .plug-log {
    max-height: 240px;
    margin: 0;
    padding: 8px 10px;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--r1);
    color: var(--fg2);
    font: inherit;
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }

  .plug-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }

  .plug-space {
    flex: 1;
  }

  .plug-confirm {
    flex: 1;
    min-width: 0;
    color: var(--fg2);
    font-size: 13px;
  }

  .plug-none {
    padding: 14px 10px;
    color: var(--fg3);
    font-size: 13px;
  }
</style>
