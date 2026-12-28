<script lang="ts">
  /// The control bar: the menus that open above it, the seekbar and the control row, under one scrim. The page decides
  /// whether it exists at all (not on the start screen) and when it has faded far enough to leave (`gone`, from
  /// `faded`, which has to outlive this component).
  import { onDestroy } from 'svelte';
  import CastMenu from '$lib/components/CastMenu.svelte';
  import ChapterMenu from '$lib/components/ChapterMenu.svelte';
  import Controls from '$lib/components/Controls.svelte';
  import Filmstrip from '$lib/components/Filmstrip.svelte';
  import QueueMenu from '$lib/components/QueueMenu.svelte';
  import SeekBar from '$lib/components/SeekBar.svelte';
  import TrackMenu from '$lib/components/TrackMenu.svelte';
  import { diag, runDiagnosis } from '$lib/cast-diagnosis.svelte';
  import { barDoubleClick, barDragCancel, barPlace, barPointerDown, barPointerMove, barPointerUp } from '$lib/bar-place.svelte';
  import { titleInBar } from '$lib/appearance';
  import { appearance } from '$lib/appearance.svelte';
  import { bars } from '$lib/bars.svelte';
  import { chrome, toggleFullscreen } from '$lib/chrome.svelte';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { strip } from '$lib/filmstrip.svelte';
  import { overlays, toggleMenu } from '$lib/overlays.svelte';
  import { cycleLoop } from '$lib/player.svelte';
  import { removeFromQueue } from '$lib/playlist.svelte';
  import { resume } from '$lib/resume.svelte';
  import { seekbar } from '$lib/seekbar.svelte';
  import { addTrackFile, nudgeDelayHere, resetDelayHere, selectTrack } from '$lib/tracks.svelte';
  import { pickSubtitle } from '$lib/subtitle-choice.svelte';
  import { title } from '$lib/title.svelte';
  import { mini } from '$lib/window-prefs.svelte';

  interface Props {
    /// Faded out and taken off the page (`faded`).
    gone: boolean;
  }

  let { gone }: Props = $props();

  /// The floating bar's box (bar-place.svelte.ts); null for the bar across the window, whose box is the
  /// stylesheet's.
  const placed = $derived(barPlace.placed);

  // A drag the bar's removal cuts short is dropped, not left to place the next file's bar.
  onDestroy(barDragCancel);
</script>

<!-- The click handler is a guard, not an affordance: it stops a click on the bar reaching the video's play/pause, so
     it has no keydown twin. The directive has to be a comment of its own and start with the word. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="osc"
  class:hidden={chrome.idle || chrome.oscAway}
  class:gone
  class:pip={mini.on}
  class:floating={placed !== null}
  class:dragging={barPlace.dragging}
  class:below={barPlace.menusBelow}
  style:left={placed ? `${placed.left}px` : null}
  style:right={placed ? 'auto' : null}
  style:bottom={placed ? `${placed.bottom}px` : null}
  style:width={placed ? `${placed.width}px` : null}
  style:--strip-h="{strip.px}px"
  style:--strip-lift="{strip.px ? strip.px + 24 : 0}px"
  bind:this={bars.oscEl}
  role="toolbar"
  tabindex="-1"
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => {
    e.stopPropagation();
    barDoubleClick(e);
  }}
  onpointerdown={barPointerDown}
  onpointermove={barPointerMove}
  onpointerup={barPointerUp}
  onpointercancel={barPointerUp}
  onlostpointercapture={() => {
    // A bar taken out of the page mid-drag (Ctrl+W back to the start) loses the capture and gets no pointerup. The
    // bar's own element is asked: the event's target is null when the seekbar's capture bubbles here.
    if (!bars.oscEl?.isConnected) barDragCancel();
  }}
  onmouseenter={() => (chrome.oscHover = true)}
  onmouseleave={() => (chrome.oscHover = false)}
>
  {#if overlays.menu === 'queue'}
    <QueueMenu
      close={() => (overlays.menu = null)}
      onRemove={(index) => void removeFromQueue(index)}
    />
  {:else if overlays.menu === 'chapter'}
    <ChapterMenu close={() => (overlays.menu = null)} />
  {:else if overlays.menu === 'cast'}
    <CastMenu
      close={() => (overlays.menu = null)}
      diagBusy={diag.busy}
      onDiagnose={(device) => {
        overlays.menu = null;
        void runDiagnosis(device);
      }}
    />
  {:else if overlays.trackMenu}
    <!-- Keyed so a menu opened on the other kind starts on its first page. -->
    {#key overlays.trackMenu}
      <TrackMenu
        kind={overlays.trackMenu}
        close={() => (overlays.menu = null)}
        onSelect={(k, tr) => { overlays.menu = null; if (k === 'sub') pickSubtitle(tr); else selectTrack(k, tr); }}
        onAddFile={(k) => void addTrackFile(k)}
        onNudgeDelay={nudgeDelayHere}
        onResetDelay={resetDelayHere}
      />
    {/key}
  {/if}

  <!-- The panel while it travels to another layout (bar-motion.ts); nothing at rest. -->
  <div class="oscplate" aria-hidden="true"></div>
  <div class="oscscrim" class:hdr={hdrPicture.on} aria-hidden="true"></div>
  {#if strip.open}
    <Filmstrip />
  {/if}
  <SeekBar
    barDuration={resume.barDuration}
    chapterMarks={seekbar.chapterMarks}
    abRegion={seekbar.abRegion}
    hoverChapter={seekbar.hoverChapter}
    hasThumbs={seekbar.hasThumbs}
    thumbAspect={seekbar.thumbAspect}
    mini={mini.on}
    title={appearance.panel && titleInBar(appearance.drawn.title) ? title.barTitleText : ''}
  />
  <!-- The mini player has no row of buttons: its controls are in the picture (MiniButton.svelte). -->
  {#if !mini.on}
    <Controls
      mini={mini.on}
      fullscreen={chrome.fullscreen}
      openMenu={overlays.menu}
      onToggleMenu={toggleMenu}
      onCycleLoop={cycleLoop}
      onToggleFullscreen={() => void toggleFullscreen()}
    />
  {/if}
</div>

<style>
  .osc {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    /* No top padding: it would catch clicks. The gradient is .oscscrim's, which reaches 64px over the bar and receives
       no events. 20px at the sides is the window's one edge (`.controls` in Controls.svelte). */
    padding: 0 20px 12px;
    /* Its own stacking context, so that z-index: -1 on .oscscrim puts the gradient under the controls and not behind
       the whole bar. */
    isolation: isolate;
    /* `--chrome-fade`: `chrome.unsteady`. The slide is a spring, so a bar shown and hidden by a pointer that comes and
       goes turns round where it is. */
    transition: opacity var(--chrome-fade, 0.25s) ease, transform var(--chrome-fade, 0.25s) spring();
  }

  /* On the bar's own border box, under everything in it. */
  .oscplate {
    display: none;
    position: absolute;
    left: -1px;
    top: -1px;
    width: calc(100% + 2px);
    height: calc(100% + 2px);
    box-sizing: border-box;
    pointer-events: none;
    z-index: -1;
  }

  /* An element and not a pseudo-element: Skathi paints no gradient on one (see `.topscrim`). */
  .oscscrim {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    /* As much higher as the filmstrip is: at least 54 % behind its times, which stand at the bar's top, 4.6:1 for their white. */
    top: calc(-64px - var(--strip-h, 0px));
    /* Held for its first 30 %, then one S-curve up to nothing, in 16 steps: with few stops every change of slope reads
       as an edge. 52 % at the line of times, about 4.2:1 over a white picture. */
    background: linear-gradient(
      to top,
      rgba(0, 0, 0, 0.760) 0%,
      rgba(0, 0, 0, 0.760) 6.25%,
      rgba(0, 0, 0, 0.760) 12.50%,
      rgba(0, 0, 0, 0.760) 18.75%,
      rgba(0, 0, 0, 0.760) 25%,
      rgba(0, 0, 0, 0.760) 31.25%,
      rgba(0, 0, 0, 0.752) 37.50%,
      rgba(0, 0, 0, 0.718) 43.75%,
      rgba(0, 0, 0, 0.650) 50%,
      rgba(0, 0, 0, 0.551) 56.25%,
      rgba(0, 0, 0, 0.431) 62.50%,
      rgba(0, 0, 0, 0.304) 68.75%,
      rgba(0, 0, 0, 0.187) 75%,
      rgba(0, 0, 0, 0.094) 81.25%,
      rgba(0, 0, 0, 0.033) 87.50%,
      rgba(0, 0, 0, 0.005) 93.75%,
      rgba(0, 0, 0, 0.000) 100%
    );
    pointer-events: none;
    transform-origin: 50% 100%;
    /* MANDATORY: an absolutely positioned box is painted ABOVE ordinary in-flow children (.seekrow, .controls), and the
       gradient would darken the buttons. .topbar does without it because its children are positioned too. */
    z-index: -1;
  }

  /* An HDR picture on a display showing it as HDR (hdr-picture.svelte.ts): from 0.88, and held for 45 %. */
  @media (dynamic-range: high) {
    .oscscrim.hdr {
      background: linear-gradient(
        to top,
        rgba(0, 0, 0, 0.880) 0%,
        rgba(0, 0, 0, 0.880) 6.25%,
        rgba(0, 0, 0, 0.880) 12.50%,
        rgba(0, 0, 0, 0.880) 18.75%,
        rgba(0, 0, 0, 0.880) 25%,
        rgba(0, 0, 0, 0.880) 31.25%,
        rgba(0, 0, 0, 0.880) 37.50%,
        rgba(0, 0, 0, 0.880) 43.75%,
        rgba(0, 0, 0, 0.874) 50%,
        rgba(0, 0, 0, 0.826) 56.25%,
        rgba(0, 0, 0, 0.715) 62.50%,
        rgba(0, 0, 0, 0.551) 68.75%,
        rgba(0, 0, 0, 0.365) 75%,
        rgba(0, 0, 0, 0.195) 81.25%,
        rgba(0, 0, 0, 0.071) 87.50%,
        rgba(0, 0, 0, 0.011) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }

    /* Windows, the window in half float for the brighter text (shell/hdr-text.svelte.ts): the alpha that
       lets through what the stops above do in the 8-bit window, each through `halfFloatAlpha`. */
    :global(html[data-hdr-window]) .oscscrim.hdr {
      background: linear-gradient(
        to top,
        rgba(0, 0, 0, 0.958) 0%,
        rgba(0, 0, 0, 0.958) 6.25%,
        rgba(0, 0, 0, 0.958) 12.50%,
        rgba(0, 0, 0, 0.958) 18.75%,
        rgba(0, 0, 0, 0.958) 25%,
        rgba(0, 0, 0, 0.958) 31.25%,
        rgba(0, 0, 0, 0.958) 37.50%,
        rgba(0, 0, 0, 0.958) 43.75%,
        rgba(0, 0, 0, 0.955) 50%,
        rgba(0, 0, 0, 0.932) 56.25%,
        rgba(0, 0, 0, 0.871) 62.50%,
        rgba(0, 0, 0, 0.741) 68.75%,
        rgba(0, 0, 0, 0.547) 75%,
        rgba(0, 0, 0, 0.322) 81.25%,
        rgba(0, 0, 0, 0.117) 87.50%,
        rgba(0, 0, 0, 0.018) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }
  }

  /* The floating bar is moved by its background (bar-place.svelte.ts) and keeps the ordinary pointer, like
     the rest of the bar; its buttons keep their own. While it is dragged it does not slide. */
  .osc.floating.dragging {
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .osc.hidden {
    opacity: 0;
    transform: translateY(10px);
    pointer-events: none;
  }

  /* The seekbar under a transparent bar is still written on every video frame, and still painted. */
  .osc.gone {
    visibility: hidden;
  }

  /* The mini player: the seekbar 12px from the window's sides and bottom alike, its times over its
     ends (Overrides.svelte restates this over the panels' rules). */
  :global(.player.mini) .osc {
    padding: 0 12px 12px;
  }
</style>
