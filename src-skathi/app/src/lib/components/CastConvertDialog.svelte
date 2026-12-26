<script lang="ts">
  /// "Convert for the TV?", offered when the television cannot decode the picture. It leads with why, then says what it
  /// costs: a burst of full load, a temporary copy the size of the film, and the computer serving the television for as
  /// long as it plays. Escape is "no", and neither answer is the default button: a keystroke meant for something else must
  /// not start a conversion.
  ///
  /// "Convert without asking" is how far the yes reaches on this television: this file (the default each time), files like
  /// it, or every file. A cancel is not remembered, so nothing ever stops a cast without a word.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import type { ConvertScope } from '$lib/cast.svelte';
  import type { Track } from '$lib/player.svelte';

  interface Props {
    device: string;
    /// Why it cannot play the file as it is.
    reason: string;
    /// A subtitle is on in the player, and a converted picture carries none.
    subtitles: boolean;
    /// The film's own sound tracks, offered while the selected one is a dub from a separate file, which a conversion cannot
    /// carry: the dialog holds the player's own track menu out of reach. Empty when no choice is needed.
    ownAudio: readonly Track[];
    onPickAudio: (track: Track) => void;
    onAnswer: (convert: boolean, remember: ConvertScope | null) => void;
    /// This file's kind as a remembered yes would hold it ("MPEG-4 up to 720p"), or `null` when mpv gave no picture size,
    /// which bounds such a yes (`convert-memory.ts`): "files like this" is then not offered.
    kind: string | null;
  }

  let { device, reason, subtitles, ownAudio, onPickAudio, onAnswer, kind }: Props = $props();

  let remember = $state<ConvertScope | null>(null);
  let group = $state<HTMLElement | null>(null);

  /// As a radio group's arrows. They stop here, or the player's seek on the same keys would act behind the dialog.
  function onScopeKey(e: KeyboardEvent) {
    const by = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.code];
    const values = scopes.map(([value]) => value);
    const at = values.indexOf(remember);
    const to = e.code === 'Home' ? 0 : e.code === 'End' ? values.length - 1 : by ? (at + by + values.length) % values.length : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    remember = values[to];
    group?.querySelectorAll<HTMLElement>('[role=radio]')[to]?.focus();
  }
  const scopes = $derived<[ConvertScope | null, string][]>([
    [null, t('cast.convert_scope_ask')],
    ...(kind === null ? [] : [['kind', t('cast.convert_scope_kind')] as [ConvertScope, string]]),
    ['device', t('cast.convert_scope_device')],
  ]);
</script>

<Dialog title={t('cast.convert_title')} variant="link" onclose={() => onAnswer(false, null)}>
  <div class="convert-device">{device}</div>
  <div class="convert-reason">{reason}</div>
  <div class="convert-body">{t('cast.convert_what')}</div>
  {#if subtitles}<div class="convert-body">{t('cast.convert_no_subs')}</div>{/if}
  {#if ownAudio.length}
    <div class="convert-body">{t('cast.convert_external_audio')}. {t('cast.convert_pick_audio')}</div>
    <div class="convert-audio">
      {#each ownAudio as track (track.id)}
        <button class="btn-outline btn-sm" onclick={() => onPickAudio(track)}><Parts line={track.parts ?? [track.label]} /></button>
      {/each}
    </div>
  {/if}
  <div class="note wait"><Glyph name="warn" />{t('cast.convert_cost')}</div>
  <div class="convert-remember">
    <div class="convert-remember-label" id="convert-remember-label">{t('cast.convert_remember')}</div>
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div class="segmented" role="radiogroup" aria-labelledby="convert-remember-label" bind:this={group} onkeydown={onScopeKey}>
      {#each scopes as [value, label] (value ?? 'ask')}
        <button
          class="segopt"
          class:sel={remember === value}
          role="radio"
          aria-checked={remember === value}
          tabindex={remember === value ? 0 : -1}
          onclick={() => (remember = value)}
        >{label}</button>
      {/each}
    </div>
    {#if remember === 'kind' && kind !== null}
      <div class="convert-remember-hint">{t('cast.convert_scope_kind_hint', { kind })}</div>
    {:else if remember === 'device'}
      <div class="convert-remember-hint">{t('cast.convert_scope_device_hint')}</div>
    {/if}
  </div>
  {#snippet footer()}
    <button class="btn-outline" onclick={() => onAnswer(false, null)}>{t('cast.convert_cancel')}</button>
    <span class="dlg-space"></span>
    <button class="btn-fill" onclick={() => onAnswer(true, remember === 'kind' && kind === null ? null : remember)}>{t('cast.convert_accept')}</button>
  {/snippet}
</Dialog>

<style>
  .convert-device {
    margin-bottom: 6px;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .convert-reason {
    margin-bottom: 10px;
    color: var(--fg);
    font-size: 13.5px;
    line-height: 1.45;
  }

  .convert-audio {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }

  .convert-remember {
    margin-top: 14px;
  }

  .convert-remember-label {
    margin-bottom: 8px;
    color: var(--fg);
    font-size: 13.5px;
  }

  .convert-remember-hint {
    margin-top: 8px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 1.45;
  }

  .convert-body {
    margin-bottom: 12px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
  }
</style>
