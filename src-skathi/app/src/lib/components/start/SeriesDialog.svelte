<script lang="ts">
  /// The episodes of one series: what the history has of it and what lies
  /// beside the one the card opens.
  ///
  /// With the series found by the cover lookup, its title is the dialog's, each episode is called by
  /// its name there where the file's own says nothing, and the season's episodes not aired yet stand
  /// after the rest, as rows that cannot be opened. No still of an episode is shown, so nothing of
  /// one not watched yet is given away.
  import { folderEntries } from '$host/files';
  import { coverOfItem, seasonOf } from '$lib/covers/covers.svelte';
  import Dialog from '$lib/components/Dialog.svelte';
  import TmdbNote from '$lib/components/TmdbNote.svelte';
  import { formatTime } from '$lib/format';
  import { locale, t } from '$lib/i18n.svelte';
  import { episodeCode, episodeRows, groupTitle, type EpisodeRow, type RecentGroup } from '$lib/recents';
  import { isLocalFile } from '$lib/source';
  import Glyph from './Glyph.svelte';

  interface Props {
    group: RecentGroup;
    onOpen: (source: { id: string; path: string }) => void;
    onclose: () => void;
  }

  let { group, onOpen, onclose }: Props = $props();

  let folder = $state<string[]>([]);

  $effect(() => {
    const path = group.head.path;
    if (!isLocalFile(path) || group.missing) return;
    let live = true;
    void folderEntries({ path })
      .then((list) => {
        if (live) folder = list;
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  });

  const rows = $derived(episodeRows(group, folder));

  const cover = $derived(coverOfItem(group.head));
  const found = $derived(cover && !cover.ask && cover.kind === 'tv' ? cover : null);
  /// The episodes of the card's season, as the metadata service lists them.
  const season = $derived(found && group.episode ? seasonOf(found.scope, group.episode.season) : null);
  const names = $derived(new Map((season ?? []).map((e) => [e.n, e.name])));
  /// Episodes of that season not aired yet and not among the rows.
  const upcoming = $derived.by(() => {
    if (!season || !group.episode) return [];
    const d = new Date();
    const now = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const s = group.episode.season;
    const have = new Set(rows.filter((r) => r.episode.season === s).map((r) => r.episode.episode));
    return season.filter((e) => !have.has(e.n) && (!e.air || e.air > now)).map((e) => ({ ...e, season: s }));
  });

  function airDate(day: string): string {
    const d = new Date(`${day}T12:00:00`);
    return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function nameOf(row: EpisodeRow): string {
    if (row.name) return row.name;
    return group.episode && row.episode.season === group.episode.season ? (names.get(row.episode.episode) ?? '') : '';
  }

  function side(row: EpisodeRow): string {
    if (row.missing) return t('start.episodes_gone');
    if (!row.item || row.item.pos <= 0) return '';
    return row.item.dur > 0
      ? t('start.remaining', { time: formatTime(row.item.dur - row.item.pos) })
      : formatTime(row.item.pos);
  }
</script>

<Dialog title={groupTitle(group)} variant="link" {onclose}>
  <div class="eps">
    {#each rows as row (row.id)}
      <button class="ep" class:now={row.id === group.head.id} disabled={row.missing} onclick={() => onOpen(row)}>
        <span class="ep-mark" class:on={!!row.item && !row.missing}>
          <Glyph name={row.item && !row.missing ? 'play' : 'disk'} size={15} />
        </span>
        <span class="ep-code">{episodeCode(row.episode)}</span>
        <span class="ep-name">{nameOf(row)}</span>
        {#if row.item && row.item.dur > 0 && row.item.pos > 0}
          <span class="ep-bar"><span style="width: {Math.min(100, (row.item.pos / row.item.dur) * 100)}%"></span></span>
        {/if}
        <span class="ep-side">{side(row)}</span>
      </button>
    {/each}
    {#each upcoming as e (e.n)}
      <div class="ep future">
        <span class="ep-mark"><Glyph name="clock" size={15} /></span>
        <span class="ep-code">{episodeCode({ season: e.season, episode: e.n })}</span>
        <span class="ep-name">{e.name}</span>
        <span class="ep-side">{e.air ? t('covers.not_aired_on', { date: airDate(e.air) }) : t('covers.not_aired')}</span>
      </div>
    {/each}
  </div>
  <div class="ep-foot">
    <span class="ep-count">{t('start.episodes_count', { n: rows.length })}</span>
    {#if group.episode && !group.missing}
      <button class="primary" onclick={() => onOpen(group.head)}>
        {t('start.continue_code', { code: episodeCode(group.episode) })}
      </button>
    {/if}
  </div>
  {#if found}<TmdbNote />{/if}
</Dialog>

<style>
  .eps {
    display: flex;
    flex-direction: column;
  }

  .ep {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 34px;
    padding: 6px 10px;
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .ep:hover:not(:disabled) {
    background: var(--hover);
  }

  .ep.now {
    background: rgba(var(--accent-rgb), 0.13);
  }

  .ep:disabled {
    color: var(--fg3);
    cursor: default;
  }

  .ep.future {
    color: var(--fg3);
    cursor: default;
  }

  .ep-mark {
    flex: none;
    color: var(--fg3);
  }

  .ep-mark.on {
    color: var(--accent-text);
  }

  .ep-code {
    flex: none;
    width: 56px;
    color: var(--fg3);
  }

  .ep-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ep-bar {
    flex: none;
    width: 80px;
    height: 3px;
    border-radius: 2px;
    overflow: hidden;
    background: var(--fill-hi);
  }

  .ep-bar span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }

  .ep-side {
    flex: none;
    color: var(--fg3);
    font-size: 12.5px;
    white-space: nowrap;
  }

  .ep-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
  }

  .ep-count {
    flex: 1;
    min-width: 0;
    color: var(--fg3);
    font-size: 13px;
  }
</style>
