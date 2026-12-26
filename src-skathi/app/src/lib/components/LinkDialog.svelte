<script lang="ts">
  /// The "open a link" box: a URL, a magnet, a .torrent or a torrent RSS feed, plus the way in for a .torrent *file*,
  /// which a box that takes text cannot accept.
  import { openUrl } from '$host/app';
  import { managesYtdlp } from '$host/system';
  import Dialog from '$lib/components/Dialog.svelte';
  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import { isFeedLink } from '$lib/feed';
  import { clearField, pasteAnd } from '$lib/field-edit';
  import { displayName, readableLink } from '$lib/format';
  import { spin } from '$lib/loop';
  import { linkHost } from '$lib/recents';
  import { t } from '$lib/i18n.svelte';
  import { torrent } from '$lib/torrent.svelte';
  import { ytdlp } from '$lib/player.svelte';

  interface Props {
    /// The box's own state, owned by the page: a failed link reopens the dialog with the same text and an explanation.
    link: {
      value: string;
      failed: boolean;
      torrentError: string | null;
      torrentPage: string | null;
      recent: string[];
      titles: Record<string, string>;
      inputEl: HTMLInputElement | undefined;
    };
    /// The yt-dlp button's progress, owned by the page: the download outlives this dialog.
    ytdlpBusy: boolean;
    ytdlpPct: number | null;
    /// A feed is being read or one of its torrents fetched.
    feedBusy: boolean;
    onclose: () => void;
    /// Calls off the torrent being looked for; the box and its text stay.
    onCancel: () => void;
    onSubmit: (url?: string) => void;
    /// Puts it into the queue instead; null with nothing playing, where it would be the same as opening.
    onAdd: ((url: string) => void) | null;
    onForget: (url: string) => void;
    onPickTorrentFile: () => void;
    onFixYtdlp: () => void;
  }

  let { link, ytdlpBusy, ytdlpPct, feedBusy, onclose, onCancel, onSubmit, onAdd, onForget, onPickTorrentFile, onFixYtdlp }: Props = $props();

  const isMagnet = (url: string) => /^magnet:/i.test(url);
</script>

<Dialog title={t('link.title')} variant="link" {onclose}>
  <!-- The field's box is the row, and the input in it is bare and of a fixed height: Skathi draws an input 44px high by
       `min-height` and padding with its text up from the middle. -->
  <div class="link-field">
    <Glyph name="link" size={17} />
  <input
    class="link-bare"
    type="text"
    spellcheck="false"
    autocapitalize="off"
    autocorrect="off"
    placeholder={t('link.placeholder')}
    bind:this={link.inputEl}
    bind:value={link.value}
    {@attach pasteAnd(() => ({ label: t('link.paste_open'), off: torrent.resolving || feedBusy, run: onSubmit }))}
    onkeydown={(e) => {
      // From inside the field, where the window-level handler never sees them.
      if (e.key === 'Enter') { e.preventDefault(); onSubmit(); }
      if (e.key === 'Escape') { e.preventDefault(); onclose(); }
      e.stopPropagation();
    }}
  />
  {#if link.value}
    <button class="iconbtn sm link-clear" data-tip={t('field.clear')} aria-label={t('field.clear')} onclick={() => clearField(link.inputEl)}>
      <Glyph name="cross" size={14} />
    </button>
  {/if}
  </div>
  <!-- Resolving a magnet is a DHT lookup, routinely ten seconds and occasionally a minute: the dialog stays up and says
       what it is waiting for. A feed read comes first in time. -->
  {#if feedBusy}
    <div class="link-progress">
      <span class="loading-spin" {@attach spin}></span>
      <span>{t('feed.reading')}</span>
    </div>
  {:else if torrent.resolving}
    <div class="link-progress">
      <span class="loading-spin" {@attach spin}></span>
      <span>{t('torrent.resolving')}</span>
      {#if torrent.resolvingOpen}
        <button class="btn-outline btn-sm link-cancel" onclick={onCancel}>{t('torrent.resolve_cancel')}</button>
      {/if}
    </div>
    <div class="setting-hint">{t('torrent.resolving_hint')}</div>
  {:else if link.torrentError}
    <ErrorLine text={link.torrentError} />
    {#if link.torrentPage}
      {@const page = link.torrentPage}
      <div class="link-page">
        <button class="btn-outline btn-sm" data-tip={page} onclick={() => void openUrl(page).catch(() => {})}>
          <Glyph name="external" />{t('torrent.open_page')}
        </button>
      </div>
    {/if}
  {:else if link.failed}
    <ErrorLine
      text={t(!managesYtdlp ? 'link.failed_here' : ytdlp.present ? 'link.failed_stale' : 'link.failed_missing')}
    />
  {:else if isFeedLink(link.value)}
    <!-- Said as soon as the link is recognized: "Open" will remember the feed and watch it. -->
    <div class="setting-hint">{t('link.feed_tip')}</div>
  {:else}
    <div class="setting-hint">{t(ytdlp.present ? 'link.hint_ytdlp' : 'link.hint_plain')}</div>
  {/if}
  {#if link.recent.length && !link.value.trim()}
    <div class="menu-title link-recent-title">{t('link.recent')}</div>
    <div class="link-recent">
      {#each link.recent as url (url)}
        <!-- Every ancestor between the ellipsized name and the dialog's fixed width needs `min-width: 0`, or the row grows to
             the name instead. -->
        <div class="link-recent-row">
          <button
            class="link-recent-item"
            data-tip={readableLink(url)}
            onclick={() => onSubmit(url)}
          >
            <span class="link-tile"><Glyph name={isMagnet(url) ? 'magnet' : 'link'} size={17} /></span>
            <span class="link-recent-text">
              <span class="link-recent-name">{link.titles[url] ?? displayName(url)}</span>
              <span class="link-recent-host">{isMagnet(url) ? 'magnet' : linkHost(url)}</span>
            </span>
          </button>
          <button
            class="iconbtn sm link-recent-forget"
            data-tip={t('link.forget')}
            aria-label={t('link.forget')}
            onclick={() => onForget(url)}
          >
            <Glyph name="cross" size={14} />
          </button>
        </div>
      {/each}
      <ScrollFade />
    </div>
  {/if}
  {#snippet footer()}
    <!-- At the left, away from the primary action: the other route, not a variant of this one. Its tooltip names
         dropping, which nothing else on screen reveals. -->
    <button
      class="btn-outline"
      data-tip={t('link.torrent_file_tip')}
      disabled={torrent.resolving || feedBusy}
      onclick={onPickTorrentFile}
    >
      <Glyph name="file" />{t('link.torrent_file')}
    </button>
    <span class="dlg-space"></span>
    <!-- Offered only for the copy we installed: someone else's yt-dlp is their package manager's to update. -->
    {#if managesYtdlp && (!ytdlp.present || (link.failed && ytdlp.managed))}
      <!-- The progress is the button's own fill: a 36 MB download over a slow link would otherwise look hung. -->
      <button
        class="btn-outline"
        class:progressing={ytdlpPct !== null}
        style="--pct: {ytdlpPct ?? 0}%"
        disabled={ytdlpBusy}
        onclick={onFixYtdlp}
      >
        {ytdlpBusy
          ? ytdlpPct !== null
            ? t('link.ytdlp_pct', { percent: ytdlpPct })
            : t('link.ytdlp_working')
          : t(ytdlp.present ? 'link.ytdlp_update' : 'link.ytdlp_install')}
      </button>
    {/if}
    {#if onAdd}
      <button
        class="btn-outline"
        data-tip={t('link.add_tip')}
        disabled={!link.value.trim() || isFeedLink(link.value) || torrent.resolving || feedBusy}
        onclick={() => onAdd(link.value)}
      >{t('queue.add')}</button>
    {/if}
    <button
      class="primary"
      disabled={!link.value.trim() || torrent.resolving || feedBusy}
      onclick={() => onSubmit()}
    >{t('link.open')}</button>
  {/snippet}
</Dialog>

<style>
  .link-field {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    margin: 2px 0 8px;
    padding: 0 12px 0 13px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
  }

  .link-field:focus-within {
    border-color: var(--accent-hi);
  }

  .link-field > :global(.glyph) {
    flex: none;
    color: var(--fg3);
    pointer-events: none;
  }

  .link-bare {
    flex: 1;
    min-width: 0;
    height: 26px;
    color: var(--fg);
    font-size: 15px;
  }

  .link-bare:focus-visible {
    outline: none;
  }

  /* As far from the field's right edge as from its top and bottom: 42 inside the border, 28 high. */
  .link-clear {
    margin-right: -5px;
  }

  .link-recent-title {
    padding: 14px 0 4px;
  }

  /* Shown only while the field is empty. */
  .link-recent {
    display: flex;
    flex-direction: column;
    margin: 0 -8px;
  }

  .link-recent-row {
    display: flex;
    align-items: center;
    /* See the markup: cleared on every ancestor of the name. */
    min-width: 0;
    padding-right: 6px;
    border-radius: var(--r1);
  }

  .link-recent-row:hover {
    background: var(--hover);
  }

  .link-recent-item {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 8px;
    border-radius: var(--r1);
    text-align: left;
    cursor: pointer;
  }

  .link-tile {
    flex: none;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg2);
  }

  .link-recent-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .link-recent-name,
  .link-recent-host {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .link-recent-name {
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
  }

  .link-recent-host {
    color: var(--fg3);
    font-size: 12.5px;
  }

  /* Never faded in: a 1.4px stroke taken off full opacity is re-rasterized and twitches (WKWebView). The strengths are
     color. */
  .link-recent-forget {
    color: var(--fg3);
  }

  .link-progress {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 2px;
    color: var(--fg);
    font-size: 13px;
  }

  .link-page {
    display: flex;
    margin-top: 10px;
  }

  .link-cancel {
    margin-left: auto;
  }

  /* The hint's own 5px glues it to the line above, which here is a live status rather than a label. */
  .link-progress + .setting-hint {
    margin-top: 11px;
  }
</style>
