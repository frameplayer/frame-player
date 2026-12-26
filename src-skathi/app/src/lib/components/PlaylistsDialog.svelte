<script lang="ts">
  /// The saved playlists: open one, rename it, delete it. Made in the queue's panel ("Save as playlist…").
  ///
  /// Deleting asks once more in the same place: a list put together by hand is nowhere else, and there is no way back.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import { player } from '$lib/player.svelte';
  import { playlist } from '$lib/playlist.svelte';
  import { refusedByRoom } from '$lib/playback.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { MAX_NAME } from '$lib/queue-items';
  import { playPlaylist } from '$lib/queue-mix.svelte';
  import { type LeftPlaylist, deletePlaylist, refreshPlaylists, renamePlaylist, savedPlaylists } from '$lib/saved-playlists.svelte';
  import { tick } from 'svelte';

  let { onclose }: { onclose: () => void } = $props();

  // Another window may have saved one since it was read last. A task later: an effect of its own must not run again for it.
  setTimeout(refreshPlaylists);
  const lists = $derived(savedPlaylists());

  let renaming = $state<{ id: string; name: string } | null>(null);
  let field = $state<HTMLInputElement | undefined>();
  /// The list whose deletion is being asked about.
  let sure = $state<string | null>(null);

  function open(list: LeftPlaylist) {
    if (refusedByRoom()) return;
    onclose();
    void playPlaylist(list.id);
  }

  function rename(list: LeftPlaylist) {
    sure = null;
    renaming = { id: list.id, name: list.name };
    void tick().then(() => field?.select());
  }

  /// Refused, the storage being full: said, and the name typed stays in its field.
  function commit() {
    if (!renaming) return;
    if (renamePlaylist(renaming.id, renaming.name)) renaming = null;
    else showOsd(t('playlists.not_saved'));
  }

  function remove(id: string) {
    if (deletePlaylist(id)) sure = null;
    else showOsd(t('playlists.not_saved'));
  }

  function onKey(e: KeyboardEvent) {
    // Tab goes round the dialog, which sees to that itself.
    if (e.key === 'Tab') return;
    e.stopPropagation();
    // The Enter and the Escape of an input method are its own.
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      renaming = null;
    }
  }

  /// Of a film that is open: the queue's list outlives it on the way back to the start screen.
  const plays = (list: LeftPlaylist) => player.hasFile && playlist.list === list.id;

  const about = (list: LeftPlaylist) =>
    [
      t('playlists.count', { n: list.items.length }),
      plays(list) ? t('playlists.playing') : list.at > 0 ? t('playlists.place', { n: list.at + 1, total: list.items.length }) : null,
    ];
</script>

<Dialog title={t('playlists.title')} variant="link" {onclose}>
  {#if lists.length}
    <div class="pl-list">
      {#each lists as list (list.id)}
        <div class="pl-row" class:on={plays(list)}>
          {#if renaming?.id === list.id}
            <span class="pl-tile"><Glyph name="queue" size={17} /></span>
            <input
              class="pl-field"
              type="text"
              spellcheck="false"
              autocomplete="off"
              maxlength={MAX_NAME}
              aria-label={t('queue.name')}
              bind:this={field}
              bind:value={renaming.name}
              onkeydown={onKey}
              onblur={commit}
            />
          {:else}
            <button class="pl-open" onclick={() => open(list)}>
              <span class="pl-tile"><Glyph name="queue" size={17} /></span>
              <span class="pl-text">
                <span class="pl-name">{list.name}</span>
                <span class="pl-about"><Parts line={about(list)} /></span>
              </span>
            </button>
            {#if sure === list.id}
              <button class="btn-danger btn-sm" onclick={() => remove(list.id)}>{t('playlists.delete_sure')}</button>
              <button class="iconbtn sm" data-tip={t('subs.cancel')} aria-label={t('subs.cancel')} onclick={() => (sure = null)}><Glyph name="cross" size={14} /></button>
            {:else}
              <button class="iconbtn sm" data-tip={t('playlists.rename')} aria-label={t('playlists.rename')} onclick={() => rename(list)}><Glyph name="pencil" size={15} /></button>
              <button class="iconbtn sm" data-tip={t('playlists.delete')} aria-label={t('playlists.delete')} onclick={() => (sure = list.id)}><Glyph name="trash" size={15} /></button>
            {/if}
          {/if}
        </div>
      {/each}
    </div>
    <div class="note">{t('playlists.note')}</div>
  {:else}
    <div class="note">{t('playlists.empty')}</div>
  {/if}
</Dialog>

<style>
  .pl-list {
    display: flex;
    flex-direction: column;
    margin: 0 -8px 8px;
  }

  .pl-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    min-height: 50px;
    padding-right: 6px;
    border-radius: var(--r1);
  }

  .pl-row:hover {
    background: var(--hover);
  }

  .pl-row > .pl-tile {
    margin: 0 8px;
  }

  .pl-open {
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

  .pl-tile {
    flex: none;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg2);
  }

  .pl-row.on .pl-tile {
    color: var(--accent-hi);
  }

  .pl-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .pl-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
  }

  .pl-about {
    min-width: 0;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .pl-field {
    flex: 1;
    min-width: 0;
    height: 34px;
    padding: 0 10px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg);
    font-size: 13px;
  }

  .pl-field:focus-visible {
    outline: none;
    border-color: var(--accent-hi);
  }
</style>
