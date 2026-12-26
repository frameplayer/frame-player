<script lang="ts">
  /// The catalog: a grid of titles, and one title's releases, two views in one sheet: a second backdrop
  /// would make going back look like leaving. What acts lives in `catalog.svelte.ts`; this file draws.
  import { tick, untrack } from 'svelte';

  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import {
    catalog,
    chooseSeason,
    closeTitle,
    notePosterFailed,
    notePosterOk,
    pickTitle,
    posterUrl,
    tmdbPageUrl,
    playRelease,
    hasNoTrackers,
    releaseKey,
    releaseTags,
    reloadReleases,
    runSearch,
    setHideDead,
    setQualityFloor,
    setReleaseSort,
    toggleReleaseTracks,
    type Release,
  } from '$lib/catalog.svelte';
  import { openUrl } from '$host/app';
  import { joinList, t } from '$lib/i18n.svelte';
  import { fadeTo, spin } from '$lib/loop';
  import { parts } from '$lib/parts';
  import { fmtSize } from '$lib/units';
  import { pictureParts, trackParts, type ProbedTrack } from '$lib/torrent.svelte';

  interface Props {
    onclose: () => void;
    /// Sends the viewer to the release server's address.
    onSettings: () => void;
  }

  /** The skeletons' pulse: to 0.45 and back, 1.3 s each way. */
  const skelPulse = fadeTo(0.45, 1300);

  let { onclose, onSettings }: Props = $props();

  /// Back from the settings with an address in the field: ask for the page that was waiting on it. `idle`
  /// with a title open happens only when there was nowhere to ask (`loadReleases`).
  $effect(() => {
    if (catalog.hasIndexer && catalog.picked && catalog.releasePhase === 'idle') {
      void untrack(() => reloadReleases());
    }
  });

  let inputEl = $state<HTMLInputElement | undefined>();

  /// Every query is a request to somebody else's server, so the keystrokes are collected first. Enter
  /// skips the wait.
  const TYPE_SETTLE_MS = 350;
  let typeTimer: ReturnType<typeof setTimeout> | undefined;

  function onType(value: string) {
    catalog.query = value;
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => void runSearch(), TYPE_SETTLE_MS);
  }

  function onSubmit() {
    clearTimeout(typeTimer);
    void runSearch();
  }

  $effect(() => {
    void tick().then(() => inputEl?.focus());
  });

  /// The head of a title's page: "2024 · Drama · 2 h 09 min · 16+ · ★ 7.4", without what is missing. The
  /// score is TMDB's viewers', 0 for a title nobody has rated yet.
  const pickedMeta = $derived.by((): string[] => {
    const p = catalog.picked;
    if (!p) return [];
    return parts(
      p.year || null,
      p.genres.length ? joinList(p.genres.slice(0, 3)) : null,
      p.runtime ? t('catalog.runtime', { minutes: p.runtime }) : null,
      p.certification || null,
      p.rating > 0 ? t('catalog.rating', { score: p.rating.toFixed(1) }) : null,
    );
  });

  /// The "Tracks" button's tooltip, which says what a click would do now.
  function trackTip(tr: { phase: string } | undefined): string {
    if (tr?.phase === 'loading') return t('catalog.tracks_loading');
    return tr?.phase === 'ready' ? t('catalog.tracks_hide') : t('catalog.tracks_tip');
  }

  /// What a stream is besides its facts, as words of the row.
  function marks(tr: ProbedTrack): string[] {
    return [
      tr.forced ? t('catalog.tracks_forced') : '',
      tr.sdh ? t('catalog.tracks_sdh') : '',
      tr.commentary ? t('catalog.tracks_commentary') : '',
    ].filter(Boolean);
  }

  /// A release's dub list, capped: a rip with twelve would take the row.
  function voicesOf(r: Release): string {
    if (!r.voices.length) return '';
    return r.voices.length > 3
      ? `${joinList(r.voices.slice(0, 3))} +${r.voices.length - 3}`
      : joinList(r.voices);
  }
</script>

<Dialog
  title={catalog.picked ? catalog.picked.title : t('catalog.title')}
  label={t('catalog.title')}
  variant="catalog"
  scrollable
  {onclose}
>
  {#if catalog.suppressed}
    <!-- The metadata service reports the catalog as unavailable: one level above the release server's address,
         with its own sentence when it sent one. -->
    <div class="cat-empty">{catalog.suppressedNotice || t('catalog.unavailable')}</div>
  {:else if !catalog.picked}
    {#if catalog.hasMeta || catalog.hasIndexer}
    <input
      class="link-input"
      bind:this={inputEl}
      value={catalog.query}
      placeholder={catalog.hasMeta ? t('catalog.placeholder') : t('catalog.placeholder_raw')}
      spellcheck="false"
      autocapitalize="off"
      aria-label={t('catalog.title')}
      oninput={(e) => onType(e.currentTarget.value)}
      onkeydown={(e) => {
        if (e.key === 'Enter') onSubmit();
      }}
    />
    {/if}

    {#if catalog.hasMeta && !catalog.hasIndexer}
      <!-- Before a title is picked, not only after: the last step is the wrong place to find this out. -->
      <div class="cat-note">{t('catalog.no_source_note')}</div>
    {/if}

    {#if !catalog.hasMeta && !catalog.hasIndexer}
      <!-- Of the two that do not answer, the viewer can set the address of a release server: said as that. -->
      {@render releaseList()}
    {:else if !catalog.hasMeta}
      <!-- Nothing is broken: the panel has no pictures and searches the indexer directly. -->
      <div class="cat-note">{t('catalog.no_key_hint')}</div>
      {@render releaseList()}
    {:else if catalog.phase === 'loading'}
      {@render gridHead()}
      {@render skeletonGrid()}
    {:else if catalog.phase === 'failed'}
      <div class="link-error">{catalog.error}</div>
    {:else if catalog.shown.length === 0}
      <div class="cat-empty">
        {catalog.query.trim() ? t('catalog.nothing') : t('catalog.type_something')}
      </div>
    {:else}
      {@render gridHead()}
      <div class="cat-grid">
        {#each catalog.shown as item (item.kind + item.id)}
          <button class="cat-card" onclick={() => void pickTitle(item)}>
            <span class="cat-poster" class:empty={!item.poster}>
              {#if item.poster}
                <!-- The failure handler decides where posters come from: a blocked TMDB CDN looks like an image
                     that will not load, and one such event flips every poster to the proxy. -->
                <img
                  src={posterUrl(item.poster)}
                  alt=""
                  loading="lazy"
                  onload={notePosterOk}
                  onerror={notePosterFailed}
                />
              {/if}
              {#if item.kind === 'tv'}
                <!-- Series and films sit in one grid, and which is which changes what the next screen offers. -->
                <span class="cat-badge">{t('catalog.series')}</span>
              {/if}
            </span>
            <span class="card-name">{item.title}</span>
            <span class="card-left">{item.year ?? ''}</span>
          </button>
        {/each}
      </div>
    {/if}
  {:else}
    {@const p = catalog.picked}
    <div class="cat-top">
      <button class="cat-back" onclick={closeTitle}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M10 3.5 6 8 10 12.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        {t('catalog.back')}
      </button>
    </div>

    <div class="cat-head">
      <!-- The poster is the way to the title's page on TMDB: the cast, the trailers, the reviews. -->
      <button
        class="cat-poster cat-poster-big cat-poster-link"
        class:empty={!p.poster}
        data-tip={t('catalog.open_tmdb')}
        aria-label={t('catalog.open_tmdb')}
        onclick={() => void openUrl(tmdbPageUrl(p)).catch((e) => console.warn('open TMDB failed:', e))}
      >
        {#if p.poster}<img
            src={posterUrl(p.poster)}
            alt=""
            onload={notePosterOk}
            onerror={notePosterFailed}
          />{/if}
      </button>
      <div class="cat-headtext">
        {#if p.original_title && p.original_title !== p.title}
          <div class="cat-original">{p.original_title}</div>
        {/if}
        {#if pickedMeta.length}
          <div class="cat-meta"><Parts line={pickedMeta} wrap /></div>
        {/if}
        {#if p.overview}
          <p class="cat-overview">{p.overview}</p>
        {/if}
      </div>
    </div>

    {#if p.seasons.length > 1}
      <!-- Scrolls sideways: a long series must not reshape the sheet. -->
      <div class="cat-seasons">
        <div class="segmented">
          {#each p.seasons as s (s)}
            <button
              class="segopt"
              class:sel={catalog.season === s}
              onclick={() => void chooseSeason(s)}
            >
              {t('catalog.season', { number: s })}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {@render releaseList()}
  {/if}

  <!-- **Required by the TMDB API terms (§3), not decoration.** The sentence is theirs and must be reproduced
       as written, where their data is drawn; without a key nothing here came from TMDB. The logo is asked
       for too, less prominent than the marks that identify the application, which its size makes it.
       It is a trademark: their file, served as it is from `static/tmdb.svg` and not inlined, so nothing here
       can change its colors, and with no opacity or filter. Only the height is set, so its own proportions
       decide the width. -->
  {#if catalog.hasMeta}
    <div class="cat-attr">
      <img class="cat-attr-logo" src="/tmdb.svg" alt="TMDB" />
      <span>{t('catalog.tmdb_notice')}</span>
    </div>
  {/if}
</Dialog>

{#snippet gridHead()}
  <!-- Drawn by the loading branch as well as the loaded one: a heading that comes with the data would push the
       whole grid down. -->
  {#if !catalog.query.trim()}
    <div class="cat-section">{t('catalog.trending')}</div>
  {/if}
{/snippet}

{#snippet sortRow(label: string)}
  <!-- Drawn while the releases are still loading too, with the pills live (they only set state): a control
       that comes with the data would move every row down. -->
  <div class="cat-section cat-sortrow">
    <span>{label}</span>
    <div class="segmented cat-sort">
      {#each [['quality', t('catalog.sort_quality')], ['seeders', t('catalog.sort_seeders')], ['size', t('catalog.sort_size')]] as const as [id, text] (id)}
        <button class="segopt" class:sel={catalog.sort === id} onclick={() => setReleaseSort(id)}>
          {text}
        </button>
      {/each}
    </div>
  </div>

  <div class="cat-filters">
    <span class="cat-filter-label">{t('catalog.min_quality')}</span>
    <div class="segmented cat-floor">
      {#each [0, 720, 1080, 2160] as const as q (q)}
        <button
          class="segopt"
          class:sel={catalog.floor === q}
          onclick={() => setQualityFloor(q)}
        >
          {q === 0 ? t('catalog.floor_any') : q === 2160 ? '4K' : `${q}p`}
        </button>
      {/each}
    </div>
    <button
      class="cat-toggle"
      class:on={catalog.hideDead}
      aria-pressed={catalog.hideDead}
      onclick={() => setHideDead(!catalog.hideDead)}
    >
      {t('catalog.hide_dead')}
    </button>
  </div>
{/snippet}

{#snippet skeletonGrid()}
  <!-- A placeholder that is the size of the answer, not a spinner: the attribution sits below, and would jump
       when the grid arrives. Twenty because TMDB pages both trending and search at twenty. -->
  <div class="cat-grid" aria-busy="true" aria-label={t('catalog.searching')}>
    {#each { length: 20 }, i (i)}
      <div class="cat-card">
        <span class="cat-poster skel" {@attach skelPulse}></span>
        <!-- Uneven widths keep a block of twenty from reading as a table. -->
        <span class="skel skel-line" {@attach skelPulse} style="width: {70 + ((i * 37) % 26)}%"></span>
        <span class="skel skel-line short" {@attach skelPulse}></span>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet skeletonReleases()}
  <div class="cat-releases" aria-busy="true" aria-label={t('catalog.looking')}>
    {#each { length: 6 }, i (i)}
      <div class="skel skel-rel" {@attach skelPulse}></div>
    {/each}
  </div>
{/snippet}

{#snippet releaseList()}
  {#if !catalog.hasIndexer}
    <!-- Not an error: there is one setting to fill in, and the button goes straight to it. -->
    <div class="cat-empty cat-nosource">
      <p>{t('catalog.no_source')}</p>
      <button class="btn-outline" onclick={onSettings}>{t('catalog.no_source_btn')}</button>
    </div>
  {:else if catalog.releasePhase === 'loading'}
    {@render sortRow(t('catalog.releases_loading'))}
    {@render skeletonReleases()}
  {:else if catalog.releasePhase === 'failed'}
    <div class="link-error">{catalog.releaseError}</div>
  {:else if catalog.releasePhase === 'ready' && catalog.releases.length === 0}
    <div class="cat-empty">{t('catalog.no_releases')}</div>
  {:else if catalog.releases.length}
    {@render sortRow(t('catalog.releases', { count: catalog.visibleReleases.length }))}
    {#if catalog.visibleReleases.length === 0}
      <!-- Not the same sentence as "nothing was found": this is the viewer's own doing, and undoable. -->
      <div class="cat-empty">{t('catalog.all_filtered', { count: catalog.filteredOut })}</div>
    {/if}
    <div class="cat-releases">
      {#each catalog.sortedReleases as r (releaseKey(r))}
        {@const tracks = catalog.tracks[releaseKey(r)]}
        <!-- A box with two controls: the release itself, which plays it, and "Tracks" at its end, which only
             reads it. What was read opens under both, in the same card. -->
        <div class="rel-row" class:open={!!tracks && tracks.phase !== 'loading'}>
          <div class="rel-line">
            <button
              class="rel"
              disabled={catalog.starting !== null}
              onclick={() => void playRelease(r, onclose)}
            >
              <span class="rel-main">
                <span class="rel-title">{r.title}</span>
                <span class="rel-meta">
                  <!-- Seeders first and colored: the difference between watching now and waiting. -->
                  <span class="rel-seed" class:dead={r.seeders === 0}>
                    {t('catalog.seeders', { count: r.seeders })}
                  </span>
                  {#if hasNoTrackers(r)}
                    <span class="rel-bare" data-tip={t('catalog.no_trackers_tip')}>{t('catalog.no_trackers')}</span>
                  {/if}
                  <span>{fmtSize(r.size)}</span>
                  <span class="rel-tracker">{r.tracker}</span>
                  {#if voicesOf(r)}<span class="rel-voices">{voicesOf(r)}</span>{/if}
                </span>
              </span>
            </button>
            <button
              class="rel-tracks"
              class:busy={tracks?.phase === 'loading'}
              disabled={catalog.starting !== null}
              aria-expanded={tracks?.phase === 'ready'}
              data-tip={trackTip(tracks)}
              aria-label={trackTip(tracks)}
              onclick={() => void toggleReleaseTracks(r)}
            >
              <!-- Reading is said by the button itself: the list opens once there is a list. -->
              {#if tracks?.phase === 'loading'}<span class="rel-spin" {@attach spin}></span>{/if}
              <span>{t('catalog.tracks')}</span>
            </button>
            <!-- Still the release: a click on the tags plays it. Out of the tab order and hidden from assistive
                 technology, since the strip's first button already is that control. -->
            <button
              class="rel-tagbox"
              tabindex="-1"
              aria-hidden="true"
              disabled={catalog.starting !== null}
              onclick={() => void playRelease(r, onclose)}
            >
              <span class="rel-tags">
                {#each releaseTags(r) as tag (tag)}
                  <span class="rel-tag">{tag}</span>
                {/each}
              </span>
            </button>
          </div>
          {#if tracks && tracks.phase !== 'loading'}
            <div class="rel-streams" aria-live="polite">
              {#if tracks.phase === 'failed'}
                <div class="trk-note trk-error">{tracks.error}</div>
              {:else}
                {@const res = tracks.result}
                {#if res.video}
                  <div class="trk-group">
                    <span class="trk-head">{t('catalog.tracks_video')}</span>
                    <div class="trk-list"><div class="trk"><Parts line={pictureParts(res.video)} wrap /></div></div>
                  </div>
                {/if}
                <div class="trk-group">
                  <span class="trk-head">{t('catalog.tracks_audio')}</span>
                  <div class="trk-list">
                    {#each res.audio as a, i (i)}
                      <div class="trk"><Parts line={[...trackParts(a), ...marks(a)]} wrap /></div>
                    {:else}
                      <div class="trk trk-quiet">{t('catalog.tracks_no_audio')}</div>
                    {/each}
                  </div>
                </div>
                {#if res.subtitles.length || res.subtitleFiles}
                  <div class="trk-group">
                    <span class="trk-head">{t('catalog.tracks_subs')}</span>
                    <div class="trk-list">
                      {#each res.subtitles as sub, i (i)}
                        <div class="trk"><Parts line={[...trackParts(sub), ...marks(sub)]} wrap /></div>
                      {/each}
                      {#if res.subtitleFiles}
                        <div class="trk trk-quiet">{t('catalog.tracks_sub_files', { count: res.subtitleFiles })}</div>
                      {/if}
                    </div>
                  </div>
                {/if}
                <div class="trk-note">{t('catalog.tracks_file', { name: res.fileName })}</div>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

<style>
  /* The attribution required by the TMDB terms: quiet and last, but never behind a hover or a fold. */
  .cat-attr {
    margin-top: 16px;
    padding-top: 10px;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    color: #6f6f7a;
    font-size: 11px;
    line-height: 1.45;
  }

  /* Only the height is set, so the mark keeps its own proportions (489×35.4); 13px keeps it less prominent than
     the application's own. `display: block`, so the sentence sits under it. */
  .cat-attr-logo {
    display: block;
    height: 13px;
    /* The file has a `viewBox` and no `width`/`height`, so `width: auto` alone draws a 13×13 square with
       nothing in it. The numbers are the viewBox's own. */
    aspect-ratio: 489.04 / 35.4;
    width: auto;
    margin-bottom: 8px;
  }

  /* A note that is not an error. */
  .cat-note,
  .cat-empty {
    color: #77777f;
    font-size: 12px;
    line-height: 1.45;
    padding: 6px 2px 10px;
  }

  .cat-empty {
    padding: 26px 2px;
    text-align: center;
  }

  .cat-nosource p {
    margin: 0 auto 14px;
    max-width: 420px;
  }

  .cat-section {
    color: #77777f;
    font-size: 11.5px;
    margin: 10px 2px 10px;
  }

  /* `baseline`, so the label sits on the line of the pill text. */
  .cat-sortrow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }

  /* `.segopt` is `flex: 1`, which would stretch the pills across the sheet. Written to beat the base rule: the
     order between app.css and this file is the bundler's. */
  .cat-sort {
    flex: none;
    padding: 2px;
  }

  .cat-sort .segopt {
    flex: 0 0 auto;
    padding: 4px 10px;
    font-size: 11.5px;
  }

  /* As many posters of 150px as the sheet holds, centered and never stretched, or a search with two results
     draws each across half the sheet. Counted from the window's width (the sheet's is the window's less 48px,
     and 42px of it is padding) into `fr` tracks under a max-width, because a px track, which `auto-fill` would
     want, is divided by the display's scale (KNOWN-ISSUES 54). */
  .cat-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    max-width: 814px;
    margin: 0 auto;
    gap: 16px 16px;
  }

  /* A large window's sheet is three quarters of it (`Dialog.svelte`, `.catalog-dialog`): a column more at each
     window where 166px more fit in it, up to nine. */
  @media (min-width: 1363px) {
    .cat-grid {
      grid-template-columns: repeat(6, minmax(0, 1fr));
      max-width: 980px;
    }
  }

  @media (min-width: 1584px) {
    .cat-grid {
      grid-template-columns: repeat(7, minmax(0, 1fr));
      max-width: 1146px;
    }
  }

  @media (min-width: 1806px) {
    .cat-grid {
      grid-template-columns: repeat(8, minmax(0, 1fr));
      max-width: 1312px;
    }
  }

  @media (min-width: 2028px) {
    .cat-grid {
      grid-template-columns: repeat(9, minmax(0, 1fr));
      max-width: 1478px;
    }
  }

  @media (max-width: 903px) {
    .cat-grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      max-width: 648px;
    }
  }

  @media (max-width: 737px) {
    .cat-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      max-width: 482px;
    }
  }

  @media (max-width: 571px) {
    .cat-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      max-width: 316px;
    }
  }

  .cat-card {
    display: block;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  /* Not `.card-poster`'s 16:9, which frames a video frame. */
  .cat-poster {
    position: relative;
    display: block;
    aspect-ratio: 2 / 3;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.35);
  }

  .cat-poster.empty {
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07);
  }

  .cat-poster img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .cat-card:hover .cat-poster {
    outline: 2px solid var(--accent-hi);
    outline-offset: 1px;
  }

  .cat-badge {
    position: absolute;
    left: 6px;
    top: 6px;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(0, 0, 0, 0.72);
    color: #d6d6de;
    font-size: 10.5px;
  }

  /* The captions are `.card-name` and `.card-left` from app.css; both halves here are needed, or the ellipsis
     never comes. */
  .cat-card .card-name,
  .cat-card .card-left {
    min-width: 0;
    max-width: 100%;
  }

  /* A row, so the button is as wide as its words: in the body's block flow it would fill the line. */
  .cat-top {
    display: flex;
    margin-bottom: 12px;
  }

  .cat-back {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 10px 5px 6px;
    border: none;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.06);
    color: #d6d6de;
    font-size: 12px;
    cursor: pointer;
  }

  .cat-back:hover {
    background: var(--card-hover);
    color: #e8e8ec;
  }

  .cat-back svg {
    width: 14px;
    height: 14px;
  }

  .cat-head {
    display: flex;
    align-items: flex-start;
    gap: 16px;
  }

  .cat-poster-big {
    flex: 0 0 116px;
  }

  .cat-poster-link {
    padding: 0;
    border: 0;
    cursor: pointer;
  }

  .cat-poster-link:hover,
  .cat-poster-link:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: 1px;
  }

  .cat-headtext {
    /* Or the description refuses to wrap inside the flex row. */
    min-width: 0;
    flex: 1;
  }

  .cat-original {
    color: #b9b9c3;
    font-size: 13px;
  }

  .cat-meta {
    margin-top: 4px;
    color: #77777f;
    font-size: 11.5px;
  }

  .cat-overview {
    margin: 10px 0 0;
    color: #b9b9c3;
    font-size: 12.5px;
    line-height: 1.5;
  }

  /* Scrolls rather than wrapping: twenty seasons would push the releases below the fold. */
  .cat-seasons {
    margin-top: 16px;
    overflow-x: auto;
    scrollbar-width: none;
    /* A row, so the pills' track below takes their own width (`flex: none`) and scrolls. */
    display: flex;
  }

  /* `.segopt` is `flex: 1`, which divides the row between the seasons: at twenty, 25px a pill. Written to beat the
     base rule, as `.cat-sort`. */
  .cat-seasons .segmented {
    flex: none;
    min-width: 100%;
  }

  .cat-seasons .segopt {
    flex: 0 0 auto;
    padding-left: 12px;
    padding-right: 12px;
  }

  /* The filters on a row of their own: five controls on one line overflow the sheet at the Russian labels. */
  .cat-filters {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
    margin: 0 2px 12px;
  }

  .cat-filter-label {
    color: #77777f;
    font-size: 11.5px;
  }

  /* As `.cat-sort`. */
  .cat-floor {
    flex: none;
    padding: 2px;
  }

  .cat-floor .segopt {
    flex: 0 0 auto;
    padding: 4px 10px;
    font-size: 11.5px;
  }

  /* Not in the accent when on: a filter is a state of the list, not a choice among alternatives. */
  .cat-toggle {
    padding: 5px 11px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 7px;
    background: transparent;
    color: #9a9aa6;
    font-size: 11.5px;
    cursor: pointer;
    transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
  }

  .cat-toggle:hover {
    background: var(--hover);
    color: #d6d6de;
  }

  .cat-toggle.on {
    background: rgba(255, 255, 255, 0.12);
    border-color: rgba(255, 255, 255, 0.28);
    color: #e8e8ec;
  }

  .cat-releases {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  /* A release with its "Tracks" at the end of the strip, and the streams under both once read: one card. */
  .rel-row {
    display: flex;
    flex-direction: column;
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.035);
  }

  .rel-line {
    display: flex;
    align-items: center;
    min-width: 0;
    border-radius: 9px;
    transition: background 120ms ease;
  }

  .rel-line:hover {
    background: var(--card-hover);
  }

  .rel {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 9px 11px;
    border: none;
    border-radius: 9px;
    background: none;
    color: #e8e8ec;
    text-align: left;
    cursor: pointer;
  }

  .rel:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* Quieter than the release it belongs to: playing it is the first thing a row does. */
  .rel-tracks {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border: none;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.06);
    color: #a9a9b3;
    font-size: 11px;
    cursor: pointer;
    transition:
      background 120ms ease,
      color 120ms ease;
  }

  .rel-tracks:hover:not(:disabled),
  .rel-row.open .rel-tracks {
    background: rgba(255, 255, 255, 0.14);
    color: #f0f0f4;
  }

  .rel-tracks.busy {
    cursor: progress;
  }

  .rel-tracks:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .rel-tagbox {
    display: flex;
    flex: none;
    align-items: center;
    align-self: stretch;
    padding: 0 11px 0 5px;
    border: none;
    border-radius: 0 9px 9px 0;
    background: none;
    cursor: pointer;
  }

  .rel-tagbox:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* The ring the button turns while the release is read; `spin` turns it. */
  .rel-spin {
    width: 9px;
    height: 9px;
    border: 1.5px solid rgba(255, 255, 255, 0.25);
    border-top-color: #f0f0f4;
    border-radius: 50%;
  }

  .rel-streams {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 11px 10px;
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    color: #c9c9d1;
    font-size: 11.5px;
  }

  .trk-group {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }

  .trk-head {
    flex: none;
    width: 76px;
    color: #77777f;
  }

  .trk-list {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .trk {
    min-width: 0;
  }

  .trk-quiet,
  .trk-note {
    color: #77777f;
  }

  .trk-error {
    color: var(--error);
  }

  .rel-main {
    flex: 1;
    min-width: 0;
  }

  /* Truncated rather than wrapped: two-line rows in a list of forty cannot be scanned. */
  .rel-title {
    display: block;
    min-width: 0;
    font-size: 12.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rel-meta {
    display: flex;
    align-items: baseline;
    gap: 9px;
    min-width: 0;
    margin-top: 3px;
    color: #77777f;
    font-size: 11.5px;
    white-space: nowrap;
  }

  .rel-seed {
    color: #86b782;
  }

  /* Nobody is serving this. Dimmed rather than red: it may start later, and may be picked deliberately. */
  .rel-seed.dead {
    color: #77777f;
  }

  /* A warning, not an error: such a release is often found. */
  .rel-bare {
    flex: none;
    color: var(--warn);
  }

  .rel-voices {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .rel-tracker {
    color: #6f6f7a;
  }

  .rel-tags {
    display: flex;
    flex: none;
    gap: 5px;
  }

  .rel-tag {
    padding: 2px 7px;
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.08);
    color: #d6d6de;
    font-size: 10.5px;
  }

  .skel {
    background: rgba(255, 255, 255, 0.07);
    border-radius: 6px;
    /* Pulsed by `skelPulse`, a Web Animation canceled when the skeleton goes (`$lib/loop`): a CSS one kept
       running on the removed blocks. */
  }

  .cat-card .cat-poster.skel {
    background: rgba(255, 255, 255, 0.07);
  }

  /* Matched to `.card-name`: the bar and its margin take the ~18px the title will. */
  .skel-line {
    display: block;
    height: 9px;
    margin-top: 9px;
    border-radius: 4px;
  }

  /* The year line (`.card-left`). The 9px margin is what makes the card as tall as the real one: at 7px it is 2px
     shorter, 8px over four rows. */
  .skel-line.short {
    width: 34%;
    height: 8px;
    margin-top: 9px;
  }

  /* One release row: 9px of padding around a 12.5px title and an 11.5px meta line. */
  .skel-rel {
    height: 48px;
    border-radius: 9px;
  }
</style>
