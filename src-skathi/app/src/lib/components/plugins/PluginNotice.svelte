<script lang="ts">
  /// Why a plugin's film did not open, and the way out: the start screen's "removed, undo" plate, also over a film.
  /// The words are the player's; of the plugin's own there is its name alone.
  import { locale, t } from '$lib/i18n.svelte';
  import { openPluginSettings } from '$lib/overlays.svelte';
  import { dropPluginNotice, keepPluginNotice, type PluginNotice } from '$lib/plugins/notice.svelte';
  import { pluginById } from '$lib/plugins/runtime.svelte';
  import { openPluginSection } from '$lib/plugins/section.svelte';
  import { pluginName } from '$lib/plugins/words';
  import { exitMini, mini } from '$lib/window-prefs.svelte';

  interface Props {
    notice: PluginNotice;
    /// Over a film: above the bar, and above what stands on it.
    film: boolean;
  }

  let { notice, film }: Props = $props();

  const LABEL = { settings: 'plugin.do_settings', retry: 'plugin.retry', section: 'plugin.do_section' } as const;
  const plugin = $derived(pluginById(notice.plugin));

  async function act() {
    const { action, retry } = notice;
    const id = notice.plugin;
    dropPluginNotice();
    if (action.kind === 'retry') return retry();
    if (action.kind === 'settings') return openPluginSettings(id);
    // A section has no room in the mini player.
    if (mini.on) await exitMini();
    openPluginSection(id, action.section, action.route);
  }
</script>

{#if plugin}
  <!-- The guard of the skip button: a press here is not one on the picture. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="pn"
    class:film
    onclick={(e) => e.stopPropagation()}
    ondblclick={(e) => e.stopPropagation()}
    onpointerenter={() => keepPluginNotice('pointer', true)}
    onpointerleave={() => keepPluginNotice('pointer', false)}
    onfocusin={() => keepPluginNotice('focus', true)}
    onfocusout={() => keepPluginNotice('focus', false)}
  >
    <span class="pn-text" role="status">{t(notice.words, { name: pluginName(plugin, locale()) })}</span>
    <button class="btn-fill pn-btn" onclick={() => void act()}>{t(LABEL[notice.action.kind])}</button>
  </div>
{/if}

<style>
  /* As `.undo` in StartScreen.svelte; a sentence here may take two lines. */
  .pn {
    position: fixed;
    left: 50%;
    bottom: 20px;
    z-index: 30;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 14px;
    width: max-content;
    max-width: min(560px, calc(var(--win-w) - 40px));
    padding: 8px 8px 8px 16px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 13.5px;
    line-height: 18px;
    cursor: default;
  }

  /* 10px over the skip button's row (44px), which stands 10px over the bar. */
  .pn.film {
    bottom: calc(var(--bar-reach, 0px) + 64px);
  }

  .pn-text {
    min-width: 0;
  }

  .pn-btn {
    flex: none;
    min-height: 30px;
    padding: 4px 12px;
    font-size: 13px;
  }
</style>
