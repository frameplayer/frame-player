<script lang="ts">
  /// Point a remembered torrent at its replacement magnet. It leads with the *reason*: BitTorrent cannot add a file to a
  /// torrent, which is why the player cannot do this by itself.
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { displayName } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import type { RememberedTorrent } from '$lib/torrent.svelte';

  interface Props {
    known: RememberedTorrent;
    /// The link box recognized a pasted magnet as this torrent's successor; the viewer did not ask to update it.
    suggested: boolean;
    /// The feed item a suggestion came from, when a feed found it.
    feedItem: string | null;
    /// Not an error: a pasted feed was attached and had nothing newer yet.
    note: string | null;
    busy: boolean;
    error: string | null;
    value: string;
    onValue: (v: string) => void;
    onclose: () => void;
    onSubmit: () => void;
    onOpenAsNew: (magnet: string) => void;
  }

  let {
    known,
    suggested,
    feedItem,
    note,
    busy,
    error,
    value,
    onValue,
    onclose,
    onSubmit,
    onOpenAsNew,
  }: Props = $props();

  let inputEl = $state<HTMLInputElement | undefined>();

  // Selected and not only focused: typing replaces a suggested magnet the viewer disagrees with.
  $effect(() => {
    inputEl?.focus();
    inputEl?.select();
  });
</script>


<Dialog
  title={t('torrent.update')}
  variant="link"
  sub={known.name ?? displayName(known.magnet)}
  closeDisabled={busy}
  {onclose}
>
  <div class="upd-why">
    {feedItem
      ? t('torrent.update_feed_found', { name: known.name ?? displayName(known.magnet), item: feedItem })
      : suggested
        ? t('torrent.update_suggested', { name: known.name ?? displayName(known.magnet) })
        : t('torrent.update_why')}
  </div>
  <input
    bind:this={inputEl}
    class="link-input"
    type="text"
    spellcheck="false"
    autocapitalize="off"
    autocorrect="off"
    placeholder={t('torrent.update_placeholder')}
    disabled={busy}
    {value}
    oninput={(e) => onValue(e.currentTarget.value)}
    onkeydown={(e) => {
      if (e.key === 'Enter') { e.preventDefault(); onSubmit(); }
      if (e.key === 'Escape') { e.preventDefault(); onclose(); }
      e.stopPropagation();
    }}
  />
  {#if error}
    <div class="note bad" role="alert"><Glyph name="warn" />{error}</div>
  {:else if note}
    <div class="note wait"><Glyph name="clock" />{note}</div>
  {:else}
    <div class="note ok"><Glyph name="check" />{t('torrent.update_keeps')}</div>
  {/if}
  {#snippet footer()}
    <!-- The way out for a link that only LOOKS like an update (`findSupersededTorrent` guesses). Not for a feed's own find:
         the stem match already ruled out a different release that looks alike. -->
    {#if suggested && !feedItem}
      <button
        class="btn-outline"
        disabled={busy}
        onclick={() => {
          const magnet = value.trim();
          onclose();
          onOpenAsNew(magnet);
        }}
      >
        {t('torrent.update_as_new')}
      </button>
    {/if}
    <span class="dlg-space"></span>
    <button
      class="primary"
      disabled={!value.trim() || busy}
      onclick={() => onSubmit()}
    >
      {busy ? t('torrent.resolving') : t('torrent.update_go')}
    </button>
  {/snippet}
</Dialog>

<style>
  .upd-why {
    margin-bottom: 8px;
    color: var(--fg2);
    font-size: 13px;
    line-height: 1.45;
  }
</style>
