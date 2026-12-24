<script lang="ts">
  /// The picture of a card: the frame it was left at and how far that is, or
  /// what stands for a frame there is none of — a link's tile, a file that is
  /// gone, the plain ground a frame will arrive on.
  ///
  /// Its box is its width by 16:9 whatever it holds, so that a picture arriving
  /// moves nothing.
  ///
  /// A card the cover lookup found a title for has that title's poster in its top-left corner
  /// (`cover`), over the frame. How far it was watched is not drawn here: it is a line under the frame
  /// (`StillBar`), clear of the picture.
  import { locale } from '$lib/i18n.svelte';
  import { isNetworkSource } from '$lib/player.svelte';
  import { notePosterFailed, notePosterOk, proxiedImage } from '$lib/catalog.svelte';
  import { parsePluginRef } from '$lib/plugins/sources';
  import { pluginById } from '$lib/plugins/runtime.svelte';
  import { pluginName } from '$lib/plugins/words';
  import { linkHost, type RecentItem } from '$lib/recents';
  import { parseTorrentUrl } from '$lib/source';
  import Blurred from '$lib/components/Blurred.svelte';
  import Glyph from './Glyph.svelte';
  import HeldPicture from './HeldPicture.svelte';

  interface Props {
    item: RecentItem;
    /// The poster in the corner: its address, its width in px, and whether it is only a question
    /// (shown fainter until the viewer says yes).
    cover?: { src: string; width: number; ask: boolean } | null;
  }

  let { item, cover = null }: Props = $props();

  const torrent = $derived(parseTorrentUrl(item.path) !== null);
  /// A plugin's film (its card is filed under a reference, not an address): the plugin it is from,
  /// when that plugin is still installed.
  const film = $derived(parsePluginRef(item.path));
  const plugin = $derived(film ? pluginById(film.plugin) : undefined);

  /// The corner poster again through the proxy after its CDN address failed (`proxiedImage`), as the
  /// torrent card's picture is; its loading is the catalog's evidence about the CDN.
  let failedCover = $state<string | null>(null);
  const coverSrc = $derived(cover ? (failedCover === cover.src ? (proxiedImage(cover.src) ?? cover.src) : cover.src) : null);

  /// Each picture's own shape, once it has loaded, by its address: a frame of a film fills the 16:9
  /// box; an upright one (a phone's video) stands whole in the middle of it, over a blurred copy of
  /// itself, as a torrent's upright poster does (TorrentCard); `cover` cut it to a strip as wide as the
  /// card. Its width is written as a share of the box, so no engine's `contain` is relied on. By
  /// address because two pictures can be drawn at once while one replaces the other (`HeldPicture`).
  let shapes = $state<Record<string, { w: number; h: number }>>({});

  function uprightShare(src: string): number | null {
    const shape = shapes[src];
    if (!shape || shape.w / shape.h >= 16 / 9 - 0.05) return null;
    return ((shape.w / shape.h) * 9 * 100) / 16;
  }

  function measured(src: string, e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
    // The last few only: one is replaced at every card width, and at most two are drawn at once.
    const keep = Object.entries(shapes).filter(([at]) => at !== src).slice(-2);
    shapes = { ...Object.fromEntries(keep), [src]: { w: img.naturalWidth, h: img.naturalHeight } };
  }
</script>

<span class="still" class:gone={item.missing}>
  {#if item.missing}
    <span class="still-tile"><Glyph name="folder" size={26} /></span>
  {:else if item.poster}
    <HeldPicture src={item.poster}>
      {#snippet picture(src, drawn)}
        {@const share = uprightShare(src)}
        {#if share !== null}
          <!-- Baked, not filtered: a `filter: blur()` is drawn again with every frame. -->
          <span class="still-wash"><Blurred {src} /><span class="still-dim"></span></span>
        {/if}
        <img
          {src}
          alt=""
          draggable="false"
          style={share !== null ? `width: ${share}%; left: ${(100 - share) / 2}%` : ''}
          onload={(e) => {
            measured(src, e);
            drawn(e);
          }}
        />
      {/snippet}
    </HeldPicture>
  {:else if torrent}
    <span class="still-tile"><Glyph name="film" size={24} /></span>
  {:else if isNetworkSource(item.path)}
    <span class="still-tile">
      <Glyph name="link" size={22} />
      <span class="still-host">{linkHost(item.path)}</span>
    </span>
  {:else if film}
    <!-- No frame was kept of it: the plugin's mark and name stand for one, as a link's host does. -->
    <span class="still-tile">
      <Glyph name="grid" size={22} path={plugin?.manifest.glyph} />
      <span class="still-host">{plugin ? pluginName(plugin, locale()) : film.plugin}</span>
    </span>
  {/if}
  {#if cover && coverSrc && !item.missing}
    <span class="still-cover" class:ask={cover.ask} style="width: {cover.width}px; height: {Math.round(cover.width * 1.5)}px">
      <!-- Its address changes with the card's width (the catalog's sizes): held as the frame is. -->
      <HeldPicture src={coverSrc}>
        {#snippet picture(src, drawn)}
          <img
            {src}
            alt=""
            draggable="false"
            onload={(e) => {
              drawn(e);
              if (src === cover?.src) notePosterOk();
            }}
            onerror={() => {
              if (!cover || src !== cover.src) return;
              notePosterFailed();
              if (proxiedImage(cover.src)) failedCover = cover.src;
            }}
          />
        {/snippet}
      </HeldPicture>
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

  /* Under the pointer (or the keyboard's focus) on the card, the frame comes closer (and the progress
     line under it thickens, `StillBar`), as version 1's rail did. Never quite at scale 1: a picture on fractional
     coordinates is snapped at an exact identity and not while scaled, which was a one-pixel jump at
     the end of the zoom back. */
  /* Every picture stands over the whole box, so one held while its replacement is drawn
     (`HeldPicture`) is under it, not beside it. */
  .still img {
    position: absolute;
    top: 0;
    left: 0;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scale(1.001);
    /* A spring keeps its speed when the pointer leaves half-way, so a card brushed past turns round
       instead of starting back from a standstill (Skathi 0.15; it arrives without passing the target). */
    transition: transform 280ms spring();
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

  @media (prefers-reduced-motion: reduce) {
    .still img {
      transition: none;
    }
  }
</style>
