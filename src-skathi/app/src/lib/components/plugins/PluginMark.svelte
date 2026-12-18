<script lang="ts">
  /// A plugin's mark: its coloured icon, or its line glyph where it has none or the picture cannot be
  /// drawn. What it stands on is the caller's (`tintOf`).
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { iconUrl } from '$lib/plugins/look';

  interface Props {
    /// A PNG as a data URL (`iconOf`).
    icon?: string | null;
    glyph?: string | null;
    /// The icon's size, and the glyph's: a line drawing looks larger than a picture of the same box.
    size: number;
    glyphSize: number;
  }

  let { icon = null, glyph = null, size, glyphSize }: Props = $props();

  /// By its text: the list of plugins is read again often, and the same icon must not be made again.
  const source = $derived(icon);
  let url = $state<string | null>(null);
  let failed = $state<string | null>(null);

  $effect(() => {
    const made = source ? iconUrl(source) : null;
    url = made;
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  });
</script>

{#if url && url !== failed}
  <img class="plugin-icon" src={url} alt="" width={size} height={size} draggable="false" onerror={() => (failed = url)} />
{:else}
  <Glyph name="grid" size={glyphSize} path={glyph} />
{/if}

<style>
  .plugin-icon {
    display: block;
    flex: none;
    object-fit: contain;
  }
</style>
