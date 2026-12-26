<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import MediaInfoDialog from '$lib/components/MediaInfoDialog.svelte';
  import SubsDialog from '$lib/components/SubsDialog.svelte';
  import StartScreen from '$lib/components/StartScreen.svelte';
  import SettingsDialog from '$lib/components/SettingsDialog.svelte';
  import LicensesDialog from '$lib/components/LicensesDialog.svelte';
  import ReportDialog from '$lib/components/ReportDialog.svelte';
  import RoomPanel from '$lib/components/RoomPanel.svelte';
  import ContextMenu from '$lib/components/ContextMenu.svelte';
  import TopBar from '$lib/components/TopBar.svelte';
  import StepOverlay from '$lib/components/StepOverlay.svelte';
  import Tooltip from '$lib/components/Tooltip.svelte';
  import Osd from '$lib/components/Osd.svelte';
  import PluginNotice from '$lib/components/plugins/PluginNotice.svelte';
  import { pluginNotice } from '$lib/plugins/notice.svelte';
  import RtxBadge from '$lib/components/RtxBadge.svelte';
  import Curtain from '$lib/components/Curtain.svelte';
  import Dialogs from '$lib/components/Dialogs.svelte';
  import FieldMenu from '$lib/components/FieldMenu.svelte';
  import PreciseHint from '$lib/components/PreciseHint.svelte';
  import MiniButton from '$lib/components/MiniButton.svelte';
  import MiniTab from '$lib/components/MiniTab.svelte';
  import Osc from '$lib/components/Osc.svelte';
  import PreviewLayer from '$lib/components/PreviewLayer.svelte';
  import ResizeEdges from '$lib/components/ResizeEdges.svelte';
  import LoadingOverlay from '$lib/components/LoadingOverlay.svelte';
  import CastScreen from '$lib/components/CastScreen.svelte';
  import SpeedPill from '$lib/components/SpeedPill.svelte';
  import SkipButton from '$lib/components/SkipButton.svelte';
  import { skipNotice } from '$lib/skip-notice.svelte';
  import NeuralHint from '$lib/components/NeuralHint.svelte';
  import { initNeuralHint, neuralHint, neuralHintCovered } from '$lib/neural-hint.svelte';
  import AudioScreen from '$lib/components/AudioScreen.svelte';
  import EndScreen from '$lib/components/EndScreen.svelte';
  import QueueMenu from '$lib/components/QueueMenu.svelte';
  import ChapterMenu from '$lib/components/ChapterMenu.svelte';
  import CastMenu from '$lib/components/CastMenu.svelte';
  import SecondSubLine from '$lib/components/SecondSubLine.svelte';
  import MainSubLine from '$lib/components/MainSubLine.svelte';
  import TrackMenu from '$lib/components/TrackMenu.svelte';
  import SeekBar from '$lib/components/SeekBar.svelte';
  import Controls from '$lib/components/Controls.svelte';
  import DiagnosisDialog from '$lib/components/DiagnosisDialog.svelte';
  import LinkDialog from '$lib/components/LinkDialog.svelte';
  import CatalogDialog from '$lib/components/CatalogDialog.svelte';
  import TorrentPickDialog from '$lib/components/TorrentPickDialog.svelte';
  import FeedPickDialog from '$lib/components/FeedPickDialog.svelte';
  import TorrentUpdateDialog from '$lib/components/TorrentUpdateDialog.svelte';
  import VpnRouteDialog from '$lib/components/VpnRouteDialog.svelte';
  import AnnounceToast from '$lib/components/announce/Toast.svelte';
  import { announce, initAnnounce, openPost, titlebarEntry } from '$lib/announce.svelte';
  import { localize } from '$lib/announce/feed';
  import {
    initSync,
    sync,
  } from '$lib/sync/apply.svelte';
  import { shareWait } from '$lib/sync/share.svelte';
  import { invite } from '$lib/sync/link.svelte';
  import {
    togglePlayback,
    step,
  } from '$lib/step-engine.svelte';
  import {
    chrome,
    closeWindow,
    exitFullscreen,
    initChrome,
    minimizeWindow,
    onTitlebarMouseDown,
    pokeUi,
    toggleFullscreen,
  } from '$lib/chrome.svelte';
  import { seek } from '$lib/seek.svelte';
  import { rememberedShape, rememberShape } from '$lib/history.svelte';
  import { hoverEngaged } from '$lib/hover-rest';
  import { bars, initBars } from '$lib/bars.svelte';
  import { faded } from '$lib/faded.svelte';
  import { chromeFadeCss } from '$lib/chrome-fade';
  import { initStallWatch } from '$lib/stall.svelte';
  import { initMpvIdle } from '$lib/mpv-idle.svelte';
  import { initSubShift } from '$lib/sub-shift.svelte';
  import { initUpNext } from '$lib/up-next';
  import {
    cancelAdvance,
    dismissEnd,
    endOfFile,
    initEndScreen,
    openFromEnd,
    takeSkip,
    alwaysSkip,
    watchInstead,
  } from '$lib/endscreen.svelte';
  import {
    deleteTorrent,
    deleteWatchedFiles,
    openFileDialog,
    offerLink,
    openLinkDialog,
    openRecent,
    openRememberedTorrent,
    checkFeedUpdate,
    opening,
    cancelOpening,
    turnOnPortForwarding,
  } from '$lib/open.svelte';
  import { parseTorrentUrl } from '$lib/source';
  import {
    catalog,
    checkTorrentUpdate,
    openCatalog,
  } from '$lib/catalog.svelte';
  import {
    initTracks,
  } from '$lib/tracks.svelte';
  import { initSubtitleChoice } from '$lib/subtitle-choice.svelte';
  import { initSkipDatabases } from '$lib/skip-databases.svelte';
  import { initSkipDetect } from '$lib/skip-detect.svelte';
  import {
    onCastScreenClick,
    onContextMenu,
    onVideoClick,
    onVideoDblClick,
    endHold,
    onVideoPointerDown,
    onVideoPointerMove,
    onVideoPointerUp,
    onWheel,
  } from '$lib/input.svelte';
  import {
    initOverlays,
    openSettings,
    openSettingsAt,
    overlays,
  } from '$lib/overlays.svelte';
  import { boot, shutdown } from '$lib/boot';
  import { initThumbAspect } from '$lib/seekbar.svelte';
  import { tips } from '$lib/tooltip.svelte';
  import { initCastFollow } from '$lib/bridge.svelte';
  import { connect as connectPlugins } from '$lib/plugins/connect';
  import { initPluginPlayback } from '$lib/plugins/playback.svelte';
  import { linkInstall, takePluginFile, takePluginLink } from '$lib/plugins/link-install.svelte';
  import { initPluginDevMode } from '$lib/plugins/dev-mode.svelte';
  import { initPlugins } from '$lib/plugins/runtime.svelte';
  import { initPluginUpdates } from '$lib/plugins/updates.svelte';
  import { initPluginSection } from '$lib/plugins/section.svelte';
  import { initPluginSurfaces } from '$lib/plugins/surfaces.svelte';
  import {
    initVideoReady,
    startScreen,
  } from '$lib/start-screen.svelte';
  import { initWindowTitle, title } from '$lib/title.svelte';
  import { installUpdate, offered, updater } from '$lib/updater.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { osdPlate } from '$lib/osd.svelte';
  import { initNowPlaying } from '$lib/now-playing.svelte';
  import { initKeepAwake } from '$lib/keep-awake.svelte';
  import { initPlayPriority } from '$lib/play-priority.svelte';
  import { audioScreen, initAudioScreen } from '$lib/audio-screen.svelte';
  import { initAudioOutput } from '$lib/audio-output.svelte';
  import { IS_MAC } from '$lib/platform';
  import {
    player,
  } from '$lib/player.svelte';
  import {
    curtain,
    curtainCovered,
    curtainSettled,
    initCurtain,
  } from '$lib/curtain.svelte';
  import {
    initWindowShape,
    mini,
  } from '$lib/window-prefs.svelte';
  import {
    initUpscaleDisplayWatch,
    initUpscaleWatch,
    upscale,
  } from '$lib/upscale.svelte';
  import {
    probes,
    torrent,
    torrentResume,
    trackTorrentPlayback,
  } from '$lib/torrent.svelte';
  import {
    cast,
  } from '$lib/cast.svelte';
  import { maybeStartThumbs } from '$lib/thumbs.svelte';
  import { demo } from '$lib/demo.svelte';
  import { initAppearance } from '$lib/appearance.svelte';
  import { initWindowLook } from '$lib/window-look.svelte';
  import { onboarding } from '$lib/onboarding.svelte';
  import LookLive from '$lib/components/LookLive.svelte';
  import Onboarding from '$lib/components/Onboarding.svelte';

  // Frame stepping by the sidecar (StepEngine) is off: stepping goes through mpv, which shows the
  // correct picture, HDR tone mapping included (frame-step.svelte.ts). Its code is kept working.

  // The dark fill under the UI until mpv paints.
  initVideoReady();
  // The one writer of `chrome.startScreen`, which the fullscreen veil takes its color from: with the wrong
  // one every fullscreen change flashes. Not an import in chrome: start-screen → open → chrome.
  $effect(() => {
    chrome.startScreen = startScreen.showEmpty;
  });
  // The hover preview's shape, kept at the last real one.
  initThumbAspect();

  const osdState = $derived(osdPlate());

  onMount(boot);

  onDestroy(shutdown);

  // Debounced, see title.svelte.ts.
  initWindowTitle();

  // Poll a torrent's peers and rate while one is playing. Driven by `path` inside the module: moving to
  // the next episode is a playlist transition nothing else reports.
  // What it needs from others is handed in, or the imports would be a cycle: a completed file can have
  // previews (`maybeStartThumbs` is idempotent, as it must be: completion is reported every second), and
  // what else holds a torrent open is the picker's, the load's until it opens or fails, and a release the
  // catalog is reading the tracks of.
  trackTorrentPlayback(maybeStartThumbs, () => [
    opening.pick?.info_hash,
    opening.busy ? parseTorrentUrl(opening.attempting)?.infoHash : null,
    ...probes.holding,
  ]);

  // The modules' standing effects are started from here: a `$effect` at a module's top level throws
  // `effect_orphan`.
  initChrome();
  initAnnounce();
  const oscGone = faded(() => chrome.idle || chrome.oscAway);
  initNowPlaying();
  initKeepAwake();
  // Windows: the process above other programs while something plays.
  initPlayPriority();
  // Which device plays the sound, for its own offset (Bluetooth lag).
  initAudioOutput();
  // Keeps the window in the picture's shape while "match video aspect ratio" is on. A fit that stood down
  // for fullscreen has to be given its turn afterwards, so it is told who owns the window's size.
  initWindowShape({
    sizeOwned: () => chrome.fullscreen || chrome.isMaximized,
    resting: () => startScreen.showEmpty || demo.on,
    settled: curtainSettled,
    // The shape a source had when last shown, fitted to before its picture comes.
    expected: (path) => rememberedShape(path),
    seen: rememberShape,
    // For the pinch: "maximized" is any window at the zoomed frame on macOS, and a pinch has to be able to
    // bring one back.
    fullscreen: () => chrome.fullscreen,
    // A dialog or the casting screen fills the window and would be drawn twice under a pinch.
    covered: () => chrome.sheetOpen || chrome.fileDialogOpen || cast.remote,
  });
  // The dark between two pictures. A load under way is the one case where staying down past its cap is right.
  initCurtain({ loading: () => opening.busy });
  // The loading plate is up: the bars come up beside it rather than wait for a window move that may be
  // many seconds off. `curtain.bare` is read as well as answered: the plate can be up *before* the curtain
  // comes down (the room's own open, a torrent still resolving).
  $effect(() => {
    if (curtain.bare && (opening.busy || (sync.opening && !player.hasFile))) curtainCovered();
  });
  // Before the bars are measured (`--bar-reach` and the rest): the look decides where they stand.
  initAppearance();
  initWindowLook();
  initBars();
  initSubShift();
  // While casting mpv is paused, and the skip guard is released from the television's position.
  initEndScreen();
  initUpNext();
  initSkipDetect();
  initSkipDatabases();
  initAudioScreen();
  initOverlays();
  // How late this process's own timer runs tells a block of the whole machine from one inside mpv.
  initStallWatch();
  // Says so while mpv compiles the upscaler, which stops the picture for seconds the first time on
  // Windows.
  onDestroy(initUpscaleWatch());
  // Follows Windows HDR being switched while the SDR-to-HDR conversion is on. Once mpv is up: before it the
  // two timers have nothing to look at.
  $effect(() => {
    if (player.ready) return initUpscaleDisplayWatch();
  });
  onDestroy(initNeuralHint());
  initMpvIdle();
  // A standing effect, not a one-shot: external subtitles arrive after `file-loaded`.
  initTracks();
  initSubtitleChoice();
  initSync();
  /// The room's film is awaited from another member: the plate says so.
  const sent = $derived(sync.opening ? shareWait() : null);
  // An invitation is *offered*, never obeyed: any page on the internet can aim at a custom scheme.
  $effect(() => {
    if (invite.code) overlays.room = true;
  });
  // A magnet clicked in a browser is offered on the same terms (`offerLink`).
  $effect(() => {
    const magnet = invite.magnet;
    if (!magnet) return;
    invite.magnet = '';
    void offerLink(magnet);
  });

  // A plugin link only puts a question; nothing is downloaded before the viewer's press
  // (plugins/link-install.svelte.ts).
  $effect(() => {
    if (invite.plugin) takePluginLink();
  });
  // A `.fpplugin` from the system: the consent sheet "Choose a file…" shows.
  $effect(() => {
    if (linkInstall.file) takePluginFile();
  });

  initCastFollow();

  /// The announcement's title-bar button (announce.svelte.ts). With a film open it is the mark alone.
  const newsButton = $derived.by(() => {
    const entry = titlebarEntry();
    if (!entry) return null;
    const lang = locale();
    return {
      label: localize(entry.label, lang),
      tag: entry.tag ? localize(entry.tag, lang) : null,
      tip: localize(entry.short, lang),
      accent: entry.show.titlebar?.emphasis === 'accent',
      folded: !startScreen.showEmpty,
      onclick: () => openPost(entry),
    };
  });

  // No plugin runs until something of its own is asked for (plugins/runtime.svelte.ts).
  connectPlugins();
  initPluginSurfaces();
  initPlugins();
  initPluginDevMode();
  initPluginUpdates();
  initPluginSection();
  initPluginPlayback();
</script>

<main
  class="player"
  class:mini={mini.on}
  class:idle-ui={chrome.idle}
  class:unsteady={chrome.unsteady}
  class:settling={chrome.settling}
  class:nocursor={chrome.cursorHidden}
  class:mac={IS_MAC}
  class:no-video={startScreen.showEmpty}
  class:backdrop={!startScreen.videoReady}
  style:--veil-color={chrome.startScreen ? 'var(--base)' : '#000'}
  style:--chrome-fade={chromeFadeCss({ unsteady: chrome.unsteady, instant: chrome.instant, ms: chrome.fadeMs })}
  onmousemove={pokeUi}
  onwheel={onWheel}
  ondblclick={onVideoDblClick}
  onclick={onVideoClick}
  oncontextmenu={onContextMenu}
  onpointerdown={onVideoPointerDown}
  onpointermove={onVideoPointerMove}
  onpointerup={onVideoPointerUp}
  onpointercancel={endHold}
  role="presentation"
>
  <Curtain />
  {#if player.initError}
    <div class="overlay">
      <div class="panel">
        <h2>{t('error.mpv')}</h2>
        <p class="error">{player.initError}</p>
        <p>{t('error.mpv_hint')}</p>
      </div>
    </div>
  {:else if startScreen.showEmpty}
    <!-- Its ground alone (`.no-video`) until its lists are read: without them it is another layout. -->
    {#if startScreen.listed}
      <StartScreen
        torrentRows={opening.rows}
        torrentTotal={opening.total}
        torrentBusy={opening.rowBusy}
        torrentOpening={opening.rowOpening}
        feedUpdates={torrent.feedUpdates}
        feedChecking={opening.feedChecking}
        {torrentResume}
        onOpenFile={openFileDialog}
        onOpenLink={openLinkDialog}
        onOpenCatalog={catalog.enabled ? () => void openCatalog() : null}
        onOpenRecent={(item) => void openRecent(item)}
        onOpenRoom={() => (overlays.room = true)}
        onOpenSettings={() => openSettings()}
        onHistorySettings={() => openSettingsAt('history')}
        onOpenTorrent={(row) => void openRememberedTorrent(row)}
        onUpdateTorrent={(known) =>
          void (torrent.feedUpdates[known.infoHash] || known.feed
            ? checkFeedUpdate(known)
            : checkTorrentUpdate(known))}
        onDeleteTorrent={(row) => void deleteTorrent(row)}
        onDeleteWatched={(row) => void deleteWatchedFiles(row)}
      />
    {/if}
  {:else if audioScreen.on}
    <!-- An audio file's end is its screen with the play button: it has no picture for the cards' poster. -->
    <AudioScreen />
  {:else if endOfFile.shown}
    <EndScreen
      prev={endOfFile.prev}
      next={endOfFile.next}
      counting={endOfFile.advancing}
      left={endOfFile.left}
      seq={endOfFile.seq}
      away={hoverEngaged(seek.hoverTime !== null, seek.rested, seek.dragging)}
      onopen={openFromEnd}
      oncancel={cancelAdvance}
      onreplay={togglePlayback}
      onhide={dismissEnd}
    />
  {/if}

  <!-- Also while the room's own film is awaited (a magnet may resolve for ninety seconds, with mpv handed
       nothing yet, so `busy` is false), but only with no file open: a moving picture is not covered, and
       the room's chip says it then. And after the load until frames come (`startingRoomFilm`): a torrent at 0
       bytes shows a black window. -->
  {#if opening.busy || (sync.opening && !player.hasFile) || sync.startingRoomFilm}
    <LoadingOverlay
      label={sync.startingRoomFilm && !opening.busy ? t('sync.starting') : (sent?.label ?? opening.label)}
      sub={sent ? sent.sub : opening.swarmAdvice ?? opening.torrentLabel ?? (sync.opening ? t('sync.opening') : null)}
      since={opening.since}
      progress={opening.progress}
      action={opening.portFix ? { label: t('torrent.port_turn_on'), run: () => void turnOnPortForwarding() } : null}
      onCancel={torrent.resolvingOpen ? cancelOpening : null}
    />
  {:else if upscale.preparingSince}
    <LoadingOverlay
      label={t('upscale.preparing')}
      sub={t('upscale.preparing_sub')}
      since={upscale.preparingSince}
      shade
    />
  {/if}

  <!-- While the TV plays this window is a remote, and must show neither the stale paused frame nor a hole to
       the desktop, so its fill is opaque. Gated on `remote`, not `active`: during the prepare rung local
       playback keeps running. -->
  {#if cast.remote}
    <CastScreen
    title={title.displayTitle}
    onclick={onCastScreenClick}
  />
  {/if}

  <StepOverlay visible={step.on} pts={step.pts} bind:canvas={step.canvas} />

  {#if player.hasFile && !audioScreen.on && !endOfFile.shown}
    <SecondSubLine />
    <MainSubLine />
  {/if}

  <TopBar
    idle={chrome.idle}
    mini={mini.on}
    noVideo={startScreen.showEmpty}
    fullscreen={chrome.fullscreen}
    barSide={chrome.barSide}
    rightSide={chrome.rightSide}
    barTitleText={title.barTitleText}
    titleSlide={title.titleSlide}
    bind:brandEl={chrome.brandEl}
    bind:chromeEl={chrome.chromeEl}
    updateAvail={offered()}
    updatePct={updater.percent}
    updatePreparing={updater.preparing}
    updateReady={updater.ready}
    torrentChip={opening.chip}
    torrentLabel={opening.torrentLabel}
    streamStall={opening.streamStall}
    {onTitlebarMouseDown}
    onInstallUpdate={() => void installUpdate()}
    onMinimize={minimizeWindow}
    onClose={closeWindow}
    onToggleFullscreen={() => void toggleFullscreen()}
    onExitFullscreen={() => void exitFullscreen()}
    onBarHover={(over) => (chrome.barHover = over)}
    onOpenRoom={() => (overlays.room = true)}
    roomOpen={overlays.room}
    onChipHover={(over) => (chrome.chipHover = over)}
    news={newsButton}
  />

  <ResizeEdges />

  <Dialogs />
  <FieldMenu />

  {#if announce.toast && startScreen.showEmpty && !chrome.fullscreen && !mini.on}
    <AnnounceToast shown={announce.toast} />
  {/if}

  <div class="veil" class:on={chrome.fsTransition}></div>

  <RtxBadge on={upscale.rtxOn} mini={mini.on} />

  {#if osdState && !mini.stashed}
    <Osd state={osdState.state} leaving={osdState.leaving} mini={mini.on} line={endOfFile.shown && bars.windowPx < 480 && !mini.on} />
  {/if}

  {#if pluginNotice.now}
    <PluginNotice notice={pluginNotice.now} film={!startScreen.showEmpty} />
  {/if}

  <!-- Outside .osc: it has to stay up while the UI is idle. Its offset is fixed, so it does not hop when the OSC
       comes and goes. -->
  {#if (endOfFile.hint || (skipNotice.on && !chrome.overlayOpen && !endOfFile.shown)) && !mini.stashed}
    <SkipButton
      hint={endOfFile.hint}
      notice={skipNotice.on}
      mini={mini.on}
      auto={endOfFile.autoShown}
      onskip={() => takeSkip()}
      onwatch={watchInstead}
      onalways={alwaysSkip}
    />
  {/if}

  {#if neuralHint.says && !neuralHintCovered() && !chrome.overlayOpen && !overlays.ctxAt}
    <NeuralHint says={neuralHint.says} mini={mini.on} />
  {/if}

  <MiniButton />

  <PreciseHint />

  <SpeedPill />

  {#if !startScreen.showEmpty}
  <Osc gone={oscGone.on} />
  <PreviewLayer />
  {/if}

  <MiniTab />

  <!-- After the bar, so it paints over it: its shield keeps the pointer off everything under the title bar. -->
  {#if onboarding.active}
    <Onboarding />
  {/if}
  {#if overlays.look}
    <LookLive />
  {/if}

  <!-- Last, after every anchor it can have: a CSS anchor inside a fixed or absolute box is found only by a box
       that follows it. A tip of a window of the page's own is drawn in that window (`tips.host`). -->
  {#if tips.tooltip && !tips.host}
    <Tooltip tooltip={tips.tooltip} />
  {/if}
</main>

<style>
  :global(html), :global(body) {
    margin: 0;
    padding: 0;
    height: 100%;
    background: transparent;
    overflow: hidden;
    /* Onest has no Han glyphs, so the system's UI face is named. YaHei UI before YaHei: the UI cut has the tighter
       line spacing of Windows' own interface. */
    font-family:
      var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI',
      'Microsoft YaHei', system-ui, sans-serif;
    user-select: none;
    -webkit-user-select: none;
  }

  /* Until mpv paints. Black, not the start screen's tint: launching with a file must bring the window up already
     looking like the player. Not no-video, which also removes the title-bar gradient. */
  .player.backdrop {
    background: #000;
  }

  .player.nocursor {
    cursor: none;
  }

  .panel .error {
    color: var(--error);
    word-break: break-word;
  }

  /* Above the entire UI, so layout jumps during the transition stay invisible. The start screen's color on the
     start screen, black with video (--veil-color on .player). */
  .veil {
    position: absolute;
    inset: 0;
    background: var(--veil-color, #000);
    opacity: 0;
    pointer-events: none;
    z-index: 100;
    transition: opacity 0.15s ease;
  }

  /* Instant: by the time the resize happens the veil must be fully opaque. */
  .veil.on {
    opacity: 1;
    transition: none;
  }

  .player {
    position: fixed;
    inset: 0;
    background: transparent;

    /* One shadow for everything that sits over the video. */
    --ui-shadow:
      0 1px 2px rgba(0, 0, 0, 0.55),
      0 0 6px rgba(0, 0, 0, 0.3);
    /* The same for shapes: drop-shadow follows the alpha channel rather than the element box. */
    --ui-shadow-drop:
      drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55))
      drop-shadow(0 0 6px rgba(0, 0, 0, 0.3));
  }

  /* Until a file is open the window is opaque. After .backdrop: the start screen keeps its tint while mpv is
     still warming up. */
  .player.no-video {
    background: var(--base);
  }
</style>
