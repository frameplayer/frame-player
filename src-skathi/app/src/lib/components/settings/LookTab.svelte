<script lang="ts">
  /// Settings → Appearance: the linked choices of the look (the same the
  /// setup shows) under one picture of them, when the bars and the cursor go, the seekbar's look, the
  /// type, and the home screen.
  import LookChoices from '$lib/components/LookChoices.svelte';
  import HomeLayoutCards from '$lib/components/settings/HomeLayoutCards.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { appearance } from '$lib/appearance.svelte';
  import { BAR_ICON_STYLES } from '$lib/bar-icons';
  import { blackGround, setBlackGround } from '$lib/black-ground.svelte';
  import { barIcons, setBarIcons } from '$lib/bar-icons.svelte';
  import { DIGITS_CHOICES, FACES, FACE_NAME } from '$lib/face';
  import { setDigits, setFace, typeface } from '$lib/face.svelte';
  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import { glassRim, setGlassRimTint } from '$lib/glass-rim.svelte';
  import { holidayHat, setHatWorn } from '$lib/holiday-hat.svelte';
  import {
    AUTO_HIDE_CHOICES,
    HIDE_DELAY_CHOICES,
    CURSOR_HIDE_CHOICES,
    setAutoHide,
    setChromeFade,
    setCursorHide,
    setHideDelay,
    toggleWindowPref,
    windowPrefs,
    type WindowSwitch,
  } from '$lib/window-prefs.svelte';
  import { CHROME_FADE_CHOICES } from '$lib/chrome-fade';
  import { SEEN_LIMITS, addHomeFolder, history, removeHomeFolder, seenLimit, setSeenLimit } from '$lib/history.svelte';
  import { home } from '$lib/home.svelte';
  import FolderList from '$lib/components/settings/FolderList.svelte';
  import { catalog, setCoverLookup } from '$lib/catalog.svelte';
  import { backfillCovers } from '$lib/covers/covers.svelte';
  import {
    SEEKBAR_THICKNESS,
    seekbarLook,
    setSeekbarThickness,
    timeReadout,
    toggleRemaining,
  } from '$lib/seekbar.svelte';
  let { onLive }: { onLive: () => void } = $props();
</script>

{#snippet windowSwitch(key: WindowSwitch, id: MessageKey, hint?: string)}
  <SwitchRow {id} {hint} on={windowPrefs[key]} onclick={() => toggleWindowPref(key)} />
{/snippet}

<!-- Only where the host can draw more than one look: version 1's window has
     the classic bar and nothing to choose between. -->
{#if appearance.caps.panel}
  <div class="set-group">{t('sec.look')}</div>
  <div class="set-panel">
    <SettingRow id="look.live" hint={t('look.live_hint')}>
      <button class="btn-outline btn-sm" onclick={onLive}>{t('look.live_open')}</button>
    </SettingRow>
    <LookChoices />
    <div class="settings-foot set-note lines">{t('look.hint')}</div>
    <div class="settings-foot set-note lines">{t('set.preview_place_hint')}</div>
    <!-- The glass bar's own, so only under it. Not in onboarding. -->
    {#if appearance.look.bar === 'glass'}
      <SwitchRow
        id="set.glass_rim"
        hint={t('set.glass_rim_hint')}
        on={glassRim.tinted}
        onclick={() => setGlassRimTint(!glassRim.tinted)}
      />
    {/if}
  </div>
{/if}

<!-- When the bars and the cursor go, and how: the look of the controls over time, beside their look. -->
<div class="set-group">{t('sec.chrome')}</div>
<div class="set-panel">
  <!-- A pill, not a switch: three named places the controls may fade in,
       and the middle one is the answer for anybody who comes from VLC or
       MPC. The cursor is the same question asked of the pointer, answered
       separately so the bar can stay while the pointer goes. -->
  <SettingRow id="set.autohide" hint={t('set.autohide_hint')}>
    <div class="segmented">
      {#each AUTO_HIDE_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.autoHide === v} onclick={() => setAutoHide(v)}>
          {t(`set.autohide_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- One delay for the bars and the cursor, because it is one timer: the
       pointer resting. Kept on screen under `never` rather than removed — the
       cursor still reads it there. -->
  <SettingRow id="set.hide_delay" hint={t('set.hide_delay_hint')}>
    <div class="segmented">
      {#each HIDE_DELAY_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.hideDelay === v} onclick={() => setHideDelay(v)}>
          {v === 0 ? t('set.hide_delay_now') : t('set.seek_sec', { s: (v / 1000).toLocaleString(locale()) })}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- How long the going takes, beside when it starts: two rows, the window's and the mini
       player's, since the mini player's controls over a small picture want a quicker fade
       (`chrome-fade.ts`). -->
  {#snippet fadePills(which: 'fade' | 'miniFade')}
    <div class="segmented">
      {#each CHROME_FADE_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs[which] === v} onclick={() => setChromeFade(which, v)}>
          {t(`set.fade_${v}`)}
        </button>
      {/each}
    </div>
  {/snippet}
  <SettingRow id="set.fade" hint={t('set.fade_hint')}>{@render fadePills('fade')}</SettingRow>
  <SettingRow id="set.fade_mini" hint={t('set.fade_mini_hint')}>{@render fadePills('miniFade')}</SettingRow>

  <SettingRow id="set.cursor_hide" hint={t('set.cursor_hide_hint')}>
    <div class="segmented">
      {#each CURSOR_HIDE_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.cursorHide === v} onclick={() => setCursorHide(v)}>
          {t(`set.cursor_hide_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
  {@render windowSwitch('pauseShowsBar', 'set.pause_shows_bar', t('set.pause_shows_bar_hint'))}
  {@render windowSwitch('barOnOpen', 'set.bar_on_open', t('set.bar_on_open_hint'))}
</div>

<!-- The control bar's glyphs, outline or solid (bar-icons.ts), the same on every bar. Not in onboarding, which has no room for it. -->
<div class="set-group">{t('sec.look_icons')}</div>
<div class="set-panel">
  <SettingRow id="set.bar_icons" hint={t('set.bar_icons_hint')}>
    <div class="segmented">
      {#each BAR_ICON_STYLES as c (c)}
        <button class="segopt" class:sel={barIcons.style === c} aria-pressed={barIcons.style === c} onclick={() => setBarIcons(c)}>
          {t(`set.bar_icons_${c}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
</div>

<div class="set-group">{t('sec.look_seekbar')}</div>
<div class="set-panel">
  <SettingRow id="set.seekbar_thickness" hint={t('set.seekbar_thickness_hint')}>
    <div class="segmented">
      {#each SEEKBAR_THICKNESS as v (v)}
        <button class="segopt" class:sel={seekbarLook.thickness === v} onclick={() => setSeekbarThickness(v)}>
          {t(`set.seekbar_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
  <SwitchRow
    id="set.time_left"
    hint={t('set.time_left_hint')}
    on={timeReadout.remaining}
    onclick={toggleRemaining}
  />
</div>

<!-- The text's face, and whose digits stand in it: "auto" is the text face's own, as the other
     "auto" choices of the look follow something else (the owner, task 13; «Детали 2» 17). Applies at
     once, everywhere. -->
<div class="set-group">{t('sec.look_type')}</div>
<div class="set-panel">
  <SettingRow id="set.font" hint={t('set.font_hint')}>
    <div class="segmented">
      {#each FACES as f (f)}
        <button class="segopt" class:sel={typeface.face === f} aria-pressed={typeface.face === f} onclick={() => setFace(f)}>
          {FACE_NAME[f]}
        </button>
      {/each}
    </div>
  </SettingRow>
  <SettingRow id="set.digits" hint={t('set.digits_hint')}>
    <div class="segmented">
      {#each DIGITS_CHOICES as f (f)}
        <button class="segopt" class:sel={typeface.digits === f} aria-pressed={typeface.digits === f} onclick={() => setDigits(f)}>
          {f === 'auto' ? t('set.digits_auto') : FACE_NAME[f]}
        </button>
      {/each}
    </div>
  </SettingRow>
</div>

<div class="set-group">{t('sec.look_home')}</div>
<div class="set-panel">
  <SettingRow id="set.home_layout" hint={t('set.home_layout_hint')}>
    {#snippet below()}<HomeLayoutCards />{/snippet}
  </SettingRow>
  <!-- Here, under the home screen's picture, which stands on it too. -->
  <SwitchRow
    id="set.black_ground"
    hint={t('set.black_ground_hint')}
    on={blackGround.on}
    onclick={() => setBlackGround(!blackGround.on)}
  />
  <!-- Muted with the history: with nothing written there is no "Recently watched" to size. -->
  <SettingRow id="set.seen_limit" hint={t('set.seen_limit_hint')} muted={!history.prefs.enabled}>
    <div class="segmented">
      {#each SEEN_LIMITS as n (n)}
        <button class="segopt" class:sel={seenLimit() === n} disabled={!history.prefs.enabled} onclick={() => setSeenLimit(n)}>{n}</button>
      {/each}
    </div>
  </SettingRow>
  <!-- What the lists show, not what is kept: the folders that decide that are on the History tab,
       and each hint names the other row. -->
  <SettingRow id="set.home_folders" hint={t('set.home_folders_hint')} muted={!history.prefs.enabled}>
    {#snippet below()}
      <FolderList
        dirs={home.folders}
        empty={t('set.home_folders_empty')}
        removeLabel={t('set.home_folders_remove')}
        addLabel={t('set.home_folders_add')}
        disabled={!history.prefs.enabled}
        add={addHomeFolder}
        remove={removeHomeFolder}
      />
    {/snippet}
  </SettingRow>
  <!-- Only while the catalog is on (Settings → Torrents): without it nothing is looked up whatever this
       says. Its hint says what is sent, as the catalog's does. Turned on here, what the start screen
       already holds is looked up. -->
  {#if catalog.enabled}
    <SwitchRow
      id="covers.setting"
      hint={t('covers.setting_hint')}
      on={catalog.coverLookup === 'on'}
      onclick={() => {
        const on = catalog.coverLookup !== 'on';
        setCoverLookup(on);
        if (on) backfillCovers();
      }}
    />
  {/if}
  <!-- Only in season (holiday-hat.ts): outside it there is nothing to switch. Off holds for this
       season, and the hint says when the hat comes back. -->
  {#if holidayHat.season !== null}
    <SwitchRow
      id="set.holiday_hat"
      hint={t('set.holiday_hat_hint', { year: holidayHat.season + 1 })}
      on={holidayHat.worn}
      onclick={() => setHatWorn(!holidayHat.worn)}
    />
  {/if}
</div>
