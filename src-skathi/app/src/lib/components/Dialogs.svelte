<script lang="ts">
  /// Everything that opens over the player: the context menu, then the dialogs, in the order they stack. Later in this
  /// file paints on top, and `closeTopmost` in overlays.svelte.ts unwinds in the same order.
  import CastConvertDialog from '$lib/components/CastConvertDialog.svelte';
  import CatalogDialog from '$lib/components/CatalogDialog.svelte';
  import PluginAskDialog from '$lib/components/PluginAskDialog.svelte';
  import PluginFetching from '$lib/components/PluginFetching.svelte';
  import PluginLinkDialog from '$lib/components/PluginLinkDialog.svelte';
  import { linkInstall } from '$lib/plugins/link-install.svelte';
  import PlaylistsDialog from '$lib/components/PlaylistsDialog.svelte';
  import PluginSection from '$lib/components/plugins/PluginSection.svelte';
  import { answerPluginAsk, plugins } from '$lib/plugins/runtime.svelte';
  import { pluginSection } from '$lib/plugins/section.svelte';
  import ContextMenu from '$lib/components/ContextMenu.svelte';
  import type { MenuActions } from '$lib/components/ContextRows.svelte';
  import PopupContextMenu from '$lib/components/PopupContextMenu.svelte';
  import CastLinkDialog from '$lib/components/CastLinkDialog.svelte';
  import DiagnosisDialog from '$lib/components/DiagnosisDialog.svelte';
  import FeedPickDialog from '$lib/components/FeedPickDialog.svelte';
  import LicensesDialog from '$lib/components/LicensesDialog.svelte';
  import LinkDialog from '$lib/components/LinkDialog.svelte';
  import MediaInfoDialog from '$lib/components/MediaInfoDialog.svelte';
  import ReportDialog from '$lib/components/ReportDialog.svelte';
  import RoomPanel from '$lib/components/RoomPanel.svelte';
  import SettingsHost from '$lib/components/SettingsHost.svelte';
  import SettingsDialog from '$lib/components/SettingsDialog.svelte';
  import ShareDialog from '$lib/components/ShareDialog.svelte';
  import SubsDialog from '$lib/components/SubsDialog.svelte';
  import TorrentPickDialog from '$lib/components/TorrentPickDialog.svelte';
  import TorrentUpdateDialog from '$lib/components/TorrentUpdateDialog.svelte';
  import VpnRouteDialog from '$lib/components/VpnRouteDialog.svelte';
  import WhatsNewDialog from '$lib/components/WhatsNewDialog.svelte';
  import PostDialog from '$lib/components/announce/PostDialog.svelte';
  import { announce } from '$lib/announce.svelte';
  import { closeWhatsNew, whatsNew } from '$lib/whats-new.svelte';
  import { acceptConversion, cast, castLink, convertKind, declineConversion } from '$lib/cast.svelte';
  import { copyDiagnosis, diag } from '$lib/cast-diagnosis.svelte';
  import { catalog, closeCatalog } from '$lib/catalog.svelte';
  import { chrome, toggleFullscreen } from '$lib/chrome.svelte';
  import {
    applyEncryption,
    applyProxy,
    applyRoute,
    clearTorrentCache,
    cancelOpening,
    closeLinkBox,
    dropLink,
    fixYtdlp,
    openFileDialog,
    opening,
    openLinkDialog,
    openTorrent,
    pickFeedItem,
    pickTorrentFile,
    playTorrentFile,
    submitLink,
    submitUpdate,
    togglePortForward,
    toggleSeeding,
  } from '$lib/open.svelte';
  import {
    closeContextMenu,
    closeReport,
    closeSettings,
    openSettings,
    openSettingsAt,
    overlays,
    toggleInfo,
  } from '$lib/overlays.svelte';
  import { openLookLive } from '$lib/look-live.svelte';
  import { startOnboarding } from '$lib/onboarding.svelte';
  import { cycleAbLoop, cycleLoop, player, setPicture } from '$lib/player.svelte';
  import { stepChapter } from '$lib/playback.svelte';
  import { backToStart } from '$lib/start-screen.svelte';
  import { share } from '$lib/sync/share.svelte';
  import { subs } from '$lib/subs.svelte';
  import { answerVpnAsk, net, torrentPositions, watchedFiles } from '$lib/torrent.svelte';
  import { openInNewWindow } from '$lib/new-window.svelte';
  import { addLink, pickForQueue } from '$lib/queue-mix.svelte';
  import { popupMenu } from '$lib/popup-menu.svelte';
  import { selectTrack } from '$lib/tracks.svelte';

  /// What the context menu cannot do by itself, for whichever of the two menus shows it.
  const ctxActions: MenuActions = {
      openFile: () => void openFileDialog(),
      openLink: () => void openLinkDialog(),
      addToQueue: () => void pickForQueue(),
      newWindow: () => void openInNewWindow(),
      backToStart: () => void backToStart(),
      toggleInfo: () => toggleInfo(player.hasFile),
      openSettings: () => openSettings(),
      openAbout: () => openSettingsAt('about'),
      openRoom: () => (overlays.room = true),
      toggleFullscreen: () => void toggleFullscreen(),
      cycleLoop,
      cycleAbLoop,
      jumpChapter: stepChapter,
      setPicture,
    };
</script>

{#if overlays.ctxAt}
  <!-- The same rows either way (ContextRows); popup-menu.svelte.ts says which. -->
  {#if popupMenu.on}
    <PopupContextMenu at={overlays.ctxAt} fullscreen={chrome.fullscreen} close={(reason) => closeContextMenu(reason ?? 'row chosen')} actions={ctxActions} />
  {:else}
    <ContextMenu at={overlays.ctxAt} fullscreen={chrome.fullscreen} close={() => closeContextMenu('row chosen')} actions={ctxActions} />
  {/if}
{/if}

{#if whatsNew.open && whatsNew.version}
  <WhatsNewDialog version={whatsNew.version} notes={whatsNew.notes} onclose={closeWhatsNew} />
{/if}

{#if announce.post}
  <PostDialog shown={announce.post} />
{/if}

{#if castLink.open}
  <CastLinkDialog />
{/if}

{#if diag.open}
  <DiagnosisDialog
    device={diag.device}
    lines={diag.lines}
    busy={diag.busy}
    onclose={() => (diag.open = false)}
    onCopy={(device) => void copyDiagnosis(device)}
  />
{/if}

{#if opening.linkOpen}
  <LinkDialog
    link={opening.box}
    ytdlpBusy={opening.ytdlpBusy}
    ytdlpPct={opening.ytdlpPct}
    feedBusy={opening.feedBusy}
    onclose={closeLinkBox}
    onCancel={cancelOpening}
    onSubmit={(url) => submitLink(url)}
    onAdd={player.hasFile ? addLink : null}
    onForget={(url) => dropLink(url)}
    onPickTorrentFile={pickTorrentFile}
    onFixYtdlp={fixYtdlp}
  />
{/if}

{#if opening.updateFor}
  {@const known = opening.updateFor}
  <TorrentUpdateDialog
    {known}
    suggested={opening.updateSuggested}
    feedItem={opening.updateFeedItem}
    note={opening.updateNote}
    busy={opening.updateBusy}
    error={opening.updateError}
    value={opening.updateValue}
    onValue={(v) => (opening.updateValue = v)}
    onclose={() => { if (!opening.updateBusy) opening.updateFor = null; }}
    onSubmit={() => void submitUpdate()}
    onOpenAsNew={(magnet) => { opening.updateFor = null; void openTorrent(magnet); }}
  />
{/if}

<!-- Picking a release resolves it into an ordinary torrent, whose own file picker may follow. -->
{#if opening.feedPick}
  {@const pick = opening.feedPick}
  <FeedPickDialog
    feed={pick.feed}
    items={pick.items}
    onclose={() => (opening.feedPick = null)}
    onPick={(item) => void pickFeedItem(pick.url, item)}
  />
{/if}

{#if opening.pick}
  {@const info = opening.pick}
  <TorrentPickDialog
    {info}
    positions={torrentPositions(info.info_hash)}
    finished={watchedFiles(info.info_hash)}
    onclose={() => (opening.pick = null)}
    onPick={(i, file) => void playTorrentFile(i, file)}
  />
{/if}

<!-- Below everything a chosen release raises: `playRelease` shuts this before handing the magnet over. -->
{#if catalog.open}
  <CatalogDialog
    onclose={closeCatalog}
    onSettings={() => {
      closeCatalog();
      openSettingsAt('torrents');
    }}
  />
{/if}

<!-- The catalog raised from a page of the plugin's (`fp.catalog.open`) stands in the section's place, not over it: two
     sheets of one shape would make going back look like leaving. The section's pages are kept (`pluginSection.stack`). -->
{#if pluginSection.open && !catalog.open}
  <PluginSection />
{/if}

{#if overlays.playlists}
  <PlaylistsDialog onclose={() => (overlays.playlists = false)} />
{/if}

{#if subs.open}
  <SubsDialog />
{/if}

{#if overlays.info}
  <MediaInfoDialog onclose={() => (overlays.info = false)} />
{/if}

{#if overlays.room}
  <RoomPanel onclose={() => (overlays.room = false)} />
{/if}

<!-- What the settings raise over themselves, drawn where the settings are: in the player's window after everything
     else, or inside the settings' own window (`SettingsHost`). -->
{#snippet settingsLayers()}
  <!-- Above the settings sheet, not instead of it: closing the notices gives the settings back (`closeTopmost`). -->
  {#if overlays.licenses}
    <LicensesDialog onclose={() => (overlays.licenses = false)} />
  {/if}

  {#if overlays.report}
    <ReportDialog onclose={closeReport} />
  {/if}

  <!-- A question about a plugin, asked from the settings: where the settings are. -->
  {#if plugins.ask && overlays.settings}
    {@render pluginQuestion(plugins.ask)}
  {:else if overlays.settings}
    {@render pluginFetching()}
  {/if}
{/snippet}

<!-- A plugin link's package on its way, or a catalog link's card being read: where its question was. -->
{#snippet pluginFetching()}
  {#if linkInstall.fetching !== null || linkInstall.reading}
    <PluginFetching host={linkInstall.fetching ?? ''} reading={linkInstall.reading} />
  {/if}
{/snippet}

<!-- A plugin's question. Made anew for each one (`#key`): a sheet kept from the last would keep its focused button, and
     an Enter or a Space meant for that answer would answer the next question. -->
{#snippet pluginQuestion(ask: NonNullable<typeof plugins.ask>)}
  {#key ask}
    {#if ask.kind === 'link' || ask.kind === 'notice' || ask.kind === 'dev'}
      <PluginLinkDialog {ask} onAnswer={answerPluginAsk} />
    {:else}
      <PluginAskDialog {ask} onAnswer={answerPluginAsk} />
    {/if}
  {/key}
{/snippet}

{#if overlays.settings}
  <SettingsHost onclose={closeSettings} layers={settingsLayers}>
  <SettingsDialog
    initialTab={overlays.settingsTab}
    onclose={closeSettings}
    onToggleSeeding={() => void toggleSeeding()}
    onTogglePortForward={() => void togglePortForward()}
    onSetProxy={(url) => void applyProxy(url)}
    onSetEncryption={(mode) => void applyEncryption(mode)}
    onSetRoute={(route) => void applyRoute(route)}
    onClearTorrentCache={() => void clearTorrentCache()}
    onLicenses={() => (overlays.licenses = true)}
    onReport={() => (overlays.report = true)}
    onOnboarding={(only) => {
      closeSettings();
      void startOnboarding(only);
    }}
    onLookLive={() => {
      closeSettings();
      void openLookLive();
    }}
  />
  </SettingsHost>
{/if}

<!-- Over the sheet, and under the questions below, which Escape (`closeTopmost`) takes first. -->
{#if !overlays.settingsApart}{@render settingsLayers()}{/if}

<!-- The room's film sent from player to player: the sender's question, or a guest's. -->
{#if share.dialog}
  <ShareDialog side={share.dialog} />
{/if}

<!-- "Convert for the TV?": raised by a cast that could not play the picture. -->
{#if cast.offer}
  <CastConvertDialog
    device={cast.offer.device.name}
    reason={cast.offer.reason}
    subtitles={player.subTracks.some((track) => track.selected || track.secondary)}
    ownAudio={player.audioTracks.some((track) => track.selected && track.external) ? player.audioTracks.filter((track) => !track.external) : []}
    onPickAudio={(track) => selectTrack('audio', track)}
    kind={convertKind(cast.offer.signature)}
    onAnswer={(convert, remember) => (convert ? void acceptConversion(remember) : declineConversion())}
  />
{/if}

<!-- A plugin asks to reach an address the viewer gave it, from its section. -->
{#if plugins.ask && !overlays.settings}
  {@render pluginQuestion(plugins.ask)}
{:else if !plugins.ask && !overlays.settings}
  {@render pluginFetching()}
{/if}

<!-- An open *waits on* this one: `addTorrent` holds the resolve until it is answered. Painted last because Escape
     (`closeTopmost`) answers it first. -->
{#if net.ask}
  <VpnRouteDialog
    via={net.ask.via}
    direct={net.ask.direct}
    onAnswer={(choice, remember) => void answerVpnAsk(choice, remember)}
  />
{/if}

