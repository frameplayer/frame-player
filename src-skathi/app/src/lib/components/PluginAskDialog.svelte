<script lang="ts">
  /// A question about a plugin that only the viewer can answer: install this package, switch on
  /// these files, let this plugin reach this address.
  ///
  /// **Every word here is the player's.** The plugin supplies its name, its author and the
  /// addresses, shown as what they are; the sentences around them, and what is said about the
  /// risk, come from the dictionaries, so a plugin cannot word its own consent.
  ///
  /// **Neither answer is the default button**, as with the VPN question: one of them lets
  /// somebody else's code run or talk to a server, and a keystroke meant for something else must
  /// not give that.
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { locale, t } from '$lib/i18n.svelte';
  import { addedHosts, wordsOf } from '$lib/plugins/api';
  import type { PluginAsk } from '$lib/plugins/runtime.svelte';

  interface Props {
    ask: PluginAsk;
    onAnswer: (yes: boolean) => void;
  }

  let { ask, onAnswer }: Props = $props();

  const plugin = $derived(ask.kind === 'install' ? ask.inspection.plugin : ask.plugin);
  const installed = $derived(ask.kind === 'install' ? ask.inspection.installed : null);
  const name = $derived(wordsOf(plugin, locale()).name);
  /// An update is asked about what it adds; a first installation, and files nobody agreed to, about everything.
  const asks = $derived(ask.kind === 'install' ? addedHosts(installed, plugin) : { hosts: plugin.hosts, userHosts: plugin.userHosts });
  const title = $derived(
    ask.kind === 'origin'
      ? t('plugin.ask_origin_title', { name })
      : ask.kind === 'enable'
        ? t('plugin.ask_enable_title', { name })
        : installed
          ? t('plugin.ask_update_title', { name })
          : t('plugin.ask_install_title', { name }),
  );
  const yes = $derived(
    ask.kind === 'origin' ? t('plugin.ask_allow') : ask.kind === 'enable' ? t('plugin.ask_enable') : installed ? t('plugin.ask_update') : t('plugin.ask_install'),
  );
</script>

<Dialog {title} variant="link" onclose={() => onAnswer(false)}>
  {#if ask.kind === 'origin'}
    <div class="ask-address" data-selectable>{ask.origin}</div>
    <div class="ask-body">{t('plugin.ask_origin_body')}</div>
    {#if ask.origin.startsWith('http://')}
      <div class="note wait"><Glyph name="warn" />{t('plugin.ask_origin_http')}</div>
    {/if}
  {:else}
    <div class="ask-facts">
      <span>{installed ? t('plugin.ask_versions', { from: installed.version, to: plugin.version }) : t('plugin.version', { version: plugin.version })}</span>
      {#if plugin.author}<span>{t('plugin.author', { author: plugin.author })}</span>{/if}
    </div>
    <div class="ask-body">{t('plugin.ask_code', { app: APP_NAME })}</div>
    {#if asks.hosts.length}
      <div class="ask-head">{t(installed ? 'plugin.ask_hosts_new' : 'plugin.ask_hosts')}</div>
      <ul class="ask-hosts">
        {#each asks.hosts as host (host)}<li data-selectable>{host}</li>{/each}
      </ul>
    {/if}
    {#if asks.userHosts}
      <div class="ask-body">{t('plugin.ask_user_hosts')}</div>
    {/if}
    {#if !plugin.hosts.length && !plugin.userHosts}
      <div class="ask-body">{t('plugin.ask_no_network')}</div>
    {/if}
    {#if ask.kind === 'install' && !installed}
      <div class="ask-body quiet">{t('plugin.ask_installed_off')}</div>
    {/if}
  {/if}
  {#snippet footer()}
    <button class="btn-fill" onclick={() => onAnswer(false)}>{t('plugin.cancel')}</button>
    <span class="dlg-space"></span>
    <button class="btn-outline" onclick={() => onAnswer(true)}>{yes}</button>
  {/snippet}
</Dialog>

<style>
  .ask-facts {
    display: flex;
    flex-wrap: wrap;
    column-gap: 14px;
    margin-bottom: 10px;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .ask-body {
    margin-bottom: 12px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
  }

  .ask-body.quiet {
    margin-bottom: 0;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .ask-head {
    margin-bottom: 6px;
    color: var(--fg);
    font-size: 13.5px;
  }

  .ask-hosts {
    margin: 0 0 12px;
    padding: 8px 12px;
    list-style: none;
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg);
    font-size: 13px;
    line-height: 1.6;
  }

  .ask-address {
    margin-bottom: 12px;
    padding: 9px 12px;
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg);
    font-size: 14px;
    overflow-wrap: anywhere;
  }
</style>
