<script lang="ts">
  /// The television picker: one row per set, merged by IP address. Discovery runs only while this panel is up, so
  /// nothing multicasts at startup and the app does not ask for Local Network permission before anyone has asked to
  /// cast.
  import {
    airplaySummary,
    cast,
    castCurrentFile,
    castOverAirPlay,
    castStateLabel,
    deviceKind,
    deviceProfile,
    deviceSummary,
    disconnectCast,
    pinnedUnavailable,
    plannedTransport,
    setDeviceTransport,
    startCastDiscovery,
    stopCastDiscovery,
    type TvDevice,
  } from '$lib/cast.svelte';
  import {
    airplayMode,
    airplayRefusals,
    forgetRefusals,
    setAirPlayMode,
    type AirPlayMode,
    type PictureKind,
  } from '$lib/airplay-choice';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import Parts from './Parts.svelte';
  import { IS_MAC } from '$lib/platform';
  import CastIcon from './CastIcon.svelte';
  import Glyph from './start/Glyph.svelte';
  import MenuBack from './MenuBack.svelte';
  import MenuBody from './MenuBody.svelte';

  interface Props {
    close: () => void;
    /// Which row is running a check. The report is a dialog the page owns.
    diagBusy: string | null;
    onDiagnose: (device: TvDevice) => void;
  }

  let { close, diagBusy, onDiagnose }: Props = $props();

  /// The search has been going long enough to say something about it. At six seconds the system's Local Network
  /// prompt is usually still on screen on macOS, so what it says is no verdict.
  let castSearchLong = $state(false);
  /// Which device row has its profile expanded, one at a time.
  let tvSettingsFor = $state<string | null>(null);

  $effect(() => {
    if (cast.active) return;
    startCastDiscovery();
    castSearchLong = false;
    tvSettingsFor = null;
    const timer = setTimeout(() => (castSearchLong = true), 6000);
    return () => {
      clearTimeout(timer);
      stopCastDiscovery();
    };
  });

  /// Read again when what they depend on is changed by hand (the revisions).
  function summaryOf(device: Parameters<typeof deviceSummary>[0]): string[] {
    void cast.profileRevision;
    return deviceSummary(device);
  }

  function airplayLine(): string[] {
    void cast.airplayRevision;
    return airplaySummary();
  }
</script>

<div class="menu castmenu">
  <MenuBody>
    <MenuBack />
    <div class="menu-title">{t('cast.title')}</div>
    {#if cast.active}
      <div class="cast-current">
        {#if cast.kind}<CastIcon kind={cast.kind} size={26} />{/if}
        <span class="cast-text">
          <span class="cast-name">{cast.deviceName}</span>
          <span class="cast-state">{castStateLabel()}</span>
        </span>
      </div>
      <button
        class="menu-item"
        onclick={() => {
          close();
          void disconnectCast();
        }}
      >
        {t('cast.disconnect')}
      </button>
    {:else}
      {#each cast.tvs as device (device.key)}
        <!-- One row per television, however many protocols reach it. The second line states the consequence for the open
             file; the protocol names are behind the gear. -->
        <div class="tv-row">
          <button
            class="menu-item cast-device"
            onclick={() => {
              close();
              void castCurrentFile(device);
            }}
          >
            <CastIcon kind={deviceKind(device)} />
            <span class="cast-text">
              <span class="cast-name">{device.name}</span>
              <span class="cast-model">
                <Parts line={summaryOf(device)} />
              </span>
            </span>
          </button>
          {#if cast.dlnaSweeping && !device.dlna}
            <div
              class="tv-sweep"
              data-tip={t('cast.looking_for_transports')}
              aria-label={t('cast.looking_for_transports')}
            ><span class="tv-sweep-ring" {@attach spin}></span></div>
          {:else}
            <!-- On every row: the device check is behind it. The transport choice is only for a set both reach. -->
            <button
              class="tv-gear"
              class:open={tvSettingsFor === device.key}
              aria-label={t('cast.transport_settings')}
              data-tip={t('cast.transport_settings')}
              onclick={() =>
                (tvSettingsFor = tvSettingsFor === device.key ? null : device.key)}
            >
              <Glyph name="sliders" size={15} />
            </button>
          {/if}
        </div>
        {#if tvSettingsFor === device.key}
          <!-- In place rather than in a second floating panel, which would need the submenu's hover bridge, click guards
               and drill-down. -->
          <div class="tv-settings">
            <!-- The choice with its explanation under it, then the way out when the choice is not the problem. -->
            {#if device.cast && device.dlna}
            <div class="tv-block">
              <div class="tv-settings-label">{t('cast.transport')}</div>
              <div class="segmented">
                {#each [['auto', t('cast.transport_auto')], ['dlna', t('cast.transport_dlna')], ['cast', t('cast.transport_cast')]] as [value, label] (value)}
                  <button
                    class="segopt"
                    class:sel={(cast.profileRevision, deviceProfile(device).transport === value)}
                    onclick={() => setDeviceTransport(device, value as 'auto' | 'cast' | 'dlna')}
                  >
                    {label}
                  </button>
                {/each}
              </div>
              <div class="tv-settings-hint">
                {#if pinnedUnavailable(device)}
                  {t('cast.transport_unavailable')}
                {:else if deviceProfile(device).transport === 'auto'}
                  {plannedTransport(device) === 'dlna'
                    ? t('cast.transport_auto_dlna')
                    : t('cast.transport_auto_cast')}
                {/if}
              </div>
            </div>
            {/if}
            <!-- The question says what the button is for. -->
            <div class="tv-block tv-trouble">
              <span class="tv-trouble-q">{t('cast.trouble')}</span>
              <button
                class="tv-check"
                disabled={diagBusy === device.key}
                onclick={() => onDiagnose(device)}
              >
                {diagBusy === device.key ? t('cast.diagnosing') : t('cast.diagnose')}
              </button>
            </div>
          </div>
        {/if}
      {:else}
        <!-- **Never a verdict while the search is still running**: a permission prompt may be on screen, and an allowed
             one is picked up without reopening the panel. -->
        <div class="cast-empty">
          <span class="cast-spin" {@attach spin}></span>
          {castSearchLong ? t('cast.still_looking') : t('cast.searching')}
        </div>
      {/each}
      {#if IS_MAC && cast.airplayRoutes}
        <!-- AirPlay is one row: macOS lists its receivers only in its own picker, which this opens. Anchored to the bar's
             button, not to the row: the system puts the list below its anchor when the screen has room, and from a row it
             would cover the seekbar. The rectangles are read before the panel closes. -->
        <div class="tv-row">
          <button
            class="menu-item cast-device"
            onclick={(e) => {
              const button = document.querySelector('[data-cast-anchor]');
              const b = button?.getBoundingClientRect();
              const r = b && b.width > 0 ? b : e.currentTarget.getBoundingClientRect();
              close();
              void castOverAirPlay({ x: r.left, y: r.top, w: r.width, h: r.height });
            }}
          >
            <CastIcon kind="airplay" />
            <span class="cast-text">
              <span class="cast-name">{t('cast.airplay_row')}</span>
              <span class="cast-model"><Parts line={airplayLine()} /></span>
            </span>
          </button>
          <button
            class="tv-gear"
            class:open={tvSettingsFor === 'airplay'}
            aria-label={t('cast.airplay_settings')}
            data-tip={t('cast.airplay_settings')}
            onclick={() => (tvSettingsFor = tvSettingsFor === 'airplay' ? null : 'airplay')}
          >
            <Glyph name="sliders" size={15} />
          </button>
        </div>
        {#if tvSettingsFor === 'airplay'}
          <!-- One setting for every AirPlay receiver, since one is chosen in the system's list; what each has been found
               to refuse is under it, by the name it announces. -->
          {@const mode = (cast.airplayRevision, airplayMode())}
          {@const known = (cast.airplayRevision, Object.entries(airplayRefusals()))}
          <div class="tv-settings">
            <div class="tv-block">
              <div class="tv-settings-label">{t('cast.transport')}</div>
              <div class="segmented">
                {#each [['auto', t('cast.airplay_mode_auto')], ['tracks', t('cast.airplay_mode_tracks')], ['original', t('cast.airplay_mode_original')]] as [value, label] (value)}
                  <button
                    class="segopt"
                    class:sel={mode === value}
                    onclick={() => {
                      setAirPlayMode(value as AirPlayMode);
                      cast.airplayRevision++;
                    }}
                  >
                    {label}
                  </button>
                {/each}
              </div>
              <div class="tv-settings-hint">
                {mode === 'tracks'
                  ? t('cast.airplay_mode_tracks_hint')
                  : mode === 'original'
                    ? t('cast.airplay_mode_original_hint')
                    : t('cast.airplay_mode_auto_hint')}
              </div>
            </div>
            {#each known as [name, kinds] (name)}
              <div class="tv-block tv-trouble">
                <span class="tv-trouble-q">
                  {t('cast.airplay_known', {
                    name,
                    what: (['sd', 'uhd', 'hdr'] as PictureKind[])
                      .filter((k) => kinds[k])
                      .map((k) => t(`cast.airplay_kind_${k}`))
                      .join(', '),
                  })}
                </span>
                <button
                  class="tv-check"
                  onclick={() => {
                    forgetRefusals(name);
                    cast.airplayRevision++;
                  }}
                >
                  {t('cast.airplay_forget')}
                </button>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
      <!-- Three ages of the same panel: the platform's permission warning, so the prompt is expected; what to do about
           it, once the search has run a while with nothing; and only after discovery has been rebuilt a few times, by
           when a granted prompt would have taken effect, the reasons a television is invisible. -->
      <div class="cast-hint">
        {#if cast.tvs.length}
          {IS_MAC ? t('cast.perm_warn_mac') : t('cast.firewall_warn')}
        {:else if cast.rebuilds >= 2}
          {t('cast.empty_hint')}
        {:else if castSearchLong}
          {IS_MAC ? t('cast.perm_wait_mac') : t('cast.perm_wait_win')}
        {:else}
          {IS_MAC ? t('cast.perm_warn_mac') : t('cast.firewall_warn')}
        {/if}
      </div>
    {/if}
  </MenuBody>
</div>

<style>
  .cast-model {
    font-size: 12.5px;
    color: var(--fg3);
  }

  .tv-row {
    display: flex;
    align-items: stretch;
  }

  .tv-row .cast-text,
  .tv-row .cast-name,
  .tv-row .cast-model {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Same footprint as the gear, so nothing shifts when one replaces the other. */
  .tv-sweep {
    display: flex;
    align-items: center;
    align-self: center;
    width: 39px;
    height: 15px;
    justify-content: center;
  }

  .tv-sweep-ring {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid var(--line-hi);
    border-top-color: var(--fg);
  }

  .tv-gear {
    display: flex;
    align-items: center;
    padding: 0 12px;
    background: none;
    border: none;
    cursor: pointer;
    /* Three strengths in color, never opacity: a thin glyph re-rasterizes when it leaves full opacity, a visible
       twitch. */
    color: var(--fg3);
  }

  .tv-row:hover .tv-gear {
    color: var(--fg2);
  }

  /* Not `.btn-outline`, which here would read as the panel's main action. */
  .tv-check {
    flex: none;
    background: transparent;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    padding: 3px 10px;
    color: var(--fg);
    font-size: 12.5px;
    cursor: pointer;
  }

  .tv-check:hover:not(:disabled) {
    background: var(--card-hi);
    border-color: rgba(255, 255, 255, 0.3);
    color: var(--fg);
  }

  .tv-check:disabled {
    color: var(--fg3);
    cursor: default;
  }

  .cast-current {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 14px 8px;
    /* Explicit: a bare div inherits the document's default (black), not the menu's text color. */
    color: var(--fg);
  }

  .cast-name {
    font-size: 13.5px;
    font-weight: 500;
  }

  .cast-state {
    font-size: 12.5px;
    color: var(--fg3);
  }

  .cast-spin {
    /* Centered by the row's `align-items`: `vertical-align` needs a line box, which Skathi does not have. The margin
       takes in the space after the spinner, which a flex row drops. */
    flex: none;
    width: 11px;
    height: 11px;
    margin-right: 10px;
    border-radius: 50%;
    border: 2px solid var(--line-hi);
    border-top-color: var(--fg);
  }

  .cast-empty {
    display: flex;
    align-items: center;
    padding: 10px 14px;
    font-size: 12.5px;
    color: var(--fg3);
  }

  /* Takes the panel's width rather than proposing one: a panel is as wide as its longest row, and a paragraph's
     longest row is the whole of it on one line (css.md). */
  .tv-settings {
    contain: inline-size;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 4px 14px 12px;
    color: var(--fg);
  }

  .tv-settings-label {
    font-size: 12.5px;
    color: var(--fg3);
  }

  .tv-settings-hint {
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--fg3);
    /* As `.cast-hint`: without a width of its own its line count follows the layout pass, and the panel jumped by a
       line under the pointer (css.md). */
    max-width: 300px;
  }

  .tv-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* Two classes, to win over `.tv-block`'s column whatever the source order. */
  .tv-block.tv-trouble {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }

  /* A set one protocol reaches has no choice above the check, and so nothing for a hairline to separate. */
  .tv-block.tv-trouble:first-child {
    padding-top: 0;
    border-top: none;
  }

  .tv-trouble-q {
    font-size: 12.5px;
    color: var(--fg3);
    max-width: 210px;
  }

  /* Two classes, to win over `.menu-item`'s `display: block`. */
  .menu-item.cast-device {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  /* `min-width: 0` lets the two ellipsize instead of widening the row (css.md). */
  .cast-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
  }

  /* Without `min-width: 0` a long consequence line widens the row, and the panel gets a horizontal scrollbar. */
  .tv-row > .menu-item.cast-device {
    flex: 1;
    min-width: 0;
  }

  /* Outweighs the container's own hover: `.tv-row:hover .tv-gear` wins over a bare `.tv-gear:hover`. */
  .tv-row:hover .tv-gear:hover,
  .tv-gear.open {
    color: var(--fg);
  }
  .menu.castmenu {
    min-width: 340px;
    --menu-cap: 380px;
  }
</style>
