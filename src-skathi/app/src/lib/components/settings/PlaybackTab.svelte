<script lang="ts">
  /// Settings → Playback: seeking (the steps, precise seeking, the fast step back), the hover
  /// preview, the queue.
  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import { hintPair } from '$lib/keys.svelte';
  import { playlist, setPlaylistPref } from '$lib/playlist.svelte';
  import { LONG_STEPS, SHORT_STEPS, seekSteps } from '$lib/seek-steps.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import StepRow from '$lib/components/settings/StepRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { EXACT_LIMIT_DEFAULT, EXACT_LIMIT_MAX, EXACT_LIMIT_MIN, EXACT_LIMIT_STEP, EXACT_MODES, type ExactMode } from '$lib/exact-mode';
  import { setExactLimit, setExactMode, thumbs } from '$lib/thumbs.svelte';
  import { frameStep, setFastBackStep } from '$lib/frame-step.svelte';
  import { PRECISE_START_MAX, PRECISE_START_STEP, type PrecisePlace } from '$lib/precise-seek';
  import { precisePrefs, setPreciseOn, setPreciseStart } from '$lib/precise-prefs.svelte';
  import { SKIP_DEFAULTS, SKIP_STOPS, stopOf, type SkipWait } from '$lib/skip-rules';
  import { seekbarLook, setDragPreview } from '$lib/seekbar.svelte';

  function exactLimitText(ms: number): string {
    return t('set.seek_sec', { s: (ms / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 }) });
  }

  function skipWaitText(wait: SkipWait): string {
    return wait === null ? t('set.skip_button_only') : wait === 0 ? t('set.skip_at_once') : t('set.skip_after', { s: wait });
  }

  const EXACT_LABEL: Record<ExactMode, MessageKey> = {
    auto: 'set.thumb_exact_auto',
    always: 'set.thumb_exact_always',
    off: 'set.thumb_exact_off',
  };
</script>

<!-- Precise seeking, one switch per place the bar is held in (ROADMAP-v2 V2-15), and under a switch
     that is on, where above the bar it begins: a threshold of each place's own, since the mini player's
     bar sits near the bottom of a small picture and the window's does not. Not in onboarding. -->
{#snippet preciseSwitch(place: PrecisePlace, label: string)}
  <button
    class="switch"
    class:on={precisePrefs[place].on}
    role="switch"
    aria-checked={precisePrefs[place].on}
    aria-label={label}
    onclick={() => setPreciseOn(place, !precisePrefs[place].on)}
  >
    <span class="switch-knob"></span>
  </button>
{/snippet}

{#snippet preciseStart(place: PrecisePlace)}
  {@const start = precisePrefs[place].start}
    <div class="precise-start">
      <span class="precise-start-label">{t('set.precise_start')}</span>
      <div class="slider-row">
        <input
          type="range"
          class="set-slider"
          min="0"
          max={PRECISE_START_MAX}
          step={PRECISE_START_STEP}
          value={start}
          aria-label={t('set.precise_start')}
          aria-valuetext={t('set.precise_start_value', { value: start })}
          style="--progress: {(start / PRECISE_START_MAX) * 100}%"
          oninput={(e) => setPreciseStart(place, +e.currentTarget.value)}
          onchange={(e) => e.currentTarget.blur()}
        />
        <span class="slider-value">{t('set.precise_start_value', { value: start })}</span>
      </div>
    </div>
{/snippet}

{#snippet skipWait(id: MessageKey, wait: SkipWait, usual: SkipWait, set: (wait: SkipWait) => void, disabled = false)}
  {@const at = stopOf(wait)}
  {@const last = SKIP_STOPS.length - 1}
  <div class="skip-wait">
    <span class="skip-wait-now">{skipWaitText(wait)}</span>
    <input
      type="range"
      class="set-slider"
      min="0"
      max={last}
      step="1"
      value={at}
      {disabled}
      aria-label={t(id)}
      aria-valuetext={skipWaitText(wait)}
      style="--progress: {(at / last) * 100}%"
      oninput={(e) => set(SKIP_STOPS[+e.currentTarget.value])}
      onchange={(e) => e.currentTarget.blur()}
      ondblclick={() => set(usual)}
    />
    <span class="skip-wait-ends" aria-hidden="true"><span>{t('set.skip_at_once')}</span><span>{t('set.skip_button_only')}</span></span>
  </div>
{/snippet}

<!-- Handed to the row only while its switch is on: an empty `below` would still take a line. -->
{#snippet startWindow()}{@render preciseStart('window')}{/snippet}
{#snippet startMini()}{@render preciseStart('mini')}{/snippet}

<div class="set-group">{t('sec.seek')}</div>
<div class="set-panel">
  <!-- Pills rather than a slider: nobody wants a 7-second step, and five
       round numbers are quicker to hit than a thumb. The key names come from
       the binding table, because the keys can be moved. -->
  <SettingRow
    id="set.seek_short"
    hint={t('set.seek_short_hint', {
      keys: hintPair('seek_back', 'seek_fwd'),
      precise: hintPair('seek_back_precise', 'seek_fwd_precise'),
    })}
  >
    <StepRow kind="short" choices={SHORT_STEPS} value={seekSteps.short} />
  </SettingRow>

  <SettingRow
    id="set.seek_long"
    hint={t('set.seek_long_hint', { keys: hintPair('seek_back_10', 'seek_fwd_10') })}
  >
    <StepRow kind="long" choices={LONG_STEPS} value={seekSteps.long} />
  </SettingRow>

  <SettingRow id="set.precise_window" hint={t('set.precise_window_hint')} below={precisePrefs.window.on ? startWindow : undefined}>
    {@render preciseSwitch('window', t('set.precise_window'))}
  </SettingRow>
  <SettingRow id="set.precise_mini" hint={t('set.precise_mini_hint')} below={precisePrefs.mini.on ? startMini : undefined}>
    {@render preciseSwitch('mini', t('set.precise_mini'))}
  </SettingRow>

  <!-- Kept by the player, not in mpv.conf: it is not an mpv option but a
       decision the frame stepper makes per file (frame-step.svelte.ts). -->
  <SwitchRow
    id="vset.fast_backstep"
    hint={t('vset.fast_backstep_hint')}
    on={frameStep.enabled}
    onclick={() => setFastBackStep(!frameStep.enabled)}
  />
</div>

<!-- The hover preview over the seekbar: whether it stays while the knob is dragged, and how exact its
     frame is. Where it sits and how its text is laid out are the look's (Settings → Appearance). -->
<div class="set-group">{t('sec.preview')}</div>
<div class="set-panel">
  <SwitchRow
    id="look.drag_preview"
    on={seekbarLook.dragPreview}
    onclick={() => setDragPreview(!seekbarLook.dragPreview)}
  />

  <SettingRow id="set.thumb_exact" hint={t('set.thumb_exact_hint')}>
    <div class="segmented">
      {#each EXACT_MODES as m (m)}
        <button class="segopt" class:sel={thumbs.mode === m} onclick={() => setExactMode(m)}>
          {t(EXACT_LABEL[m])}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- Auto's own question, so it stands only beside Auto: Always and Off do not ask it. -->
  {#if thumbs.mode === 'auto'}
    {@const ms = thumbs.limitMs}
    <SettingRow id="set.thumb_wait" hint={t('set.thumb_wait_hint')}>
      <div class="slider-row">
        <input
          type="range"
          class="set-slider"
          min={EXACT_LIMIT_MIN}
          max={EXACT_LIMIT_MAX}
          step={EXACT_LIMIT_STEP}
          value={ms}
          aria-label={t('set.thumb_wait')}
          aria-valuetext={exactLimitText(ms)}
          style="--progress: {((ms - EXACT_LIMIT_MIN) / (EXACT_LIMIT_MAX - EXACT_LIMIT_MIN)) * 100}%"
          oninput={(e) => setExactLimit(+e.currentTarget.value)}
          onchange={(e) => e.currentTarget.blur()}
          ondblclick={() => setExactLimit(EXACT_LIMIT_DEFAULT)}
        />
        <span class="slider-value">{exactLimitText(ms)}</span>
      </div>
    </SettingRow>
  {/if}
</div>

<div class="set-group">{t('sec.queue')}</div>
<div class="set-panel">
  <SwitchRow
    id="set.queue"
    hint={t('set.queue_hint')}
    on={playlist.queueFolder}
    onclick={() => setPlaylistPref('queueFolder', !playlist.queueFolder)}
  />

  <SwitchRow
    id="set.autoadvance"
    hint={t('set.autoadvance_hint')}
    on={playlist.autoAdvance}
    onclick={() => setPlaylistPref('autoAdvance', !playlist.autoAdvance)}
  />

</div>

<!-- When the player skips by itself, one slider per kind, from at once to never: the button alone. The
     credits' holds only while the next file comes by itself, and stands at the button without that. -->
<div class="set-group">{t('sec.skip')}</div>
<div class="set-panel">
  <SettingRow id="set.skip_intro" hint={t('set.skip_intro_hint')}>
    {@render skipWait('set.skip_intro', playlist.skipIntro, SKIP_DEFAULTS.skipIntro, (w) => setPlaylistPref('skipIntro', w))}
  </SettingRow>

  <SwitchRow
    id="set.keep_first_intro"
    hint={t('set.keep_first_intro_hint')}
    on={playlist.keepFirstIntro}
    muted={playlist.skipIntro === null}
    onclick={() => setPlaylistPref('keepFirstIntro', !playlist.keepFirstIntro)}
  />

  <SettingRow id="set.skip_credits" hint={t(playlist.autoAdvance ? 'set.skip_credits_hint' : 'set.skip_credits_off')} muted={!playlist.autoAdvance}>
    {@render skipWait('set.skip_credits', playlist.autoAdvance ? playlist.skipCredits : null, SKIP_DEFAULTS.skipCredits, (w) => setPlaylistPref('skipCredits', w), !playlist.autoAdvance)}
  </SettingRow>

  <SwitchRow
    id="set.skip_over_network"
    hint={t('set.skip_over_network_hint')}
    on={playlist.skipOverNetwork}
    onclick={() => setPlaylistPref('skipOverNetwork', !playlist.skipOverNetwork)}
  />

  <SwitchRow
    id="set.skip_databases"
    hint={t('set.skip_databases_hint')}
    on={playlist.skipDatabases}
    onclick={() => setPlaylistPref('skipDatabases', !playlist.skipDatabases)}
  />
</div>

<style>
  /* The readout over its slider, since "Manual only" is wider than a number's place beside it. */
  .skip-wait {
    display: flex;
    flex-direction: column;
    width: 240px;
    max-width: 100%;
  }

  .skip-wait .set-slider {
    width: 100%;
    margin-inline: 0;
  }

  .skip-wait-now {
    margin-bottom: 10px;
    color: var(--fg);
    font-size: 13px;
    line-height: 17px;
    text-align: center;
  }

  .skip-wait-ends {
    display: flex;
    justify-content: space-between;
    margin-top: 8px;
    color: var(--fg3);
    font-size: 12px;
    line-height: 15px;
  }

  /* The threshold under its switch: the label on the left, the slider and its readout on the right. */
  .precise-start {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    column-gap: 24px;
    row-gap: 6px;
  }

  .precise-start-label {
    color: var(--fg2);
    font-size: 13px;
    line-height: 17px;
  }
</style>
