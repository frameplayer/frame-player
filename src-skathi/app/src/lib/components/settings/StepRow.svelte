<script lang="ts">
  /// A seek step: the common answers as pills, and a field beside them that takes any other whole
  /// number of seconds and shows the value when it is not a pill. It commits on Enter or on leaving
  /// it (a text field has no `change` here), so typing "45" does not pass through a 4-second step on
  /// the way. The keys' steps are on the Playback tab, the wheel's on the Controls tab.
  import { t } from '$lib/i18n.svelte';
  import { STEP_MAX, STEP_MIN, seekSteps, setSeekStep, type StepKind } from '$lib/seek-steps.svelte';

  interface Props {
    kind: StepKind;
    choices: readonly number[];
    value: number;
  }

  let { kind, choices, value }: Props = $props();

  function stepOf(k: StepKind): number {
    return k === 'short' ? seekSteps.short : k === 'long' ? seekSteps.long : seekSteps.wheelStep;
  }
</script>

<div class="step-row">
  <div class="segmented">
    {#each choices as v (v)}
      <button class="segopt" class:sel={value === v} onclick={() => setSeekStep(kind, v)}>
        {t('set.seek_sec', { s: v })}
      </button>
    {/each}
  </div>
  <label class="step-custom" class:sel={!choices.includes(value)}>
    <input
      type="number"
      min={STEP_MIN}
      max={STEP_MAX}
      step="1"
      placeholder={t('set.seek_other')}
      aria-label={t('set.seek_other')}
      value={choices.includes(value) ? '' : value}
      onblur={(e) => {
        const raw = e.currentTarget.value;
        if (raw !== '') setSeekStep(kind, Number(raw));
        e.currentTarget.value = choices.includes(stepOf(kind)) ? '' : String(stepOf(kind));
      }}
      onkeydown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
    <span>{t('set.seek_unit')}</span>
  </label>
</div>

<style>
  .step-row {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    justify-content: flex-end;
    gap: 6px;
  }

  /* The pill row's own track, holding a field: selected when the value in force
     is the one typed here, as a pill is. */
  .step-custom {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 10px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg3);
    font-size: 13px;
    cursor: text;
  }

  .step-custom.sel {
    background: var(--selected);
    color: var(--on-selected);
  }

  .step-custom input {
    width: 44px;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 13px;
    text-align: right;
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .step-custom input::-webkit-inner-spin-button,
  .step-custom input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .step-custom input:focus {
    outline: none;
  }

  .step-custom:focus-within {
    box-shadow: 0 0 0 1px var(--accent-hi);
  }
</style>
