<script lang="ts">
  /// The transient popup: icon and value, and the thin bar a volume or speed change carries.
  import { t } from '$lib/i18n.svelte';
  import { measureOsd, type OsdState } from '$lib/osd.svelte';
  import Parts from './Parts.svelte';

  interface Props {
    state: OsdState;
    /// For the mini player: smaller, and higher, since there is no title bar to clear.
    mini: boolean;
    /// Where there is no room under the title bar (the end screen in a low
    /// window): one line, in the title bar's own height.
    line?: boolean;
    /// Fading out (`osdPlate`): the popup has ended and unmounts after its transition.
    leaving?: boolean;
  }

  let { state, mini, line = false, leaving = false }: Props = $props();
</script>

<div {@attach measureOsd} class="osd afloat" class:leaving class:mini class:line class:with-bar={state.progress !== undefined}>
  <span class="osd-text">{#if typeof state.text === 'string'}{state.text}{:else}<Parts line={state.text} />{/if}</span>
  {#if state.progress !== undefined}
    <div class="osd-bar"><div class="osd-bar-fill" style="width: {state.progress * 100}%"></div></div>
  {/if}
  {#if state.sub}
    <span class="osd-sub">{state.sub}</span>
  {/if}
</div>

<style>
  /* A plate in the theme's material (app.css), top left under the title bar. */
  .osd {
    position: absolute;
    /* 12px under the title bar (`--top-reach`, bars.svelte.ts). */
    top: calc(var(--top-reach, 48px) + 12px);
    /* The window's edge line — see `.controls` in Controls.svelte. */
    left: 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    /* Outer: 168 of content plus 32 of padding and 2 of border, so that "70%" and "1.25×" raise a popup of the same
       size. */
    min-width: 202px;
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    padding: 12px 16px;
    pointer-events: none;
    box-shadow: var(--shade);
    animation: osd-in 0.15s ease;
    /* Above the dialogs (70), below the tooltip (90) and the veil (100): a popup often answers a button inside a dialog,
       and under the backdrop it would show through dimmed. Safe because it takes no clicks. */
    z-index: 80;
  }

  .osd.with-bar {
    padding-bottom: 16px;
  }

  .osd-bar {
    height: 4px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.18);
    overflow: hidden;
  }

  /* White, like the seekbar fill: the accent means "selected / on / primary action", and this only reports a value. */
  .osd-bar-fill {
    height: 100%;
    border-radius: 2px;
    background: #fff;
  }

  .osd-sub {
    color: var(--fg2);
    font-size: 12px;
    white-space: nowrap;
  }

  .osd-text {
    color: var(--fg);
    font-size: 15px;
    font-weight: 500;
    white-space: nowrap;
  }

  /* Scaled to the window rather than shrunk to nothing: a corner window is read at arm's length. No title bar to
     clear. */
  .osd.mini {
    top: 12px;
    left: 12px;
    min-width: 0;
    gap: 6px;
    /* Concentric with the window's own corner, whose radius is not knowable (each system version picks its own), so it
       errs tight: a slightly squarer inner corner passes unnoticed, a rounder one reads as a mistake. 8 + the 12px gap
       assumes an outer radius near 20. */
    border-radius: 8px;
    padding: 8px 12px;
  }

  .osd.mini .osd-text {
    font-size: 13px;
  }

  .osd.mini .osd-sub {
    font-size: 11px;
  }
  .osd.line {
    flex-direction: row;
    align-items: center;
    gap: 10px;
    top: 8px;
    /* Past the window's buttons on macOS. */
    left: 84px;
    min-width: 0;
    max-width: calc(var(--win-w) - 168px);
    padding: 5px 12px;
    overflow: hidden;
  }

  .osd.line .osd-text {
    font-size: 13px;
  }

  .osd.line .osd-bar {
    flex: none;
    width: 90px;
  }

  /* The way out is a transition, `LEAVE_MS` in osd.svelte.ts long: the plate unmounts when it ends. Not an `osd-out`
     animation: a `showOsd` during the fade takes the same plate back, and Skathi starts an animation whose name changes
     from its first frame, so the half-faded plate would go to nothing and come in again. */
  .osd {
    transition:
      opacity 0.15s ease,
      transform 0.15s ease;
  }

  .osd.leaving {
    opacity: 0;
    transform: scale(0.95);
  }

  @keyframes osd-in {
    from {
      opacity: 0;
      transform: scale(0.95);
    }
  }
</style>
