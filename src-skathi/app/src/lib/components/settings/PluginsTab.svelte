<script lang="ts">
  /// Settings → Plugins: the packages in the plugins folder, each with its switch, what it may
  /// reach, and the way to remove it.
  ///
  /// What a row says about a plugin comes from its manifest and from the host's record, read
  /// without running any of its code: a plugin that is off stays off while this page is open.
  /// Only a plugin that is on is asked for its own settings (`PluginSettings`).
  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import PluginSettings from '$lib/components/plugins/PluginSettings.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { joinList, locale, t, type MessageKey } from '$lib/i18n.svelte';
  import { canSwitch, standingOf, wordsOf, type PluginStanding } from '$lib/plugins/api';
  import { installPluginFromFile, pluginLog, plugins, refreshPlugins, removePlugin, revokePluginOrigin, setPluginEnabled } from '$lib/plugins/runtime.svelte';
  import type { SessionEnd } from '$lib/plugins/session';

  /// The plugin whose details are open, one at a time.
  let open = $state<string | null>(null);
  /// The plugin whose removal waits for a second press.
  let removing = $state<string | null>(null);
  let copied = $state<string | null>(null);

  // A folder put into the plugins folder while the player runs shows up when the page is opened.
  void refreshPlugins();

  const FAILED: Record<SessionEnd['stage'], MessageKey> = {
    sandbox: 'plugin.fail_sandbox',
    load: 'plugin.fail_load',
    start: 'plugin.fail_start',
    silent: 'plugin.fail_silent',
    worker: 'plugin.fail_load',
  };

  const STANDING: Partial<Record<PluginStanding, MessageKey>> = {
    broken: 'plugin.state_broken',
    'plugin-old': 'plugin.state_plugin_old',
    'player-old': 'plugin.state_player_old',
    unapproved: 'plugin.state_unapproved',
  };

  async function copyLog(id: string) {
    try {
      await navigator.clipboard.writeText(pluginLog(id));
      copied = id;
      setTimeout(() => {
        if (copied === id) copied = null;
      }, 1500);
    } catch (e) {
      console.warn('clipboard write failed:', e);
    }
  }
</script>

<div class="set-group">{t('sec.plugins')}</div>
<div class="set-panel">
  <SettingRow id="set.plugins_install" hint={t('set.plugins_install_hint')}>
    <button class="btn-outline btn-sm" disabled={plugins.busy} onclick={() => void installPluginFromFile()}>
      {t('set.plugins_install_btn')}
    </button>
    {#snippet below()}
      {#if plugins.error}<ErrorLine text={plugins.error} />{/if}
    {/snippet}
  </SettingRow>
</div>

<div class="set-group">{t('sec.plugins_installed')}</div>
<div class="set-panel">
  {#each plugins.list as plugin (plugin.id)}
    {@const standing = standingOf(plugin)}
    {@const words = wordsOf(plugin, locale())}
    {@const failed = plugins.failed[plugin.id]}
    <div class="plug" class:off={standing !== 'on'}>
      <div class="plug-head">
        <div class="plug-text">
          <div class="plug-name">
            {#if plugin.glyph}<span class="plug-mark"><Glyph name="grid" size={16} path={plugin.glyph} /></span>{/if}
            <span>{words.name}</span>
            {#if plugin.version}<span class="plug-ver">{plugin.version}</span>{/if}
            {#if plugins.running[plugin.id] === 'ready'}<span class="tag ok">{t('plugin.running')}</span>{/if}
          </div>
          {#if words.description || plugin.author}
            <div class="plug-sub">{joinList([plugin.author ? t('plugin.author', { author: plugin.author }) : '', words.description].filter(Boolean))}</div>
          {/if}
          {#if STANDING[standing]}
            <div class="plug-state" class:bad={standing === 'broken'}>{t(STANDING[standing], { app: APP_NAME })}</div>
          {/if}
          {#if failed && standing === 'on'}
            <div class="plug-state bad">{t(FAILED[failed.stage])}</div>
          {/if}
        </div>
        <button
          class="iconbtn sm plug-more"
          class:open={open === plugin.id}
          aria-expanded={open === plugin.id}
          aria-label={t('plugin.details')}
          data-tip={t('plugin.details')}
          onclick={() => {
            open = open === plugin.id ? null : plugin.id;
            removing = null;
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 6.25 8 10.25l4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <button
          class="switch"
          class:on={standing === 'on'}
          role="switch"
          aria-checked={standing === 'on'}
          aria-label={words.name}
          disabled={!canSwitch(plugin) || plugins.busy}
          onclick={() => void setPluginEnabled(plugin, standing !== 'on')}
        >
          <span class="switch-knob"></span>
        </button>
      </div>

      {#if open === plugin.id}
        <div class="plug-body">
          {#if plugin.error}
            <ErrorLine text={plugin.error} />
          {:else}
            <!-- One list of everything the plugin may reach: what its package names, then what the
                 viewer allowed, each of those with the way to take it back. Where the list is
                 empty the row says why, and nothing else is said: the label is the whole claim. -->
            <div class="plug-row" class:tall={plugin.origins.length > 0}>
              <div class="plug-label">{t('plugin.reaches')}</div>
              <div class="plug-value">
                {#each plugin.hosts as host (host)}<div class="plug-host" data-selectable>{host}</div>{/each}
                {#each plugin.origins as origin (origin)}
                  <div class="plug-origin">
                    <span data-selectable>{origin}</span>
                    <button
                      class="btn-outline btn-sm"
                      data-tip={t('plugin.revoke_tip')}
                      disabled={plugins.busy}
                      onclick={() => void revokePluginOrigin(plugin, origin)}
                    >
                      {t('plugin.revoke')}
                    </button>
                  </div>
                {/each}
                {#if !plugin.hosts.length && !plugin.origins.length}
                  <div class="quiet">{t(plugin.userHosts ? 'plugin.reaches_ask' : 'plugin.reaches_none')}</div>
                {/if}
              </div>
            </div>
            {#if failed && standing === 'on'}
              <ErrorLine text={failed.error} />
            {/if}
            {#if plugin.settings && standing === 'on'}
              <PluginSettings id={plugin.id} />
            {/if}
          {/if}
          <div class="plug-actions">
            {#if removing === plugin.id}
              <span class="plug-confirm">{t('plugin.remove_confirm')}</span>
              <button class="btn-danger" disabled={plugins.busy} onclick={() => void removePlugin(plugin)}>{t('plugin.remove')}</button>
              <button class="btn-outline btn-sm" onclick={() => (removing = null)}>{t('plugin.cancel')}</button>
            {:else}
              {#if !plugin.error}
                <button class="btn-outline btn-sm" onclick={() => void copyLog(plugin.id)}>
                  {t(copied === plugin.id ? 'plugin.log_copied' : 'plugin.copy_log')}
                </button>
              {/if}
              <span class="plug-space"></span>
              <button class="btn-outline btn-sm" onclick={() => (removing = plugin.id)}>{t('plugin.remove')}</button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {:else}
    <div class="plug-none">{t('set.plugins_none')}</div>
  {/each}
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

  /* The plugin's own mark, quieter than its name, as a glyph beside a label is. */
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
    gap: 10px;
    margin-top: 10px;
    padding: 12px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .plug-row {
    display: flex;
    gap: 16px;
    font-size: 13px;
    line-height: 19px;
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

  .plug-value .quiet {
    color: var(--fg2);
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

  /* With a button in the row, the label and a plain host stand on the button row's middle. */
  .plug-row.tall .plug-label,
  .plug-row.tall .plug-host {
    line-height: 30px;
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
