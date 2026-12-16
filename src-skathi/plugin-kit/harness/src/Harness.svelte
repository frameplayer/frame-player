<script lang="ts">
  import { harness } from './plugin-host.svelte';

  // What the player would take for a hotkey: a key that comes this far from a plugin's field or button is a fault.
  function onkeydown(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest?.('input')) return;
    harness.said = [...harness.said, `hotkey ${e.key}`];
  }
</script>

<svelte:window {onkeydown} />

<div class="start page">
  <header>{harness.title || 'Plugin'}<span class="said">{harness.said.at(-1) ?? ''}</span></header>
  <div class="box" bind:this={harness.target}></div>
</div>

<style>
  /* As `shell/Overrides.svelte` has it: Skathi dresses form controls, and the player's page undresses them. */
  :global(:where(button)),
  :global(:where(input)) {
    padding: 0;
    border: 0 none;
    border-radius: 0;
    background-color: transparent;
    color: inherit;
    font: inherit;
    outline: none;
  }

  .page {
    position: fixed;
    inset: 0;
    overflow-y: auto;
    background: var(--base);
    color: var(--fg);
  }

  header {
    display: flex;
    gap: 16px;
    padding: 16px 28px;
    font-size: 18px;
    line-height: 24px;
    font-weight: 500;
  }

  .said {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg3);
    font-size: 12.5px;
    font-weight: 400;
  }

  .box {
    padding: 4px 28px 40px;
  }
</style>
