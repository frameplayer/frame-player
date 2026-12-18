<script lang="ts">
  /// A plugin as it is shown before it is installed (`plugins/card.ts`): its glyph, its name, its
  /// version and category, its author with a picture, its description, the servers it reaches, and
  /// where it comes from. The same card on a catalog link's first question (from the signed index,
  /// before anything is downloaded) and on the consent sheet (from the package).
  ///
  /// Every word but the plugin's name, description and author is the player's.
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { joinList, t, type MessageKey } from '$lib/i18n.svelte';
  import type { Category, PluginCard } from '$lib/plugins/card';

  interface Props {
    card: PluginCard;
    /// `listed`: the signed index lists it (before a download); `catalog`: these files are the ones it
    /// lists; `link`: downloaded from `host`, nobody reviewed it.
    badge?: 'listed' | 'catalog' | 'link' | null;
    host?: string;
    /// The servers, where nothing else on the sheet names them (the consent lines do).
    hosts?: boolean;
  }

  let { card, badge = null, host = '', hosts = true }: Props = $props();

  const CATEGORY: Record<Category, MessageKey> = {
    'own-server': 'plugin.category_own_server',
    'official-api': 'plugin.category_official_api',
    'public-domain': 'plugin.category_public_domain',
    'open-licence': 'plugin.category_open_licence',
    tool: 'plugin.category_tool',
  };

  /// The picture the host checked by its hash, as a picture of this page's own, given back when the
  /// card goes.
  let avatar = $state<string | null>(null);
  $effect(() => {
    const a = card.avatar;
    if (!a || typeof URL.createObjectURL !== 'function') {
      avatar = null;
      return;
    }
    let url: string;
    try {
      const bytes = Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: a.mime }));
    } catch {
      avatar = null;
      return;
    }
    avatar = url;
    return () => URL.revokeObjectURL(url);
  });
</script>

<div class="pcard">
  <div class="pcard-head">
    <span class="pcard-mark"><Glyph name="grid" size={22} path={card.glyph} /></span>
    <div class="pcard-title">
      <div class="pcard-name">{card.name}</div>
      <div class="pcard-meta">
        <span>{t('plugin.version', { version: card.version })}</span>
        {#if card.category}<span>{t(CATEGORY[card.category])}</span>{/if}
      </div>
    </div>
  </div>
  {#if card.author}
    <div class="pcard-author">
      {#if avatar}<img src={avatar} alt="" width="18" height="18" />{/if}
      <span>{t('plugin.author', { author: card.author })}</span>
    </div>
  {/if}
  {#if card.description}<div class="pcard-desc">{card.description}</div>{/if}
  {#if hosts}
    <div class="pcard-hosts" data-selectable>
      {#if card.hosts.length}<div>{t('plugin.card_hosts', { hosts: joinList(card.hosts) })}</div>{/if}
      {#if card.userHosts}<div>{t('plugin.card_user_hosts')}</div>{/if}
      {#if card.mediaHosts.length}<div>{t('plugin.card_media', { hosts: joinList(card.mediaHosts) })}</div>{/if}
      {#if !card.hosts.length && !card.userHosts && !card.mediaHosts.length}<div>{t('plugin.card_no_hosts')}</div>{/if}
    </div>
  {/if}
  {#if badge === 'listed'}
    <div class="note ok pcard-from"><Glyph name="check" />{t('plugin.in_catalog', { app: APP_NAME })}</div>
  {:else if badge === 'catalog'}
    <div class="note ok pcard-from"><Glyph name="check" />{t('plugin.from_catalog', { app: APP_NAME })}</div>
  {:else if badge === 'link'}
    <div class="note wait pcard-from"><Glyph name="warn" /><span>{t('plugin.from_link', { host })}</span></div>
  {/if}
</div>

<style>
  .pcard {
    margin-bottom: 12px;
  }

  .pcard-head {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .pcard-mark {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 42px;
    height: 42px;
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg);
  }

  .pcard-title {
    min-width: 0;
  }

  .pcard-name {
    color: var(--fg);
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .pcard-meta {
    display: flex;
    flex-wrap: wrap;
    column-gap: 10px;
    margin-top: 2px;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .pcard-author {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-top: 10px;
    color: var(--fg2);
    font-size: 12.5px;
  }

  .pcard-author img {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    object-fit: cover;
  }

  .pcard-desc {
    margin-top: 10px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .pcard-hosts {
    margin-top: 10px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .pcard-from {
    margin-top: 12px;
  }
</style>
