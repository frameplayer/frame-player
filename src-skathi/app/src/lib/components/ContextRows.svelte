<script lang="ts" module>
  import type { PictureProp } from '$lib/player.svelte';

  /// The menu's groups: each is a submenu.
  export type CtxSub = 'file' | 'frame' | 'playback' | 'geometry' | 'picture' | 'window';

  /// Everything the menu cannot do by itself. One object rather than a dozen
  /// props: these are all "reach into the player", and naming them
  /// individually would put the same list in three places.
  export interface MenuActions {
    openFile: () => void;
    openLink: () => void;
    addToQueue: () => void;
    newWindow: () => void;
    backToStart: () => void;
    toggleInfo: () => void;
    openSettings: () => void;
    openAbout: () => void;
    openRoom: () => void;
    toggleFullscreen: () => void;
    cycleLoop: () => void;
    cycleAbLoop: () => void;
    jumpChapter: (delta: -1 | 1) => void;
    setPicture: (prop: PictureProp, value: string) => void;
  }
</script>

<script lang="ts">
  /// The right-click menu's rows: the top level, and the body of each of its
  /// six groups. One list for the two menus that show it, the one inside the
  /// player's window (`ContextMenu`) and the one in windows of its own
  /// (`PopupContextMenu`): they differ in how a level is placed, opened and
  /// closed, never in what it offers. A group's head is the caller's to draw
  /// (`head`): opening a submenu is exactly what the two do differently.
  import { untrack, type Snippet } from 'svelte';
  import Glyph, { type GlyphName } from '$lib/components/start/Glyph.svelte';
  import { isGuestWindow, newWindow } from '$lib/new-window.svelte';
  import { canSetDefault, defaultApp, makeDefault, openDefaultAppsSettings } from '$lib/default-app.svelte';
  import { showOsd } from '$lib/osd.svelte';

  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import { wire } from '$lib/sync/wire.svelte';
  import { hint } from '$lib/keys.svelte';
  import { leveling, toggleLeveling } from '$lib/leveling.svelte';
  import { playback, setSpeed } from '$lib/playback.svelte';
  import { IS_MAC } from '$lib/platform';
  import { canReveal, revealSource } from '$lib/reveal';
  import { ASPECT_AUTO, LOOP_LABEL, player } from '$lib/player.svelte';
  import { copyScreenshot, saveScreenshot } from '$lib/screenshot';
  import { CROP_MODES, canDetectCrop, crop, cropLabel, setCrop, type CropMode } from '$lib/crop.svelte';
  import {
    ADJUST_PARAMS,
    ADJUST_SCOPES,
    adjust,
    adjustLabel,
    bipolarFill,
    describeAdjust,
    resetAdjust,
    resolveAdjustConflict,
    setAdjust,
    setAdjustScope,
    signed,
    type AdjustParam,
  } from '$lib/picture-adjust.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { barPlace, resetBarPlace } from '$lib/bar-place.svelte';
  import {
    refreshUpscaleApplied,
    refreshUpscaleDisplay,
    rtxHdrStatus,
    setAnimeModel,
    setDenoise,
    setRtxHdr,
    setMotion,
    setUpscale,
    setUpscaleScope,
    upscale,
    upscaleModeLabel,
    upscaleNote,
    upscaleStatus,
  } from '$lib/upscale.svelte';
  import { motion, motionStatus } from '$lib/motion.svelte';
  import { installNeural, neural, neuralMb } from '$lib/neural.svelte';
  import NeuralPack from './NeuralPack.svelte';
  import { isSystemMode, type AnimeModel, type UpscaleMode } from '$lib/upscale-plan';
  import { pluginById } from '$lib/plugins/runtime.svelte';
  import { pluginName } from '$lib/plugins/words';
  import {
    fitWindowToVideo,
    setWindowFit,
    toggleWindowShape,
    windowFit,
    WINDOW_FIT_CHOICES,
    mini,
    toggleMini,
    toggleWindowPref,
    windowPrefs,
  } from '$lib/window-prefs.svelte';

  interface Props {
    /// Which rows: the top level, or one group's.
    part: 'top' | CtxSub;
    close: () => void;
    actions: MenuActions;
    /// A group's head on the top level, drawn by the menu that shows it.
    head?: Snippet<[CtxSub, GlyphName, string, boolean]>;
    /// The picture slider being dragged, and the press that begins a drag: the
    /// menu around these rows goes see-through for it.
    peeking: AdjustParam | null;
    onpeek: (k: AdjustParam, e: PointerEvent) => void;
    /// Closes the open submenu at once (a row that moves the window).
    closeSubmenu: () => void;
    /// A menu in windows of its own is walked with the arrows by the engine,
    /// which knows a row by its role: every row is a `menuitem` there, and a
    /// row that cannot be used says so to it. Off, no attribute is written.
    roles?: boolean;
  }

  let { part, close, actions, head, peeking, onpeek, closeSubmenu, roles = false }: Props = $props();

  const role = $derived(roles ? ('menuitem' as const) : undefined);
  const hasFile = $derived(player.hasFile);

  interface UpscaleRow {
    id: string;
    mode: UpscaleMode;
    model?: AnimeModel;
    name: MessageKey;
    about?: MessageKey;
    tip: MessageKey;
  }

  const upscaleRows = $derived(
    upscale.offered.flatMap((mode): UpscaleRow[] =>
      mode === 'anime'
        ? upscale.models.map((model) => ({ id: model, mode, model, name: `upscale.row_${model}`, about: `upscale.row_${model}_about`, tip: `upscale.model_${model}_tip` }))
        : mode === 'off'
          ? [{ id: mode, mode, name: 'upscale.row_off', tip: 'upscale.off_tip' }]
          : [{ id: mode, mode, name: mode === 'video' ? 'upscale.row_video' : `upscale.${mode}`, about: `upscale.row_${mode}_about`, tip: `upscale.${mode}_tip` }],
    ),
  );

  function chooseUpscale(row: UpscaleRow) {
    if (row.model) setAnimeModel(row.model);
    setUpscale(row.mode);
  }

  /// The color sliders' fold, kept between openings; open where a slider was moved.
  const COLOR_KEY = 'frameplayer.pictureColorOpen';
  let colorChosen = $state(localStorage.getItem(COLOR_KEY));
  // As it was when the panel opened: a slider on its way through zero must not fold it.
  const colorMoved = untrack(() => adjust.changed);
  const colorOpen = $derived(colorChosen === null ? colorMoved : colorChosen === '1');
  function foldColor(open: boolean) {
    colorChosen = open ? '1' : '0';
    localStorage.setItem(COLOR_KEY, colorChosen);
  }

  /// The name of the plugin whose film this is, for the upscaler's third scope.
  const filmPlugin = $derived.by(() => {
    if (!upscale.plugin) return null;
    const record = pluginById(upscale.plugin);
    return record ? pluginName(record, locale()) : upscale.plugin;
  });

  /// The SDR-to-HDR row speaks about the display as it is now: Windows HDR may
  /// have been switched since the file loaded.
  $effect(() => {
    if (part !== 'picture') return;
    void refreshUpscaleDisplay();
    void refreshUpscaleApplied();
  });

  /// The mode in force. "Auto" is ticked whether or not this file turned out
  /// to have bars — the mode is on, and the next file will be measured too. A
  /// named shape is ticked only while mpv agrees: a rectangle that does not fit
  /// the frame is refused and cleared by mpv, and the menu must not go on
  /// claiming it.
  function cropSelected(m: CropMode): boolean {
    if (m === 'auto') return crop.mode === 'auto';
    if (m === 'none') return crop.mode === 'none' || (crop.mode !== 'auto' && !player.videoCrop);
    return crop.mode === m && !!player.videoCrop;
  }

  /// The aspect overrides the menu offers. mpv reports an override as a decimal
  /// (`4:3` reads back as 1.333333), so the menu compares numerically rather
  /// than against the string it sent; anything negative is auto, and mpv's own
  /// default is -2.
  const ASPECTS = [
    { label: '16:9', ratio: 16 / 9 },
    { label: '4:3', ratio: 4 / 3 },
    { label: '2.35:1', ratio: 2.35 },
  ];
</script>

{#if part === 'top'}
  <!-- Grouped rather than listed: anything with more than two related
       entries becomes a submenu, which takes the menu from ~19 rows to 12
       and makes it fit windows it used to have to scroll in. What stays at
       the top level is what has no group and is reached often — the two
       size modes, the settings. -->
  {@render head?.('file', 'file', t('ctx.file'), false)}
  {@render head?.('frame', 'frame', t('ctx.frame'), !hasFile)}
  {@render head?.('playback', 'play', t('ctx.playback'), !hasFile)}
  {@render head?.('geometry', 'shape', t('ctx.geometry'), !hasFile)}
  {@render head?.('picture', 'color', t('ctx.picture'), !hasFile)}
  <div class="menu-sep"></div>
  <button role={role} class="menu-item marked" onclick={() => { close(); actions.toggleFullscreen(); }}>
    <Glyph name="full" /><span class="label">{t('ctx.fullscreen')}</span> <span class="hint">{hint('fullscreen')}</span>
  </button>
  <button role={role} class="menu-item marked" class:active={mini.on} disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); void toggleMini(); }}>
    <Glyph name="mini" /><span class="label">{t('ctx.mini')}</span> <span class="hint">{hint('mini')}</span>
  </button>
  {@render head?.('window', 'window', t('ctx.window'), false)}
  <!-- Only while a floating bar stands away from home: the double click on its background does the
       same, and nobody guesses that (bar-place.svelte.ts). -->
  {#if barPlace.away}
    <button role={role} class="menu-item marked" onclick={() => { close(); resetBarPlace(); }}>
      <Glyph name="refresh" /><span class="label">{t('ctx.bar_home')}</span>
    </button>
  {/if}
  <div class="menu-sep"></div>
  <!-- Top level rather than under a submenu: it has no group (there is one
       thing you do with it) and, once a room is on, it is the only way back to
       the panel that says who is in it. `active` for the same reason the loop
       and mini rows carry it — a menu that shows state is how you find out you
       are still in a room. -->
  <button role={role} class="menu-item marked" class:active={wire.on} onclick={() => { close(); actions.openRoom(); }}>
    <Glyph name="people" /><span class="label">{t('sync.menu')}</span>
  </button>
  <button role={role} class="menu-item marked" onclick={() => { close(); actions.openSettings(); }}>
    <Glyph name="gear" /><span class="label">{t('ctx.settings')}</span> <span class="hint">{hint('open_settings')}</span>
  </button>
  <!-- The version and the links live at the bottom of Settings → General,
       where nobody looks for them; Windows has no menu bar to hold an About,
       so this is where it goes. -->
  <button role={role} class="menu-item marked" onclick={() => { close(); actions.openAbout(); }}>
    <Glyph name="info" /><span class="label">{t('ctx.about')}</span>
  </button>
  <!-- Windows: no program may set a default there, so this opens Settings on
       the player's own page of Default apps. macOS: the player takes its video
       types itself (audio is the settings' choice), and the item is gone once
       they are all its own. Neither in a window another player opened. -->
  {#if !IS_MAC && !isGuestWindow}
    <button role={role}
      class="menu-item marked"
      onclick={() => { close(); void openDefaultAppsSettings(); }}
    >
      <Glyph name="external" /><span class="label">{t('ctx.default_apps')}</span>
    </button>
  {:else if canSetDefault() && !defaultApp.state?.allVideo}
    <button role={role}
      class="menu-item marked"
      disabled={defaultApp.busy}
      onclick={() => {
        close();
        void makeDefault(false).then((ok) => showOsd(t(ok ? 'osd.default_app_done' : 'osd.default_app_failed')));
      }}
    >
      <Glyph name="film" /><span class="label">{t('ctx.make_default')}</span>
    </button>
  {/if}
{:else if part === 'file'}
  <button role={role} class="menu-item" onclick={() => { close(); actions.openFile(); }}>
    {t('ctx.open')} <span class="hint">{hint('open_file')}</span>
  </button>
  <button role={role} class="menu-item" onclick={() => { close(); actions.openLink(); }}>
    {t('ctx.open_link')} <span class="hint">{hint('open_link')}</span>
  </button>
  {#if hasFile}
    <button role={role} class="menu-item" onclick={() => { close(); actions.addToQueue(); }}>
      {t('queue.add_menu')}
    </button>
  {/if}
  {#if newWindow.available}
    <button role={role} class="menu-item" onclick={() => { close(); actions.newWindow(); }}>
      {t('ctx.new_window')}
    </button>
  {/if}
  <button role={role}
    class="menu-item"
    disabled={!canReveal(player.filePath)} aria-disabled={roles && !canReveal(player.filePath) ? 'true' : undefined}
    onclick={() => { close(); if (player.filePath) void revealSource(player.filePath).catch(() => {}); }}
  >
    {t(IS_MAC ? 'ctx.reveal_mac' : 'ctx.reveal_win')}
  </button>
  <button role={role} class="menu-item" disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); actions.toggleInfo(); }}>
    {t('ctx.info')} <span class="hint">{hint('info')}</span>
  </button>
  <!-- Named for where it goes rather than what it does to mpv: "stop" is the
       mechanism, and the reason anyone reaches for it is to get back to the
       list of what they were watching. Everything else follows from unloading
       the file — the `filename === null` branch of the property hook already
       commits the position, drops the posters, leaves the mini player and
       releases the torrent. -->
  <button role={role} class="menu-item" disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); actions.backToStart(); }}>
    {t('ctx.back_to_start')}
  </button>
{:else if part === 'frame'}
  <button role={role} class="menu-item" disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); void saveScreenshot(false); }}>
    {t('ctx.shot')} <span class="hint">{hint('screenshot')}</span>
  </button>
  <!-- Only worth offering while subtitles are actually on: otherwise the
       two variants would save byte-identical files. -->
  {#if player.subTracks.some((track) => track.selected)}
    <button role={role} class="menu-item" disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); void saveScreenshot(true); }}>
      {t('ctx.shot_subs')} <span class="hint">{hint('screenshot_subs')}</span>
    </button>
  {/if}
  <button role={role} class="menu-item" disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); void copyScreenshot(); }}>
    {t('ctx.shot_copy')} <span class="hint">{hint('copy_frame')}</span>
  </button>
{:else if part === 'playback'}
  <button role={role} class="menu-item" class:active={player.loopMode !== 'off'} disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => { close(); actions.cycleLoop(); }}>
    {t(LOOP_LABEL[player.loopMode])} <span class="hint">{hint('loop')}</span>
  </button>
  <!-- Only for files that have chapters, which is a minority — but on
       Windows there is no menu bar, so this is the only place the shortcut
       is ever spelled out. -->
  {#if player.hasChapters}
    <button role={role} class="menu-item" onclick={() => { close(); actions.jumpChapter(-1); }}>
      {t('ctx.chapter_prev')} <span class="hint">{hint('chapter_prev')}</span>
    </button>
    <button role={role} class="menu-item" onclick={() => { close(); actions.jumpChapter(1); }}>
      {t('ctx.chapter_next')} <span class="hint">{hint('chapter_next')}</span>
    </button>
  {/if}
  <!-- Stays open: A and B are set one after the other, and closing after the
       first mark would mean opening the menu again for the second. -->
  <button role={role} class="menu-item" class:active={player.loopA !== null} disabled={!hasFile} aria-disabled={roles && (!hasFile) ? 'true' : undefined} onclick={() => actions.cycleAbLoop()}>
    {t(player.loopA === null ? 'ctx.ab_set_a' : player.loopB === null ? 'ctx.ab_set_b' : 'ctx.ab_clear')}
    <span class="hint">{hint('ab_loop')}</span>
  </button>
  <!-- A preference rather than something about this file, but it is a part of
       how the film plays and this is where somebody looks for it at night.
       Lit by the stored choice, like the loop row; under bitstreaming it stays
       clickable so the OSD can say why nothing changes. -->
  <button role={role}
    class="menu-item"
    class:active={player.normalize && !leveling.bitstream}
    disabled={!playback.can.leveling} aria-disabled={roles && (!playback.can.leveling) ? 'true' : undefined}
    onclick={() => { close(); toggleLeveling(); }}
  >
    {t('set.normalize')} <span class="hint">{hint('normalize')}</span>
  </button>
  <div class="menu-title">{t('ctx.speed')}</div>
  <div class="speedrow">
    {#each [0.5, 1, 1.25, 1.5, 2] as s (s)}
      <button role={role}
        class="speedopt"
        class:sel={Math.abs(player.speed - s) < 0.01}
        onclick={() => { close(); setSpeed(s); }}
      >
        {s}×
      </button>
    {/each}
  </div>
{:else if part === 'geometry'}
  <!-- Split from the picture panel: the shape of the frame is set once per
       file from rows of pills, while the color sliders are worked at, and
       together they made a panel that scrolled in the mini player. Every
       option in both stays open: these are tried against the picture and
       compared, not chosen once from a list — the same reasoning as the
       delay stepper in the track menus. -->
  <div class="menu-title">{t('ctx.rotate')}</div>
  <div class="speedrow">
    {#each [0, 90, 180, 270] as deg (deg)}
      <button role={role}
        class="speedopt"
        class:sel={player.videoRotate === deg}
        onclick={() => actions.setPicture('video-rotate', String(deg))}
      >
        {deg}°
      </button>
    {/each}
  </div>
  <div class="menu-title">{t('ctx.aspect')}</div>
  <div class="speedrow">
    <!-- Compared numerically: mpv answers "4:3" with 1.333333, so the
         string that was sent is not what comes back. -->
    <button role={role}
      class="speedopt"
      class:sel={player.aspectOverride < 0}
      onclick={() => actions.setPicture('video-aspect-override', ASPECT_AUTO)}
    >
      {t('ctx.aspect_auto')}
    </button>
    {#each ASPECTS as a (a.label)}
      <button role={role}
        class="speedopt"
        class:sel={Math.abs(player.aspectOverride - a.ratio) < 0.01}
        onclick={() => actions.setPicture('video-aspect-override', a.label)}
      >
        {a.label}
      </button>
    {/each}
  </div>
  <!-- The window's own aspect beside the picture's (V2-20): the same setting
       as the Window submenu's three-way row, as a switch — "size" holds the
       shape too and shows as on. While it is on, an aspect chosen above
       reshapes the window: the override changes the decoder's display size,
       which is the shape the window follows (`decodedShape`). Closes like the
       Window submenu's row: turning it on moves the window. -->
  <button role={role}
    class="menu-item"
    class:active={windowFit() !== 'free'}
    onclick={() => { close(); closeSubmenu(); toggleWindowShape(); }}
  >
    {t('ctx.aspect_window')} <span class="hint">{hint('win_fit')}</span>
  </button>
  <div class="menu-title">{t('ctx.crop')}</div>
  {#if crop.playlist}
    <div class="crop-note">{t('crop.playlist_note')}</div>
  {/if}
  <div class="speedrow">
    {#each CROP_MODES as m (m)}
      {@const noAuto = m === 'auto' && !canDetectCrop()}
      <button role={role}
        class="speedopt"
        class:sel={cropSelected(m)}
        disabled={noAuto || (m === 'auto' && crop.busy)} aria-disabled={roles && (noAuto || (m === 'auto' && crop.busy)) ? 'true' : undefined}
        data-tip={m === 'auto' ? t(noAuto ? 'crop.auto_local' : 'crop.auto_tip') : undefined}
        onclick={() => void setCrop(m)}
      >
        {cropLabel(m)}
      </button>
    {/each}
  </div>
  <div class="menu-sep"></div>
  <button role={role}
    class="menu-item"
    class:active={player.panscan > 0}
    onclick={() => actions.setPicture('panscan', player.panscan > 0 ? '0' : '1')}
  >
    {t('ctx.panscan')}
  </button>
{:else if part === 'picture'}
  <div class="menu-title">{t('upscale.title')}</div>
  <!-- A row for each thing that can enlarge the picture, with what it is for: the shaders anywhere, the
       driver's own upscaler only where the host found it. A shader list set in mpv.conf is the viewer's,
       so the shader rows are out of reach beside it, and a system upscaler (a filter, not a shader) still
       works. The networks for animation are rows of their own; which one is the player's choice, the
       mode this file's. -->
  {@const shadersTaken = upscale.userShaders}
  {#if !shadersTaken || upscale.offered.some(isSystemMode)}
    {#each upscaleRows as row (row.id)}
      {@const off = shadersTaken && row.mode !== 'off' && !isSystemMode(row.mode)}
      {@const on = upscale.mode === row.mode && (!row.model || upscale.model === row.model)}
      {@const wanting = row.model === 'neural' && !neural.installed && !neural.removing}
      {@const get = wanting && !on && !off && neural.progress === null}
      {@const card = wanting && (on || neural.progress !== null)}
      <!-- With its card under it a row is one plate with it. -->
      <div class="up-group" class:open={card}>
      <div class="up-line" class:with-get={get}>
        <button role={role}
          class="menu-item up-row"
          class:sel={on}
          class:rtx-on={row.mode === 'rtx' && upscale.rtxOn}
          aria-pressed={roles ? undefined : on}
          disabled={off} aria-disabled={roles && off ? 'true' : undefined}
          data-tip={t(off ? 'upscale.user_conf' : row.tip)}
          onclick={() => chooseUpscale(row)}
        >
          <span class="up-dot"></span>
          <span class="up-words">
            <span class="up-name">{row.mode === 'rtx' && upscale.rtxOn ? t('upscale.rtx_on') : t(row.name)}</span>
            {#if row.about}
              <span class="up-about">{wanting && neural.progress !== null ? t('upscale.neural_loading', { percent: neural.progress }) : t(row.about)}</span>
            {/if}
          </span>
        </button>
        <!-- The download, before the row is chosen: seen by whoever only looks. -->
        {#if get}
          <button role={role} class="up-get own-fill" aria-label={t('upscale.neural_download', { mb: neuralMb() })} onclick={() => { chooseUpscale(row); void installNeural(); }}>
            <Glyph name="download" size={14} />
            {t('upscale.neural_size_mb', { mb: neuralMb() })}
          </button>
        {/if}
      </div>
      {#if card}
        <NeuralPack {role} />
      {/if}
      </div>
      <!-- Whether the shader runs is its own per-frame decision from the size
           on screen, so a mode that is on can still be doing nothing — and says
           so, or the switch would look broken exactly where it is not needed. Not while the network is
           still to be downloaded: the card above says what works meanwhile. -->
      {#if on && row.mode !== 'off' && !wanting}
        {@const note = upscaleNote()}
        <div class="crop-note up-says">
          {#if note}{note}<br />{/if}{upscaleStatus(chrome.fullscreen)}
        </div>
        {#if row.model === 'neural'}
          <NeuralPack {role} />
        {/if}
      {/if}
    {/each}
    <!-- A driver upscaler sharpens grain with everything else; this follows
         it. The player's choice, like the model, and only under those modes; below
         the mode's own note, which would otherwise read as this row's. -->
    {#if upscale.denoiseOffered}
      <button role={role}
        class="menu-item"
        class:active={upscale.denoise}
        data-tip={t('upscale.denoise_tip')}
        onclick={() => setDenoise(!upscale.denoise)}
      >
        {t('upscale.denoise')}
      </button>
    {/if}
    <div class="speedrow scopes">
      <div class="scope-pair">
        {#each ['file', 'folder'] as const as scope (scope)}
          {@const off = scope === 'folder' && !upscale.hasFolder}
          <button role={role}
            class="speedopt"
            class:sel={upscale.scope === scope}
            disabled={off} aria-disabled={roles && (off) ? 'true' : undefined}
            data-tip={t(off ? 'adj.scope_folder_none' : `adj.scope_${scope}_tip`)}
            onclick={() => setUpscaleScope(scope)}
          >
            {t(`adj.scope_${scope}`)}
          </button>
        {/each}
      </div>
      <!-- A plugin's film: the third scope, on a line of its own, since a
           plugin's name does not fit a third of the row. -->
      {#if filmPlugin}
        <button role={role}
          class="speedopt scope-plugin"
          class:sel={upscale.scope === 'plugin'}
          data-tip={t('upscale.scope_plugin_tip', { name: filmPlugin })}
          onclick={() => setUpscaleScope('plugin')}
        >
          <span class="scope-name">{t('upscale.scope_plugin', { name: filmPlugin })}</span>
        </button>
      {/if}
    </div>
  {:else}
    <div class="crop-note">{t('upscale.user_conf')}</div>
  {/if}
  <!-- After whatever enlarges the picture, or nothing: the player's, for every file. -->
  {#if motion.supported}
    <div class="menu-sep"></div>
    <button role={role}
      class="menu-item up-switch"
      aria-pressed={roles ? undefined : motion.on}
      data-tip={t('motion.tip')}
      onclick={() => setMotion(!motion.on)}
    >
      <span class="up-words">{t('motion.title')}</span>
      <span class="switch" class:on={motion.on}><span class="switch-knob"></span></span>
    </button>
    <div class="crop-note">{motionStatus(upscale.hdr && !!upscale.applied.rtxHdr)}</div>
  {/if}
  <!-- Not an upscaler, and it runs with any of them or with none: a switch of
       its own, for every file, on a machine whose driver and display have it. -->
  {#if upscale.caps.rtxHdr && upscale.display.hdrCapable}
    {@const why = rtxHdrStatus()}
    <!-- Apart from the upscaler and its scopes: this one is the player's,
         on for every SDR file, and the line under it says so. -->
    <div class="menu-sep"></div>
    <button role={role}
      class="menu-item up-switch"
      aria-pressed={roles ? undefined : upscale.hdr}
      data-tip={t('upscale.hdr_tip')}
      onclick={() => setRtxHdr(!upscale.hdr)}
    >
      <span class="up-words">{t('upscale.hdr')}</span>
      <span class="switch" class:on={upscale.hdr}><span class="switch-knob"></span></span>
    </button>
    <div class="crop-note">{why ?? t('upscale.hdr_all')}</div>
  {/if}
  <div class="menu-sep"></div>
  <!-- Folded: the rows above are as tall as a small window. What was moved is not hidden. -->
  <button role={role} class="menu-item up-switch" aria-expanded={colorOpen} onclick={() => foldColor(!colorOpen)}>
    <span class="up-words">{t('ctx.color')}</span>
    <span class="up-fold" class:open={colorOpen}><Glyph name="next" size={14} /></span>
  </button>
  {#if colorOpen}
    <div class="adjust">
      {#each ADJUST_PARAMS as k (k)}
        <div class="adj-row" class:live={peeking === k} role={role} data-adjust={roles ? k : undefined}>
          <label for="adj-{k}" data-tip={t('adj.slider_tip')}>{adjustLabel(k)}</label>
          <input
            id="adj-{k}"
            type="range"
            min="-100"
            max="100"
            step="1"
            value={adjust.values[k]}
            class="bipolar"
            style={bipolarFill(adjust.values[k])}
            oninput={(e) => {
              chrome.tuning = true;
              setAdjust(k, +e.currentTarget.value);
            }}
            onpointerdown={(e) => onpeek(k, e)}
            ondblclick={() => setAdjust(k, 0)}
          />
          <output for="adj-{k}" class:changed={adjust.values[k] !== 0}>{signed(adjust.values[k])}</output>
        </div>
      {/each}
    </div>
    <div class="menu-title">{t('adj.apply_to')}</div>
    <div class="speedrow">
      {#each ADJUST_SCOPES as scope (scope)}
        {@const off = scope === 'folder' && !adjust.hasFolder}
        <button role={role}
          class="speedopt"
          class:sel={adjust.scope === scope}
          disabled={off} aria-disabled={roles && (off) ? 'true' : undefined}
          data-tip={t(off ? 'adj.scope_folder_none' : `adj.scope_${scope}_tip`)}
          onclick={() => setAdjustScope(scope)}
        >
          {t(`adj.scope_${scope}`)}
        </button>
      {/each}
    </div>
    <!-- Moving to a scope that already holds other values: both sets are
         somebody's deliberate choice, so the menu asks which one survives. -->
    {#if adjust.conflict}
      {@const c = adjust.conflict}
      <div class="adj-question">
        {t(`adj.conflict_${c.scope}`, { values: describeAdjust(c.theirs) || t('adj.conflict_none') })}
      </div>
      <div class="speedrow">
        <button role={role} class="speedopt" onclick={() => resolveAdjustConflict('mine')}>{t('adj.keep_mine')}</button>
        <button role={role} class="speedopt" onclick={() => resolveAdjustConflict('theirs')}>{t('adj.keep_theirs')}</button>
      </div>
    {/if}
    <button role={role} class="menu-item" disabled={!adjust.changed} aria-disabled={roles && (!adjust.changed) ? 'true' : undefined} onclick={resetAdjust}>
      {t('adj.reset')} <span class="hint">{hint('adjust_reset')}</span>
    </button>
  {/if}
{:else if part === 'window'}
  <button role={role} class="menu-item" class:active={windowPrefs.remember} onclick={() => toggleWindowPref('remember')}>
    {t('ctx.win_remember')}
  </button>
  <button role={role} class="menu-item" class:active={windowPrefs.alwaysOnTop} onclick={() => toggleWindowPref('alwaysOnTop')}>
    {t('ctx.win_ontop')}
  </button>
  <button role={role} class="menu-item" class:active={windowPrefs.snapMini} onclick={() => toggleWindowPref('snapMini')}>
    {t('ctx.win_snap')}
  </button>
  <div class="menu-sep"></div>
  <div class="menu-title">{t('ctx.win_fit')}</div>
  <div class="speedrow">
    {#each WINDOW_FIT_CHOICES as v (v)}
      <!-- Closes like the size row below: a fit moves the window, and a menu
           placed for the old frame is cut off by a smaller one. -->
      <button role={role} class="speedopt" class:sel={windowFit() === v} onclick={() => { close(); closeSubmenu(); setWindowFit(v); }}>
        {t(`ctx.win_fit_${v}`)}
      </button>
    {/each}
  </div>
  <div class="menu-title">{t('ctx.win_size')}</div>
  <div class="speedrow">
    {#each [0.5, 1, 2] as z (z)}
      <button role={role}
        class="speedopt"
        disabled={!hasFile || player.videoW <= 0} aria-disabled={roles && (!hasFile || player.videoW <= 0) ? 'true' : undefined}
        onclick={() => { close(); closeSubmenu(); void fitWindowToVideo(z); }}
      >
        {z * 100}%
      </button>
    {/each}
  </div>
{/if}

<style>

  /* What can enlarge the picture: a dot for the one in force, its name, what it is for. */
  .up-line {
    position: relative;
    display: flex;
    align-items: center;
  }

  .up-group.open {
    margin-bottom: 4px;
    border-radius: calc(var(--r2) - 5px);
    background: rgba(var(--accent-rgb), 0.2);
  }

  .up-row,
  .up-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
  }

  .up-dot {
    flex: none;
    width: 16px;
    height: 16px;
    border: 1.5px solid var(--fg3);
    border-radius: 50%;
  }

  .up-row.sel .up-dot {
    border: 5px solid var(--accent-hi);
    background: #ffffff;
  }

  .with-get .menu-item.up-row {
    padding-right: 100px;
  }

  /* The pointer on the button is on the row as well: the row's fill stays. `data-active` is the mark of a
     menu in a window of its own; `:hover` is on the line because the engine has none inside `:has()`. */
  .up-line.with-get:hover > .up-row {
    background: var(--hover);
  }

  .up-line:has(> .up-get:global([data-active])) > .up-row {
    background: var(--fill);
  }

  .up-words {
    flex: 1;
    min-width: 0;
  }

  .up-name {
    display: block;
  }

  .up-about {
    display: block;
    color: var(--fg3);
    font-size: 12px;
    font-weight: 400;
    /* Whole pixels: NeuralPack.svelte. */
    line-height: 16px;
  }

  /* "RTX ON" while NVIDIA's upscaler really has the picture, in the green its corner plate ends on
     (RtxBadge.svelte). */
  .up-row.sel.rtx-on {
    color: #a4dd3a;
    font-weight: 700;
  }

  .up-row.sel.rtx-on .up-dot {
    border-color: #76b900;
  }

  .up-get {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    /* In the row's own fill, on the line its words begin from the other side; the row keeps the room
       (`with-get`). A button beside the row cut the row's fill short in front of it. */
    position: absolute;
    top: 50%;
    right: 11px;
    transform: translateY(-50%);
    padding: 5px 10px;
    border: none;
    border-radius: var(--r1);
    background: var(--accent-rest);
    color: var(--on-accent);
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .up-get:hover {
    background: var(--accent-hover);
  }

  /* Under the row it speaks of, on the line of its words. */
  .crop-note.up-says {
    padding-left: 37px;
    margin-top: 0;
  }

  .up-switch .switch {
    margin: 0;
  }

  .up-fold {
    display: flex;
    color: var(--fg3);
  }

  .up-fold.open {
    transform: rotate(90deg);
  }

  /* A row with a glyph before its name: the same row as a submenu's head (ContextMenu.svelte,
     PopupContextMenu.svelte), which has the reasons. */
  .menu-item.marked {
    display: flex;
    align-items: center;
    gap: 11px;
  }

  .menu-item > .label {
    flex: 1;
    min-width: 0;
  }

  /* A row with a key hint is two columns: the label takes the free space and
     the hint sits at the end. Top-aligned, as the float this replaced sat: the
     label's line and the 12px hint start at the same top edge.
     A grid rather than a flex row, though either draws the same in a browser:
     Skathi gives the whitespace text between two flex rows a line of its own
     (an `{#if}` between rows leaves such text), which opened a 19px gap in the
     Frame submenu and cut its last row off; between grid rows it does not. */
  .menu-item:not(.marked):has(> .hint) {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: start;
  }

  .menu-item .hint {
    color: var(--fg3);
    font-size: 12.5px;
    padding-left: 18px;
  }

  .menu-item.active {
    color: var(--accent-text);
  }

  /* segmented control */
  /* The shape of `.segmented` (app.css): 3px of inset, the cell's radius plus
     that outside. */
  .speedrow {
    display: flex;
    gap: 2px;
    margin: 2px 8px 6px;
    padding: 3px;
    background: var(--fill);
    border-radius: var(--r1);
  }

  /* The upscaler's scopes: the two of every file side by side, the plugin's
     under them in the same control. */
  .speedrow.scopes {
    margin-top: 8px;
    flex-direction: column;
  }

  .scope-pair {
    display: flex;
    gap: 2px;
  }

  .scope-plugin {
    flex: none;
    padding: 6px;
  }

  /* A plugin's name may be sixty characters: cut, with the whole of it in the
     tooltip, rather than allowed to widen the panel. The width is what the
     narrowest panel (300px) leaves inside the cell. */
  .scope-name {
    display: block;
    max-width: 250px;
    margin: 0 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The picture sliders. Three widths, a flex row (a px grid track is divided by
     the display's scale, KNOWN-ISSUES 54), so the five tracks start and end on the
     same x whatever the label, and a fixed readout so the digits do not push
     the track while it moves. */
  .adjust {
    display: grid;
    gap: 2px;
    padding: 0 10px 4px;
  }

  .adj-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 6px;
    margin: 0 -6px;
    border-radius: 8px;
    transition: opacity 0.15s ease, background-color 0.15s ease;
  }

  .adj-row label {
    flex: none;
    width: 96px;
    color: var(--fg2);
    font-size: 13px;
  }

  .adj-row output {
    flex: none;
    width: 30px;
    text-align: right;
    color: var(--fg2);
    font-size: 12.5px;
  }

  .adj-row output.changed {
    color: var(--accent-text);
  }

  .crop-note {
    padding: 0 10px 4px;
    max-width: 280px;
    color: var(--fg3);
    font-size: 12px;
    line-height: 17px;
  }

  /* Under a switch row ("SDR to HDR") the line had nothing between it and the
     row; a segmented row above one leaves 6px with its margin, and so does this. */
  .menu-item + .crop-note {
    margin-top: 6px;
  }

  .adj-question {
    padding: 6px 10px 2px;
    max-width: 280px;
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 18px;
  }

  .adj-row input {
    flex: 1;
    min-width: 0;
    width: 100%;
    margin: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .adj-row {
      transition: none;
    }
  }
</style>
