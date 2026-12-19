<script lang="ts">
  /// The questions of a plugin link (`plugins/link-install.svelte.ts`): "A link asks to install a
  /// plugin", put before anything is downloaded, and what became of it when it did not end in the
  /// consent sheet; and developer mode's, about a folder `fp-plugin dev` offers (`dev-mode.svelte.ts`).
  ///
  /// **Neither answer is the default button**, as in `PluginAskDialog`: a page can fire the link without a
  /// click, and a keystroke meant for something else must not be the yes.
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import PluginCard from '$lib/components/plugins/PluginCard.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { t } from '$lib/i18n.svelte';
  import { hostOf } from '$lib/plugins/link-install.svelte';
  import type { PluginAsk } from '$lib/plugins/runtime.svelte';

  interface Props {
    ask: Extract<PluginAsk, { kind: 'link' | 'notice' | 'dev' }>;
    onAnswer: (yes: boolean) => void;
  }

  let { ask, onAnswer }: Props = $props();

  const link = $derived(ask.kind === 'link' ? ask.link : null);
  /// The catalog card scrolls with the body; its name goes in the title, which does not. A `?url=`
  /// question names no plugin: only its host, and a `?github=` one its repository, inside.
  const card = $derived(ask.kind === 'link' && ask.link.kind === 'catalog' ? ask.card : null);
  const title = $derived(card ? t('plugin.link_catalog_title', { name: card.name }) : t('plugin.link_title'));
</script>

{#if link}
  <Dialog {title} variant="link" onclose={() => onAnswer(false)}>
    {#if card}
      <!-- The signed index's card: the one server asked was the site. -->
      <PluginCard {card} badge="listed" />
    {:else if link.kind === 'catalog'}
      <div class="ask-body">{t('plugin.link_catalog', { id: link.id, app: APP_NAME })}</div>
    {:else}
      <!-- Only the host, or the repository, which is GitHub's: a name or a path in the link is anybody's to write. -->
      <div class="ask-body">{link.kind === 'github' ? t('plugin.link_github', { repository: link.repository }) : t('plugin.link_url', { host: hostOf(link.url) })}</div>
      <div class="note wait"><Glyph name="warn" />{t('plugin.link_unreviewed', { app: APP_NAME })}</div>
    {/if}
    <div class="ask-body ask-last">{t('plugin.link_nothing_yet')}</div>
    {#snippet footer()}
      <button class="btn-fill" onclick={() => onAnswer(false)}>{t('plugin.cancel')}</button>
      <span class="dlg-space"></span>
      <button class="btn-outline" onclick={() => onAnswer(true)}>{t('plugin.link_look')}</button>
    {/snippet}
  </Dialog>
{:else if ask.kind === 'dev'}
  <!-- Written by a program on this machine, not by a page: still a yes only at a press. -->
  <Dialog title={t('plugin.dev_ask_title', { id: ask.id })} variant="link" onclose={() => onAnswer(false)}>
    <div class="ask-body" data-selectable>{t('plugin.dev_ask_body', { path: ask.path })}</div>
    <div class="note wait"><Glyph name="warn" />{t('plugin.dev_ask_warn')}</div>
    {#snippet footer()}
      <button class="btn-fill" onclick={() => onAnswer(false)}>{t('plugin.cancel')}</button>
      <span class="dlg-space"></span>
      <button class="btn-outline" onclick={() => onAnswer(true)}>{t('plugin.dev_ask_run')}</button>
    {/snippet}
  </Dialog>
{:else if ask.kind === 'notice'}
  <Dialog title={t('plugin.link_failed_title')} variant="link" onclose={() => onAnswer(false)}>
    <div class="ask-body ask-last" data-selectable>{ask.message}</div>
    {#snippet footer()}
      <span class="dlg-space"></span>
      <button class="btn-outline" onclick={() => onAnswer(false)}>{t('plugin.close')}</button>
    {/snippet}
  </Dialog>
{/if}

<style>
  .ask-body {
    margin-bottom: 12px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
    /* A repository's name may be a hundred letters without a place to break: its end tells two apart. */
    overflow-wrap: anywhere;
  }

  .note {
    margin-bottom: 12px;
  }

  .ask-body.ask-last {
    margin-bottom: 0;
    color: var(--fg3);
    font-size: 12.5px;
  }
</style>
