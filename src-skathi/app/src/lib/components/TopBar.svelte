<script lang="ts">
  /// The title bar: window buttons, the centered video title, the update button, and the torrent readout
  /// that hangs below it.
  ///
  /// With a panel for a control bar (glass or matte) its parts are islands: pieces of the bar's own
  /// material, so there is no shade over the picture. The classic bar keeps the shade. On the start
  /// screen the parts stand in the same places with nothing under them.
  import { onDestroy, type Snippet } from 'svelte';
  import AppMark from './AppMark.svelte';
  import Parts from './Parts.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { appearance } from '$lib/appearance.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { borderHeight } from '$lib/dom';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { t } from '$lib/i18n.svelte';
  import { chipPulse, reducedMotion } from '$lib/loop';
  import { markMorph, type MarkShape } from '$lib/mark-home';
  import { withKey } from '$lib/keys.svelte';
  import { faded } from '$lib/faded.svelte';
  import { IS_MAC } from '$lib/platform';
  import { notesTip, parseReleaseNotes } from '$lib/release-notes';
  import { player } from '$lib/player.svelte';
  import { backToStart } from '$lib/start-screen.svelte';
  import { bars } from '$lib/bars.svelte';
  import { EDGE_GAP } from '$lib/window-look';
  import { titleAlign } from '$lib/title-align.svelte';
  import { windowLook } from '$lib/window-look.svelte';
  import { sync } from '$lib/sync/apply.svelte';
  import { formatCode } from '$lib/sync/protocol';
  import { wire, type RoomEvent } from '$lib/sync/wire.svelte';
  import type { TorrentStatus } from '$lib/torrent.svelte';
  import type { StallReadout } from '$lib/buffering-readout';
  import { fmtSpeed } from '$lib/units';
  import type { Waiting } from '$lib/updater.svelte';
  import { Tween } from 'svelte/motion';
  import { linear } from 'svelte/easing';

  interface Props {
    idle: boolean;
    mini: boolean;
    /// No file open, so the scrim has nothing to darken.
    noVideo: boolean;
    fullscreen: boolean;
    /// How much room the centered title may take before it would run into the window buttons.
    barSide: number;
    /// What the right cluster takes: all a title that starts at the left has to clear.
    rightSide: number;
    barTitleText: string;
    titleSlide: string;
    brandEl: HTMLElement | null;
    chromeEl: HTMLElement | null;
    /// `body` is the release's notes from the update feed, shown as the button's
    /// tooltip; absent for a release packed without them.
    updateAvail: Waiting | null;
    updatePct: number | null;
    /// The download is in and being prepared: no percent, a label of its own.
    updatePreparing: boolean;
    /// Downloaded: the button restarts the player into it.
    updateReady: boolean;
    torrentChip: TorrentStatus | null;
    torrentLabel: string | readonly string[] | null;
    /// A stream stopped mid-film to refill its cache (`opening.streamStall`).
    streamStall: StallReadout | null;
    onTitlebarMouseDown: (e: MouseEvent) => void;
    onInstallUpdate: () => void;
    onMinimize: () => void;
    onClose: () => void;
    onToggleFullscreen: () => void;
    onExitFullscreen: () => void;
    onBarHover: (over: boolean) => void;
    /// Raise the room panel.
    onOpenRoom: () => void;
    /// The panel is up: it stands where the chip is.
    roomOpen: boolean;
    /// Hold the chrome up while the pointer is on the chip: a button that fades out under a resting cursor
    /// cannot be pressed.
    onChipHover: (over: boolean) => void;
    /// The announcement's button (announce.svelte.ts), beside the update button; null: none.
    /// `folded`: the mark alone, the film's title comes first. `accent`: the feed's emphasis,
    /// answered with a filled button in the accent; otherwise a neutral fill.
    news?: { label: string; tag: string | null; tip: string; accent: boolean; folded: boolean; onclick: () => void } | null;
  }

  let {
    idle,
    mini,
    noVideo,
    fullscreen,
    barSide,
    rightSide,
    barTitleText,
    titleSlide,
    brandEl = $bindable(),
    chromeEl = $bindable(),
    updateAvail,
    updatePct,
    updatePreparing,
    updateReady,
    torrentChip,
    torrentLabel,
    streamStall,
    onTitlebarMouseDown,
    onInstallUpdate,
    onMinimize,
    onClose,
    onToggleFullscreen,
    onExitFullscreen,
    onBarHover,
    news = null,
    onOpenRoom,
    roomOpen,
    onChipHover,
  }: Props = $props();

  /// The download's fill, glided from one reading to the next: linear and a little longer than the poll
  /// (250 ms, `POLL_MS` in updater.svelte.ts), so that it is still moving when the next one comes. By the
  /// script on every frame: a CSS transition of `background-size` is drawn in steps. A new download
  /// starts from 0 at once.
  const FILL_GLIDE_MS = 320;
  const fill = new Tween(0, { easing: linear });
  $effect(() => {
    const pct = updatePct;
    if (pct === null) void fill.set(0, { duration: 0 });
    else void fill.set(pct, { duration: reducedMotion() ? 0 : FILL_GLIDE_MS });
  });

  /// What the waiting release changed, on hover (release-notes.ts). No notes, no tip.
  const updateTip = $derived.by(() => {
    if (!updateAvail) return undefined;
    const notes = parseReleaseNotes(updateAvail.body);
    if (!notes) return undefined;
    return notesTip(t('bar.update_notes', { version: updateAvail.version }), notes, (n) => t('bar.update_more', { n }));
  });

  const isles = $derived(appearance.panel);
  /// What a side takes, from the window's edge: an island stands in from it, and on macOS the system's
  /// three buttons end at 81px.
  const side = $derived(isles ? Math.max(barSide + EDGE_GAP, IS_MAC ? 97 : 0) : barSide);
  /// The title starts at the left (title-align.svelte.ts): on macOS after the system's buttons, or at the
  /// window's edge in fullscreen; on Windows after the mark, in the player's name's place.
  const atLeft = $derived(titleAlign.side === 'left' && barTitleText !== '' && !noVideo);
  const start = $derived(fullscreen ? (isles ? EDGE_GAP : 18) : isles ? 91 : 97);
  /// What the right side takes from the window's edge, with the gap before it.
  const end = $derived(rightSide + (isles ? 2 * EDGE_GAP : 16));
  /// The title at the top: unless the viewer moved it into the control bar, and while there is room for
  /// more than a word of it.
  const titleUp = $derived(
    !isles ||
      (barTitleText !== '' &&
        appearance.drawn.title !== 'bar' &&
        (atLeft ? bars.windowW - (IS_MAC ? start : 60) - end : bars.windowW - 2 * side) > 120),
  );
  /// Windows: the title is in the mark's own cluster.
  const named = $derived(!IS_MAC && atLeft && titleUp);

  // ---- the room indicator ----

  /// How long an arrival or a departure stays on the chip before it goes back to the roster.
  const EVENT_MS = 4500;
  /// Names shown before the rest become "+N"; the panel lists everybody.
  const ROSTER_MAX = 4;

  let shownEvent = $state<RoomEvent | null>(null);

  $effect(() => {
    const next = wire.event;
    if (!next) return;
    shownEvent = next;
    const timer = setTimeout(() => {
      // Only if it is still the one shown: a second arrival replaces it.
      if (shownEvent === next) shownEvent = null;
    }, EVENT_MS);
    return () => clearTimeout(timer);
  });

  const roster = $derived(wire.members.slice(0, ROSTER_MAX));

  /// The connection to the room went and is being got back: the chip stays, and says so at once.
  const roomLost = $derived(wire.phase === 'connecting' && wire.room !== '');

  /// The chip stays up through the idle fade for what the viewer needs to see without touching anything.
  const alert = $derived(
    roomLost || wire.waiting.length > 0 || sync.opening || sync.failed || sync.asking || shownEvent !== null,
  );

  /// Off the page once faded, not only transparent — `faded` says why.
  const barGone = faded(() => idle);
  const torGone = faded(() => idle && !player.stalled);
  const roomGone = faded(() => idle && !alert);

  function eventText(e: RoomEvent): string {
    const name = e.name || t('sync.anon');
    if (e.kind === 'joined') return t('sync.ev_joined', { name });
    if (e.kind === 'left') {
      if (e.me) return t('sync.ev_left_host_you', { name });
      if (e.host !== undefined) return t('sync.ev_left_host', { name, host: e.host || t('sync.anon') });
      return t('sync.ev_left', { name });
    }
    if (e.kind === 'late') return t('sync.ev_late', { name });
    if (e.kind === 'away') return t('sync.ev_away', { name });
    if (e.kind === 'restored') return t('sync.ev_restored');
    return e.me ? t('sync.ev_host_you') : t('sync.ev_host', { name });
  }

  /// The mark under the pointer turns into a house (mark-home.ts). Held here and not in the mark: going to
  /// the start screen takes the button away, and the mark left in its place turns back from there.
  let overHome = $state(false);
  let markShape = $state.raw<MarkShape | null>(null);
  const mark = markMorph((shape) => (markShape = shape), reducedMotion);
  onDestroy(mark.stop);
  $effect(() => {
    // A bar that went, or a button that did, is not sure to be told the pointer left it.
    if (idle || !player.hasFile) overHome = false;
    mark.to(overHome);
  });
</script>

{#snippet brandMark()}
  <!-- With a file open the mark is the way home. Without one it stays inert, so pressing it drags the
       window as the rest of the bar does. -->
  {#if player.hasFile}
    <button
      class="home"
      data-tip={withKey(t('ctx.back_to_start'), 'back_to_start')}
      aria-label={t('ctx.back_to_start')}
      onpointerenter={() => (overHome = true)}
      onpointermove={() => (overHome = true)}
      onpointerleave={() => (overHome = false)}
      onclick={() => void backToStart()}
    >{@render brandGlyphs()}</button>
  {:else}
    {@render brandGlyphs()}
  {/if}
{/snippet}

{#snippet brandGlyphs()}
  <AppMark class="logo" bright shape={markShape} />
  {#if !named}<span class="appname">{APP_NAME}</span>{/if}
{/snippet}

{#snippet filmTitle()}
  <span
    class="title"
    class:slide-out-next={titleSlide === 'out-next'}
    class:slide-out-prev={titleSlide === 'out-prev'}
    class:slide-prep-next={titleSlide === 'prep-next'}
    class:slide-prep-prev={titleSlide === 'prep-prev'}>{barTitleText}</span>
{/snippet}

{#snippet notices()}
  {#if news}
    <button
      class="newsbtn"
      class:accent={news.accent}
      class:folded={news.folded}
      data-tip={news.folded ? `${news.label}: ${news.tip}` : news.tip}
      data-tip-below
      aria-label={news.label}
      onclick={news.onclick}
    >
      <AppMark class="newsbtn-mark" />
      {#if !news.folded}
        <span>{news.label}</span>
        {#if news.tag}<span class="newsbtn-tag">{news.tag}</span>{/if}
      {/if}
    </button>
  {/if}
  {#if updateAvail}
    <button
      class="updbtn"
      data-tip={updateTip}
      data-tip-below
      class:progressing={updatePct !== null}
      style:background-size={updatePct !== null ? `${fill.current}% 100%` : undefined}
      onclick={onInstallUpdate}
      aria-disabled={updatePct !== null}
    >
      {updatePreparing
        ? t('bar.update_preparing')
        : updatePct !== null
        ? t('bar.downloading', { percent: updatePct })
        : updateReady
          ? t('bar.update_restart')
          : t('bar.update', { version: updateAvail.version })}
    </button>
  {/if}
{/snippet}

<div
  class="topbar"
  {@attach borderHeight((px) => (chrome.topBarPx = px))}
  class:hidden={idle}
  class:gone={barGone.on}
  class:mini
  class:isles
  class:bare={noVideo}
  style="--bar-side: {side}px; --bar-start: {start}px; --bar-end: {end}px"
  data-drag-region={IS_MAC || undefined}
  role="presentation"
  onmousedown={onTitlebarMouseDown}
  onmouseenter={() => (onBarHover(true))}
  onmouseleave={() => (onBarHover(false))}
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
>
  {#if !noVideo && !isles}
    <div class="topscrim" class:hdr={hdrPicture.on} aria-hidden="true"></div>
  {/if}
  {#if !IS_MAC}
    <div class="brand isle isle-brand" data-isle="brand" class:named class:noted={!!news || !!updateAvail} bind:this={brandEl}>
      {@render brandMark()}
      {#if named}{@render filmTitle()}{/if}
      <!-- With the window buttons each on a glass of its own there is no island at the right to hold these. -->
      {#if isles && (news || updateAvail)}<span class="notes">{@render notices()}</span>{/if}
    </div>
  {/if}
  {#if titleUp && !named}
  <div class="titlecenter" class:left={atLeft}>
    <span class="isle isle-title" data-isle="title">{@render filmTitle()}</span>
  </div>
  {/if}
  <div class="chrome" data-isle="chrome" class:isle={IS_MAC} class:isle-brand={IS_MAC} class:noted={!!news || !!updateAvail} bind:this={chromeEl}>
  {#if IS_MAC || !isles}{@render notices()}{/if}
  <!-- On macOS these are the system's traffic lights. -->
  {#if !IS_MAC}
    <div class="winbtns" data-isle="buttons" class:round={isles && windowLook.buttons === 'round'} class:isle={isles && windowLook.buttons === 'island'} class:isle-buttons={isles && windowLook.buttons === 'island'}>
      <!-- The line on a whole pixel row (5 to 6) at 100 %: at y=5 it is spread over two at half strength. -->
      <button class="winbtn" data-tip={t('bar.minimize')} aria-label={t('bar.minimize')} onclick={onMinimize}>
        <span class="disc isle-disc" data-isle="min"><svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 5.5h10"/></svg></span>
      </button>
      {#if fullscreen}
        <button class="winbtn fsx" data-tip={t('bar.fullscreen_exit_esc')} aria-label={t('bar.fullscreen_exit_esc')} onclick={() => onExitFullscreen()}>
          <span class="disc isle-disc" data-isle="fs"><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M9.2 5.2v2a2 2 0 0 1-2 2h-2M18.8 9.2h-2a2 2 0 0 1-2-2v-2M14.8 18.8v-2a2 2 0 0 1 2-2h2M5.2 14.8h2a2 2 0 0 1 2 2v2"/></svg></span>
        </button>
      {:else}
        <button class="winbtn fsx" data-tip={withKey(t('bar.fullscreen'), 'fullscreen')} aria-label={t('bar.fullscreen')} onclick={() => onToggleFullscreen()}>
          <span class="disc isle-disc" data-isle="fs"><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M5.6 9.4V7.6a2 2 0 0 1 2-2h1.8M14.6 5.6h1.8a2 2 0 0 1 2 2v1.8M18.4 14.6v1.8a2 2 0 0 1-2 2h-1.8M9.4 18.4H7.6a2 2 0 0 1-2-2v-1.8"/></svg></span>
        </button>
      {/if}
      <button class="winbtn close" data-tip={t('bar.close')} aria-label={t('bar.close')} onclick={onClose}>
        <span class="disc isle-disc" data-isle="close"><svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10"/></svg></span>
      </button>
    </div>
  {/if}
  {#if IS_MAC}
    <div class="brand brand-right">{@render brandMark()}</div>
  {/if}
  </div>
</div>

<!-- The torrent readout. OUTSIDE `.topbar`: it has to survive the UI going idle, which is when a torrent
     runs out of pieces and the picture freezes. Top-right, because top-left is where `.osd` appears and
     would cover it. -->
{#if torrentChip}
  <div
    class="torchip afloat"
    class:hidden={idle && !player.stalled}
    class:gone={torGone.on}
    class:waiting={player.stalled}
  >
    <div class="torchip-line">
      <svg class="torchip-icon" viewBox="0 0 16 16" aria-hidden="true" {@attach player.stalled ? chipPulse : null}>
        <path
          d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <!-- Stalling outranks the loading overlay's sentence: it is what the viewer looks at the chip for. -->
      {#if player.stalled || typeof torrentLabel === 'string' || !torrentLabel}
        <span>{player.stalled ? t('load.stalled') : (torrentLabel ?? '')}</span>
      {:else}
        <Parts line={torrentLabel} />
      {/if}
    </div>
    {#if torrentChip.file_size > 0}
      <div class="torchip-bar">
        <span style="width: {(torrentChip.file_done / torrentChip.file_size) * 100}%"></span>
      </div>
    {/if}
  </div>
{/if}

<!-- A stream's stall, in the torrent chip's place and look; a torrent keeps its own chip, which knows
     about peers. Up only while the stall lasts, so it has no idle rule. The bar is the refill towards
     `cache-pause-wait`, the rate how fast it is arriving. -->
{#if streamStall && !torrentChip}
  <div class="torchip afloat waiting">
    <div class="torchip-line">
      <svg class="torchip-icon" viewBox="0 0 16 16" aria-hidden="true" {@attach chipPulse}>
        <path
          d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      {#if streamStall.speed !== null}
        <Parts
          line={[
            streamStall.percent !== null ? t('load.buffering', { percent: streamStall.percent }) : t('load.stalled'),
            fmtSpeed(streamStall.speed),
          ]}
        />
      {:else}
        <span>{streamStall.percent !== null ? t('load.buffering', { percent: streamStall.percent }) : t('load.stalled')}</span>
      {/if}
    </div>
    {#if streamStall.progress !== null}
      <div class="torchip-bar"><span style="width: {streamStall.progress * 100}%"></span></div>
    {/if}
  </div>
{/if}

<!-- Watching together. OUTSIDE `.topbar`, as the torrent readout is: that the room is waiting for
     somebody has to survive the UI going idle. Below the torrent chip: both may be up. -->
{#if (wire.on || roomLost) && !roomOpen}
  <!-- A control, unlike the readouts beside it, so it takes clicks; while faded it must not, and
       `pointer-events` goes with the opacity. -->
  <button
    class="roomchip afloat"
    class:below={!!torrentChip || !!streamStall}
    class:hidden={idle && !alert}
    class:gone={roomGone.on}
    class:waiting={alert}
    data-tip={t('sync.chip_tip')}
    aria-label={t('sync.chip_tip')}
    onclick={onOpenRoom}
    onmouseenter={() => onChipHover(true)}
    onmouseleave={() => onChipHover(false)}
  >
    <div class="roomchip-line">
      <svg class="roomchip-icon" viewBox="0 0 16 16" aria-hidden="true" {@attach alert ? chipPulse : null}>
        <path
          d="M6 7.2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm5.2.6a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2ZM1.8 13c0-2.1 1.9-3.4 4.2-3.4S10.2 10.9 10.2 13m1.2-3.2c1.7.2 3 1.2 3 2.9"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span class="roomchip-code">{formatCode(wire.room)}</span>
    </div>

    <!-- One line under the code: what the room is waiting for, what just happened to its membership, or who
         is here. Ranked rather than stacked: a chip that grows a line reflows the corner of the picture. -->
    <div class="roomchip-line roomchip-second">
      {#if roomLost}
        <span>{t('sync.reconnecting')}</span>
      {:else if sync.failed}
        <span>{t('sync.open_failed')}</span>
      {:else if sync.opening}
        <span>{t('sync.opening')}</span>
      {:else if sync.holdingUp}
        <span>{t('sync.waiting_you')}</span>
      {:else if wire.waiting.length === 1}
        <span>{t('sync.waiting_one', { name: wire.waitingFor[0]?.name || t('sync.anon') })}</span>
      {:else if wire.waiting.length > 1}
        <span>{t('sync.waiting_many', { count: wire.waiting.length })}</span>
      {:else if shownEvent}
        <span class="roomchip-event">{eventText(shownEvent)}</span>
      {:else if sync.own}
        <span>{t('sync.elsewhere_chip')}</span>
      {:else}
        <!-- Everybody listed is connected: the relay drops a member the moment their socket goes. The dot is
             whether they are ready to be played to. -->
        {#each roster as member (member.id)}
          <span class="roomchip-who" class:me={member.id === wire.me}>
            <i class="roomchip-dot" class:loading={!member.ready || member.away} {@attach !member.ready || member.away ? chipPulse : null}></i>
            {member.id === wire.me ? t('sync.you') : member.name || t('sync.anon')}
          </span>
        {/each}
        {#if wire.members.length > roster.length}
          <span class="roomchip-who">{t('sync.more', { count: wire.members.length - roster.length })}</span>
        {/if}
      {/if}
    </div>
  </button>
{/if}

<style>
  .topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    /* The HIT AREA: the gradient tail lives in .topscrim, which catches no events, or clicks on a faint shadow
       would be lost to the player. */
    height: 48px;
    /* `--chrome-fade` is the page's (`chrome-fade.ts`): the viewer's speed, none while the window changes into
       the mini player, and a short one while it moves under the bars. */
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  /* An element and not `.topbar::before`: Skathi paints a color on a pseudo-element but not a gradient. */
  .topscrim {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 84px;
    /* Held for its first 8 %, then one S-curve down to nothing, in 16 steps: 0.57 at the title's line (4.5:1 over
       a white picture, with its shadow). With fewer stops every change of slope reads as an edge. */
    background: linear-gradient(
      to bottom,
      rgba(0, 0, 0, 0.660) 0%,
      rgba(0, 0, 0, 0.660) 6.25%,
      rgba(0, 0, 0, 0.659) 12.50%,
      rgba(0, 0, 0, 0.651) 18.75%,
      rgba(0, 0, 0, 0.629) 25%,
      rgba(0, 0, 0, 0.590) 31.25%,
      rgba(0, 0, 0, 0.534) 37.50%,
      rgba(0, 0, 0, 0.463) 43.75%,
      rgba(0, 0, 0, 0.384) 50%,
      rgba(0, 0, 0, 0.300) 56.25%,
      rgba(0, 0, 0, 0.218) 62.50%,
      rgba(0, 0, 0, 0.145) 68.75%,
      rgba(0, 0, 0, 0.084) 75%,
      rgba(0, 0, 0, 0.040) 81.25%,
      rgba(0, 0, 0, 0.013) 87.50%,
      rgba(0, 0, 0, 0.002) 93.75%,
      rgba(0, 0, 0, 0.000) 100%
    );
    pointer-events: none;
  }

  /* An HDR picture shown as HDR: its highlights are several times the interface's white, and a third of that
     through the scrim is as bright as the title. The same curve from 0.9. */
  @media (dynamic-range: high) {
    .topscrim.hdr {
      background: linear-gradient(
        to bottom,
        rgba(0, 0, 0, 0.900) 0%,
        rgba(0, 0, 0, 0.900) 6.25%,
        rgba(0, 0, 0, 0.899) 12.50%,
        rgba(0, 0, 0, 0.888) 18.75%,
        rgba(0, 0, 0, 0.858) 25%,
        rgba(0, 0, 0, 0.804) 31.25%,
        rgba(0, 0, 0, 0.728) 37.50%,
        rgba(0, 0, 0, 0.632) 43.75%,
        rgba(0, 0, 0, 0.523) 50%,
        rgba(0, 0, 0, 0.409) 56.25%,
        rgba(0, 0, 0, 0.298) 62.50%,
        rgba(0, 0, 0, 0.197) 68.75%,
        rgba(0, 0, 0, 0.115) 75%,
        rgba(0, 0, 0, 0.055) 81.25%,
        rgba(0, 0, 0, 0.018) 87.50%,
        rgba(0, 0, 0, 0.003) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }

    /* Windows, the window in half float (shell/hdr-text.svelte.ts): the alpha that lets through what the stops
       above do in the 8-bit window, each through `halfFloatAlpha`. */
    :global(html[data-hdr-window]) .topscrim.hdr {
      background: linear-gradient(
        to bottom,
        rgba(0, 0, 0, 0.967) 0%,
        rgba(0, 0, 0, 0.967) 6.25%,
        rgba(0, 0, 0, 0.967) 12.50%,
        rgba(0, 0, 0, 0.961) 18.75%,
        rgba(0, 0, 0, 0.947) 25%,
        rgba(0, 0, 0, 0.922) 31.25%,
        rgba(0, 0, 0, 0.879) 37.50%,
        rgba(0, 0, 0, 0.810) 43.75%,
        rgba(0, 0, 0, 0.717) 50%,
        rgba(0, 0, 0, 0.596) 56.25%,
        rgba(0, 0, 0, 0.461) 62.50%,
        rgba(0, 0, 0, 0.325) 68.75%,
        rgba(0, 0, 0, 0.190) 75%,
        rgba(0, 0, 0, 0.091) 81.25%,
        rgba(0, 0, 0, 0.030) 87.50%,
        rgba(0, 0, 0, 0.005) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }
  }

  .brand {
    position: absolute;
    top: 0;
    left: 18px;
    height: 48px;
    display: flex;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }

  /* macOS: the window buttons are the system's, on the left, so the brand is at the right: caption, then mark. */
  .brand.brand-right {
    position: static;
    /* Skathi lays out `static` as `relative`, so the base rule's `left: 18px` would push the brand past the
       window's edge. */
    left: auto;
    height: auto;
    flex-direction: row-reverse;
    padding-right: 18px;
  }
  /* Its own flex row (Skathi does not resolve `flex-direction: inherit`), so it follows `.brand` here. */
  .brand.brand-right .home {
    flex-direction: row-reverse;
  }

  /* Only the mark and the name take the pointer; the rest of `.brand` lets a press through to the bar, which
     drags the window. */
  .brand .home {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    pointer-events: auto;
    cursor: pointer;
  }

  .brand .home:hover .appname {
    color: #fff;
  }

  .brand :global(.logo) {
    width: 18px;
    height: 18px;
    filter: var(--ui-shadow-drop);
  }

  .brand .appname {
    /* A muted gray reads as semi-transparent and disappears on a bright frame. */
    color: #e8e8ec;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.02em;
    text-shadow: var(--ui-shadow);
    /* The box is shrink-to-fit, and a width measured against the wrong font is kept after the right one
       arrives: see +layout.ts. */
    white-space: nowrap;
  }

  .titlecenter {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 48px;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .topbar.hidden {
    opacity: 0;
    pointer-events: none;
  }

  /* A transparent layer is still painted, and the title and the chips under it change while it is. */
  .topbar.gone,
  .torchip.gone,
  .roomchip.gone {
    visibility: hidden;
  }

  /* At the right, because `.osd` stands within two pixels of this place at the left and would cover it. Never
     interactive: a readout that eats clicks over the video reads as the player ignoring them. */
  .torchip {
    position: absolute;
    /* 10px under the title bar (`--top-reach`, bars.svelte.ts). */
    top: calc(var(--top-reach, 48px) + 10px);
    /* The window's edge line (see `.controls` in Controls.svelte), or clear of the room's panel
       (`--side-reach`, bars.svelte.ts). */
    right: max(20px, var(--side-reach, 0px));
    display: flex;
    flex-direction: column;
    gap: 5px;
    /* Wide enough that the rate and the peer count changing width does not make the chip breathe. */
    min-width: 172px;
    padding: 7px 11px 8px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    background: rgba(16, 16, 22, 0.82);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
    color: #d6d6de;
    font-size: 11.5px;
    pointer-events: none;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .torchip.hidden {
    opacity: 0;
  }

  /* Stalled is the one state that stays up through idle, so it has the accent. */
  .torchip.waiting {
    color: #e8e8ec;
    border-color: rgba(var(--accent-hi-rgb), 0.45);
  }

  .torchip-line {
    display: flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
  }

  .torchip-icon {
    /* Or a long label squashes the arrow. */
    flex: none;
    width: 12px;
    height: 12px;
    color: #8f8f9c;
  }

  .torchip.waiting .torchip-icon {
    color: var(--accent-hi);
    /* The arrow pulses (`chipPulse`): nothing is arriving. */
  }

  .torchip-bar {
    height: 2px;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.14);
    overflow: hidden;
  }

  .torchip-bar span {
    display: block;
    height: 100%;
    border-radius: 1px;
    /* White, not the accent: this reports a value, as `.seekfill` does. */
    background: rgba(255, 255, 255, 0.75);
    transition: width 0.3s ease;
  }

  /* The same box as `.torchip`. */
  .roomchip {
    position: absolute;
    /* 10px under the title bar (`--top-reach`, bars.svelte.ts). */
    top: calc(var(--top-reach, 48px) + 10px);
    right: 20px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    padding: 7px 11px 8px;
    text-align: left;
    cursor: pointer;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    background: rgba(16, 16, 22, 0.82);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
    color: #d6d6de;
    font-size: 11.5px;
    transition:
      opacity var(--chrome-fade, 0.25s) ease,
      background 0.15s ease,
      border-color 0.15s ease;
  }

  .roomchip:hover {
    background: rgba(26, 26, 34, 0.94);
    border-color: rgba(255, 255, 255, 0.2);
  }

  /* The torrent chip's own height plus the gap between them. */
  .roomchip.below {
    top: calc(var(--top-reach, 48px) + 58px);
  }

  /* The opacity and the hit area move together: an invisible button would swallow clicks on the picture. */
  .roomchip.hidden {
    opacity: 0;
    pointer-events: none;
  }

  /* Waiting is the state that outlives idle, so it has the accent. */
  .roomchip.waiting {
    color: #e8e8ec;
    border-color: rgba(var(--accent-hi-rgb), 0.45);
  }

  .roomchip-line {
    display: flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
  }

  .roomchip-icon {
    flex: none;
    width: 13px;
    height: 13px;
    color: #8f8f9c;
  }

  .roomchip-code {
    font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    letter-spacing: 0.08em;
    color: #e8e8ec;
  }

  /* The roster wraps: a chip that grows sideways would run off the window. A `column-gap` larger than the
     `row-gap` keeps a wrapped second line reading as the same group. */
  .roomchip-second {
    flex-wrap: wrap;
    row-gap: 3px;
    column-gap: 10px;
    max-width: 240px;
    white-space: normal;
    color: #9a9aa6;
  }

  .roomchip-who {
    display: flex;
    align-items: center;
    gap: 5px;
    /* One long name must not push the others out of the chip. */
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .roomchip-who.me {
    color: #d6d6de;
  }

  /* Green is ready to be played to, the accent is still opening or buffering. */
  .roomchip-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ok);
  }

  .roomchip-dot.loading {
    background: var(--accent-hi);
  }

  .roomchip-event {
    color: #e8e8ec;
  }

  .roomchip.waiting .roomchip-icon {
    color: var(--accent-hi);
  }

  .topbar .title {
    transition:
      opacity 0.25s ease,
      transform 0.25s ease;
  }

  /* "Next" sends the old title left and brings the new one in from the right; "prev" is mirrored. */
  .topbar .title.slide-out-next {
    opacity: 0;
    transform: translateX(-28px);
  }

  .topbar .title.slide-out-prev {
    opacity: 0;
    transform: translateX(28px);
  }

  .topbar .title.slide-prep-next {
    opacity: 0;
    transform: translateX(28px);
    transition: none;
  }

  .topbar .title.slide-prep-prev {
    opacity: 0;
    transform: translateX(-28px);
    transition: none;
  }

  /* At the left the way is short: 28px would carry the name over the mark or the island's edge. */
  .topbar .named .title.slide-out-next,
  .topbar .named .title.slide-prep-prev,
  .topbar .left .title.slide-out-next,
  .topbar .left .title.slide-prep-prev {
    transform: translateX(-10px);
  }

  .topbar .named .title.slide-out-prev,
  .topbar .named .title.slide-prep-next,
  .topbar .left .title.slide-out-prev,
  .topbar .left .title.slide-prep-next {
    transform: translateX(10px);
  }

  .topbar .title {
    /* The window minus the wider of the two side clusters on BOTH sides, since the title is centered in the
       window. `--bar-side` is measured in JS, with the gap in it. A calc() that goes negative is clamped to 0, so
       a window too narrow for both clusters hides the title rather than letting it overlap them. */
    max-width: min(calc(var(--win-w) * 0.46), calc(var(--win-w) - 2 * var(--bar-side, 0px)));
    color: #e8e8ec;
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    /* overflow: hidden is for the ellipsis and clips the shadow too; the padding gives it room. */
    padding: 8px 0;
    text-shadow: var(--ui-shadow);
  }

  /* A title that starts at the left is bounded by its own side alone (`--bar-end`), and is no longer than half
     the window, or 320px of a narrow one. */
  .titlecenter.left {
    left: var(--bar-start, 0px);
    right: var(--bar-end, 0px);
    justify-content: flex-start;
  }
  .titlecenter.left .isle-title {
    min-width: 0;
    max-width: 100%;
  }
  .topbar .left .title,
  .topbar .named .title {
    min-width: 0;
    max-width: max(calc(var(--win-w) * 0.5), 320px);
  }
  .brand.named {
    max-width: calc(var(--win-w) - 18px - var(--bar-end, 0px));
  }
  .brand.named > :global(*) {
    flex: none;
  }
  .brand.named > .title {
    flex: 0 1 auto;
  }
  /* The mark alone is a small thing to press: its reach is the gap round it. */
  .brand.named .home {
    margin: -7px;
    padding: 7px;
  }

  .chrome {
    position: absolute;
    top: 0;
    right: 0;
    height: 48px;
    display: flex;
    align-items: center;
  }

  .winbtns {
    display: flex;
    height: 100%;
  }

  /* Fills as the download lands; the script writes the width (`fill`). */
  .updbtn.progressing {
    background-image: linear-gradient(rgba(255, 255, 255, 0.28), rgba(255, 255, 255, 0.28));
    background-repeat: no-repeat;
    background-size: 0% 100%;
  }

  /* The announcement: a near-opaque fill, so it reads over a bright frame. Neutral unless the feed asks for the
     accent; the accent's fill is the update button's alone. */
  .newsbtn {
    align-self: center;
    display: flex;
    align-items: center;
    gap: 7px;
    margin-right: 8px;
    padding: 3px 10px 3px 6px;
    border: 1px solid var(--line-hi);
    border-radius: 999px;
    background: rgba(var(--sheet-rgb), 0.92);
    color: var(--fg);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .newsbtn.accent {
    border-color: rgba(var(--accent-hi-rgb), 0.55);
  }

  .newsbtn.folded {
    padding: 3px 6px;
  }

  .newsbtn:hover {
    background: rgba(var(--sheet-rgb), 1);
    border-color: var(--fg3);
  }

  .newsbtn :global(.newsbtn-mark) {
    flex: none;
    width: 16px;
    height: 16px;
  }

  .newsbtn-tag {
    padding: 0 7px;
    border-radius: 999px;
    background: rgba(var(--accent-hi-rgb), 0.2);
    color: var(--accent-text);
    font-size: 11px;
    line-height: 17px;
  }

  .updbtn {
    align-self: center;
    margin-right: 8px;
    background: var(--accent);
    color: var(--on-accent);
    border: none;
    border-radius: 999px;
    padding: 4px 12px;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.02em;
    cursor: pointer;
    white-space: nowrap;
  }

  /* `aria-disabled` rather than `disabled`, which would also take the notes' tooltip away: a disabled control
     gets no pointer events. A press then does nothing (`installUpdate`). */
  .updbtn:hover:not([aria-disabled='true']) {
    background: var(--accent-hover);
  }

  .updbtn[aria-disabled='true'] {
    opacity: 0.75;
    cursor: default;
  }

  .winbtn {
    /* a square gives equal gaps around the icon on every side */
    width: 48px;
    height: 100%;
    display: grid;
    place-items: center;
    background: transparent;
    border: none;
    /* White: the top shade is 0.6 black here, which leaves it at 5.7:1 over a white picture. No dark outline: it
       reads as a gray, dirty edge. */
    color: #fff;
    padding: 0;
  }

  .winbtn svg {
    width: 10px;
    height: 10px;
    /* The cross's ends are the corners of its box, and their caps reach past it. */
    overflow: visible;
  }

  /* These glyphs fill about 60 % of their viewBox: the size makes them match their neighbors. */
  .winbtn.fsx svg {
    width: 17px;
    height: 17px;
  }

  .winbtn:hover {
    background: rgba(255, 255, 255, 0.12);
  }

  .winbtn.close:hover {
    background: #c42b1c;
  }

  .disc {
    display: grid;
    place-items: center;
  }

  /* ---- The islands. Their material is in Overrides.svelte, with the control bar's. ---- */

  /* As tall as an island and the gap on both its sides, so that what hangs under it (`--top-reach`) and the drag
     of the window reach past it evenly. */
  .topbar.isles {
    height: 52px;
  }

  /* Each island fades by itself: a parent at less than full opacity is a layer of its own, and glass in it
     would have that layer for its backdrop and not the picture. */
  .topbar.isles.hidden {
    opacity: 1;
  }
  .topbar.isles .isle,
  .topbar.isles .isle-disc {
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }
  .topbar.isles.hidden .isle,
  .topbar.isles.hidden .isle-disc {
    opacity: 0;
  }

  .topbar.isles .isle {
    height: 32px;
    border: 1px solid transparent;
    border-radius: var(--isl-r, 16px);
  }

  /* No shadows on glass, as on the control bar. */
  .topbar.isles:not(.bare) {
    --ui-shadow: none;
    --ui-shadow-drop: none;
  }
  .topbar.isles .titlecenter {
    top: 10px;
    height: 32px;
  }
  .topbar.isles .isle-title {
    display: flex;
    align-items: center;
    padding: 0 15px;
    /* The room between the sides (`--bar-side` has the gap to the window's edge in it). */
    max-width: min(calc(var(--win-w) * 0.5), calc(var(--win-w) - 2 * var(--bar-side, 0px)));
  }
  .topbar.isles .title {
    min-width: 0;
    max-width: 100%;
    padding: 0;
  }
  .topbar.isles .left .isle-title {
    max-width: min(100%, max(calc(var(--win-w) * 0.5), 320px));
  }
  .topbar.isles .named .title {
    max-width: max(calc(var(--win-w) * 0.5), 320px);
  }
  .topbar.isles .brand.named {
    max-width: calc(var(--win-w) - 10px - var(--bar-end, 0px));
  }

  .topbar.isles .brand:not(.brand-right) {
    top: 10px;
    left: 10px;
    padding: 0 12px;
  }
  .topbar.isles .chrome {
    top: 10px;
    right: 10px;
    height: 32px;
  }
  .topbar.isles .chrome.isle-brand {
    padding: 0 12px;
  }
  .topbar.isles .brand.brand-right {
    padding-right: 0;
  }

  /* A notice in the island: one gap of 5px above, below and at the island's end, and its corners
     concentric with the island's. */
  .topbar.isles .notes {
    display: flex;
    flex-direction: row-reverse;
    align-items: center;
    pointer-events: auto;
  }
  .topbar.isles .brand.noted {
    padding-right: 4px;
  }
  .topbar.isles .chrome.noted {
    padding-left: 4px;
  }
  .topbar.isles .updbtn,
  .topbar.isles .newsbtn {
    height: 22px;
    padding: 0 10px;
    border-radius: max(4px, calc(var(--isl-r, 16px) - 5px));
  }
  .topbar.isles .newsbtn {
    padding: 0 9px 0 6px;
  }
  .topbar.isles .newsbtn.folded {
    padding: 0 5px;
  }
  .topbar.isles .chrome .updbtn,
  .topbar.isles .chrome .newsbtn {
    margin-right: 10px;
  }
  .topbar.isles .chrome .newsbtn:not(:last-child):has(+ .updbtn) {
    margin-right: 5px;
  }
  .topbar.isles .notes .updbtn,
  .topbar.isles .notes .newsbtn {
    margin: 0 0 0 5px;
  }

  /* Whatever is drawn, what takes the press reaches the window's top edge, and the cross its corner: in a
     maximized window a press at the very corner closes. */
  .topbar.isles .winbtns {
    height: 32px;
  }
  .topbar.isles .winbtn {
    position: relative;
    width: 32px;
    height: 32px;
    overflow: visible;
  }
  .topbar.isles .winbtn:hover {
    background: transparent;
  }
  .topbar.isles .winbtns.round .winbtn {
    width: 38px;
    height: 42px;
    margin-top: -10px;
    padding: 10px 6px 0 0;
  }
  .topbar.isles .winbtns.round .winbtn.close {
    width: 42px;
    margin-right: -10px;
    padding-right: 10px;
  }
  .topbar.isles .winbtns.round .disc {
    width: 32px;
    height: 32px;
    border: 1px solid transparent;
    border-radius: var(--isl-r, 16px);
  }
  /* One island of three: the whole third under the pointer is lit, cut by the island's corners. By the disc's
     own corners and not `overflow`, which would cut the press's reach to the window's edge as well. */
  .topbar.isles .isle-buttons {
    padding: 0;
  }
  .topbar.isles .isle-buttons .winbtn {
    width: 38px;
    height: 41px;
    margin-top: -11px;
    padding-top: 11px;
  }
  .topbar.isles .isle-buttons .winbtn.close {
    width: 49px;
    margin-right: -11px;
    padding-right: 11px;
  }
  .topbar.isles .isle-buttons .disc {
    width: 38px;
    height: 30px;
  }
  .topbar.isles .isle-buttons .winbtn:first-child .disc {
    border-radius: calc(var(--isl-r, 16px) - 1px) 0 0 calc(var(--isl-r, 16px) - 1px);
  }
  .topbar.isles .isle-buttons .winbtn.close .disc {
    border-radius: 0 calc(var(--isl-r, 16px) - 1px) calc(var(--isl-r, 16px) - 1px) 0;
  }
  .topbar.isles .isle-buttons .winbtn:hover .disc,
  .topbar.isles.bare .winbtn:hover .disc {
    background: rgba(255, 255, 255, 0.16);
  }
  /* A round one is an island itself and its material is its background (Overrides.svelte), which a background
     here loses to: the light is an inset shadow. Not an image: Skathi paints a `:hover` rule's image at rest
     (KNOWN-ISSUES 67). */
  .topbar.isles:not(.bare) .winbtns.round .winbtn:hover .disc {
    box-shadow: inset 0 0 0 40px rgba(255, 255, 255, 0.16);
  }
  .topbar.isles .winbtns .winbtn.close:hover .disc {
    background: #c42b1c;
  }
  .topbar.isles:not(.bare) .winbtns.round .winbtn.close:hover .disc {
    box-shadow: none;
  }

  /* Mini: a 420px window is mostly picture, and is moved by dragging the video. Nothing is hidden that cannot be
     reached another way: the context menu is untouched. */
  .topbar.mini {
    display: none;
  }
</style>
