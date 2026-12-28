<script lang="ts">
  /// The seekbar: the track, the chapter boundaries (notches on the classic bar, gaps on a panel), the
  /// A–B band, the buffered map and the hover preview. The gestures are in `$lib/seek.svelte.ts`.
  ///
  /// The knob reads `seek.value`, never `player.timePos`: while a gesture owns the position the two
  /// disagree on purpose.
  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { cutOut } from '$lib/cut-out';
  import { observedSize } from '$lib/dom';
  import { formatTime, timeEm } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { playback } from '$lib/playback.svelte';
  import { THICKNESS_PX, barIsPanel, hoverRest, previewShown, remainingSeconds, seekbarLook, timeReadout, toggleRemaining } from '$lib/seekbar.svelte';
  import { strip } from '$lib/filmstrip.svelte';
  import { hoverEngaged } from '$lib/hover-rest';
  import { tick, untrack } from 'svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { chapterTitle, isNetworkSource, player, positionNow, type Chapter } from '$lib/player.svelte';
  import { parseTorrentUrl } from '$lib/source';
  import { isIdeographic } from '$lib/ideographic';
  import { step } from '$lib/step-engine.svelte';
  import { onSeekCancel, onSeekDown, onSeekMove, onSeekUp, rehover, seek } from '$lib/seek.svelte';
  import { glideTip, onBarLaidOut, tipBox, type PartBox } from '$lib/bar-motion';
  import { reducedMotion } from '$lib/loop';
  import { thumbLoaded, thumbs, thumbsClosed } from '$lib/thumbs.svelte';
  import { crop } from '$lib/crop.svelte';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { titleAlign } from '$lib/title-align.svelte';
  import { positionBuffered, torrent } from '$lib/torrent.svelte';
  import { cutSpan, hotPiece, pieceAt, pieceEdges, readoutAside, type Cut } from '$lib/seek-segments';

  interface Props {
    /// mpv's duration once it has one, and the history's while the file is still opening.
    barDuration: number;
    /// Chapter boundaries as percentages of the bar.
    chapterMarks: number[];
    abRegion: { left: number; width: number; armed: boolean } | null;
    hoverChapter: Chapter | null;
    hasThumbs: boolean;
    thumbAspect: string;
    mini: boolean;
    /// The film's title between the two times; empty when it does not stand here.
    title?: string;
  }

  let {
    barDuration,
    chapterMarks,
    abRegion,
    hoverChapter,
    hasThumbs,
    thumbAspect,
    mini,
    title = '',
  }: Props = $props();

  const hasFile = $derived(player.hasFile);
  /// 1× on a television, which plays at its own pace.
  const speed = $derived(playback.remote ? 1 : player.speed || 1);
  /// The mini player keeps the thin bar: in a 420px window a thick one is a stripe across the picture.
  const size = $derived(THICKNESS_PX[mini ? 'normal' : seekbarLook.thickness]);
  /// The preview stays in the document while it is closed, undisplayed: its frames keep their decoded
  /// pictures, and a popup made anew opens empty until the first one decodes. A hover opens it once it has
  /// rested on the bar (`hoverRest`), a press at once; with the preview switched off for a drag
  /// (`seekbarLook.dragPreview`) a press closes it until the next hover move after the release (`seek.held`).
  const previewOpen = $derived(
    previewShown(
      hoverEngaged(seek.hoverTime !== null, seek.rested, seek.dragging) && hasFile && player.duration > 0,
      seek.held,
      seekbarLook.dragPreview,
    ),
  );
  $effect(() => {
    hoverRest.set(seek.hoverTime !== null, seek.dragging);
  });
  $effect(() => () => hoverRest.reset());
  $effect(() => {
    if (!previewOpen) thumbsClosed();
  });

  /// Where the preview sits against a bar that is a panel (`PREVIEW_PLACES`). The mini player has a place
  /// of its own, the frame by the track over one line: three lines would cover most of its picture.
  /// With the A–B filmstrip over the seekbar it stands clear of both: over the frames it would hide them, and
  /// they its native layer, which is under the page.
  const place = $derived(mini ? 'mini' : barIsPanel() ? (strip.open ? 'above' : seekbarLook.previewPlace) : null);
  /// The time and the chapter side by side rather than one over the other. The mini player has its row anyway.
  const textRow = $derived(!mini && seekbarLook.previewText === 'row');

  /// A held bar takes the frame away (the picture is the frame) and the next hover brings it back.
  /// `near` stands on a plate, which would jump between the two sizes: there the frame stays in the
  /// document, `away`, with a size in px, and the plate folds by a transition (Overrides.svelte).
  const frameAway = $derived(seek.thumbW === 0);
  const frameKept = $derived(place === 'near');
  /// The plate's opening (0.2 s in Overrides.svelte) and a frame of slack.
  const NEAR_OPEN_MS = 240;
  const frameH = $derived.by(() => {
    const [w, h] = thumbAspect.split('/').map(Number);
    return w > 0 && h > 0 ? (seek.frameW * h) / w : (seek.frameW * 9) / 16;
  });

  /// On a panel the chapter boundaries are gaps: each layer is drawn as pieces with nothing between them,
  /// so the panel shows through, and the knob alone passes over one. A gap is a width in pixels
  /// (`--seek-gap`), and a piece too short to draw gets none (`MIN_PIECE_PX`), so the track is measured;
  /// until then it is one piece.
  const pieced = $derived(barIsPanel());
  let trackEl = $state<HTMLElement | null>(null);
  let trackW = $state(0);
  $effect(() => {
    const el = trackEl;
    if (!el) return;
    const measure = () => {
      trackW = el.getBoundingClientRect().width;
    };
    measure();
    // The entry's width, not the box read again; and none while the window is resized by hand, when the
    // bar is away (`deferWhileResizing`).
    const observer = new ResizeObserver((entries) => {
      if (deferWhileResizing(measure)) return;
      trackW = observedSize(entries[entries.length - 1]).width;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      forgetDeferred(measure);
    };
  });
  const edges = $derived(pieced ? pieceEdges(chapterMarks, trackW) : [0, 1]);
  /// The edges are the boundaries themselves; half a gap comes off each side that has a neighbor.
  const pieces = $derived(
    edges.slice(0, -1).map((from, i) => {
      const first = i === 0;
      const last = i === edges.length - 2;
      const a = Math.round(from * trackW);
      const w = Math.round(edges[i + 1] * trackW) - a;
      const left = first ? '0' : `calc(${a}px + var(--seek-gap, 2px) / 2)`;
      // The last piece ends where the track does, whatever its width is by now.
      const size = last ? 'right: 0' : `width: calc(${w}px - var(--seek-gap, 2px)${first ? ' / 2' : ''})`;
      return { first, last, style: `left: ${left}; ${size}` };
    }),
  );
  /// Between mpv's reports (once per video frame) the knob and the played part glide on the clock, a device
  /// pixel at a time: a timer set for the moment playback reaches the next pixel, not a frame loop, so
  /// nothing is drawn for a pixel nobody would see. Only while the bar is up, playing, and the position is
  /// mpv's (no gesture, no frame step, not a television); never backwards by a pixel or two, which a report
  /// a little behind the clock would do. A report re-runs it at once, so a jump is drawn when mpv reports it.
  let glide = $state<number | null>(null);
  let shown = -1;
  $effect(() => {
    const w = trackW * (window.devicePixelRatio || 1);
    const owned = seek.dragging || seek.scrubbing || seek.settling || step.on;
    void [player.timePos, seek.value];
    if (chrome.idle || chrome.oscAway || !hasFile || player.paused || player.eofReached || playback.remote || owned || barDuration <= 0 || w < 1) {
      glide = null;
      shown = -1;
      return;
    }
    const rate = speed;
    let timer = 0;
    const next = () => {
      const at = positionNow(0.25);
      let px = Math.floor((at / barDuration) * w);
      if (px < shown && shown - px <= 2) px = shown;
      if (px !== shown) {
        shown = px;
        glide = Math.min(barDuration, Math.max(0, at));
      }
      const due = ((((px + 1) / w) * barDuration - at) / rate) * 1000;
      timer = setTimeout(next, Math.min(250, Math.max(4, due))) as unknown as number;
    };
    untrack(next);
    return () => clearTimeout(timer);
  });
  /// The position the bar draws, held while nothing shows it: each of mpv's reports as a new `left` and
  /// `width` costs a layout and a drawing of the whole page, once per video frame, with the bars hidden
  /// too. A gesture is followed whether or not the bar is up (the wheel and the digit keys). Only the drawing
  /// waits: `seek.value` and `player.timePos` stay exact for every other reader.
  /// `data-glass-shown` is a developer driver holding the bar shown over the idle state
  /// (the `hold` step of `FPUI_GLASS_SEQ`, `FPUI_GLASS_SHOWN`; Overrides.svelte draws it).
  let held = 0;
  const barValue = $derived.by(() => {
    const live = seek.value;
    const owned = seek.dragging || seek.scrubbing || seek.settling || step.on;
    const away = (chrome.idle || chrome.oscAway) && !document.documentElement.hasAttribute('data-glass-shown');
    if (away && !owned) return held;
    held = live;
    return held;
  });
  const shownValue = $derived(glide ?? barValue);
  const played = $derived(barDuration > 0 ? Math.min(1, Math.max(0, shownValue / barDuration)) : 0);
  /// The piece the playhead is in. A number that changes at a boundary, so a tick of playback restyles one
  /// element, not one per chapter.
  const current = $derived(pieceAt(edges, played));
  const playedInPiece = $derived(
    current < pieces.length ? ((played - edges[current]) / (edges[current + 1] - edges[current])) * 100 : 0,
  );
  /// The piece under the pointer is drawn thicker by a transform (`.seekpiece.hot`), so nothing around the bar
  /// moves and the hit band stays what it was. While the bar is held it is the piece the preview names. Under
  /// the preview's gate (`hoverEngaged`), and only where there is more than one piece: a whole bar that
  /// thickens tells nothing. Not in the mini player, whose whole track grows (Overrides.svelte).
  const hot = $derived(
    mini ||
      !pieced ||
      pieces.length < 2 ||
      !(barDuration > 0) ||
      !hoverEngaged(seek.hoverTime !== null, seek.rested, seek.dragging)
      ? -1
      : hotPiece(edges, (seek.hoverTime ?? 0) / barDuration),
  );
  function byPiece(cuts: Cut[]): Cut[][] {
    const out: Cut[][] = pieces.map(() => []);
    for (const cut of cuts) out[cut.piece].push(cut);
    return out;
  }
  /// What the source has ahead of the playhead, as fractions of the bar: a torrent's map of the pieces on
  /// disk, or for any other stream the band up to the end of mpv's cache (`demuxer-cache-time`).
  const streamBand = $derived.by((): [number, number][] => {
    const end = player.cacheTime;
    // Not while a gesture owns the knob: `played` is then the gesture's place and the cache end still the
    // one from before the seek, so the band would mark what lies between them as cached.
    if (seek.dragging || seek.scrubbing || seek.settling) return [];
    if (end === null || !(barDuration > 0)) return [];
    if (!isNetworkSource(player.filePath) || parseTorrentUrl(player.filePath ?? '')) return [];
    const to = Math.min(1, end / barDuration);
    return to > played ? [[played, to]] : [];
  });
  const bands = $derived(torrent.buffered.length > 0 ? torrent.buffered : streamBand);
  const bufferedCuts = $derived(
    byPiece(pieced ? bands.flatMap(([from, to]) => cutSpan(edges, from, to)) : []),
  );
  const abCuts = $derived(
    byPiece(pieced && abRegion ? cutSpan(edges, abRegion.left / 100, (abRegion.left + abRegion.width) / 100) : []),
  );

  let tipEl = $state<HTMLElement | null>(null);
  let textEl = $state<HTMLElement | null>(null);
  let timeEl = $state<HTMLElement | null>(null);
  let totalEl = $state<HTMLElement | null>(null);
  /// A new place for an open preview (the set-up holds it open while its place is chosen) takes it there
  /// rather than drawing it there (`glideTip`): its box is read before the page changes and after.
  let tipWas: PartBox | null = null;
  let tipPlace: string | null = null;
  let tipGlide: Animation | null = null;
  $effect.pre(() => {
    void place;
    untrack(() => {
      tipWas = tipPlace !== null && tipEl && !tipEl.classList.contains('closed') ? tipBox(tipEl) : null;
    });
  });
  $effect(() => {
    const now = place;
    const was = tipWas;
    const el = untrack(() => tipEl);
    tipWas = null;
    if (tipPlace === now) return;
    const first = tipPlace === null;
    tipPlace = now;
    if (first || !was || !el || now === 'mini' || reducedMotion()) return;
    void tick().then(() => {
      if (tipPlace !== now || el.classList.contains('closed')) return;
      tipGlide?.cancel();
      tipGlide = glideTip(el, was);
    });
  });
  /// The bar moving to another layout (bar-motion.ts) takes an open preview with it: placed for the pointer
  /// where it is, on the new track, before the move reads where it goes. While the window is resized by hand,
  /// which ends a move too, once it has been.
  $effect(() => {
    const refit = () => {
      if (mini || deferWhileResizing(refit)) return;
      rehover();
    };
    const off = onBarLaidOut(refit);
    return () => {
      off();
      forgetDeferred(refit);
    };
  });

  /// The outline the host's exact frame shows through (`thumbs.live`): its inside is where `PreviewLayer`
  /// lays the native layer out, measured after whatever moved the popup, because the popup is placed by a
  /// transform and a native layer follows layout alone.
  let liveEl = $state<HTMLElement | null>(null);
  /// `near`'s plate paints over that layer, which is under the page, so the plate has the layer's box as a
  /// hole while the popup shows it.
  let plateEl = $state<HTMLElement | null>(null);
  let plateCut = $state('');
  $effect(() => {
    // `hoverChapter`: a title appearing under a resting pointer moves the stacked frame up.
    void [seek.hoverX, seek.thumbW, seek.frameW, thumbs.layered, textRow, place, hoverChapter, previewOpen];
    if (!liveEl) {
      thumbs.liveBox = null;
      plateCut = '';
      return;
    }
    const el = liveEl;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const edge = 2;
      const b = {
        x: r.left + edge,
        y: r.top + edge,
        w: Math.max(0, r.width - 2 * edge),
        h: Math.max(0, r.height - 2 * edge),
        r: Math.max(0, Math.min(10, seek.frameW / 18) - edge),
      };
      // Never read back here: this effect would run again for what it wrote itself.
      thumbs.liveBox = b;
      // Not while a held bar folds the frame away: the plate closes over it.
      if (place !== 'near' || frameAway || !plateEl || b.w <= 0 || b.h <= 0) {
        plateCut = '';
        return;
      }
      const p = plateEl.getBoundingClientRect();
      plateCut = cutOut(b.x - p.left, b.y - p.top, b.w, b.h, b.r, p.width, p.height);
    };
    measure();
    // `near`'s plate opens its frame from nothing over 0.2 s (Overrides.svelte, `.thumbwrap`), so the box
    // read here is the first step of that. Once more after the opening has ended.
    if (place !== 'near') return;
    const later = setTimeout(measure, NEAR_OPEN_MS);
    return () => clearTimeout(later);
  });

  /// The bar's own readouts step aside where the preview's box, as it is drawn, comes near their own, and
  /// come back only a little farther (`readoutAside`: `ASIDE_GAP_PX`, `ASIDE_HOLD_PX`).
  ///
  /// The preview's middle is the pointer's own place (`seek.hoverX`), not read from the layout: a read made
  /// while Skathi dispatches an input event may answer from the last painted frame. Its width and height,
  /// which no move changes, come from the layout, and once more after the frame is painted, for a box that
  /// has just opened or whose text has just changed.
  let hideTime = $state(false);
  let hideTotal = $state(false);
  $effect(() => {
    // Whatever moves or resizes the preview.
    void [seek.hoverX, seek.thumbW, seek.frameW, seek.hoverTime, hoverChapter, textRow];
    const wrap = seek.wrapEl;
    if (!previewOpen || !tipEl || !textEl || !wrap) {
      hideTime = hideTotal = false;
      return;
    }
    const x = seek.hoverX;
    const check = () => {
      if (!tipEl || !textEl) return;
      // `near` covers the bar with its whole plate, every other place with its text only. A plate whose
      // frame is going away is measured as it will be, its text and the 6px around it: its own box is still
      // folding.
      const plate = place === 'near' && !frameAway;
      const r = (plate ? tipEl : textEl).getBoundingClientRect();
      const pad = place === 'near' && !plate ? 6 : 0;
      const mid = wrap.getBoundingClientRect().left + x;
      // With a memory: the text's width changes with its digits, and near an end of the bar, where its
      // middle is clamped, one threshold put a readout aside and back at every other move.
      const under = (was: boolean, el: HTMLElement | null) =>
        !!el && readoutAside(was, mid, r.width + 2 * pad, r.top - pad, r.bottom + pad, el.getBoundingClientRect());
      hideTime = under(untrack(() => hideTime), timeEl);
      hideTotal = under(untrack(() => hideTotal), totalEl);
    };
    check();
    const frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  });

  /// The readouts' width is the length's own, so that on the compact bar, where they stand beside the
  /// track, it does not move as the digits change. 44px at least.
  const timeWidth = $derived(Math.max(44 / 14, timeEm(formatTime(barDuration))));
</script>

<div class="seekrow" class:mini style="--track-h: {size.track}px; --knob: {size.knob}px; --hit-pad: {size.pad}px">
  <span class="time" class:aside={hideTime} style:min-width="{timeWidth}em" bind:this={timeEl}>{formatTime(barValue)}</span>
  <div
    class="seekwrap"
    class:held={seek.dragging}
    role="presentation"
    bind:this={seek.wrapEl}
    onpointerdown={(e) => onSeekDown(e, mini ? 'mini' : 'window')}
    onpointermove={onSeekMove}
    onpointerup={onSeekUp}
    onpointercancel={onSeekCancel}
    onmouseleave={() => {
      if (!seek.dragging) seek.hoverTime = null;
    }}
  >
    {#if hasFile}
      <div
        class="hovertip"
        class:hdr={hdrPicture.on}
        class:closed={!previewOpen}
        class:held={seek.dragging}
        class:nochap={!hoverChapter}
        class:row={textRow}
        data-place={place}
        bind:this={tipEl}
        style="{place === 'mini' ? `transform: translateX(${seek.hoverX - trackW / 2}px)` : `left: ${seek.hoverX}px`}; --thumb-w: {seek.frameW}px"
      >
        <!-- `near`'s plate (Overrides.svelte), an element of its own so that the hole in it (`plateCut`) is not a
             hole in the content. -->
        <div class="tipplate" bind:this={plateEl} style:clip-path={plateCut || null}></div>
        {#if hasThumbs && (!frameAway || frameKept)}
        <!-- The VIDEO's aspect: known from mpv as the file opens, so the first real frame does not resize the
             popup. -->
        {@const aspect = thumbAspect}
        <!-- A position of a torrent that has not been downloaded cannot be decoded (`positionBuffered`), and an
             empty outlined box reads as a preview that broke, so it says which it is; a link's position whose frame
             did not come (`missed`) too. -->
        {@const previewable =
          !thumbs.missed && (!thumbs.partial || positionBuffered((seek.hoverTime ?? 0) / Math.max(1e-9, player.duration)))}
        <!-- `fresh`: a file's first frame has no painted frame to lie over, so the box waits, unseen, for its
             picture. -->
        <div
          class="thumbwrap"
          class:loading={thumbs.loading && previewable && thumbs.live === null}
          class:fresh={previewable && !!thumbs.src && !thumbs.base}
          class:away={frameAway}
          class:live={previewable && thumbs.layered}
          style:width={frameKept && !frameAway ? `${seek.frameW}px` : null}
          style:height={frameKept && !frameAway ? `${frameH}px` : null}
        >
          {#if previewable && thumbs.src}
            <!-- One element per frame this hover has shown: the one that has painted the previous frame stays under
                 the newest while that decodes (`thumbs.base`), and the rest stay hidden until the popup closes
                 (`thumbs.kept`). -->
            {#each thumbs.kept as url (url)}
              <img
                class="thumb"
                class:floor={url !== thumbs.src}
                class:off={url !== thumbs.src && url !== thumbs.base}
                class:fadein={url === thumbs.fading}
                src={url}
                alt=""
                onload={() => thumbLoaded(url)}
                style="aspect-ratio: {aspect}; object-position: {crop.objectPosition}"
              />
            {/each}
          {:else if previewable}
            <div class="thumb placeholder" style="aspect-ratio: {aspect}"></div>
          {:else}
            <div class="thumb placeholder pending" style="aspect-ratio: {aspect}">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </div>
          {/if}
          {#if previewable && thumbs.layered}
            <!-- The exact frame, drawn by the host's preview core on a layer under the page (for an HDR file playing
                 as HDR the storyboard's cells too): the page paints the outline alone, and its own frames fade out
                 over it. -->
            <div class="thumb livebox" bind:this={liveEl}></div>
          {/if}
          <!-- The ring is removed with the state it shows: a Web Animation is canceled on teardown (`$lib/loop`),
               where a CSS one keeps the window redrawing after the popup closed. -->
          <div class="spinner" class:on={thumbs.loading && previewable && thumbs.live === null}>{#if previewOpen && thumbs.loading && previewable && thumbs.live === null}<span class="spinner-ring" {@attach spin}></span>{/if}</div>
        </div>
        {/if}
        {#if seek.hoverTime !== null}
          <div class="tiptext" bind:this={textEl}>
            <span>{formatTime(seek.hoverTime)}</span>
            {#if hoverChapter}
              {@const title = chapterTitle(hoverChapter)}
              <span class="hover-chapter" class:ideo={isIdeographic(title)}>{title}</span>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    <!-- `ranged`: the source has a map of what is there, for a stylesheet that draws the track differently
         under one. -->
    <div class="seektrack" class:ranged={bands.length > 0} class:pieced bind:this={trackEl}>
      {#if pieced}
        <!-- One element per piece between two chapter boundaries, each with its own share of every layer. -->
        {#each pieces as piece, i (i)}
          <div
            class="seekpiece"
            class:first={piece.first}
            class:last={piece.last}
            class:played={i < current}
            class:hot={i === hot}
            style={piece.style}
          >
            {#each bufferedCuts[i] as cut (cut.left)}
              <div class="seekbuffered" style="left: {cut.left}%; width: {cut.width}%"></div>
            {/each}
            {#if i === current}
              <div class="seekfill" style="width: {playedInPiece}%"></div>
            {/if}
            {#each abCuts[i] as cut (cut.left)}
              <div
                class="abregion"
                class:disarmed={!abRegion?.armed}
                class:cut-head={!cut.head}
                class:cut-tail={!cut.tail}
                style="left: {cut.left}%; width: {cut.width}%"
              ></div>
            {/each}
          </div>
        {/each}
      {:else}
        <!-- UNDER the played fill: whether a jump there will land, or wait. -->
        {#each bands as [from, to] (from)}
          <div
            class="seekbuffered"
            style="left: {from * 100}%; width: {(to - from) * 100}%"
          ></div>
        {/each}
        <div class="seekfill" style="width: {played * 100}%"></div>
        {#if abRegion}
          <div
            class="abregion"
            class:disarmed={!abRegion.armed}
            style="left: {abRegion.left}%; width: {abRegion.width}%"
          ></div>
        {/if}
        {#each chapterMarks as mark, i (i)}
          <div class="chapmark" style="left: {mark}%"></div>
        {/each}
      {/if}
      <div class="seekknob" style="left: {played * 100}%"></div>
    </div>
  </div>
  {#if title && !mini}
    <!-- Centered on the bar, not between the readouts, which differ in width. Or, on the viewer's choice,
         from the current time on, whose box is as wide as the film's longest time, so the title stands still
         while the digits change. It goes while a preview that comes down into this row is up. -->
    <span
      class="bartitle"
      class:left={titleAlign.side === 'left'}
      class:aside={previewOpen && (place === 'overlap' || place === 'near')}
      style:--time-w="{timeWidth + 0.67}em">{title}</span>
  {/if}
  <!-- A click switches between the length and what is left of it, in real time at the current speed. -->
  <button
    class="time time-toggle"
    class:aside={hideTotal}
    style:min-width="{timeReadout.remaining ? timeWidth + 0.67 : timeWidth}em"
    bind:this={totalEl}
    data-tip={t(timeReadout.remaining ? 'osc.time_show_total' : 'osc.time_show_left')}
    aria-label={t(timeReadout.remaining ? 'osc.time_show_total' : 'osc.time_show_left')}
    onclick={toggleRemaining}
  >
    {timeReadout.remaining && barDuration > 0
      ? `−${formatTime(remainingSeconds(barDuration, barValue, speed))}`
      : formatTime(barDuration)}
  </button>
</div>

<style>
  /* Timecodes above the bar, the bar full-width below: flex order does the arranging. */
  .seekrow {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
  }

  .seekrow .time:first-child {
    order: 1;
    margin-right: auto;
    text-align: left;
  }

  .seekrow .time:last-child {
    order: 2;
    text-align: right;
  }

  .bartitle {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    padding: 0 calc(var(--time-w, 4em) + 16px);
    color: #fff;
    font-size: 14px;
    line-height: 17px;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    transition: opacity 0.15s ease;
  }

  /* Without the room the total's minus sign has at the other end. */
  .bartitle.left {
    padding-left: calc(var(--time-w, 4em) - 0.67em + 12px);
    text-align: left;
  }

  .bartitle.aside {
    opacity: 0;
  }

  .seekwrap {
    order: 3;
    /* The full row: its edges are the window's edge line (see `.controls` in Controls.svelte). */
    flex: 1 0 100%;
    /* The row's, never the track's, which is wider than it at times while the bar changes its layout. */
    min-width: 0;
    margin: 6px 0 0;
    position: relative;
    display: flex;
    align-items: center;
    padding: var(--hit-pad, 6px) 0;
    cursor: pointer;
    touch-action: none;
  }

  .seektrack {
    position: relative;
    /* Its width is its own while the bar changes its layout (bar-motion.ts), wider than the row too. */
    flex: none;
    width: 100%;
    height: var(--track-h, 4px);
    border-radius: calc(var(--track-h, 4px) / 2);
    background: rgba(255, 255, 255, 0.28);
  }

  /* A panel's track is its pieces: the track itself paints nothing. Their ends at a gap are all but square:
     between two round ends a gap of two to four pixels reads as two dots, not as a cut. */
  .seektrack.pieced {
    background: none;
  }

  .seekpiece {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: var(--seek-gap-r, 1px);
    background: rgba(255, 255, 255, 0.28);
  }

  /* The piece under the pointer (`hot`): 6px to 10px about its middle line. A transform, so the layout and the
     hit band are what they were and every layer in the piece grows with it. */
  .seekpiece {
    transition: transform 0.15s ease;
  }

  .seekpiece.hot {
    transform: scaleY(1.6667);
  }

  @media (prefers-reduced-motion: reduce) {
    .seekpiece {
      transition: none;
    }
  }

  .seekpiece.first {
    border-top-left-radius: calc(var(--track-h, 4px) / 2);
    border-bottom-left-radius: calc(var(--track-h, 4px) / 2);
  }

  .seekpiece.last {
    border-top-right-radius: calc(var(--track-h, 4px) / 2);
    border-bottom-right-radius: calc(var(--track-h, 4px) / 2);
  }

  .seekpiece.played {
    background: #fff;
  }

  /* The played part of the piece the playhead is in. */
  .seekpiece .seekfill {
    border-radius: var(--seek-gap-r, 1px) 0 0 var(--seek-gap-r, 1px);
  }

  .seekpiece.first .seekfill {
    border-radius: calc(var(--track-h, 4px) / 2) 0 0 calc(var(--track-h, 4px) / 2);
  }

  /* The A–B band cut by a gap ends square there. */
  .abregion.cut-head {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }

  .abregion.cut-tail {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }

  /* Below the played fill in DOM order. Dimmer than the fill and brighter than the track: the three have to be
     distinguishable at a glance on a 4px strip. */
  .seekbuffered {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.3);
  }

  .seekfill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: #fff;
  }

  /* The A–B segment. The accent, because it lies over the bar's own white fill. Under the chapter notches and
     the knob in DOM order. */
  .abregion {
    position: absolute;
    top: -2px;
    bottom: -2px;
    background: rgba(var(--accent-rgb), 0.55);
    border-radius: 2px;
    /* Its edge under an accent that is white, as the fill is. */
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    transition: background 0.15s ease;
  }

  /* Marks still set, loop not running (playback is past B): faint, since mpv re-arms it by itself the moment
     playback is inside it again. */
  .abregion.disarmed {
    background: rgba(var(--accent-rgb), 0.2);
  }

  /* Chapter boundaries: a notch through both the fill and the empty part. No pointer events: a marker that
     swallowed a click would be a dead pixel column in the middle of the seekbar. */
  .chapmark {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: rgba(16, 16, 22, 0.9);
    pointer-events: none;
  }

  .seekknob {
    position: absolute;
    top: 50%;
    width: var(--knob, 12px);
    height: var(--knob, 12px);
    border-radius: 50%;
    background: #fff;
    /* No ring: a soft shadow parts the knob from the played white and from a bright picture. */
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
    transform: translate(-50%, -50%);
    transition: transform 0.12s ease;
    pointer-events: none;
  }

  .seekwrap:hover .seekknob {
    transform: translate(-50%, -50%) scale(1.3);
  }

  .hovertip {
    position: absolute;
    /* Clear of the knob, whatever its size: from the wrapper's bottom edge to the track's middle, then the
       knob's radius at its 1.3 hover scale, and 8px of air. With the A–B filmstrip up, clear of that too and of
       the times between the two (Osc.svelte). */
    bottom: calc(var(--hit-pad, 6px) + var(--track-h, 4px) / 2 + var(--knob, 12px) * 0.65 + 8px + var(--strip-lift, 0px));
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: #fff;
    font-size: 13px;
    pointer-events: none;
    white-space: nowrap;
    text-shadow: var(--ui-shadow);
  }

  .hovertip.closed {
    display: none;
  }

  .tipplate {
    position: absolute;
    inset: 0;
    z-index: -1;
  }

  /* The time and the chapter's title, one box so that a placement can move the text apart from the frame. */
  .tiptext {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  /* Straight over the picture (the classic bar, and `above` on a panel) the two lines stand on a small plate:
     a shadow alone leaves them weak on white. The text stands 9px (at 2x) from the plate's four edges as the
     eye measures it, from the digits' tops, the last baseline and the glyphs' sides; the line heights are
     said, because the distances are counted from them and a line's height differs between systems. */
  .hovertip:not([data-place='near']):not([data-place='overlap']) .tiptext {
    gap: 2px;
    max-width: var(--thumb-w, 184px);
    padding: 6px 8.5px 5.5px;
    border-radius: 8px;
    background: rgba(16, 16, 22, 0.72);
    line-height: 16px;
    text-shadow: none;
  }

  /* Over an HDR picture shown as HDR, 72 % lets a highlight through brighter than the two lines. */
  @media (dynamic-range: high) {
    .hovertip.hdr:not([data-place='near']):not([data-place='overlap']) .tiptext {
      background: rgba(16, 16, 22, 0.85);
    }

    /* Windows, the window in half float (shell/hdr-text.svelte.ts `halfFloatAlpha`): what 0.85 lets through in
       the 8-bit window. */
    :global(html[data-hdr-window]) .hovertip.hdr:not([data-place='near']):not([data-place='overlap']) .tiptext {
      background: rgba(16, 16, 22, 0.944);
    }
  }

  .hovertip:not([data-place='near']):not([data-place='overlap']) .hover-chapter {
    max-width: 100%;
    margin-top: 0;
    line-height: 15px;
  }

  /* One row (`textRow`): the time whole, and the title cut where the frame's width ends. */
  .hovertip.row .tiptext {
    flex-direction: row;
    align-items: baseline;
    gap: 6px;
    max-width: var(--thumb-w, 184px);
  }

  .hovertip.row .tiptext > span:first-child {
    flex: none;
  }

  .hovertip.row .hover-chapter {
    min-width: 0;
    margin-top: 0;
  }

  /* An ideographic title (`isIdeographic`) stands on the time's middle: it has no alphabetic baseline, its em
     box hangs below it, so on the digits' baseline it stands 3 device px below them. */
  .hovertip.row .hover-chapter.ideo {
    align-self: center;
  }

  /* The classic bar (the minimal theme) draws one row with no plate, on the bar's own darkening. */
  .hovertip.row:not([data-place]) .tiptext {
    padding: 0;
    border-radius: 0;
    background: none;
    text-shadow: var(--ui-shadow);
  }

  /* The denser plate over an HDR picture (above) outranks the rule before this one. */
  @media (dynamic-range: high) {
    .hovertip.hdr.row:not([data-place]) .tiptext {
      background: none;
    }

    /* …and over the half-float rule, which is more specific than the line above. */
    :global(html[data-hdr-window]) .hovertip.hdr.row:not([data-place]) .tiptext {
      background: none;
    }
  }

  /* A readout the preview has come down over (`hideTime`). Its box stays. */
  .time.aside {
    visibility: hidden;
  }

  .hovertip .thumbwrap {
    position: relative;
  }

  /* Capped at the frame's width, the frame shown or not: seek.hoverX is clamped by the popup's width, so a long
     chapter title would push the whole popup past the window edge. The mini player's one line is the
     exception: held, it may take the bar's width less 6px at each end. Its box is the bar's whole width moved
     by the pointer's offset from the middle (`style` above): an absolute box at `left: x` is at most as wide
     as the bar is to the right of x, which would cut the title there. */
  .hovertip[data-place='mini'] {
    left: 0;
    right: 0;
  }

  .hovertip.held[data-place='mini'] .tiptext {
    max-width: calc(100% - 12px);
  }

  .hover-chapter {
    max-width: var(--thumb-w, 184px);
    margin-top: -4px;
    overflow: hidden;
    text-overflow: ellipsis;
    color: #d6d6de;
    font-size: 12px;
  }

  /* 184, border included, is the popup's outer width: `.hover-chapter` is capped at it and `onSeekHover` clamps
     seek.hoverX by half of it, and lowers `--thumb-w` in a window too small for it; the radius shrinks with it.
     `aspect-ratio` follows box-sizing, so the video's shape is the outlined frame's, 2px larger on each side
     than the picture; `object-fit: cover` takes the difference. */
  .hovertip .thumb {
    display: block;
    width: var(--thumb-w, 184px);
    /* The fallback until mpv has reported the video's dimensions, which are set inline. */
    aspect-ratio: 16 / 9;
    object-fit: cover;
    border-radius: min(10px, calc(var(--thumb-w, 184px) / 18));
    border: 2px solid rgba(255, 255, 255, 0.85);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
  }

  /* The newest frame paints over the floor that precedes it. The floor has neither the outline nor the shadow,
     or both would thicken for as long as there are two. */
  .hovertip img.thumb {
    position: relative;
    z-index: 1;
  }

  .hovertip .thumb.off {
    display: none;
  }

  /* Not `visibility`: what is not painted is not decoded either. */
  .hovertip .thumbwrap.fresh {
    opacity: 0;
  }

  .hovertip .thumb.floor {
    position: absolute;
    inset: 0;
    /* Its size is the box's it covers, never from a ratio of its own; and 100 %, not `auto`: an <img> is a
       replaced element, whose `width: auto` is its intrinsic size whatever the insets say. */
    width: 100%;
    height: 100%;
    aspect-ratio: auto;
    z-index: 0;
    border-color: transparent;
    box-shadow: none;
  }

  .hovertip .thumb.placeholder {
    background: rgba(16, 16, 22, 0.8);
  }

  /* The host's layer lies UNDER the page and shows only where the page paints nothing: the box is the outline
     alone, over the page's frames, which fade out to uncover it. */
  .hovertip .thumb.livebox {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    aspect-ratio: auto;
    z-index: 2;
    box-shadow: none;
  }

  .hovertip .thumbwrap.live img.thumb {
    animation: thumb-out 0.14s ease both;
  }

  /* No storyboard frame yet: the box that stood in for one is dark, and goes as the page's frames do. Faded
     rather than taken away: the layer's first placement is a frame or two after the answer, and would show as a
     hole in the popup. */
  .hovertip .thumbwrap.live .thumb.placeholder {
    animation: thumb-out 0.14s ease both;
  }

  /* The exact frame fetched when the pointer comes to rest is often a different scene from the grid frame it
     replaces, so it fades in over that one, which stays under it until the fade is over (`thumbs.fading`). Keep
     the duration under FADE_HOLD_MS in thumbs.svelte.ts, which holds the frame underneath. */
  .hovertip .thumb.fadein {
    animation: thumb-cross 0.14s ease both;
  }

  /* The loader dims the frame it is replacing with a scrim OVER it: a transparent frame would show what is
     behind the popup. `::after`, because the frames are positioned and it has to follow them; the spinner is
     raised over it. */
  .thumbwrap .spinner {
    z-index: 3;
  }

  .thumbwrap.loading::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: min(10px, calc(var(--thumb-w, 184px) / 18));
    background: rgba(0, 0, 0, 0.35);
    z-index: 2;
    pointer-events: none;
  }

  .time {
    color: #e0e0e6;
    font-size: 12px;
    text-align: center;
    text-shadow: var(--ui-shadow);
  }

  /* Not "the preview failed" but "this part has not arrived". */
  .hovertip .thumb.pending {
    display: grid;
    place-items: center;
    color: #6f6f7a;
  }

  .hovertip .thumb.pending svg {
    width: 22px;
    height: 22px;
  }
  /* A button that looks like the readout it is. */
  .time-toggle {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }

  .time-toggle:hover {
    color: #fff;
  }

  .seekrow.mini .time {
    font-size: 10.5px;
  }

  /* The mini player has no side clusters and no edge line to meet. */
  .seekrow.mini .time:first-child {
    margin-left: 8px;
  }

  .seekrow.mini .time:last-child {
    margin-right: 8px;
  }

  .seekrow.mini .seekwrap {
    flex-basis: calc(100% - 12px);
    margin: 2px 6px 0;
  }
  @keyframes thumb-out {
    from {
      opacity: 1;
    }
    to {
      opacity: 0;
    }
  }

  @keyframes thumb-cross {
    from {
      opacity: 0;
    }
  }
</style>
