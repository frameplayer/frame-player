<script lang="ts">
  /// Shown while a network source is resolving and buffering, while the room's own content is being opened, and,
  /// veiled, while mpv compiles the upscaler with the picture stopped (upscale.svelte.ts). Where there is no figure to
  /// report (mpv's `cache-buffering-state` is *absent* while there is no cache yet, which is not 0 %) it says how long
  /// it has been going.
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import Parts from './Parts.svelte';

  interface Props {
    /// The sentence under the title — what is being waited on right now.
    label: string;
    /// Why it is waiting. A list is the parts of a line, drawn with `Parts`.
    sub: string | readonly string[] | null;
    /// When the wait began, for a wait with nothing to count but seconds; zero for one with a figure of its own.
    since?: number;
    /// How much of it is done, 0..1, where somebody counts it.
    progress?: number | null;
    /// Dim what is underneath: a picture that has stopped, stale and often stretched.
    shade?: boolean;
    /// One thing the viewer can do about the wait. This and the cancel are the only parts that take a click.
    action?: { label: string; run: () => void } | null;
    /// Calls the wait off, where the viewer may.
    onCancel?: (() => void) | null;
  }

  let { label, sub, since = 0, progress = null, shade = false, action = null, onCancel = null }: Props = $props();

  /// Seconds on screen: while a magnet resolves nothing else on this box changes, and a plate that never moves for
  /// ninety seconds reads as a player that has hung.
  let elapsed = $state(0);

  // Writes `elapsed` and never reads it: reading it back would restart the interval on every tick.
  $effect(() => {
    if (!since) {
      elapsed = 0;
      return;
    }
    const tick = () => {
      elapsed = Math.max(0, Math.round((Date.now() - since) / 1000));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  });
</script>

<div class="overlay loading-overlay afloat" class:shade>
  <div class="loading-box">
    <span class="loading-spin" {@attach spin}></span>
    <!-- The two lines are ONE flex item, so they share a left edge. -->
    <span class="loading-text">
      <span class="loading-title"
        >{label}{#if since}<span class="loading-clock">{formatTime(elapsed)}</span>{/if}</span
      >
      {#if sub}
        <span class="loading-sub">{#if typeof sub === 'string'}{sub}{:else}<Parts line={sub} wrap />{/if}</span>
      {/if}
      {#if progress !== null}
        <span class="loading-bar"><span style="width: {Math.round(progress * 100)}%"></span></span>
      {/if}
      {#if action || onCancel}
        <span class="loading-act">
          {#if action}<button class="btn-fill" onclick={action.run}>{action.label}</button>{/if}
          {#if onCancel}<button class="btn-outline btn-sm" onclick={onCancel}>{t('torrent.resolve_cancel')}</button>{/if}
        </span>
      {/if}
    </span>
  </div>
</div>

<style>
  /* No backdrop: under it is the black field mpv shows before its first frame. */
  .loading-overlay {
    pointer-events: none;
  }

  .loading-overlay.shade {
    background: rgba(0, 0, 0, 0.55);
  }

  /* The hairline is load-bearing: the fill is the start screen's own color. So is the shadow, over a bright frame. */
  .loading-box {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 15px 22px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 14px;
  }

  .loading-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    /* A librqbit error can be a sentence: it wraps inside the column. */
    max-width: min(420px, calc(var(--win-w) - 96px));
  }

  .loading-title {
    line-height: 1.3;
    font-weight: 500;
  }

  .loading-clock {
    margin-left: 7px;
    font-weight: 400;
    color: var(--fg3);
  }

  .loading-box > .loading-spin {
    width: 26px;
    height: 26px;
  }

  .loading-bar {
    display: block;
    width: 240px;
    max-width: 100%;
    height: 3px;
    margin-top: 8px;
    border-radius: 2px;
    overflow: hidden;
    background: var(--fill);
  }

  .loading-bar > span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--accent-hi);
  }

  /* The plate lets every click through to the picture except these. */
  .loading-act {
    display: flex;
    gap: 8px;
    margin-top: 10px;
    pointer-events: auto;
  }

  .loading-sub {
    color: var(--fg3);
    font-size: 13px;
    line-height: 1.35;
  }
</style>
