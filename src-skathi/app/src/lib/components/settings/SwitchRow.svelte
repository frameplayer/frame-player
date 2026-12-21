<script lang="ts">
  /// A settings row whose control is a switch.
  import type { Snippet } from 'svelte';
  import { t, type MessageKey } from '$lib/i18n.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';

  interface Props {
    id: MessageKey;
    hint?: string;
    on: boolean;
    disabled?: boolean;
    muted?: boolean;
    aside?: Snippet;
    more?: Snippet;
    /// As in `SettingRow`: `more` stands beside the switch.
    noted?: boolean;
    onclick: () => void;
  }

  let { id, hint, on, disabled = false, muted = false, aside, more, noted, onclick }: Props = $props();
</script>

<SettingRow {id} {hint} {muted} {aside} {more} {noted}>
  <button class="switch" class:on role="switch" aria-checked={on} aria-label={t(id)} {disabled} {onclick}>
    <span class="switch-knob"></span>
  </button>
</SettingRow>
