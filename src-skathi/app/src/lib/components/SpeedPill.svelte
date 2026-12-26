<script lang="ts">
  /// "2×" at the top of the picture, in the middle, for as long as a key or a press on the picture holds
  /// the speed (`heldSpeed`, playback.svelte.ts). A state and not a popup: a popup reports what was done
  /// and goes, and this stays while the hand does, clear of the corner where the popups come and go.
  ///
  /// It is placed with the title bar's height whether the bar is shown or not, so it does not move as the
  /// bars go. Precise seeking's hint has the same place and comes first. Under a subtitle line drawn there
  /// (pill-place.ts), or a popup reaching the middle of a narrow window, it stands lower, and through one hold it only goes down: lines come and go, and the
  /// pill would hop with each.
  import { untrack } from 'svelte';
  import Glyph from './start/Glyph.svelte';
  import { bars } from '$lib/bars.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { parseMainLine } from '$lib/main-line';
  import { osdBox } from '$lib/osd.svelte';
  import { pillTop } from '$lib/pill-place';
  import { heldSpeed } from '$lib/playback.svelte';
  import { player } from '$lib/player.svelte';
  import { parseBox, type Box } from '$lib/second-line';
  import { seek } from '$lib/seek.svelte';
  import { mini } from '$lib/window-prefs.svelte';

  /// The fade-out's length, the transition below: the pill unmounts when it ends.
  const LEAVE_MS = 150;

  const speed = $derived(heldSpeed());
  /// Precise seeking's hint stands in the same place at once, so the pill gives it up without a fade.
  const hinted = $derived(seek.dragging && seek.preciseOn);
  const on = $derived(speed !== null && !hinted && !mini.stashed);

  /// What the pill says, kept while it fades out.
  let shown = $state<number | null>(null);
  /// The lowest it has stood in this hold.
  let lowest = $state(0);

  const own = $derived(mini.on ? 10 : (chrome.topBarPx || 48) + 12);
  const height = $derived(mini.on ? 26 : 32);
  const popup = $derived.by((): Box | null => {
    const b = osdBox();
    if (!b || !bars.windowW || !bars.windowPx) return null;
    return {
      x0: b.left / bars.windowW,
      x1: (b.left + b.width) / bars.windowW,
      y0: b.top / bars.windowPx,
      y1: (b.top + b.height) / bars.windowPx,
    };
  });
  const top = $derived(
    pillTop(
      { top: own, height, half: 45 },
      [parseBox(player.secondBox), parseMainLine(player.mainBox)?.box ?? null, popup],
      bars.windowW,
      bars.windowPx,
      lowest,
    ),
  );

  $effect.pre(() => {
    if (on) {
      lowest = 0;
      return;
    }
    const timer = setTimeout(() => (shown = null), LEAVE_MS);
    return () => clearTimeout(timer);
  });
  // Another window, another place: what it had come down to in the last one says nothing here.
  $effect.pre(() => {
    void mini.on;
    lowest = 0;
  });
  $effect.pre(() => {
    if (on) shown = speed;
  });
  $effect(() => {
    const now = top;
    if (on) untrack(() => (lowest = now));
  });
</script>

{#if shown !== null && !hinted}
  <div class="speedpill afloat" class:mini={mini.on} class:leaving={!on} style:top="{top}px">
    <span class="speedpill-plate">{shown}×<Glyph name="ahead" size={mini.on ? 18 : 21} /></span>
  </div>
{/if}

<style>
  .speedpill {
    position: absolute;
    left: 0;
    right: 0;
    z-index: 20;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }

  /* The popups' plate (Osd.svelte), as a pill. */
  .speedpill-plate {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px 0 15px;
    border: 1px solid var(--plate-line);
    border-radius: 16px;
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 15px;
    font-weight: 500;
    white-space: nowrap;
    animation: speedpill-in 0.15s ease;
    transition:
      opacity 0.15s ease,
      transform 0.15s ease;
  }

  .speedpill.mini .speedpill-plate {
    height: 26px;
    padding: 0 9px 0 12px;
    gap: 5px;
    border-radius: 13px;
    font-size: 13px;
  }

  /* A transition and not an animation, for the reason `.osd.leaving` gives. */
  .speedpill.leaving .speedpill-plate {
    opacity: 0;
    transform: scale(0.95);
  }

  @keyframes speedpill-in {
    from {
      opacity: 0;
      transform: scale(0.95);
    }
  }
</style>
