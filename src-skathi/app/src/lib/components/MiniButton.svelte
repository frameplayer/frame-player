<script lang="ts">
  /// The mini player's own controls, as the system's picture in picture has them: the way back to the window in the top
  /// left corner and play and pause in the middle of the picture. No close button: the keys and the window's own close
  /// stay. The seekbar is the control bar's (Osc.svelte, `.pip`), which has no row of buttons here.
  ///
  /// The corner's radius is no answer to the window's own corner, which the system decides; it stands 10px in from it.
  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { t } from '$lib/i18n.svelte';
  import { cutOut } from '$lib/cut-out';
  import { withKey } from '$lib/keys.svelte';
  import { playback, togglePause } from '$lib/playback.svelte';
  import { player } from '$lib/player.svelte';
  import { seek } from '$lib/seek.svelte';
  import { thumbs } from '$lib/thumbs.svelte';
  import { mini, toggleMini } from '$lib/window-prefs.svelte';

  const stop = (e: Event) => e.stopPropagation();

  /// The preview the host draws (`thumbs.layered`: an HDR film, an exact frame) is a native layer under the whole page, so
  /// this button would paint over it where the two meet. The button is cut there: a `clip-path` with the layer's rounded
  /// box as a hole, in the button's own coordinates.
  let playEl = $state<HTMLElement | null>(null);
  let playCut = $state('');
  $effect(() => {
    const b = thumbs.layered ? thumbs.liveBox : null;
    if (!b || !playEl || b.w <= 0 || b.h <= 0) {
      playCut = '';
      return;
    }
    const el = playEl;
    // An exact frame can arrive while the window is resized by hand, and nothing reads a box from script then: put off
    // to the release.
    const measure = () => {
      const r = el.getBoundingClientRect();
      const x = b.x - r.left;
      const y = b.y - r.top;
      if (x >= r.width || y >= r.height || x + b.w <= 0 || y + b.h <= 0) {
        playCut = '';
        return;
      }
      playCut = cutOut(x, y, b.w, b.h, b.r, r.width, r.height);
    };
    if (deferWhileResizing(measure)) return () => forgetDeferred(measure);
    measure();
  });
</script>

{#if mini.on && !mini.stashed}
  <!-- The way back goes too while the seekbar is held: in the smallest mini player (240x135) the drag's
       hint reaches it. -->
  <button
    class="minibtn mini-corner back"
    class:away={seek.dragging}
    data-tip={withKey(t('ctx.mini_exit'), 'mini')}
    aria-label={t('ctx.mini_exit')}
    ondblclick={stop}
    onclick={(e) => {
      e.stopPropagation();
      void toggleMini();
    }}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M17.5 17.5 7 7M7 15V7h8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
  {#if player.hasFile}
    <!-- Away while the seekbar is held: the drag's popup would overlap it in the smallest mini player. Not rendered rather
         than faded: the class's opacity is not drawn over this button's drop-shadow, and a hidden button takes no click. -->
    {#if !seek.dragging}
    <button
      bind:this={playEl}
      class="mini-play"
      class:hdr={hdrPicture.on}
      style:clip-path={playCut || null}
      data-tip={withKey(t('osc.play'), 'pause')}
      aria-label={t('osc.play')}
      ondblclick={stop}
      onclick={(e) => {
        e.stopPropagation();
        togglePause();
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {#if playback.paused}
          <path fill="currentColor" d="M8 5.5v13c0 .8.9 1.3 1.6.8l10-6.5a1 1 0 0 0 0-1.6l-10-6.5c-.7-.5-1.6 0-1.6.8z" />
        {:else}
          <rect x="6" y="5" width="4" height="14" rx="2" fill="currentColor" />
          <rect x="14" y="5" width="4" height="14" rx="2" fill="currentColor" />
        {/if}
      </svg>
    </button>
    {/if}
  {/if}
{/if}

<style>
  .mini-corner {
    position: absolute;
    top: 10px;
    z-index: 20;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: rgba(28, 28, 34, 0.62);
    backdrop-filter: blur(12px);
    color: #f2f2f6;
    cursor: pointer;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .mini-corner.back {
    left: 10px;
  }

  .mini-corner.away {
    opacity: 0;
    pointer-events: none;
  }

  .mini-corner svg {
    width: 16px;
    height: 16px;
  }

  .mini-corner:hover {
    background: rgba(48, 48, 58, 0.8);
    color: #fff;
  }

  /* White with a shade under it and no plate, as the system's. */
  .mini-play {
    position: absolute;
    left: 50%;
    top: 50%;
    z-index: 20;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    margin: -32px 0 0 -32px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: #fff;
    cursor: pointer;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .mini-play svg {
    width: 44px;
    height: 44px;
    /* On the mark, not the button: Skathi shades a box only under an opaque fill, and the button has none. */
    filter: drop-shadow(0 1px 6px rgba(0, 0, 0, 0.55));
  }

  .mini-play:hover {
    background: rgba(0, 0, 0, 0.18);
  }

  /* Over an HDR picture shown as HDR the shade alone does not hold the white mark: a plate under it. */
  @media (dynamic-range: high) {
    .mini-play.hdr {
      background: rgba(0, 0, 0, 0.85);
    }

    .mini-play.hdr:hover {
      background: rgba(0, 0, 0, 0.92);
    }

    /* Windows, the window in half float (shell/hdr-text.svelte.ts `halfFloatAlpha`): what 0.85 and 0.92
       let through in the 8-bit window. */
    :global(html[data-hdr-window]) .mini-play.hdr {
      background: rgba(0, 0, 0, 0.944);
    }

    :global(html[data-hdr-window]) .mini-play.hdr:hover {
      background: rgba(0, 0, 0, 0.974);
    }
  }

  :global(.player.mini.idle-ui) .mini-corner,
  :global(.player.mini.idle-ui) .mini-play {
    opacity: 0;
    pointer-events: none;
  }

  .mini-corner:focus-visible,
  .mini-play:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: 2px;
  }
</style>
