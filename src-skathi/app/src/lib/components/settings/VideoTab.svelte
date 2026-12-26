<script lang="ts">
  /// Settings → Video: the picture (mpv's HDR rows, the SDR color, the global
  /// picture adjustments), decoding and online quality.
  import { filmBehind } from '$lib/start-screen.svelte';
  import { IS_MAC } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import { applySdrColor, player } from '$lib/player.svelte';
  import {
    ADJUST_PARAMS,
    adjust,
    adjustLabel,
    bipolarFill,
    isZero,
    resetGlobalAdjust,
    setGlobalAdjust,
    signed,
    type AdjustParam,
  } from '$lib/picture-adjust.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { holdSlider } from '$lib/dom';
  import { chooseGpu, gpu, gpuOffered, restartForGpu } from '$lib/gpu-choice.svelte';
  import { playPriority, playPriorityOffered, setPlayPriority } from '$lib/play-priority.svelte';
  import type { MpvSettings } from '$lib/settings/mpv-settings.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import MpvRows from '$lib/components/settings/MpvRows.svelte';

  interface Props {
    mpv: MpvSettings;
    /// The decoder mpv actually picked, read by the dialog when it opens.
    hwdecCurrent: string | null;
    /// The slider being dragged: a picture parameter here, an mpv key on the
    /// subtitles tab. The dialog's, because it is what turns the whole sheet
    /// see-through (`peek` on Dialog).
    peeking: string | null;
  }

  let { mpv, hwdecCurrent, peeking = $bindable() }: Props = $props();

  function startPeek(k: AdjustParam, e: PointerEvent) {
    if (e.button !== 0) return;
    // See-through only over a film (`filmBehind`): over the start screen nothing is hidden.
    if (filmBehind()) {
      peeking = k;
      chrome.tuning = true;
    }
    holdSlider(e, () => (peeking = null));
  }
</script>

<div class="set-group">{t('sec.picture')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="picture" />
  <!-- macOS only: the difference is between mpv and AVFoundation, and on
       Windows there is no system player whose curve anyone expects. A pill,
       not a switch — both positions are named ways of drawing, neither is
       "off". Kept by the player rather than in mpv.conf (see
       `applySdrColor`). -->
  {#if IS_MAC}
    <SettingRow id="vset.sdr_color" hint={t('vset.sdr_color_hint')}>
      <div class="segmented">
        <button
          class="segopt"
          class:sel={player.sdrColor === 'mpv'}
          onclick={() => applySdrColor('mpv')}
        >
          {t('vset.sdr_color_mpv')}
        </button>
        <button
          class="segopt"
          class:sel={player.sdrColor === 'system'}
          onclick={() => applySdrColor('system')}
        >
          {t('vset.sdr_color_system')}
        </button>
      </div>
    </SettingRow>
  {/if}
</div>

<!-- The global end of the picture adjustments; the file and playlist ends
     are in the context menu, next to the picture they are judged against.
     Dragging a slider here turns the sheet see-through for the same
     reason it does there. -->
<div class="set-group">{t('vset.adjust')}</div>
<div class="set-panel peek-keep" class:peeking={!!peeking}>
  {#each ADJUST_PARAMS as k (k)}
    {@const v = adjust.global?.[k] ?? 0}
    <SettingRow id={`adj.${k}`} live={peeking === k}>
      <div class="slider-row">
        <input
          type="range"
          class="bipolar set-slider"
          min="-100"
          max="100"
          step="1"
          value={v}
          style={bipolarFill(v)}
          aria-label={adjustLabel(k)}
          oninput={(e) => {
            chrome.tuning = true;
            setGlobalAdjust(k, +e.currentTarget.value);
          }}
          onpointerdown={(e) => startPeek(k, e)}
          ondblclick={() => setGlobalAdjust(k, 0)}
        />
        <span class="slider-value">{signed(v)}</span>
      </div>
    </SettingRow>
  {/each}
  <div class="adj-foot">
    <div class="settings-foot">
      {#if player.hasFile && !adjust.followsGlobal}
        {t(adjust.scope === 'folder' ? 'vset.adjust_own_folder' : 'vset.adjust_own_file')}
      {:else}
        {t('vset.adjust_hint')}
      {/if}
    </div>
    <button class="btn-outline btn-sm" disabled={isZero(adjust.global)} onclick={resetGlobalAdjust}>
      {t('adj.reset')}
    </button>
  </div>
</div>

<div class="set-group">{t('sec.decode')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="decode" />
  {#if hwdecCurrent}
    <div class="settings-foot set-note">
      {t('set.hwdec_foot', {
        value:
          hwdecCurrent === 'no' ? t('set.hwdec_sw') : t('set.hwdec_hw', { name: hwdecCurrent }),
      })}
    </div>
  {/if}
  <!-- Windows only, with more than one card to choose from (gpu-choice.svelte.ts). -->
  {#if gpuOffered() && gpu.cards}
    {@const { cards, chosen, active, problem, restart } = gpu.cards}
    {#snippet inUse()}
      {#if active}<div class="gpu-line">{t('set.gpu_active', { name: active })}</div>{/if}
      {#if problem}<div class="gpu-line gpu-problem">{t(`set.gpu_${problem}`)}</div>{/if}
    {/snippet}
    <SettingRow id="set.gpu" hint={t('set.gpu_hint')} top more={inUse}>
      <div class="gpu-ctl">
        <div class="segmented vertical set-field">
          <button class="segopt" class:sel={!chosen} onclick={() => void chooseGpu(null)}>{t('set.gpu_auto')}</button>
          {#each cards as card (card.key)}
            <button class="segopt" class:sel={chosen?.key === card.key} onclick={() => void chooseGpu(card.key)}>{card.label}</button>
          {/each}
          <!-- A chosen card that is not in the machine now is kept, and shown as the choice. -->
          {#if chosen && !cards.some((c) => c.key === chosen.key)}
            <button class="segopt sel" disabled>{t('set.gpu_away', { name: chosen.label })}</button>
          {/if}
        </div>
        {#if restart}
          <button class="btn-outline btn-sm" disabled={gpu.restarting || gpu.saving} onclick={() => void restartForGpu()}>{t('set.gpu_restart')}</button>
        {/if}
      </div>
    </SettingRow>
  {/if}
  <!-- Windows only: there the process has a priority to raise (play-priority.svelte.ts). -->
  {#if playPriorityOffered}
    <SwitchRow
      id="set.play_priority"
      hint={t('set.play_priority_hint')}
      on={playPriority.raised}
      onclick={() => setPlayPriority(!playPriority.raised)}
    />
  {/if}
</div>

<div class="set-group">{t('sec.online')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="online" />
</div>

<style>
  .gpu-ctl {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    min-width: 0;
  }

  .gpu-line {
    margin-top: 4px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  .gpu-problem {
    color: var(--warn);
  }

  .adj-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 24px;
    padding: 8px 10px 10px;
  }

  .adj-foot .settings-foot {
    flex: 1 1 240px;
  }

  /* While a slider is dragged only its own row is left, on a ground of its own
     (SettingRow's `live`): the sheet around it has gone transparent (Dialog's
     `peek`) and this card, which the page keeps, hides its other rows itself. */
  .set-panel.peek-keep.peeking {
    background: transparent;
    box-shadow: none;
  }

  .peek-keep > :global(*) {
    transition: opacity 0.15s ease;
  }

  .set-panel.peek-keep.peeking > :global(:not(.live)) {
    opacity: 0;
  }
</style>
