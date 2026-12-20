<script lang="ts">
  /// `fp-code`: a short code to be typed elsewhere (a sign-in, a pairing), large, with the player's own
  /// Copy button. The decoder held the value to one line of 64 characters without a control character
  /// (`schema.ts`), so what is copied is what is seen. A link or a key is `fp-copy`'s.
  import CopyButton from './CopyButton.svelte';
  import type { TagProps } from './schema';
  import type { UiNode } from './tree.svelte';

  let { node }: { node: UiNode } = $props();

  const p = $derived(node.props as TagProps<'fp-code'>);
  const code = $derived(p.value ?? '');
  const id = $derived(`pcode-${node.id}`);
</script>

{#if code}
  <div class="pcode" role="group" aria-label={p.label}>
    {#if p.label}<div class="pcode-label">{p.label}</div>{/if}
    <div class="pcode-line">
      <span class="pcode-value" {id} data-selectable>{code}</span>
      <CopyButton value={code} describedby={id} />
    </div>
  </div>
{/if}

<style>
  /* As wide as the column it stands in (a stack stretches what it holds unless told otherwise), up to a
     narrow sheet's: its edges are the text's above it and the buttons' below, and Copy stands at the
     far end. In a wide page it stops at 520. */
  .pcode {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-width: 520px;
    padding: 12px 14px 14px 16px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .pcode-label {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  .pcode-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 18px;
    min-width: 0;
  }

  /* Large and spaced, so that it is read off a screen across the room; the player's own digits, which
     are proportional everywhere. */
  .pcode-value {
    min-width: 0;
    color: var(--fg);
    font-size: 28px;
    line-height: 36px;
    font-weight: 500;
    letter-spacing: 0.08em;
    overflow-wrap: anywhere;
  }
</style>
