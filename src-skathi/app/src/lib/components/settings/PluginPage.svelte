<script lang="ts">
  /// One plugin's own page in Settings → Plugins: its settings, what it may do, where it runs, the
  /// addresses it was given, its log and its removal. The way back is in the settings' head.
  ///
  /// Only a plugin that is on is asked for its own settings (`PluginSettings`); the rest comes from the
  /// manifest and the host's record.
  import { onDestroy } from 'svelte';

  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import ConsentLines from '$lib/components/plugins/ConsentLines.svelte';
  import PluginSettings from '$lib/components/plugins/PluginSettings.svelte';
  import PluginHead from '$lib/components/settings/PluginHead.svelte';
  import { joinList, t, type MessageKey } from '$lib/i18n.svelte';
  import { onLog, pluginLog } from '$lib/plugins/log';
  import { consentLines } from '$lib/plugins/permissions';
  import {
    canIsolate, endOfRun, logRefusals, manager, mayRun, noteGesture, plugins, removePlugin, revokePluginOrigin,
    setPluginLevel, setPluginPermission, spacedFingerprint,
  } from '$lib/plugins/runtime.svelte';
  import { roomAnswer, setRoomAnswer } from '$lib/plugins/room-share.svelte';
  import type { Permission, PluginRecord } from '$lib/plugins/types';

  let { plugin }: { plugin: PluginRecord } = $props();

  const id = $derived(plugin.manifest.id);
  const on = $derived(mayRun(plugin));
  /// One that is `stuck` is started again by the player's next start alone, which its words say.
  const ended = $derived(endOfRun(plugin));
  const lines = $derived(consentLines(plugin.manifest));

  /// The removal waits for a second press.
  let removing = $state(false);
  // It was asked about the version on the page: an update, or a developer's new build, is asked about anew.
  const hash = $derived(plugin.hash);
  $effect(() => {
    void hash;
    removing = false;
  });
  let logShown = $state(false);
  let log = $state('');
  let copied = $state(false);

  onDestroy(onLog((of) => {
    if (logShown && of === id) log = pluginLog(id);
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

  function showLog() {
    logShown = !logShown;
    log = logShown ? pluginLog(id) : '';
    copied = false;
    // What the host refused it since: there once the host has answered.
    if (logShown) void logRefusals(id).then(() => logShown && (log = pluginLog(id)));
  }

  /// The control that was refused may be a screen away from the words about it. The middle: at an edge
  /// they would stand under the page's fade.
  const intoView = (el: HTMLElement) => el.scrollIntoView({ block: 'center' });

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

<div class="set-panel plug-top"><PluginHead {plugin} page /></div>

<!-- What the host refused: a switch, a permission, an address; a removal says it beside its own buttons. -->
{#if plugins.error && !removing}<div class="set-panel plug-card plug-problem" {@attach intoView}><ErrorLine text={plugins.error} /></div>{/if}

{#if plugin.problem}
  <div class="set-panel plug-card plug-problem"><ErrorLine text={plugin.problem} /></div>
{:else}
  {#if plugin.manifest.settings && on}
    <div class="set-group">{t('plugin.page_settings')}</div>
    <div class="set-panel plug-card"><PluginSettings {id} /></div>
  {/if}

  <div class="set-group">{t('plugin.may')}</div>
  <div class="set-panel plug-card plug-may">
    <ConsentLines of={plugin} {lines} flat />

    {#each plugin.manifest.permissions.filter((p) => p.optional) as ask (ask.name)}
      {@const given = !plugin.refused?.includes(ask.name)}
      <div class="plug-row middle">
        <div class="plug-value">{t(OPTIONAL[ask.name])}</div>
        <button class="switch" class:on={given} role="switch" aria-checked={given} aria-label={t(OPTIONAL[ask.name])} disabled={plugins.busy || !on} onclick={() => void setPluginPermission(plugin, ask.name, !given)}>
          <span class="switch-knob"></span>
        </button>
      </div>
    {/each}
  </div>

  <div class="set-group">{t('plugin.page_more')}</div>
  <div class="set-panel plug-card">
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

    {#if plugin.manifest.permissions.some((p) => p.name === 'player.open')}
      {@const shown = roomAnswer(id) === true}
      <div class="plug-row middle">
        <div class="plug-value">
          <div>{t('plugin.rooms')}</div>
          <div class="plug-hint">{t('plugin.rooms_hint')}</div>
        </div>
        <button class="switch" class:on={shown} role="switch" aria-checked={shown} aria-label={t('plugin.rooms')} onclick={() => setRoomAnswer(id, !shown)}>
          <span class="switch-knob"></span>
        </button>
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
  </div>
{/if}

{#if logShown}
  <pre class="plug-log" data-selectable>{log || t('plugin.log_empty')}</pre>
{/if}

{#if plugins.error && removing}<div class="set-panel plug-card plug-problem" {@attach intoView}><ErrorLine text={plugins.error} /></div>{/if}
<div class="plug-actions">
  {#if removing}
    <span class="plug-confirm">{t('plugin.remove_confirm')}</span>
    <button class="btn-danger" disabled={plugins.busy} onclick={() => void removePlugin(plugin)}>{t('plugin.remove')}</button>
    <button class="btn-outline btn-sm" onclick={() => (removing = false)}>{t('plugin.cancel')}</button>
  {:else}
    {#if ended && ended.reason !== 'stuck'}
      <button
        class="btn-outline btn-sm"
        onclick={() => {
          noteGesture(id);
          void manager.restart(id).catch(() => {});
        }}>{t('plugin.restart')}</button>
    {/if}
    {#if !plugin.problem}
      <button class="btn-outline btn-sm" aria-expanded={logShown} onclick={showLog}>{t('plugin.log')}</button>
      {#if logShown && log}
        <button class="btn-outline btn-sm" onclick={() => void copyLog()}>{t(copied ? 'plugin.log_copied' : 'plugin.copy_log')}</button>
      {/if}
    {/if}
    <span class="plug-space"></span>
    <button class="btn-outline btn-sm" onclick={() => (removing = true)}>{t('plugin.remove')}</button>
  {/if}
</div>

<style>
  /* The mark as far from the panel's top and bottom as from its left. */
  .plug-top {
    padding: 6px;
  }

  .plug-card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 16px;
  }

  /* The list is a card of its own in a consent sheet; here the panel is. */
  .plug-may > :global(.cl) {
    margin: 0;
    padding: 0;
    background: none;
  }

  .plug-problem {
    margin-top: 12px;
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
    margin: 12px 0 0;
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
    margin-top: 14px;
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
</style>
