<script lang="ts">
  /// Settings → General: the language, the window, the files the player opens
  /// (the default app, a portable copy's handler), and the ways into the setup.
  import { portable, refreshHandler, setHandler } from '$lib/portable.svelte';
  import {
    canSetDefault,
    defaultApp,
    isDefault,
    makeDefault,
    openDefaultAppsSettings,
    refreshDefaultApp,
    restoreDefault,
    setDefaultAudio,
  } from '$lib/default-app.svelte';

  import { IS_MAC } from '$lib/platform';
  import { windowTransition } from '$lib/window-transition';
  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import {
    toggleWindowPref,
    windowPrefs,
    windowFit,
    setWindowFit,
    WINDOW_FIT_CHOICES,
    type WindowSwitch,
  } from '$lib/window-prefs.svelte';
  import { LANGUAGES, chooseLocale } from '$lib/locale-choice';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import { isGuestWindow, newWindow, newWindowOffered, setEachInNewWindow } from '$lib/new-window.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { onMount } from 'svelte';
  import { onboardingOffered } from '$lib/onboarding.svelte';

  // Read whenever the page opens: another application, or the viewer in Finder, may have taken a
  // type since the last look.
  onMount(() => {
    void refreshDefaultApp();
    // A portable copy's switch shows what the registry says now: another copy
    // may have taken the file types while this one ran. Read again on opening
    // and whenever the window comes back to the front; read-only, unlike
    // `initPortable`, which also applies the saved preference.
    void refreshHandler();
    const onFocus = () => void refreshHandler();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  /// What the player opens now, in the row's hint (macOS).
  function defaultHint(): string {
    const s = defaultApp.state;
    if (!s) return '';
    if (!s.available) return t('set.default_app_unavailable');
    const n = { ours: s.video.ours, total: s.video.types, audio: s.audio.ours, audioTotal: s.audio.types };
    if (s.audio.ours > 0 || defaultApp.audio) return t(s.allVideo ? 'set.default_app_all_audio' : 'set.default_app_some_audio', n);
    return t(s.allVideo ? 'set.default_app_all' : 'set.default_app_some', n);
  }

  interface Props {
    /// Opens the import from version 1 over the player.
    onImport: () => void;
    /// Starts the setup again. Page-owned: it closes this sheet and whatever is playing first.
    onOnboarding: () => void;
  }
  let { onImport, onOnboarding }: Props = $props();
</script>

{#snippet windowSwitch(key: WindowSwitch, id: MessageKey, hint?: string)}
  <SwitchRow {id} {hint} on={windowPrefs[key]} onclick={() => toggleWindowPref(key)} />
{/snippet}

<div class="set-group">{t('sec.interface')}</div>
<div class="set-panel">
  <SettingRow id="set.language">
    <div class="segmented">
      {#each LANGUAGES as l (l.id)}
        <button class="segopt" class:sel={locale() === l.id} lang={l.lang} onclick={() => chooseLocale(l.id)}>
          {l.name}
        </button>
      {/each}
    </div>
  </SettingRow>
</div>

<!-- The window's own switches, which used to live only in the context menu and
     the macOS menu bar — somebody looking for "remember the window's position"
     looks here first. Same state as both menus, so nothing can disagree. -->
<div class="set-group">{t('sec.window')}</div>
<div class="set-panel">
  {@render windowSwitch('remember', 'ctx.win_remember')}
  <!-- What a new picture does to the window: three named outcomes, so a
       pill rather than the two switches it is stored as (`WindowFit`). -->
  <SettingRow id="ctx.win_fit" hint={t('set.win_fit_hint')}>
    <div class="segmented">
      {#each WINDOW_FIT_CHOICES as v (v)}
        <button class="segopt" class:sel={windowFit() === v} onclick={() => setWindowFit(v)}>
          {t(`ctx.win_fit_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
  {@render windowSwitch('alwaysOnTop', 'ctx.win_ontop')}
  {@render windowSwitch('snapMini', 'ctx.win_snap')}
  <!-- Windows only: on macOS the dark is AppKit's snapshot animation being
       masked, and without it the title bar shows twice mid-transition. -->
  {#if !IS_MAC}
    {@render windowSwitch('fsMask', 'set.fs_mask', t('set.fs_mask_hint'))}
  {/if}
  <!-- Only where the host has both kinds of fullscreen to offer. -->
  {#if windowTransition.fsSpace}
    {@render windowSwitch('fsSpace', 'set.fs_space', t('set.fs_space_hint'))}
  {/if}
  <!-- Off by default: one window that takes the new file is what most players
       do. A window opened by another is a copy of the settings that ends with
       it, so the switch is not offered there, and the note says why nothing
       changed in it will be kept. -->
  {#if newWindowOffered()}
    <SwitchRow
      id="set.new_window"
      hint={t('set.new_window_hint')}
      on={newWindow.each}
      onclick={() => setEachInNewWindow(!newWindow.each)}
    />
  {/if}
  {#if isGuestWindow}
    <div class="settings-foot set-note">{t('set.guest_window')}</div>
  {/if}
</div>

<!-- What opens the player from outside: the default app for its file types,
     and a portable copy's own registration. One group, so a question about
     "which player opens my videos" has one place to look. Not on Windows in a
     window another player opened, where none of its rows is offered. -->
{#if IS_MAC || !isGuestWindow}
<div class="set-group">{t('sec.files')}</div>
<div class="set-panel">
  <!-- macOS: the host's own count, not what was last asked for (Finder's
       "Change All…" or another player may have taken a type since), and the
       player takes the types itself. Windows lets no program choose a
       default: the button opens the player's own page of Settings → Default
       apps, where the viewer does. A window another player opened changes no
       default (its record would go with its folder): on macOS the row only
       says how things stand, and on Windows, where it is only the button, it
       is not there. -->
  {#if IS_MAC || !isGuestWindow}
  <SettingRow id="set.default_app" hint={IS_MAC ? defaultHint() : t('set.default_app_win_hint')}>
    {#if !IS_MAC}
      <button class="btn-outline btn-sm" onclick={() => void openDefaultAppsSettings()}>{t('set.default_app_open')}</button>
    {:else if canSetDefault()}
      {#if isDefault()}
        <span class="default-is">{t('set.default_app_is')}</span>
      {:else}
        <button class="btn-outline btn-sm" disabled={defaultApp.busy} onclick={() => void makeDefault(defaultApp.audio)}>
          {t('set.default_app_make')}
        </button>
      {/if}
      {#if (defaultApp.state?.saved ?? 0) > 0}
        <button class="btn-outline btn-sm" disabled={defaultApp.busy} onclick={() => void restoreDefault()}>
          {t('set.default_app_restore')}
        </button>
      {/if}
    {/if}
  </SettingRow>
  {/if}
  {#if canSetDefault()}
    <SwitchRow
      id="set.default_app_audio"
      hint={t('set.default_app_audio_hint')}
      on={defaultApp.audio}
      onclick={() => setDefaultAudio(!defaultApp.audio)}
    />
  {/if}
  <!-- Only a portable copy has this, and only because Windows gives it no
       choice: a file type is a machine-side registration, so the one thing a
       folder cannot carry is being found by the system. Off until the viewer
       turns it on. The switch is the viewer's choice, so it can always be
       taken back; when another copy has taken the types since, the note
       under it says so. Not in a window another player opened: the choice
       would go with its folder, and the host refuses it there. -->
  {#if portable.active && !isGuestWindow}
    <SwitchRow
      id="set.handler"
      hint={t('set.handler_hint')}
      on={portable.wanted}
      onclick={() => void setHandler(!portable.wanted)}
    />
    {#if portable.wanted && !portable.handler}
      <div class="settings-foot set-note">{t('set.handler_elsewhere')}</div>
    {/if}
  {/if}
</div>
{/if}

{#if portable.active}
  <div class="set-group">{t('sec.portable')}</div>
  <div class="set-panel">
    <div class="settings-foot set-note">{t('set.portable_foot', { path: portable.location })}</div>
  </div>
{/if}

<!-- The way into the interactive setup: the same choices made on a live preview, which is the easier
     way to make them. A compact row, text and one button of the sheet's own size, since it is a way in
     and not a setting. Beside the import, which is the same setup's step opened by itself. -->
{#if onboardingOffered()}
  <div class="set-group">{t('sec.onboarding')}</div>
  <div class="set-panel">
    <SettingRow id="set.onboarding_again" hint={t('set.onboarding_again_hint')}>
      <button class="btn-outline btn-sm" onclick={onOnboarding}>{t('set.onboarding_start')}</button>
    </SettingRow>
  </div>
{/if}

<!-- The import from version 1: the setup's step, opened by itself. It is shown over the demo, so only
     where the setup itself can be. -->
{#if onboardingOffered()}
  <div class="set-group">{t('sec.import_v1')}</div>
  <div class="set-panel">
    <SettingRow id="set.import_v1" hint={t('set.import_v1_hint')}>
      <button class="btn-outline btn-sm" onclick={onImport}>{t('set.import_v1_open')}</button>
    </SettingRow>
  </div>
{/if}

<style>
  .default-is {
    color: var(--fg2);
    font-size: 13px;
  }
</style>
