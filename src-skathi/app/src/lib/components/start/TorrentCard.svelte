<script lang="ts">
  /// One torrent on disk, as a card of one size: its picture, its name, what it holds, where it was
  /// left, and the "…" of what can be done with it.
  ///
  /// One card per TORRENT rather than per file, which is why it does not repeat the cards beside it:
  /// those hold episodes with positions, and an episode that was never started stands nowhere else.
  import { notePosterFailed, notePosterOk, proxiedImage } from '$lib/catalog.svelte';
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { TORRENT_H, TORRENT_PICTURE } from '$lib/home-layout';
  import type { RememberedTorrent, TorrentRow } from '$lib/torrent.svelte';
  import { filmOf } from '$lib/torrent-title';
  import { plainLine } from '$lib/parts';
  import { fmtSize } from '$lib/units';
  import Blurred from '$lib/components/Blurred.svelte';
  import Glyph from './Glyph.svelte';

  interface Props {
    row: TorrentRow;
    width: number;
    /// A frame of the film from the history, which fills the 16:9 slot.
    frame: string | null;
    /// The catalog's picture of its title (`catalogArt`), shown while there is no frame: a backdrop
    /// fills the slot as a frame does, an upright poster stands whole in the middle of it, over a
    /// blurred copy of itself.
    art: string | null;
    /// The title the cover lookup found for it (`coverOfTorrent`): its name on the card when the
    /// catalog names no film (`filmOf` comes first), the release's own name in the line under it.
    /// Null when none was found, or one is only a question.
    title?: string | null;
    resume: { name: string; pos: number; dur: number } | null;
    /// Its record as it is now (`torrent/remembered.ts`), read by the start screen rather than taken
    /// from the row: what the catalog said of it is gone from the card the moment the record is.
    record: RememberedTorrent | null;
    /// The newer upload in the feed it came from.
    update: string | null;
    /// Its magnet is being resolved.
    opening: boolean;
    /// Being deleted.
    busy: boolean;
    /// Its menu is open.
    open: boolean;
    onOpen: () => void;
    onMenu: (at: { anchor: HTMLElement } | { x: number; y: number }, keyboard: boolean) => void;
    /// Drawn as the cards beside it in the rail are: the picture over its caption, as tall as they are.
    tall?: boolean;
  }

  let { row, width, frame, art, title = null, resume, record, update, opening, busy, open, onOpen, onMenu, tall = false }: Props = $props();

  /// The catalog picture again through the proxy after its CDN address failed (`proxiedImage`).
  /// Kept as the address that failed, so the retry follows whichever proxy road works now.
  let failed = $state<string | null>(null);
  const shownArt = $derived(art && failed === art ? (proxiedImage(art) ?? art) : art);
  const poster = $derived(frame ?? shownArt);
  /// The picture comes from TMDB's CDN or the proxy, so its loading is the catalog's evidence about
  /// the CDN (`notePosterOk`/`notePosterFailed`) as the grid's posters are; a history frame is not.
  const fromCatalog = $derived(!frame && !!art);
  /// The torrent's own name: its folder's, which the card is called when no film is known.
  const own = $derived(row.name ?? t('start.torrent_unnamed'));
  /// The film it was opened for, when it came from the catalog (`filmOf`): the card is called that.
  const film = $derived(filmOf({ known: record }));
  /// What the line under the film's title and the tooltip call the release: the catalog's release
  /// title, which tells two releases of one film apart where their folders share a name.
  const release = $derived(record?.origin?.release?.trim() || own);
  /// The catalog's film first, exact and local; then what the cover lookup accepted (`title`).
  const called = $derived(film?.title ?? title);
  const name = $derived(called ?? own);
  const done = $derived(resume && resume.dur > 0 ? Math.min(1, resume.pos / resume.dur) : 0);

  /// The picture's own size, once it has loaded: its shape is read from it, never from where the
  /// picture came from. Until then the slot shows its ground, so a poster is never seen cropped.
  let natural = $state<{ src: string; w: number; h: number } | null>(null);
  const shape = $derived(poster && natural?.src === poster ? natural : null);
  /// Narrower than the slot by more than a hair: shown whole, at the slot's height.
  const upright = $derived(!!shape && shape.w / shape.h < 16 / 9 - 0.05);
  /// The picture's slot is the card's 16:9 top when it is tall, the row's height otherwise.
  const slotH = $derived(tall ? Math.round((width * 9) / 16) : TORRENT_H);
  const uprightW = $derived(shape ? Math.round((slotH * shape.w) / shape.h) : 0);
  /// The tall card's tooltip, on its caption as a recent card's is (`cardTip`): which release this is, by the catalog's
  /// name for it and the torrent's own, when they differ.
  const which = $derived(plainLine([release, release === own ? null : own]));
  /// The tall card's second line, as words: its accessible name carries what the card shows.
  const resumeLine = $derived(resume ? t('start.torrent_resume', { name: resume.name, time: formatTime(Math.max(0, resume.dur - resume.pos)) }) : '');
  const secondLine = $derived(
    opening
      ? t('torrent.resolving')
      : update
        ? t('start.torrent_update')
        : resume
          ? resumeLine
          : plainLine([
              row.known?.feed ? t('start.torrent_feed') : null,
              film?.season ? t('catalog.season', { number: film.season }) : null,
              row.known ? t('start.torrent_files', { count: row.known.videos }) : null,
              fmtSize(row.size),
            ]),
  );
  /// The row card's tooltip: what a press on it does.
  const tip = $derived(
    row.magnet
      ? resume
        ? t('start.torrent_continue_tip', { name: resume.name })
        : called
          ? t('start.torrent_open_named', { name: release })
          : t('start.torrent_open')
      : t('start.torrent_unknown'),
  );

  function measured(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (poster && img.naturalWidth > 0 && img.naturalHeight > 0) natural = { src: poster, w: img.naturalWidth, h: img.naturalHeight };
  }
</script>

{#snippet picture()}
  {#if poster}
    {#if upright}
      <!-- Baked, not filtered: a `filter: blur()` is drawn again with every frame. -->
      <span class="tcard-wash"><Blurred src={poster} /><span class="tcard-dim"></span></span>
    {/if}
    <img
      src={poster}
      alt=""
      draggable="false"
      class:shown={!!shape}
      class:upright
      style={upright ? `width: ${uprightW}px` : ''}
      onload={(e) => {
        measured(e);
        // Only the CDN's own address is evidence about the CDN, not its retry through the proxy.
        if (fromCatalog && shownArt === art) notePosterOk();
      }}
      onerror={() => {
        if (!fromCatalog || !art || shownArt !== art) return;
        notePosterFailed();
        if (proxiedImage(art)) failed = art;
      }}
    />
  {:else}
    <Glyph name="film" size={24} />
  {/if}
{/snippet}

{#if tall}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="tcard tall"
    class:busy
    role="listitem"
    data-card
    style="--w: {width}px; width: {width}px"
    oncontextmenu={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onMenu({ x: e.clientX, y: e.clientY }, false);
    }}
  >
    <button class="tcard-open tall card-open" disabled={!row.magnet || opening} aria-label={plainLine([name, secondLine, which === name ? null : which, row.magnet ? null : t('start.torrent_unknown')])} onclick={onOpen}>
      <span class="tcard-still">{@render picture()}</span>
      <!-- As `StillBar`: nothing watched keeps the line's room empty. -->
      <span class="tcard-sbar">{#if done > 0}<span class="tcard-sbar-seg"><span style="width: {done * 100}%"></span></span>{/if}</span>
      <!-- A card with nothing to open with says why, as the row card does. -->
      <span class="tcard-caption" data-tip={row.magnet ? which : t('start.torrent_unknown')} data-tip-below>
        <span class="tcard-cname"><span class="tcard-ctitle">{name}</span></span>
        {#if opening}
          <span class="tcard-cline working"><span class="tcard-spin" {@attach spin}></span><span>{t('torrent.resolving')}</span></span>
        {:else if update}
          <span class="tcard-cline new" data-tip={t('start.torrent_update_tip', { title: update })} data-tip-below>{t('start.torrent_update')}</span>
        {:else if resume}
          <span class="tcard-cline" data-tip={resumeLine} data-tip-below><span class="tcard-cut">{resumeLine}</span></span>
        {:else}
          <span class="tcard-cline">
            {#if row.known?.feed}<span class="tag" data-tip={t('start.torrent_feed_tip')}>{t('start.torrent_feed')}</span>{/if}
            {#if film?.season}<span>{t('catalog.season', { number: film.season })}</span>{/if}
            {#if row.known}<span>{t('start.torrent_files', { count: row.known.videos })}</span>{/if}
            <span class="tcard-size">{fmtSize(row.size)}</span>
          </span>
        {/if}
      </span>
    </button>
    <button
      class="card-more tcard-more tall"
      class:open
      aria-label={t('start.card_more', { name })}
      aria-haspopup="menu"
      aria-expanded={open}
      onclick={(e) => onMenu({ anchor: e.currentTarget }, e.detail === 0)}
    >
      <Glyph name="dots" />
    </button>
  </div>
{:else}
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="tcard"
  class:busy
  role="listitem"
  data-card
  style="--w: {width}px; --pic: {TORRENT_PICTURE}px; width: {width}px; height: {TORRENT_H}px"
  oncontextmenu={(e) => {
    e.preventDefault();
    e.stopPropagation();
    onMenu({ x: e.clientX, y: e.clientY }, false);
  }}
>
  <!-- Openable on the magnet, which the info hash supplies when nothing was remembered; only a folder
       from the older name-based layout has nothing to open with. -->
  <button
    class="tcard-open card-open"
    disabled={!row.magnet || opening}
    data-tip={tip}
    data-tip-below
    onclick={onOpen}
  >
    <span class="tcard-poster" style="width: {TORRENT_PICTURE}px">{@render picture()}
    </span>
    <span class="tcard-text">
      <span class="tcard-name" class:film={!!called}>{name}</span>
      <!-- Called by the film, the release's own name stays on the card: two releases of one film read apart. -->
      {#if called}<span class="tcard-line cut">{release}</span>{/if}
      {#if opening}
        <!-- Resolving a magnet is a second at best, and the card answers the click at once. -->
        <span class="tcard-line working"><span class="tcard-spin" {@attach spin}></span><span>{t('torrent.resolving')}</span></span>
      {:else}
        <span class="tcard-line">
          {#if row.known?.feed}<span class="tag" data-tip={t('start.torrent_feed_tip')}>{t('start.torrent_feed')}</span>{/if}
          {#if film?.season}<span>{t('catalog.season', { number: film.season })}</span>{/if}
          {#if row.known}<span>{t('start.torrent_files', { count: row.known.videos })}</span>{/if}
          <span class="tcard-size">{fmtSize(row.size)}</span>
        </span>
        {#if resume}
          <span class="tcard-line cut">
            {t('start.torrent_resume', { name: resume.name, time: formatTime(Math.max(0, resume.dur - resume.pos)) })}
          </span>
        {/if}
        {#if update}<span class="tcard-line cut new" data-tip={t('start.torrent_update_tip', { title: update })} data-tip-below>{t('start.torrent_update')}</span>{/if}
      {/if}
    </span>
  </button>
  {#if done > 0}
    <span class="tcard-bar" style="left: {TORRENT_PICTURE}px"><span style="width: {done * 100}%"></span></span>
  {/if}
  <button
    class="card-more tcard-more"
    class:open
    aria-label={t('start.card_more', { name })}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={(e) => onMenu({ anchor: e.currentTarget }, e.detail === 0)}
  >
    <Glyph name="dots" />
  </button>
</div>
{/if}

<style>
  .tcard {
    position: relative;
    flex: none;
    border-radius: var(--r2);
    background: var(--card);
    overflow: hidden;
  }

  :global(html[data-theme='minimal']) .tcard {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--line);
  }

  .tcard-open {
    display: flex;
    align-items: stretch;
    width: 100%;
    height: 100%;
    border-radius: var(--r2);
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }

  .tcard-open:hover:not(:disabled) {
    background: var(--hover);
  }

  .tcard-open:focus-visible {
    outline-offset: -2px;
  }

  /* From the older layout, or opened with the history off: the data is there and can be removed, and
     there is no magnet to reopen it with. Dimmed rather than hidden, it is on the disk either way. */
  .tcard-open:disabled {
    cursor: default;
    color: var(--fg3);
  }

  .tcard-poster {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    height: 100%;
    border-radius: var(--r2) 0 0 var(--r2);
    overflow: hidden;
    background: var(--card-hi);
    color: var(--fg3);
  }

  .tcard-poster img {
    grid-area: 1 / 1;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    opacity: 0;
  }

  .tcard-poster img.shown {
    opacity: 1;
  }

  /* Its width is written from its own shape, so nothing of it is cut and no engine's `contain` is
     relied on. */
  .tcard-poster img.upright {
    position: relative;
    justify-self: center;
  }

  /* Under an upright poster: its own colours, far out of focus and a little darker, so the poster
     reads as the thing in front. */
  .tcard-wash {
    position: absolute;
    inset: 0;
  }

  .tcard-dim {
    position: absolute;
    inset: 0;
    background: rgb(0 0 0 / 0.28);
  }

  /* Sized, not grown: a grown item keeps its width when its words change (KNOWN-ISSUES 56); and in the
     card's own px, not a share of it, which is kept when the card gets another width (60). */
  .tcard-text {
    flex: none;
    width: calc(var(--w) - var(--pic));
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    padding: 0 12px 2px;
  }

  .tcard-name {
    display: block;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    text-overflow: ellipsis;
    overflow-wrap: anywhere;
    max-width: calc(var(--w) - var(--pic) - 48px);
    margin-bottom: 2px;
    font-size: 13.5px;
    line-height: 18px;
    font-weight: 500;
  }

  /* One line when called by the film: the release's name takes the line the title gave up. */
  .tcard-name.film {
    white-space: nowrap;
  }

  .tcard-line {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(var(--w) - var(--pic) - 24px);
    overflow: hidden;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
    white-space: nowrap;
  }

  .tcard-line.cut {
    display: block;
    text-overflow: ellipsis;
  }

  /* The one line of the card in the accent: the thing on it worth acting on. */
  .tcard-line.new {
    color: var(--accent-text);
  }

  .tcard-line .tag {
    line-height: 16px;
  }

  .tcard-size {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Wraps: beside a 16:9 picture the words of some languages are longer than the line, and a status
     cut short says nothing. Two lines under a two-line name still fit the card. */
  .tcard-line.working {
    align-items: flex-start;
    color: var(--fg2);
    white-space: normal;
  }

  .tcard-line.working > span:last-child {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .tcard-spin {
    flex: none;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    border: 1.5px solid var(--line-hi);
    border-top-color: var(--fg2);
    margin-top: 3px;
  }

  .tcard-bar {
    position: absolute;
    right: 0;
    bottom: 0;
    height: 3px;
    background: var(--fill);
    pointer-events: none;
  }

  .tcard-bar span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }

  .tcard-more {
    position: absolute;
    right: 6px;
    top: 6px;
  }

  .tcard.busy {
    opacity: 0.5;
    pointer-events: none;
  }
  /* Tall: the picture over its caption, as the cards beside it in the rail are (`RecentCard`, `Still`, `StillBar`),
     so a torrent stands as high as they do and the rail has no empty band under it. */
  .tcard.tall {
    min-width: 0;
    border-radius: 0;
    background: none;
    overflow: visible;
  }

  :global(html[data-theme='minimal']) .tcard.tall {
    box-shadow: none;
  }

  .tcard-open.tall {
    display: block;
    height: auto;
    border-radius: var(--r1);
  }

  .tcard-open.tall:hover:not(:disabled) {
    background: none;
  }

  .tcard-open.tall:hover:not(:disabled) .tcard-still {
    box-shadow: 0 0 0 2px var(--line-hi);
  }

  .tcard-still {
    position: relative;
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: var(--r1);
    overflow: hidden;
    background: var(--card-hi);
    color: var(--fg3);
  }

  .tcard-still img {
    grid-area: 1 / 1;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    opacity: 0;
  }

  .tcard-still img.shown {
    opacity: 1;
  }

  .tcard-still img.upright {
    position: relative;
    justify-self: center;
  }

  /* As `StillBar`: 5px laid out, drawn at 3 from its top, so the caption stands where the other cards' does. */
  .tcard-sbar {
    display: flex;
    width: var(--w);
    height: 5px;
    margin-top: 6px;
    transform: scaleY(0.6);
    transform-origin: top;
    transition: transform 140ms ease;
  }

  .tcard-sbar-seg {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    border-radius: 2px;
    background: var(--line-hi);
  }

  .tcard-sbar-seg span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--accent-hi);
  }

  .tcard-open.tall:hover .tcard-sbar,
  .tcard-open.tall:focus-visible .tcard-sbar {
    transform: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .tcard-sbar {
      transition: none;
    }
  }

  .tcard-caption,
  .tcard-cname,
  .tcard-cline {
    box-sizing: border-box;
    width: var(--w);
  }

  .tcard-caption {
    display: block;
    margin-top: 2px;
  }

  /* The "…" stands at the end of this line. */
  .tcard-cname {
    display: flex;
    align-items: center;
    height: 26px;
    padding-right: 28px;
  }

  .tcard-ctitle {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13.5px;
    line-height: 20px;
    font-weight: 500;
  }

  .tcard-open.tall:disabled .tcard-ctitle {
    color: var(--fg3);
  }

  .tcard-cline {
    display: flex;
    align-items: center;
    gap: 8px;
    overflow: hidden;
    white-space: nowrap;
    color: var(--fg3);
    font-size: 13px;
    line-height: 17px;
  }

  .tcard-cline.new {
    color: var(--accent-text);
  }

  .tcard-cline.working {
    color: var(--fg2);
  }

  /* 15 and its 1px padding above and below: the line stays 17 high, and the caption `CAPTION`. */
  .tcard-cline .tag {
    line-height: 15px;
  }

  .tcard-cut {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tcard-more.tall {
    top: auto;
    right: -4px;
    bottom: 17px;
  }
</style>
