<script lang="ts">
  import { torrentDir as torrentDirHost } from '$host/torrents';

  import { t } from '$lib/i18n.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import SetField from '$lib/components/settings/SetField.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import {
    net,
    refreshNet,
    refreshPortStatus,
    sameRoute,
    setVpnAsk,
    torrent,
    torrentPrefs,
    type Encryption,
    type Route,
  } from '$lib/torrent.svelte';
  import { isGuestWindow } from '$lib/new-window.svelte';
  import { pickTorrentDir, resetTorrentDir } from '$lib/open.svelte';
  import { proxyLooksValid } from '$lib/source';
  import {
    DEFAULT_TMDB,
    INDEXER_EXAMPLE,
    catalog,
    indexerApiKey,
    indexerUrl,
    setCatalogEnabled,
    setIndexerApiKey,
    setIndexerUrl,
    setTmdbUrl,
    tmdbUrl,
  } from '$lib/catalog.svelte';

  interface Props {
    /// The page's, because they act on the torrent session and its data, not on a setting.
    onToggleSeeding: () => void;
    onTogglePortForward: () => void;
    onSetProxy: (url: string) => void;
    onSetEncryption: (mode: Encryption) => void;
    onSetRoute: (route: Route) => void;
    onClearTorrentCache: () => void;
    /// The proxy field's text. The dialog's: an address that cannot work is kept in the field and not
    /// applied (`saveProxy`), and has to be there after a visit to another tab.
    proxyVal: string;
    /// Where torrents are written and whether that is the default, as last read: the dialog's, so a second
    /// visit shows the last answer while it asks again.
    torrentDir: string | null;
    torrentDirDefault: boolean;
  }

  let {
    onToggleSeeding,
    onTogglePortForward,
    onSetProxy,
    onSetEncryption,
    onSetRoute,
    onClearTorrentCache,
    proxyVal = $bindable(),
    torrentDir = $bindable(),
    torrentDirDefault = $bindable(),
  }: Props = $props();

  // ---- Torrents ----
  /// In the order they escalate.
  const ENCRYPTION_MODES: readonly {
    id: Encryption;
    label: 'torrent.enc_off' | 'torrent.enc_on' | 'torrent.enc_only';
  }[] = [
    { id: 'off', label: 'torrent.enc_off' },
    { id: 'on', label: 'torrent.enc_on' },
    { id: 'only', label: 'torrent.enc_only' },
  ];

  // Written on leaving rather than on every keystroke: applying it tears the session down.
  const proxyOk = $derived(proxyLooksValid(proxyVal));

  function saveProxy(next: string) {
    const url = next.trim();
    proxyVal = url;
    // A shape that cannot work is not applied: losing a working proxy over a typo in progress is worse
    // than waiting for the address to be finished.
    if (proxyLooksValid(url)) onSetProxy(url);
  }

  // ---- The catalog ----
  // The field shows what will be used rather than what was typed: an empty entry falls back to the
  // default, and turning the feature off is the switch's.
  let indexerVal = $state(indexerUrl());
  let indexerKeyVal = $state(indexerApiKey());
  let tmdbVal = $state(tmdbUrl());

  function saveIndexer(next: string) {
    setIndexerUrl(next);
    indexerVal = indexerUrl();
  }

  function saveIndexerKey(next: string) {
    setIndexerApiKey(next);
    indexerKeyVal = indexerApiKey();
  }

  function saveTmdb(next: string) {
    setTmdbUrl(next);
    tmdbVal = tmdbUrl();
  }


  /// Asked when this tab comes up, which is when it is mounted: it is an SSDP search plus a SOAP round trip,
  /// and the answer changes (a mapping appears once the first torrent builds the session).
  $effect(() => {
    void refreshPortStatus();
    void readTorrentDir();
    void refreshNet();
  });

  /// Where torrents are written. Read from the host: the preference lives beside the data, so that a command
  /// arriving before this dialog has been opened still puts files in the right place.
  async function readTorrentDir() {
    const answer = await torrentDirHost<[string, boolean]>().catch(() => null);
    if (!answer) return;
    // One at a time rather than destructured, which `check-runes` does not see as a write.
    torrentDir = answer[0];
    torrentDirDefault = answer[1];
  }

  /// What the session is built with: a one-run answer to the VPN question wins over the setting.
  const routeNow = $derived<Route>(net.runRoute ?? torrentPrefs.route);

  /// A named interface that is not there right now (unplugged, a VPN that is off). Still listed and selected:
  /// dropping it would change where traffic goes behind the viewer's back.
  const missingIface = $derived.by(() => {
    const r = routeNow;
    if (r.kind !== 'iface' || !net.view) return null;
    return net.view.interfaces.some((i) => i.name === r.name) ? null : r.name;
  });

  /// The swarm sees this machine's own address.
  const exposed = $derived.by(() => {
    const r = routeNow;
    if (r.kind === 'direct') return true;
    if (r.kind !== 'iface') return false;
    const iface = net.view?.interfaces.find((i) => i.name === r.name);
    return !!iface && !iface.vpn;
  });

  function ifaceLabel(name: string | null): string {
    if (!name) return '';
    return net.view?.interfaces.find((i) => i.name === name)?.label ?? name;
  }

  /// Where the system would send the swarm right now, as the system answers (`default_route_iface`).
  const routeLine = $derived.by(() => {
    const v = net.view;
    if (!v?.via) return null;
    return v.via_vpn
      ? t('torrent.route_via_vpn', { name: ifaceLabel(v.via) })
      : t('torrent.route_via_direct', { name: ifaceLabel(v.via) });
  });

  /// The sentence under the switch; none while it is off.
  const portLine = $derived.by(() => {
    if (!torrentPrefs.portForward) return null;
    if (torrent.portChecking) return t('torrent.port_checking');
    const s = torrent.portStatus;
    if (!s) return null;
    if (s.state === 'mapped') {
      return t('torrent.port_mapped', { port: s.port, detail: s.detail ?? '' });
    }
    if (s.state === 'unmapped') return t('torrent.port_unmapped', { port: s.port });
    if (s.state === 'no_router') return t('torrent.port_no_router');
    return t('torrent.port_no_session');
  });
</script>

<div class="set-group">{t('sec.catalog')}</div>
<div class="set-panel">
  <!-- On by default, with a switch: this is the only surface that tells a third party what somebody is
       looking for, rather than acting on a file they already hold. -->
  <SwitchRow
    id="catalog.setting"
    hint={t('catalog.setting_hint')}
    on={catalog.enabled}
    onclick={() => setCatalogEnabled(!catalog.enabled)}
  />

  {#if catalog.enabled}
    <!-- The metadata service first: without it the panel has no pictures. -->
    <SettingRow id="catalog.tmdb_label" hint={t('catalog.tmdb_hint')}>
      <SetField
        value={tmdbVal}
        placeholder={DEFAULT_TMDB}
        label={t('catalog.tmdb_label')}
        onsave={saveTmdb}
      />
    </SettingRow>

    <SettingRow id="catalog.indexer_label" hint={t('catalog.indexer_hint')}>
      <div class="indexer">
      <!-- The placeholder is what is used when nothing is set, the service's suggestion, or else the shape of
           the address to paste. -->
      <SetField
        value={indexerVal}
        placeholder={catalog.suggested || INDEXER_EXAMPLE}
        label={t('catalog.indexer_label')}
        onsave={saveIndexer}
      />
      <!-- Its own field because both servers show the two in different places. A key left inside the pasted
           address works as well. -->
      <SetField
        value={indexerKeyVal}
        placeholder={t('catalog.indexer_key')}
        label={t('catalog.indexer_key')}
        onsave={saveIndexerKey}
      />
      </div>
    </SettingRow>
  {/if}
</div>

<div class="set-group">{t('sec.network')}</div>
<div class="set-panel">

  <SwitchRow
    id="torrent.seed"
    hint={t('torrent.seed_hint')}
    on={torrentPrefs.seeding}
    onclick={onToggleSeeding}
  />

  <!-- "On" prefers MSE and redials in the clear for a peer that will not do it, so nobody should have to find
       this setting. "Only" is for a network that cuts the plaintext handshake, and is usable: a public
       swarm still streamed 2.2 MB/s from 24 peers. -->
  <SettingRow id="torrent.enc" hint={t('torrent.enc_hint')}>
    <div class="segmented">
      {#each ENCRYPTION_MODES as mode (mode.id)}
        <button
          class="segopt"
          class:sel={torrentPrefs.encryption === mode.id}
          onclick={() => onSetEncryption(mode.id)}
        >
          {t(mode.label)}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- The one large lever on peer count: of ~30 addresses an announce returned, 20 to 22 never answered a SYN,
       peers behind NAT that can only dial us. With a status line, because "on" and "working" differ: a router
       with UPnP disabled swallows the request in silence. -->
  <SwitchRow
    id="torrent.port"
    hint={t('torrent.port_hint')}
    on={torrentPrefs.portForward}
    onclick={onTogglePortForward}
  >
    {#snippet more()}
        {#if portLine}
          <div class="setting-hint port-state" class:ok={torrent.portStatus?.state === 'mapped'}>
            {portLine}
          </div>
        {/if}
    {/snippet}
  </SwitchRow>

  <!-- Which way out the swarm takes. A list, because "past the VPN" is not always one interface. The line above
       it says where the traffic goes right now, as the system answers. -->
  <SettingRow id="torrent.route" hint={t('torrent.route_hint')} top>
    {#snippet more()}
      {#if routeLine}
        <div class="setting-hint">{routeLine}</div>
      {/if}
      {#if net.runRoute}
        <div class="setting-hint">{t('torrent.route_this_run')}</div>
      {/if}
      {#if exposed}
        <div class="link-error">{t('torrent.route_exposed')}</div>
      {/if}
    {/snippet}
    <div class="segmented vertical set-field">
      <button
        class="segopt"
        class:sel={routeNow.kind === 'auto'}
        onclick={() => onSetRoute({ kind: 'auto' })}
      >
        {t('torrent.route_auto')}
      </button>
      <button
        class="segopt"
        class:sel={routeNow.kind === 'direct'}
        disabled={!!net.view && !net.view.direct && routeNow.kind !== 'direct'}
        onclick={() => onSetRoute({ kind: 'direct' })}
      >
        {net.view?.direct
          ? t('torrent.route_direct_now', { name: ifaceLabel(net.view.direct) })
          : t('torrent.route_direct')}
      </button>
      {#each net.view?.interfaces ?? [] as iface (iface.name)}
        {@const route = { kind: 'iface', name: iface.name } as const}
        <button
          class="segopt"
          class:sel={sameRoute(routeNow, route)}
          onclick={() => onSetRoute(route)}
        >
          <Parts
            line={[
              `${iface.label}${iface.label !== iface.name ? ` (${iface.name})` : ''}`,
              iface.addr,
              iface.vpn ? t('torrent.route_vpn_tag') : null,
            ]}
            wrap
          />
        </button>
      {/each}
      {#if missingIface}
        <button class="segopt sel" disabled>
          {t('torrent.route_missing_row', { name: missingIface })}
        </button>
      {/if}
    </div>
  </SettingRow>

  <!-- "Remember" in the dialog that asks is the only other way to turn it off, and there has to be a way
       back. -->
  <SwitchRow
    id="torrent.vpn_ask_setting"
    hint={t('torrent.vpn_ask_setting_hint')}
    on={torrentPrefs.vpnAsk}
    onclick={() => setVpnAsk(!torrentPrefs.vpnAsk)}
  />

  <!-- The hint says what the proxy does not cover: the DHT and the UDP trackers keep their own sockets, and
       BitTorrent inside a SOCKS5 tunnel is still plaintext to a network that filters on the protocol. -->
  <SettingRow id="torrent.proxy" hint={t('torrent.proxy_hint')}>
    {#snippet more()}
      <!-- Only the shape: librqbit takes SOCKS5 alone. Whether the proxy is running, the
           session answers by refusing to start. -->
      {#if !proxyOk}
        <div class="link-error">{t('torrent.proxy_bad')}</div>
      {/if}
    {/snippet}
    <SetField
      value={proxyVal}
      placeholder="socks5://127.0.0.1:1080"
      label={t('torrent.proxy')}
      onsave={saveProxy}
    />
  </SettingRow>
</div>

  <!-- A setting rather than a question at the first torrent: the player has to work with nothing configured.
       The default is a cache directory the system may empty, so its path is printed in full. -->
<div class="set-group">{t('sec.storage')}</div>
<div class="set-panel">
  <SettingRow id="torrent.dir" hint={t('torrent.dir_hint')}>
    {#snippet more()}
      {#if torrentDirDefault}
        <div class="setting-hint">{t('torrent.dir_default_note')}</div>
      {/if}
    {/snippet}
    {#snippet below()}
    <div class="torrent-dir">
      <span class="torrent-dir-path" title={torrentDir ?? ''}><bdi>{torrentDir ?? ''}</bdi></span>
      <!-- Both actions belong to the field. The reset is one word, or it would squeeze the path. -->
      {#if !torrentDirDefault && !isGuestWindow}
        <button
          class="torrent-dir-reset"
          onclick={async () => {
            await resetTorrentDir();
            await readTorrentDir();
          }}
        >
          {t('torrent.dir_reset')}
        </button>
      {/if}
      <!-- Not in a window opened by another: its torrents are in its own folder, and go with it. -->
      <button
        class="torrent-dir-pick"
        disabled={isGuestWindow}
        onclick={async () => {
          if (await pickTorrentDir()) await readTorrentDir();
        }}
      >
        {t('torrent.dir_change')}
      </button>
    </div>
    {/snippet}
  </SettingRow>

  <!-- Streaming a torrent writes the pieces to disk, into a directory the viewer never chose to fill. -->
  <SettingRow id="torrent.cache_clear" hint={t('torrent.cache_hint')}>
    <button class="btn-danger" aria-label={t('torrent.cache_clear')} onclick={onClearTorrentCache}>
      {t('set.clear_action')}
    </button>
  </SettingRow>
</div>

<style>
  .indexer {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* The look of `.link-input`, with the path's two actions inside it. */
  .torrent-dir {
    display: flex;
    align-items: center;
    /* The gap also falls between the two buttons, which read as one pair. */
    gap: 6px;
    padding: 4px 4px 4px 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
  }

  .torrent-dir-path {
    flex: 1;
    min-width: 0;
    /* The tail is cut, not the start: Skathi has no `direction`. The title has the whole path. */
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
  }

  /* Inner radius = outer minus the gap. */
  .torrent-dir-pick {
    flex: none;
    height: 28px;
    padding: 0 10px;
    border: none;
    border-radius: calc(var(--r1) - 4px);
    background: var(--fill);
    color: var(--fg);
    font-size: 13px;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .torrent-dir-pick:hover {
    background: var(--fill-hover);
    color: var(--fg);
  }

  /* No fill until the pointer arrives: one of the two chooses, the other undoes. */
  .torrent-dir-reset {
    flex: none;
    height: 28px;
    padding: 0 9px;
    border: none;
    border-radius: calc(var(--r1) - 4px);
    background: transparent;
    color: var(--fg2);
    font-size: 13px;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .torrent-dir-reset:hover {
    background: var(--hover);
    color: var(--fg);
  }

  /* The router has confirmed the mapping. */
  .port-state.ok {
    color: var(--ok);
  }
</style>
