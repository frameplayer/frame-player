<script lang="ts">
  /// Settings → Controls: the player the viewer's habits come from, the mouse, the trackpad and the
  /// wheel, and the hotkey editor under them.
  import { IS_MAC } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import ClickChoices from '$lib/components/ClickChoices.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import StepRow from '$lib/components/settings/StepRow.svelte';
  import { PINCH_CHOICES, setPinch, windowPrefs } from '$lib/window-prefs.svelte';
  import { SPEED_MODS, WHEEL_MODES, WHEEL_STEPS, seekSteps, setSpeedMod, setWheelMode, setWheelPref } from '$lib/seek-steps.svelte';
  import { WHEEL_SENS_STEPS, wheelSensIndex, type WheelPrefs } from '$lib/wheel';
  import { PLAYER_NAMES, presetsFor } from '$lib/presets';
  import { changedFromPreset, choosePreset, presets, resetToPreset } from '$lib/presets.svelte';
  import { mark } from '$lib/settings/mark.svelte';
  import {
    ACTIONS,
    GROUP_ORDER,
    actionLabel,
    actionMatches,
    assign,
    customCount,
    chordLabel,
    chordOf,
    chordsOf,
    hasCustomBindings,
    isCustom,
    isMenuAccelerator,
    isModifierCode,
    reservedReason,
    resetAction,
    resetAll,
    unassign,
    type ActionId,
  } from '$lib/keys.svelte';

  interface Props {
    /// One line under one row: what a rebind took away, or why a chord was
    /// refused. Cleared by the next attempt, so it reads as a reply rather than
    /// as a status the panel keeps. The dialog's rather than this tab's, so
    /// the reply is still there after a visit to another tab.
    keyNote: { id: ActionId; text: string } | null;
  }

  let { keyNote = $bindable() }: Props = $props();

  /// The presets this system offers (`presets.ts`); a stored one of the other system is shown as none.
  const PRESETS_HERE = presetsFor(IS_MAC ? 'mac' : 'win');
  /// What the viewer has made their own on top of the preset: settings, and actions with their own keys.
  const own = $derived(changedFromPreset().length + customCount());

  function backToPreset() {
    keyNote = null;
    resetToPreset();
    resetAll();
  }

  const SENS_LAST = WHEEL_SENS_STEPS.length - 1;

  /// The search field over the list: a name, a group or a key. Not kept
  /// across visits — a filter found still applied next time reads as rows
  /// having gone missing.
  let query = $state('');
  const shown = $derived(ACTIONS.filter((a) => actionMatches(a.id, query)));

  // ---- Key bindings editor -------------------------------------------------

  /// The action whose next keystroke is being captured, or null.
  let recordingAction = $state<ActionId | null>(null);

  const RESERVED_NOTE = {
    digits: 'keys.taken_digits',
    contextual: 'keys.taken_contextual',
    menu: 'keys.taken_menu',
  } as const;

  /// Capture phase, on the window: the player's own handler is a *bubble*
  /// listener on the same window, and stopping propagation on the way down
  /// means the keystroke never reaches it. Without that, recording a binding
  /// for "полный экран" would go fullscreen while recording it. `preventDefault`
  /// is the other half — Space would otherwise re-click the button that started
  /// the recording, and Tab would move focus out of the row.
  function recordChord(e: KeyboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    // A modifier on its own is not a chord: the viewer is still reaching for
    // the key, so keep waiting rather than binding ⇧ to anything.
    if (isModifierCode(e.code)) return;
    const id = recordingAction;
    if (!id) return;
    const chord = chordOf(e);
    // Bare Escape cancels. It is reserved anyway, so without this the panel
    // would answer an attempt to back out by explaining why Escape is taken.
    if (chord === 'Escape') {
      stopRecording();
      return;
    }
    const reason = reservedReason(chord);
    if (reason) {
      keyNote = { id, text: t(RESERVED_NOTE[reason]) };
      stopRecording();
      return;
    }
    const stolen = assign(id, chord);
    keyNote = stolen ? { id, text: t('keys.stolen', { action: actionLabel(stolen) }) } : null;
    stopRecording();
  }

  function startRecording(id: ActionId) {
    keyNote = null;
    recordingAction = id;
    window.addEventListener('keydown', recordChord, true);
  }

  function stopRecording() {
    recordingAction = null;
    window.removeEventListener('keydown', recordChord, true);
  }

  $effect(() => {
    // Recording must not outlive the panel that started it: a capture listener
    // left on the window would swallow the next key pressed at the video, which
    // reads as the player having frozen rather than as a dialog left open.
    // This tab is unmounted when another one is shown, so that is the moment.
    return stopRecording;
  });
</script>

<!-- A slider, not pills: the right rate is "a bit less than that", and a
     free-spinning thumb wheel wants a value no pill would offer. The stops are
     uneven (`WHEEL_SENS_STEPS`), dense below 100 where it matters; the slider
     stands on their index. Double-click is back to 100, as on the picture
     sliders, and the label's tip says so, as the context menu's do. -->
{#snippet sensSlider(k: 'sensY' | 'sensX')}
  {@const pct = seekSteps.wheelPrefs[k]}
  {@const idx = wheelSensIndex(pct)}
  <div class="slider-row">
    <input
      type="range"
      class="set-slider"
      min="0"
      max={SENS_LAST}
      step="1"
      value={idx}
      aria-label={t(k === 'sensY' ? 'set.wheel_sens_y' : 'set.wheel_sens_x')}
      aria-valuetext="{pct}%"
      style="--progress: {(idx / SENS_LAST) * 100}%"
      oninput={(e) => setWheelPref(k, WHEEL_SENS_STEPS[+e.currentTarget.value])}
      onchange={(e) => e.currentTarget.blur()}
      ondblclick={() => setWheelPref(k, 100)}
    />
    <span class="slider-value">{pct}%</span>
  </div>
{/snippet}

{#snippet reverse(k: keyof Pick<WheelPrefs, 'reverseY' | 'reverseX'>)}
  {@const on = seekSteps.wheelPrefs[k]}
  <button class="switch" class:on role="switch" aria-checked={on} aria-label={t(k === 'reverseY' ? 'set.wheel_reverse_y' : 'set.wheel_reverse_x')} onclick={() => setWheelPref(k, !on)}>
    <span class="switch-knob"></span>
  </button>
{/snippet}

<!-- The player the viewer is used to (ROADMAP-v2, V2-7): its keys under the editor's, its click,
     wheel, steps and ceiling where the viewer has not changed them. Chosen in onboarding too. -->
<div class="set-group">{t('sec.preset')}</div>
<div class="set-panel">
  <SettingRow id="set.preset" hint={t('set.preset_hint')}>
    {#snippet more()}
      {#if own > 0}
        <div class="setting-hint">
          {t('set.preset_own', { n: own })}
          <button class="preset-reset" onclick={backToPreset}>{t('set.preset_reset', { player: PLAYER_NAMES[presets.id] })}</button>
        </div>
      {/if}
    {/snippet}
    <div class="segmented">
      {#each PRESETS_HERE as p (p.id)}
        <button class="segopt" class:sel={presets.id === p.id} aria-pressed={presets.id === p.id} onclick={() => choosePreset(p.id)}>
          {PLAYER_NAMES[p.id]}
        </button>
      {/each}
    </div>
  </SettingRow>
</div>

<div class="set-group">{t('sec.pointer')}</div>
<div class="set-panel">
  <!-- A click and a double click, each a row of named actions: the same rows as onboarding's Habits
       step (ClickChoices.svelte), under the label and its hint. -->
  <SettingRow id="set.video_click" hint={t('set.video_click_hint')}>
    {#snippet below()}<ClickChoices />{/snippet}
  </SettingRow>

  <!-- macOS only: nowhere else does anything native see a pinch as a pinch
       rather than as Ctrl+wheel. Two named things the gesture can be, so a
       pill; the zoom keeps ⌥+pinch and Ctrl+wheel either way. -->
  {#if IS_MAC}
    <SettingRow id="set.pinch" hint={t('set.pinch_hint')}>
      <div class="segmented">
        {#each PINCH_CHOICES as v (v)}
          <button class="segopt" class:sel={windowPrefs.pinch === v} onclick={() => setPinch(v)}>
            {t(`set.pinch_${v}`)}
          </button>
        {/each}
      </div>
    </SettingRow>
  {/if}

  <!-- The wheel: what it does over the picture, its step, the speed's modifier, and how it is read. -->
  <SettingRow id="set.wheel" hint={t(IS_MAC ? 'set.wheel_hint_mac' : 'set.wheel_hint_win')}>
    <div class="segmented">
      {#each WHEEL_MODES as m (m)}
        <button class="segopt" class:sel={seekSteps.wheel === m} onclick={() => setWheelMode(m)}>
          {t(m === 'seek' ? 'set.wheel_seek' : m === 'zoom' ? 'set.wheel_zoom' : 'set.wheel_volume')}
        </button>
      {/each}
    </div>
  </SettingRow>

  <SettingRow id="set.wheel_step" hint={t('set.wheel_step_hint')}>
    <StepRow kind="wheel" choices={WHEEL_STEPS} value={seekSteps.wheelStep} />
  </SettingRow>

  <!-- Key names, not words, so they are not in the dictionaries; the "off"
       pill is. Written the way each platform prints them. -->
  <SettingRow id="set.speed_wheel" hint={t('set.speed_wheel_hint')}>
    <div class="segmented">
      {#each SPEED_MODS as m (m)}
        <button class="segopt" class:sel={seekSteps.speedMod === m} onclick={() => setSpeedMod(m)}>
          {m === 'off' ? t('set.speed_wheel_off') : m === 'alt' ? (IS_MAC ? '⌥' : 'Alt') : IS_MAC ? '⌃⇧' : 'Ctrl+Shift'}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- Per axis rather than per device: the page cannot tell a thumb wheel from
       a trackpad's sideways swipe. The reverse hint goes under the first of the
       two switches; where the direction comes from is the same for both. -->
  <SettingRow id="set.wheel_sens_y" hint={t('set.wheel_sens_y_hint')} tip={t('adj.slider_tip')}>
    {@render sensSlider('sensY')}
  </SettingRow>

  <SettingRow id="set.wheel_sens_x" hint={t('set.wheel_sens_x_hint')} tip={t('adj.slider_tip')}>
    {@render sensSlider('sensX')}
  </SettingRow>

  <SettingRow id="set.wheel_reverse_y" hint={t(IS_MAC ? 'set.wheel_reverse_hint_mac' : 'set.wheel_reverse_hint_win')}>
    {@render reverse('reverseY')}
  </SettingRow>

  <SettingRow id="set.wheel_reverse_x">
    {@render reverse('reverseX')}
  </SettingRow>
</div>

<!-- The hotkeys, under their own heading: the search beside it looks through them alone. -->
<div class="set-group">{t('sec.hotkeys')}</div>
<div class="key-head">
  <input
    class="link-input key-search"
    type="search"
    spellcheck="false"
    autocapitalize="off"
    autocorrect="off"
    placeholder={t('keys.search')}
    aria-label={t('keys.search')}
    bind:value={query}
  />
  <button class="btn-danger" disabled={!hasCustomBindings()} onclick={() => { keyNote = null; resetAll(); }}>
    {t('keys.reset_all')}
  </button>
</div>
{#if shown.length === 0}
  <div class="settings-foot">{t('keys.search_none')}</div>
{/if}
{#each GROUP_ORDER.filter((g) => shown.some((a) => a.group === g)) as group (group)}
  <div class="set-group">{t(`kgroup.${group}`)}</div>
  <div class="set-panel">
  {#each shown.filter((a) => a.group === group) as def (def.id)}
    {@const chords = chordsOf(def.id)}
    <div class="keyrow" class:set-marked={mark.id === `key:${def.id}`} data-set="key:{def.id}">
      <div class="keyrow-name">{actionLabel(def.id)}</div>
      <div class="keyrow-chords">
        {#each chords as chord (chord)}
          <!-- A chord the macOS menu bar owns is shown but not
               removable: taking it off here would change nothing,
               since the system delivers it from the menu either way. -->
          <span class="kbadge" class:fixed={isMenuAccelerator(chord)}>
            {chordLabel(chord)}
            {#if !isMenuAccelerator(chord)}
              <button
                class="kbadge-x"
                data-tip={t('keys.remove')}
                aria-label={t('keys.remove')}
                onclick={() => unassign(def.id, chord)}
              >
                <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10"/></svg>
              </button>
            {/if}
          </span>
        {/each}
        {#if IS_MAC && def.menuMac && !chords.includes(def.menuMac)}
          <span class="kbadge fixed" data-tip={t('keys.menu_note')}>
            {chordLabel(def.menuMac)}
          </span>
        {/if}
        {#if chords.length === 0 && !(IS_MAC && def.menuMac)}
          <span class="kbadge empty">{t('keys.none')}</span>
        {/if}
        {#if recordingAction === def.id}
          <span class="kbadge recording">{t('keys.press')}</span>
        {:else}
          <button
            class="kadd"
            data-tip={t('keys.add')}
            aria-label={t('keys.add')}
            onclick={() => startRecording(def.id)}
          >+</button>
        {/if}
        {#if isCustom(def.id)}
          <button class="settings-link kreset" onclick={() => { keyNote = null; resetAction(def.id); }}>
            {t('keys.restore')}
          </button>
        {/if}
      </div>
    </div>
    {#if recordingAction === def.id}
      <div class="setting-hint keynote">{t('keys.press_hint')}</div>
    {:else if keyNote?.id === def.id}
      <div class="setting-hint keynote">{keyNote.text}</div>
    {:else if def.note}
      <div class="setting-hint keynote">{t(def.note)}</div>
    {/if}
  {/each}
  </div>
{/each}
<div class="settings-foot">{t('keys.footer')}</div>

<style>
  .preset-reset {
    padding: 0;
    margin-left: 6px;
    border: none;
    background: none;
    color: var(--accent-text);
    font: inherit;
    cursor: pointer;
  }

  .preset-reset:hover {
    text-decoration: underline;
  }

  .key-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
  }

  /* The search and the reset beside it are one height, one corner, one size of text (beta.67: 36
     against 30). */
  .link-input.key-search {
    flex: 1;
    min-width: 0;
    height: 34px;
    min-height: 34px;
    margin: 0;
    padding: 0 12px;
    font-size: 14px;
  }

  .key-head .btn-danger {
    height: 34px;
    min-height: 34px;
    padding: 0 14px;
    font-size: 14px;
  }

  /* ---- Key bindings editor ----
     A row is a flex pair rather than the label-above-control shape the rest of
     the dialog uses: thirty-six actions at two lines each is a page of
     scrolling, and a chord is short enough to sit beside its own name. */

  /* `min-width: 0` on the item AND on the row above it, or a long action name
     refuses to shrink below its content and the dialog grows a horizontal
     scrollbar instead of ellipsising — the same trap the queue rows hit. */
  .keyrow-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 14px;
  }

  .keyrow-chords {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 6px;
  }

  .kbadge {
    display: inline-flex;
    align-items: center;
    /* Measured against the shipped stylesheet: the glyph sits 9px from the
       chord text and 9px from the badge's padding box (10px from the border
       itself, which is the extra pixel of the border and reads as balanced).
       With the button flush against the text (gap: 0) its own 5px of internal
       padding was all that separated the two, against 8px on the outside — so
       the glyph read as pushed into the text it sat next to. */
    gap: 4px;
    padding: 3px 4px 3px 8px;
    border: 1px solid var(--line-hi);
    border-radius: 6px;
    color: var(--fg);
    font-size: 12.5px;
    line-height: 1.3;
    white-space: nowrap;
  }

  /* Nothing to take off these two, so no × and no room held for one. */
  .kbadge.fixed,
  .kbadge.empty {
    padding-right: 8px;
    color: var(--fg3);
  }

  .kbadge.empty {
    border-style: dashed;
    background: none;
  }

  /* The accent means one thing here as everywhere else: this is the live one. */
  .kbadge.recording {
    border-color: var(--accent-hi);
    background: rgba(var(--accent-rgb), 0.18);
    color: var(--fg);
  }

  /* An 18px square, not a 7px glyph: the icon is the *mark*, the button is the
     target. As a bare <svg> the hit area was the strokes themselves, which on a
     badge this size is a few pixels of diagonal line — missable even when aimed
     at deliberately. The square is padding, so the glyph keeps its size. */
  .kbadge-x {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: none;
    color: var(--fg3);
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .kbadge-x svg {
    width: 8px;
    height: 8px;
    fill: none;
    stroke-width: 1.6;
  }

  /* Red on hover for the same reason .btn-danger is red: this one removes. */
  .kbadge-x:hover {
    background: rgba(var(--error-rgb), 0.16);
    color: var(--error);
  }

  .kadd {
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px dashed var(--line-hi);
    border-radius: 6px;
    background: none;
    color: var(--fg2);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
  }

  .kadd:hover {
    border-color: var(--accent-hi);
    border-style: solid;
    color: var(--fg);
  }

  .kreset {
    font-size: 12.5px;
  }

  /* Sits under the row it answers, not as a hint about the next one. */
  .keynote {
    margin: -4px 10px 8px;
  }

  .keyrow {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 42px;
    padding: 6px 10px;
    border-radius: var(--r1);
  }

  .keyrow::before {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    top: 0;
    height: 1px;
    background: var(--line);
  }

  .keyrow:first-child::before {
    display: none;
  }
</style>
