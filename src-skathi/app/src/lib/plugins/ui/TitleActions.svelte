<script lang="ts">
  /// The secondary actions of a title's page, round icon buttons at the end of its line. `over`: on a picture.
  import { spin } from '$lib/loop';
  import { Glyph } from './glyph';
  import { pressable } from './marks';
  import type { Action } from './schema';

  let { actions, over = false, onpress }: { actions: readonly Action[]; over?: boolean; onpress: (id: string) => void } = $props();
</script>

<!-- One that is busy keeps the keyboard, which a disabled button would lose: it is said so, and its press is not sent. -->
<div class="tacts" class:over>
  {#each actions as a (a.id)}
    <button
      class="tact"
      class:on={a.on}
      disabled={a.disabled}
      aria-disabled={a.busy}
      aria-busy={a.busy}
      aria-pressed={a.on}
      aria-label={a.label}
      data-tip={a.label}
      onclick={() => pressable(a) && onpress(a.id)}
    >
      {#if a.busy}<span class="spinner-ring tact-ring" {@attach spin}></span>{:else}<Glyph name={a.icon ?? 'grid'} size={17} path={a.glyph} solid={a.on === true} />{/if}
    </button>
  {/each}
</div>

<style>
  .tacts {
    display: flex;
    /* In a narrow window beside a wide picture five of them are wider than the line. */
    flex: 0 1 auto;
    flex-wrap: wrap;
    gap: 8px;
    min-width: 0;
  }

  .tact {
    display: grid;
    flex: none;
    place-items: center;
    width: 34px;
    height: 34px;
    border: 1px solid transparent;
    border-radius: 50%;
    background: var(--fill);
    color: var(--fg2);
    cursor: pointer;
  }

  .tact:hover:not(:disabled) {
    background: var(--fill-hover);
    color: var(--fg);
  }

  .tact:active:not(:disabled) {
    background: var(--fill-press);
  }

  /* Over a picture the plate is the window's own dark, and all but opaque: a see-through one takes the colour of
     a light picture and the drawing goes with it. */
  .over .tact {
    border-color: rgba(255, 255, 255, 0.2);
    background: rgba(24, 24, 30, 0.94);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
    color: #ffffff;
  }

  .over .tact:hover:not(:disabled) {
    background: rgb(50, 50, 58);
    color: #ffffff;
  }

  .over .tact:active:not(:disabled) {
    background: rgb(66, 66, 75);
  }

  /* On: the page's neutral "on", the same on the sheet and on a picture. */
  .tacts .tact.on {
    border-color: transparent;
    background: var(--control-on);
    color: var(--on-control);
  }

  .tacts .tact.on:hover:not(:disabled) {
    background: var(--control-on-hi);
    color: var(--on-control);
  }

  .tact:disabled {
    opacity: 0.4;
    cursor: default;
  }

  /* Dimmed by its own colours: the plate must not let the picture through. */
  .over .tact:disabled {
    opacity: 1;
    color: rgba(255, 255, 255, 0.4);
  }

  .tacts.over .tact.on:disabled {
    background: rgb(120, 120, 128);
    color: rgb(40, 40, 46);
  }

  .tact[aria-busy='true'] {
    cursor: default;
  }

  .tact-ring {
    display: block;
    width: 16px;
    height: 16px;
    border: 2px solid rgba(128, 128, 136, 0.45);
    border-top-color: currentColor;
    border-radius: 50%;
  }
</style>
