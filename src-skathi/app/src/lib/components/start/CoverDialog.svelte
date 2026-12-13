<script lang="ts">
  /// "Find a cover…": the viewer names the film or the series a card is, when the lookup found nothing
  /// or found the wrong thing. Each answer says its length against the file's, so two films of one
  /// name are told apart by what is on the disk rather than by their posters. What the viewer picks
  /// is kept as certain and never asked about again.
  ///
  /// The search goes through the same gate as the lookup: nothing is sent for a file in an excluded
  /// folder, nor while the switch is off.
  import type { CoverDetails } from '$host/catalog';
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import TmdbNote from '$lib/components/TmdbNote.svelte';
  import { posterAt } from '$lib/catalog.svelte';
  import { pickCover, searchManually, type Subject } from '$lib/covers/covers.svelte';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import type { RecentItem } from '$lib/recents';
  import Glyph from './Glyph.svelte';

  interface Props {
    subject: Subject;
    /// The card's file, when the card is a file of the history; null for a torrent.
    item: Pick<RecentItem, 'id' | 'path' | 'dur'> | null;
    onclose: () => void;
  }

  let { subject, item, onclose }: Props = $props();

  // The dialog is opened for one card and closed with it: its first values are all it needs.
  // svelte-ignore state_referenced_locally
  let text = $state(subject.parsed?.title || subject.origin?.title || '');
  // svelte-ignore state_referenced_locally
  let kind = $state<'movie' | 'tv'>(subject.parsed?.tv ? 'tv' : 'movie');
  let results = $state<CoverDetails[] | null>(null);
  let busy = $state(false);
  let failed = $state(false);
  let seq = 0;

  async function run() {
    const q = text.trim();
    if (!q) return;
    const mine = ++seq;
    busy = true;
    failed = false;
    try {
      const found = await searchManually(subject, kind, q);
      if (mine === seq) results = found;
    } catch {
      if (mine === seq) {
        results = null;
        failed = true;
      }
    } finally {
      if (mine === seq) busy = false;
    }
  }

  async function choose(c: CoverDetails) {
    const season = c.kind === 'tv' ? (subject.parsed?.season ?? 1) : null;
    onclose();
    await pickCover(item, subject.scope, subject.source, c, season);
  }

  /// The answer's length against the file's: a film by its runtime, a series by its season.
  function lengthOf(c: CoverDetails): string[] {
    const fileMin = subject.dur > 0 ? Math.round(subject.dur / 60) : 0;
    const runtime = c.kind === 'tv' ? c.episode_runtime : c.runtime;
    const parts: string[] = [];
    if (c.kind === 'tv') {
      if (c.year) parts.push(t('covers.series_year', { year: c.year }));
      if (c.season != null && c.episodes?.length) parts.push(t('covers.season_eps', { season: c.season, n: c.episodes.length }));
    }
    if (runtime && runtime > 0) {
      if (!fileMin) parts.push(t('covers.minutes', { minutes: runtime }));
      else {
        const diff = fileMin - runtime;
        const near = Math.max(3, runtime * 0.05);
        if (Math.abs(diff) <= near) parts.push(t('covers.fits', { minutes: runtime }));
        else if (diff > 0) parts.push(t('covers.longer', { minutes: runtime, diff }));
        else parts.push(t('covers.shorter', { minutes: runtime, diff: -diff }));
      }
    }
    return parts;
  }

  const thumbPx = $derived(Math.round(46 * (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1)));
</script>

<Dialog title={t('covers.dialog_title')} variant="link" {onclose}>
  <div class="cover-field">
    <Glyph name="search" size={17} />
    <input
      class="cover-bare"
      type="text"
      spellcheck="false"
      autocapitalize="off"
      autocorrect="off"
      placeholder={t('covers.dialog_label')}
      aria-label={t('covers.dialog_label')}
      bind:value={text}
      onkeydown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void run();
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          onclose();
        }
        e.stopPropagation();
      }}
    />
  </div>
  <div class="segmented" role="radiogroup">
    {#each [['movie', t('covers.film')], ['tv', t('covers.series')]] as const as [value, label] (value)}
      <button
        class="segopt"
        class:sel={kind === value}
        role="radio"
        aria-checked={kind === value}
        onclick={() => {
          if (kind === value) return;
          kind = value;
          // A search under way is for the other kind: its answer is let go (`seq`) and this one asked.
          if (results || busy) void run();
        }}>{label}</button
      >
    {/each}
  </div>
  {#if busy}
    <div class="cover-state"><span class="loading-spin" {@attach spin}></span><span>{t('covers.searching')}</span></div>
  {:else if failed}
    <div class="cover-state">{t('covers.failed')}</div>
  {:else if results && !results.length}
    <div class="cover-state">{t('covers.nothing')}</div>
  {:else if results}
    <div class="cover-list">
      {#each results as c (c.kind + c.id)}
        <button class="cover-row" onclick={() => void choose(c)}>
          <span class="cover-thumb">
            {#if c.poster}<img src={posterAt(c.poster, thumbPx)} alt="" draggable="false" />{/if}
          </span>
          <span class="cover-text">
            <span class="cover-name"><Parts line={[c.title, c.year]} /></span>
            {#if c.original_title && c.original_title !== c.title}
              <span class="cover-sub">{c.original_title}</span>
            {/if}
            <span class="cover-sub"><Parts line={lengthOf(c)} /></span>
          </span>
        </button>
      {/each}
    </div>
  {/if}
  <TmdbNote />
  {#snippet footer()}
    <span class="dlg-space"></span>
    <button class="primary" disabled={busy || !text.trim()} onclick={() => void run()}>{t('covers.search')}</button>
  {/snippet}
</Dialog>

<style>
  .cover-field {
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

  .cover-field:focus-within {
    border-color: var(--accent-hi);
  }

  .cover-field > :global(.glyph) {
    flex: none;
    color: var(--fg3);
    pointer-events: none;
  }

  .cover-bare {
    flex: 1;
    min-width: 0;
    height: 26px;
    color: var(--fg);
    font-size: 15px;
  }

  .cover-bare:focus-visible {
    outline: none;
  }

  .cover-state {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 2px 4px;
    color: var(--fg2);
    font-size: 13px;
  }

  .cover-list {
    display: flex;
    flex-direction: column;
    margin: 10px -8px 0;
  }

  .cover-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 6px 8px;
    border-radius: var(--r1);
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }

  .cover-row:hover {
    background: var(--hover);
  }

  .cover-thumb {
    flex: none;
    width: 46px;
    aspect-ratio: 2 / 3;
    overflow: hidden;
    border-radius: 4px;
    background: var(--fill);
  }

  .cover-thumb img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .cover-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .cover-name,
  .cover-sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cover-name {
    font-size: 14px;
  }

  .cover-sub {
    color: var(--fg3);
    font-size: 12px;
  }
</style>
