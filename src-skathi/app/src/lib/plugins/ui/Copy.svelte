<script lang="ts">
  /// `fp-copy`: a link, a key or another long value to be copied, in a box like a field's with the player's
  /// own Copy button. All of it can be read: it wraps, and past four lines it scrolls. It is never shortened
  /// with dots, so that a plugin cannot have the viewer copy what the box does not show.
  import CopyButton from './CopyButton.svelte';
  import type { TagProps } from './schema';
  import type { UiNode } from './tree.svelte';

  let { node }: { node: UiNode } = $props();

  const p = $derived(node.props as TagProps<'fp-copy'>);
  const id = $derived(`pcopy-${node.id}`);
</script>

{#if p.value}
  <div class="pcopy" role="group" aria-label={p.label}>
    {#if p.label}<div class="pcopy-label">{p.label}</div>{/if}
    <div class="pcopy-box">
      <div class="pcopy-value" {id} data-selectable>{p.value}</div>
      <CopyButton value={p.value} describedby={id} />
    </div>
  </div>
{/if}

<style>
  .pcopy {
    flex: none;
    min-width: 0;
  }

  /* Beside others it grows, as a field does; in a column the same basis would be its height. */
  :global(.prow) > .pcopy {
    flex: 1 1 260px;
  }

  .pcopy-label {
    margin-bottom: 6px;
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  /* The button stands level with the first line however many there are. Four lines and the top of a fifth,
     which says that the rest is under it. */
  .pcopy-box {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 5px 5px 5px 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
  }

  .pcopy-value {
    flex: 1;
    min-width: 0;
    max-height: 90px;
    margin: 5px 0;
    overflow-y: auto;
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
    overflow-wrap: anywhere;
    white-space: pre-wrap; /* two spaces are copied as two, so they are shown as two */
    user-select: text;
  }
</style>
