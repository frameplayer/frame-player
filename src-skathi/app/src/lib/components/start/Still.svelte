<script lang="ts">
  /// The picture of a card: the frame it was left at and how far that is, or
  /// what stands for a frame there is none of — a link's tile, a file that is
  /// gone, the plain ground a frame will arrive on.
  ///
  /// Its box is its width by 16:9 whatever it holds, so that a picture arriving
  /// moves nothing.
  ///
  /// A card the cover lookup found a title for has that title's poster in its top-left corner
  /// (`cover`), over the frame, and a series' card has its bar in segments, one per episode of the
  /// season (`segments`). A film's bar is the same bar in one piece, so every card of a rail matches.
  import { isNetworkSource } from '$lib/player.svelte';
  import { notePosterFailed, notePosterOk, proxiedImage } from '$lib/catalog.svelte';
  import type { Segment } from '$lib/covers/covers.svelte';
  import { linkHost, type RecentItem } from '$lib/recents';
  import { parseTorrentUrl } from '$lib/source';
  import Blurred from '$lib/components/Blurred.svelte';
  import Glyph from './Glyph.svelte';

  interface Props {
    item: RecentItem;
    /// The poster in the corner: its address, its width in px, and whether it is only a question
    /// (shown fainter until the viewer says yes).
    cover?: { src: string; width: number; ask: boolean } | null;
    /// The season's episodes as the bar's segments; null for one bar.
    segments?: Segment[] | null;
  }

  let { item, cover = null, segments = null }: Props = $props();

  const torrent = $derived(parseTorrentUrl(item.path) !== null);
  const done = $derived(item.dur > 0 ? Math.min(100, (item.pos / item.dur) * 100) : 0);
  /// The bar's pieces: a season's episodes, or the one piece of this file.
  const pieces = $derived<Segment[]>(segments?.length ? segments : done > 0 ? [{ fill: done / 100, dim: false }] : []);

  /// The corner poster again through the proxy after its CDN address failed (`proxiedImage`), as the
  /// torrent card's picture is; its loading is the catalog's evidence about the CDN.
  let failedCover = $state<string | null>(null);
  const coverSrc = $derived(cover ? (failedCover === cover.src ? (proxiedImage(cover.src) ?? cover.src) : cover.src) : null);

  /// The picture's own shape, once it has loaded. A frame of a film fills the 16:9 box; an upright one
  /// (a phone's video) stands whole in the middle of it, over a blurred copy of itself, as a torrent's
  /// upright poster does (TorrentCard); `cover` cut it to a strip as wide as the card. Its width is
  /// written as a share of the box, so no engine's `contain` is relied on.
  let natural = $state<{ src: string; w: number; h: number } | null>(null);
  const shape = $derived(item.poster && natural?.src === item.poster ? natural : null);
  const upright = $derived(!!shape && shape.w / shape.h < 16 / 9 - 0.05);
  const uprightShare = $derived(shape ? ((shape.w / shape.h) * 9 * 100) / 16 : 100);

  function measured(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (item.poster && img.naturalWidth > 0 && img.naturalHeight > 0) natural = { src: item.poster, w: img.naturalWidth, h: img.naturalHeight };
  }
</script>

<span class="still" class:gone={item.missing}>
  {#if item.missing}
    <span class="still-tile"><Glyph name="folder" size={26} /></span>
  {:else if item.poster}
    {#if upright}
      <!-- Baked, not filtered: a `filter: blur()` is drawn again with every frame. -->
      <span class="still-wash"><Blurred src={item.poster} /><span class="still-dim"></span></span>
    {/if}
    <img
      src={item.poster}
      alt=""
      draggable="false"
      class:upright
      style={upright ? `width: ${uprightShare}%; left: ${(100 - uprightShare) / 2}%` : ''}
      onload={measured}
    />
  {:else if torrent}
    <span class="still-tile"><Glyph name="film" size={24} /></span>
  {:else if isNetworkSource(item.path)}
    <span class="still-tile">
      <Glyph name="link" size={22} />
      <span class="still-host">{linkHost(item.path)}</span>
    </span>
  {/if}
  {#if cover && coverSrc && !item.missing}
    <span class="still-cover" class:ask={cover.ask} style="width: {cover.width}px; height: {Math.round(cover.width * 1.5)}px">
      <img
        src={coverSrc}
        alt=""
        draggable="false"
        onload={() => {
          if (coverSrc === cover.src) notePosterOk();
        }}
        onerror={() => {
          if (coverSrc !== cover.src) return;
          notePosterFailed();
          if (proxiedImage(cover.src)) failedCover = cover.src;
        }}
      />
    </span>
  {/if}
  {#if !item.missing && pieces.length}
    <span class="still-bar">
      {#each pieces as piece, i (i)}
        <span class="still-seg" class:dim={piece.dim}><span style="width: {piece.fill * 100}%"></span></span>
      {/each}
    </span>
  {/if}
</span>

<style>
  .still {
    position: relative;
    display: block;
    flex: none;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: var(--r1);
    overflow: hidden;
    background: var(--card-hi);
  }

  .still.gone {
    background: var(--card);
    box-shadow: inset 0 0 0 1px var(--line);
  }

  /* Under the pointer (or the keyboard's focus) on the card, the frame comes closer and the progress
     line thickens, as version 1's rail did. Never quite at scale 1: a picture on fractional
     coordinates is snapped at an exact identity and not while scaled, which was a one-pixel jump at
     the end of the zoom back. */
  .still img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scale(1.001);
    transition: transform 280ms cubic-bezier(0.2, 0.7, 0.3, 1);
  }

  /* Whole, at the box's height, its width set from its shape (`uprightShare`). */
  .still img.upright {
    position: absolute;
    top: 0;
  }

  .still-wash {
    position: absolute;
    inset: 0;
  }

  .still-dim {
    position: absolute;
    inset: 0;
    background: rgb(0 0 0 / 0.28);
  }

  :global(.card-open:hover) .still img,
  :global(.card-open:focus-visible) .still img {
    transform: scale(1.06);
  }

  .still-tile {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 0 12px;
    color: var(--fg3);
  }

  .still-host {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
    line-height: 17px;
  }

  /* The title's poster in the frame's corner: upright, small, with a dark edge and shadow so it holds
     on a bright frame. Its size is the card's (`cover.width`), so it scales with the card. */
  .still-cover {
    position: absolute;
    left: 8px;
    top: 8px;
    border-radius: 5px;
    overflow: hidden;
    background: var(--card);
    box-shadow:
      0 0 0 1px rgba(0, 0, 0, 0.4),
      0 3px 8px rgba(0, 0, 0, 0.5);
  }

  .still-cover.ask {
    opacity: 0.5;
  }

  .still-cover img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: none;
    transition: none;
  }

  :global(.card-open:hover) .still-cover img,
  :global(.card-open:focus-visible) .still-cover img {
    transform: none;
  }

  /* Inside the frame, by its bottom edge: 5px drawn at 3, and the whole 5 under the pointer —
     thickened with `scaleY` from its bottom edge, never with `height`, so nothing is laid out again.
     One piece for a film, one per episode of the season for a series (2px apart), so every card of a
     rail has the same bar. */
  .still-bar {
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 7px;
    height: 5px;
    display: flex;
    gap: 2px;
    transform: scaleY(0.6);
    transform-origin: bottom;
    transition: transform 140ms ease;
  }

  .still-seg {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    border-radius: 1px;
    /* Dark enough over any picture for every accent to be 3:1 on it. */
    background: rgba(0, 0, 0, 0.8);
  }

  /* Not aired yet: the same track, fainter. */
  .still-seg.dim {
    opacity: 0.45;
  }

  :global(.card-open:hover) .still-bar,
  :global(.card-open:focus-visible) .still-bar {
    transform: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .still img,
    .still-bar {
      transition: none;
    }
  }

  .still-seg span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }
</style>
