<script lang="ts">
  /// The A–B filmstrip over the seekbar (`$lib/filmstrip.svelte.ts`): drag moves along the film, the wheel zooms about
  /// the pointer, a click goes there, and the two marks are dragged onto their frames.
  import { crop } from '$lib/crop.svelte';
  import { observedSize } from '$lib/dom';
  import { CUT_LEFT, FRAME_H, labelsIn } from '$lib/filmstrip';
  import { dragMark, dropMark, grabMark, moveStrip, nudgeMark, picturesOf, pickOnStrip, strip, zoomStrip } from '$lib/filmstrip.svelte';
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { player } from '$lib/player.svelte';

  let el = $state<HTMLElement | null>(null);
  $effect(() => {
    if (!el) return;
    strip.width = el.getBoundingClientRect().width;
    const observer = new ResizeObserver((entries) => {
      strip.width = observedSize(entries[entries.length - 1]).width;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });
  // Taken off the page under a held mark: no release comes then.
  $effect(() => dropMark);
  $effect(() => () => void (strip.under = false));

  const x = (at: number) => ((at - strip.view.from) / strip.view.span) * strip.width;
  /// The same at every zoom, but for a clip of a few frames, whose cells are wider than a picture.
  const picW = $derived(Math.max(strip.ideal, ((strip.stride / strip.fps / strip.view.span) * strip.width) / (1 - CUT_LEFT)));

  const labels = $derived(labelsIn(strip.view, strip.stride, strip.width, strip.fps, player.duration, 84));
  /// Closer than a second apart, with its hundredths.
  function label(time: number): string {
    const at = time + 1e-4;
    return labels.fine ? `${formatTime(at)}.${String(Math.floor((at % 1) * 100)).padStart(2, '0')}` : formatTime(at);
  }

  const a = $derived(player.loopA);
  const b = $derived(player.loopB);
  /// The held one stays, wherever it is: taken off the page it would lose the pointer, and the drag its end.
  const marks = $derived(
    ([['a', a], ['b', b]] as const).flatMap(([mark, at]) => (at !== null && (strip.dragging === mark || (x(at) >= -1 && x(at) <= strip.width + 1)) ? [{ mark, at }] : [])),
  );
  const shadeA = $derived(a === null ? 0 : Math.min(strip.width, Math.max(0, x(a))));
  const shadeB = $derived(b === null ? 0 : Math.min(strip.width, Math.max(0, strip.width - x(b))));
  const head = $derived(x(player.timePos));

  const timeAt = (e: MouseEvent) => {
    const r = el!.getBoundingClientRect();
    return strip.view.from + ((e.clientX - r.left) / Math.max(1, r.width)) * strip.view.span;
  };

  const CLICK_SLOP_PX = 3;
  let pan: { id: number; x: number; from: number; moved: boolean } | null = null;
  let panning = $state(false);

  function down(e: PointerEvent) {
    if (e.button !== 0 || pan || strip.dragging) return;
    el!.setPointerCapture(e.pointerId);
    pan = { id: e.pointerId, x: e.clientX, from: strip.view.from, moved: false };
  }
  function move(e: PointerEvent) {
    if (!pan || e.pointerId !== pan.id) return;
    if (!pan.moved && Math.abs(e.clientX - pan.x) < CLICK_SLOP_PX) return;
    pan.moved = panning = true;
    moveStrip(pan.from - ((e.clientX - pan.x) / Math.max(1, strip.width)) * strip.view.span);
  }
  function up(e: PointerEvent) {
    if (!pan || e.pointerId !== pan.id) return;
    const click = !pan.moved && e.type === 'pointerup';
    pan = null;
    panning = false;
    if (click) pickOnStrip(timeAt(e));
  }

  /// From the pointer to the mark's line at the press, so that the mark does not jump under it.
  let grip = 0;
  let held = -1;
  function markDown(e: PointerEvent, mark: 'a' | 'b', at: number) {
    e.stopPropagation();
    if (e.button !== 0 || held !== -1) return;
    held = e.pointerId;
    grip = timeAt(e) - at;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    grabMark(mark);
  }
  let pressed = 0;
  function markMove(e: PointerEvent) {
    if (e.pointerId !== held) return;
    e.stopPropagation();
    // A press that has not moved leaves the mark on its frame.
    pressed += Math.abs(e.movementX);
    if (pressed >= 1) dragMark(Math.max(strip.view.from, Math.min(strip.view.from + strip.view.span, timeAt(e) - grip)));
  }
  function markUp(e: PointerEvent) {
    if (e.pointerId !== held) return;
    e.stopPropagation();
    letGo();
  }
  function letGo() {
    held = -1;
    pressed = 0;
    dropMark();
  }

  const LINE_PX = 16;
  function wheel(e: WheelEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (strip.dragging || pan) return;
    const px = e.deltaMode === 1 ? LINE_PX : 1;
    // Shift turns a mouse's wheel sideways, by the system on macOS and here elsewhere.
    const side = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      moveStrip(strip.view.from + ((side * px) / Math.max(1, strip.width)) * strip.view.span);
      return;
    }
    const r = el!.getBoundingClientRect();
    // One event is a notch of a mouse at most: a fast wheel must not go from the film to a frame in one step.
    const by = Math.max(-100, Math.min(100, e.deltaY * px));
    zoomStrip(Math.exp(by * (e.ctrlKey ? 0.01 : 0.004)), (e.clientX - r.left) / Math.max(1, r.width));
  }

  function key(e: KeyboardEvent, mark: 'a' | 'b') {
    const by = e.code === 'ArrowLeft' ? -1 : e.code === 'ArrowRight' ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    nudgeMark(mark, by);
  }
</script>

<!-- A window that loses the focus may never hear of the release. -->
<svelte:window onblur={letGo} />

<!-- The pointer's own ways about the strip have twins on the seekbar and the keys; the marks are sliders. -->
<div
  class="abstrip"
  class:panning
  role="group"
  aria-label={t('strip.label')}
  bind:this={el}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onpointerenter={() => (strip.under = true)}
  onpointerleave={() => (strip.under = false)}
  onwheel={wheel}
>
  <div class="striptimes" aria-hidden="true">
    {#each labels.times as time (time)}
      {#if x(time) < strip.width - (labels.fine ? 64 : 44)}
        <span style:transform="translateX({x(time)}px)">{label(time)}</span>
      {/if}
    {/each}
  </div>
  <div class="stripframes" style:height="{FRAME_H}px">
    {#each strip.cells as n (n)}
      <!-- As wide as its picture, with the next cell over its right: a cell that comes or goes uncovers a picture, never
           the ground. -->
      {@const pictures = picturesOf(n)}
      <div class="stripcell" class:dark={pictures[0]?.far} style:width="{picW * (1 - CUT_LEFT)}px" style:transform="translateX({x(n / strip.fps)}px)">
        {#each pictures as { url, far }, i (url)}
          <img
            src={url}
            class:far
            class:late={i > 0}
            alt=""
            draggable="false"
            style="left: {-picW * CUT_LEFT}px; width: {picW}px; height: {picW / strip.aspect}px; object-position: {crop.objectPosition}"
          />
        {/each}
      </div>
    {/each}
    <div class="stripshade" style:width="{shadeA}px"></div>
    <div class="stripshade end" style:width="{shadeB}px"></div>
  </div>
  {#each strip.cuts as cut (cut)}
    {#if x(cut) > 0 && x(cut) < strip.width}
      <div class="stripcut" style:transform="translateX({x(cut)}px)"></div>
    {/if}
  {/each}
  {#if head >= 0 && head <= strip.width}
    <div class="striphead" style:transform="translateX({head}px)"></div>
  {/if}
  {#each marks as { mark, at } (mark)}
    <div
      class="stripmark {mark}"
      class:held={strip.dragging === mark}
      role="slider"
      tabindex="0"
      aria-label={t(mark === 'a' ? 'strip.mark_a' : 'strip.mark_b')}
      aria-valuemin={0}
      aria-valuemax={player.duration}
      aria-valuenow={at}
      aria-valuetext={formatTime(at)}
      style:transform="translateX({Math.max(0, Math.min(strip.width, x(at)))}px)"
      onpointerdown={(e) => markDown(e, mark, at)}
      onpointermove={markMove}
      onpointerup={markUp}
      onpointercancel={markUp}
      onlostpointercapture={markUp}
      onkeydown={(e) => key(e, mark)}
    >
      <span class="stripflag">{mark === 'a' ? 'A' : 'B'}</span>
    </div>
  {/each}
</div>

<style>
  /* `STRIP_PX` (filmstrip.ts) is this box with its margin: 18 of times, 64 of frames, 8 to the row under it. */
  .abstrip {
    position: relative;
    height: 82px;
    margin-bottom: 8px;
    cursor: grab;
    touch-action: none;
    user-select: none;
    animation: strip-in 0.16s ease both;
  }
  .abstrip.panning {
    cursor: grabbing;
  }
  @keyframes strip-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .abstrip { animation: none; }
  }

  .striptimes {
    position: relative;
    height: 18px;
    overflow: hidden;
    color: #fff;
    font-size: 12px;
    line-height: 14px;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
    pointer-events: none;
  }
  .striptimes span {
    position: absolute;
    left: 3px;
    top: 0;
    white-space: nowrap;
  }

  .stripframes {
    position: relative;
    overflow: hidden;
    border-radius: 6px;
    background: rgba(0, 0, 0, 0.55);
  }
  .stripcell {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    overflow: hidden;
    border-left: 1px solid rgba(0, 0, 0, 0.45);
  }
  .stripcell img {
    position: absolute;
    top: 50%;
    max-width: none;
    object-fit: cover;
    transform: translateY(-50%);
    pointer-events: none;
  }

  .stripcell img.far {
    opacity: 0.35;
  }
  /* A dimmed picture is not mixed with the one the cell lies over. */
  .stripcell.dark {
    background: #000;
  }
  .stripcell,
  .stripcell img.late {
    animation: strip-in 0.14s ease both;
  }
  @media (prefers-reduced-motion: reduce) {
    .stripcell,
    .stripcell img.late { animation: none; }
  }

  .stripshade {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.45);
    pointer-events: none;
  }
  .stripshade.end {
    left: auto;
    right: 0;
  }

  /* A cut: a tick across the frames' top edge. */
  .stripcut {
    position: absolute;
    left: -1px;
    top: 14px;
    width: 2px;
    height: 9px;
    border-radius: 1px;
    background: #fff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
    pointer-events: none;
  }

  .striphead {
    position: absolute;
    left: -1px;
    top: 16px;
    bottom: -2px;
    width: 2px;
    border-radius: 1px;
    background: #fff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
    pointer-events: none;
  }

  /* The line, and 22px of it to take hold of, on the loop's own side where its letter stands. */
  .stripmark {
    position: absolute;
    top: 18px;
    bottom: 0;
    left: 0;
    width: 22px;
    cursor: ew-resize;
    touch-action: none;
  }
  .stripmark.a {
    margin-left: -4px;
  }
  .stripmark.b {
    margin-left: -18px;
  }
  .stripmark::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 3px;
    width: 3px;
    background: var(--accent-hi);
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
  }
  .stripmark.b::before {
    left: 16px;
  }
  .stripflag {
    position: absolute;
    top: 0;
    left: 3px;
    width: 18px;
    height: 18px;
    border-radius: 0 0 5px 0;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 600;
    line-height: 18px;
    text-align: center;
  }
  .stripmark.b .stripflag {
    left: 1px;
    border-radius: 0 0 0 5px;
  }
  .stripmark:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: 1px;
    border-radius: 4px;
  }
</style>
