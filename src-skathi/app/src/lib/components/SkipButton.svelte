<script lang="ts">
  import Glyph from '$lib/components/start/Glyph.svelte';
  /// "Skip intro" / "skip credits" / "next episode", and in the same place what is asked after a skip
  /// (`skip-notice.svelte.ts`): whether to always do it in this series.
  ///
  /// Outside `.osc`: it has to stay up while the UI is idle. It stands on the bar's top edge from where the bar is
  /// laid out (`--bar-reach`), not drawn, so it does not hop when the bar comes and goes; with a floating bar, in the
  /// window's corner (corner.svelte.ts).
  ///
  /// Everything it shows about time comes from the position, never a CSS clock, so it survives a seek and a paused film
  /// freezes it.
  import { corner, standsInCorner } from '$lib/corner.svelte';
  import { t } from '$lib/i18n.svelte';
  import type { PlaylistEntry } from '$lib/playlist.svelte';
  import type { SkipNotice } from '$lib/skip-notice.svelte';

  const SKIP_LABEL = {
    intro: 'skip.intro',
    recap: 'skip.recap',
    preview: 'skip.preview',
    trailer: 'skip.trailer',
    credits: 'skip.credits',
    ad: 'skip.ad',
  } as const;

  /// The way out of a countdown: only for the kinds that take themselves (`waitFor` in skip-rules.ts).
  const WATCH_LABEL: Partial<Record<keyof typeof SKIP_LABEL, 'skip.watch_intro' | 'skip.watch_recap' | 'skip.watch_credits'>> = {
    intro: 'skip.watch_intro',
    recap: 'skip.watch_recap',
    credits: 'skip.watch_credits',
  };

  interface Props {
    /// `left` drives the draining wash and `fade` the tail.
    hint: {
      kind: keyof typeof SKIP_LABEL;
      left: number;
      fade: number;
      /// Set on the last chapter, where the button leaves the file entirely.
      entry: PlaylistEntry | null;
    } | null;
    /// Shown while nothing is offered; `always` stands beside the offer it is about.
    notice: SkipNotice | null;
    mini: boolean;
    /// A countdown that takes the offer by itself: whole seconds for the label, and the share left. Null without
    /// one.
    auto: { share: number; seconds: number } | null;
    onskip: () => void;
    /// Stop the countdown and let it play.
    onwatch: () => void;
    /// Always skip openings in this series, or no longer.
    onalways: (on: boolean) => void;
  }

  let { hint, notice, mini, auto, onskip, onwatch, onalways }: Props = $props();

  /// What the row says, but for the seconds counted (corner.svelte.ts).
  const says = $derived(`${hint?.kind} ${!!hint?.entry} ${auto !== null} ${notice?.says}`);
  const right = $derived(corner.spot ? `${corner.spot.right}px` : undefined);
  const bottom = $derived(corner.spot ? `${corner.spot.bottom}px` : undefined);

  const SKIPPED_LABEL = { intro: 'skip.done_intro', recap: 'skip.done_recap' } as const;

  /// On the last chapter the button leaves the file, and says so.
  const label = $derived(hint ? t(hint.entry ? 'skip.next_episode' : SKIP_LABEL[hint.kind]) : '');
  const watch = $derived(hint ? WATCH_LABEL[hint.kind] : undefined);
</script>

<!-- The second button of the row: the way out of what the player does by itself. -->
{#snippet answer(text: string, act: () => void)}
  <button
    class="skipwatch"
    onclick={(e) => {
      e.stopPropagation();
      act();
    }}
    ondblclick={(e) => e.stopPropagation()}
  >
    {text}
  </button>
{/snippet}

{#if hint}
<div class="skiprow afloat" class:mini use:standsInCorner={says} style:opacity={hint.fade} style:right={right} style:bottom={bottom}>
  {#if auto && watch}
    {@render answer(t(watch), onwatch)}
  {:else if notice?.says === 'always'}
    {@render answer(t('skip.never_here'), () => onalways(false))}
  {/if}
  <!-- While it counts down the wash fills towards the moment it is taken: it says when, not how long. -->
  <button
    class="skipbtn" class:counting={auto !== null}
    style="--skip-left: {auto ? 1 - auto.share : hint.left}"
    onclick={(e) => {
      e.stopPropagation();
      onskip();
    }}
    ondblclick={(e) => e.stopPropagation()}
  >
  <span class="skip-label">
    {auto ? t('skip.auto_in', { action: label, seconds: auto.seconds }) : label}
  </span>
  <!-- Not the bar's next-file glyph (▶|), which means "next entry in the playlist". -->
  <Glyph name="ahead" size={mini ? 15 : 17} />
  </button>
</div>
{:else if notice?.says === 'offer'}
<div class="skiprow afloat" class:mini use:standsInCorner={says} style:right={right} style:bottom={bottom}>
  <span class="skipdone">{t(SKIPPED_LABEL[notice.kind])}</span>
  {@render answer(t('skip.always_here'), () => onalways(true))}
</div>
{/if}

<style>
  /* Hidden while a track menu is open, which stands in the same place. The shared plate, not an accent fill, which
     means "on/selected" everywhere else. */
  .skiprow {
    position: absolute;
    /* The window's edge line (`.controls` in Controls.svelte), unless the bar is a panel standing further in, or the
       room's panel is there. A floating bar's place is written on the element. */
    right: max(20px, var(--bar-inset-r, 0px), var(--side-low, 0px));
    /* 10px over the bar's top edge, wherever the bar's theme and layout put it. */
    bottom: calc(var(--bar-reach, 98px) + 10px);
    /* Above the bar, whose scrim reaches 44px over the controls and comes later in DOM order; below everything in the
       popup scale (.osd is 30). */
    z-index: 20;
    display: flex;
    align-items: stretch;
    gap: 8px;
    transition: opacity 0.3s ease;
    /* Entrance only: the exit is the inline opacity, driven by the position. */
    animation: skip-in 0.18s ease;
  }

  .skipbtn,
  .skipwatch,
  .skipdone {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 11px 18px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    /* The remaining time is the background image, drained by `background-size`: clipped by the border-radius, where a
       scaled pseudo-element's corners would flatten and stick out. White rather than accent: it reports a value. */
    background-color: var(--plate);
    backdrop-filter: var(--plate-blur);
    background-image: linear-gradient(rgba(255, 255, 255, 0.1), rgba(255, 255, 255, 0.1));
    background-repeat: no-repeat;
    background-position: left center;
    background-size: calc(var(--skip-left, 1) * 100%) 100%;
    /* The position arrives a handful of times a second; the transition turns those steps into a glide. */
    transition: background-size 0.3s linear;
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 15px;
    font-weight: 500;
    cursor: pointer;
  }

  /* Brighter than the offer's drain: it is about to act. */
  .skipbtn.counting {
    background-image: linear-gradient(rgba(255, 255, 255, 0.2), rgba(255, 255, 255, 0.2));
  }

  /* Quieter, so the eye goes to what will happen. */
  .skipwatch,
  .skipdone {
    background-image: none;
    color: var(--fg2);
  }

  /* What is said, not what can be pressed; beside its answer, which is. */
  .skipdone {
    cursor: default;
    white-space: nowrap;
  }

  .skipdone + .skipwatch {
    color: var(--fg);
    white-space: nowrap;
  }

  .skipwatch:hover {
    background-color: #2a2a33;
    border-color: rgba(255, 255, 255, 0.24);
    color: var(--fg);
  }

  /* Only the color: `background` shorthand here would drop the drain gradient. */
  .skipbtn:hover {
    background-color: #2a2a33;
    border-color: rgba(255, 255, 255, 0.24);
  }

  /* The button is anchored to the right edge, and a second line would push the chevron off its baseline. */
  .skip-label {
    white-space: nowrap;
  }

  .skipbtn :global(.glyph) {
    opacity: 0.75;
  }

  .skipbtn:hover :global(.glyph) {
    opacity: 1;
  }

  .skiprow.mini {
    right: max(12px, var(--bar-inset-r, 0px));
    /* 13px over the shortened bar, or it would sit on the timecodes. */
    bottom: calc(var(--bar-reach, 75px) + 13px);
    gap: 6px;
  }

  .mini .skipbtn,
  .mini .skipwatch,
  .mini .skipdone {
    gap: 8px;
    padding: 9px 16px;
    font-size: 13px;
  }

  @keyframes skip-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
