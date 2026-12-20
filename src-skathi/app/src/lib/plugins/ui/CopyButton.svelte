<script lang="ts">
  /// The player's own Copy button beside a value a plugin shows (`fp-code`, `fp-copy`). It copies `value`
  /// at the viewer's press and at nothing else: the plugin is not told of it and has no way to the
  /// clipboard of its own.
  import { t } from '$lib/i18n.svelte';
  import { Glyph } from './glyph';

  let { value, describedby }: { value: string; describedby: string } = $props();

  /// The value the "Copied" is about: another one is not copied yet.
  let copied = $state<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy() {
    // The value at the press, for the write and for what "Copied" is about: the plugin may change it meanwhile.
    const pressed = value;
    try {
      await navigator.clipboard.writeText(pressed);
      copied = pressed;
      clearTimeout(timer);
      timer = setTimeout(() => (copied = null), 1600);
    } catch (e) {
      console.warn('clipboard write failed:', e);
    }
  }

  $effect(() => () => clearTimeout(timer));
</script>

<button class="btn-outline btn-sm pcopy-button" aria-describedby={describedby} onclick={() => void copy()}>
  <Glyph name={copied === value ? 'check' : 'copy'} size={14} />
  <span aria-live="polite">{t(copied === value ? 'plugins.ui_copied' : 'plugins.ui_copy')}</span>
</button>

<style>
  .pcopy-button {
    flex: none;
  }
</style>
