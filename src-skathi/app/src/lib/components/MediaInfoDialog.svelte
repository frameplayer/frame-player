<script lang="ts">
  /// What the open file actually is: container, codecs, color, decoder, plus the swarm when the bytes arrive over
  /// BitTorrent. A live readout: `video-bitrate` is a rolling average of recent packets, absent for the first seconds
  /// and drifting afterwards. Mounted only while the panel is up, so the effect's lifetime is the panel's.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import {
    colorLine,
    isHdr,
    loadMediaInfo,
    overallBitrate,
    type MediaInfo,
  } from '$lib/mediainfo';
  import { showOsd } from '$lib/osd.svelte';
  import { plainLine } from '$lib/parts';
  import { player } from '$lib/player.svelte';
  import { stalls } from '$lib/stall.svelte';
  import { torrent } from '$lib/torrent.svelte';
  import { fmtFps, fmtRate, fmtSize, fmtSpeed } from '$lib/units';

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  let mediaInfo = $state<MediaInfo | null>(null);

  /// The largest desync seen since this file opened: a stall is a step in `avsync` that mpv works off over the next few
  /// seconds, so the current value is almost always back to nothing by the time it is read. Only as good as the panel's
  /// own uptime, unlike the drop counters, which are in `player`.
  let worstSync = $state(0);
  /// Refreshed with the readings, so "47 s ago" ticks with them.
  let now = $state(Date.now());

  $effect(() => {
    void refreshInfo();
    const timer = setInterval(() => void refreshInfo(), 1000);
    return () => clearInterval(timer);
  });

  // The peak belongs to one file.
  $effect(() => {
    void player.filePath;
    worstSync = 0;
  });

  async function refreshInfo() {
    if (!player.hasFile) {
      mediaInfo = null;
      return;
    }
    const info = await loadMediaInfo().catch(() => null);
    mediaInfo = info;
    now = Date.now();

    const avsync = info?.playback.avsync;
    if (avsync !== null && avsync !== undefined) worstSync = Math.max(worstSync, Math.abs(avsync));
  }

  /// The last time this process was stopped, and the worst it has been. "Nothing" is said out loud: a quiet watchdog
  /// beside a drop counter that moved points at mpv rather than at the machine.
  function stallLine(): Value {
    if (!stalls.last) return t('info.stall_none');
    const secs = Math.max(0, Math.round((now - stalls.last.at) / 1000));
    return [t('info.stall_last', { ms: stalls.last.ms, secs }), t('info.max_ms', { max: stalls.worst })];
  }

  /// A drop counter and, when something has actually been lost, how long ago.
  function counter(drops: { count: number; last: { delta: number; at: number } | null }): Value {
    if (!drops.last) return String(drops.count);
    const secs = Math.max(0, Math.round((now - drops.last.at) / 1000));
    return [String(drops.count), t('info.moved', { delta: drops.last.delta, secs })];
  }
  /// A value is one string, or the parts of a line (`Parts`; joined as text for the clipboard).
  type Value = string | string[];
  interface Section {
    title: string;
    rows: [label: string, value: Value][];
  }

  /// Half of these properties are absent depending on the container, the codec and how long the file has been playing:
  /// such a row is dropped, and a section without rows with it.
  function section(title: string, rows: [string, Value | null | undefined][]): Section {
    return { title, rows: rows.filter((r): r is [string, Value] => !!r[1] && r[1].length > 0) };
  }

  const sections = $derived.by((): Section[] => {
    const info = mediaInfo;
    if (!info) return [];
    const overall = overallBitrate(info);
    const ts = torrent.status && torrent.status.state !== 'gone' ? torrent.status : null;
    return [
      section(t('info.file'), [
        [t('info.name'), player.filename],
        [t('info.container'), info.container?.toUpperCase()],
        [t('info.size'), info.size ? fmtSize(info.size) : null],
        [t('info.duration'), info.duration ? formatTime(info.duration) : null],
        [t('info.overall'), overall ? fmtRate(overall) : null],
      ]),
      section(t('info.video'), [
        [t('info.codec'), info.video.codec],
        [t('info.resolution'), info.video.width && info.video.height ? `${info.video.width} × ${info.video.height}` : null],
        [t('info.fps_label'), info.video.fps ? fmtFps(info.video.fps) : null],
        [t('info.bitrate'), info.video.bitrate ? fmtRate(info.video.bitrate) : null],
        [t('info.pixfmt'), info.video.pixelFormat],
        [isHdr(info.video) ? t('info.hdr') : t('info.color'), colorLine(info.video)],
        [t('info.peak'), info.video.maxLuma ? t('info.nits', { value: Math.round(info.video.maxLuma) }) : null],
        [
          t('info.decoding'),
          info.video.hwdec === 'no'
            ? t('info.decode_sw')
            : info.video.hwdec
              ? t('info.decode_hw', { name: info.video.hwdec })
              : null,
        ],
      ]),
      section(t('info.audio'), [
        [t('info.codec'), info.audio.codec],
        [t('info.lang'), info.audio.lang],
        [t('info.channels'), info.audio.channels],
        [t('info.samplerate'), info.audio.sampleRate ? t('info.khz', { value: info.audio.sampleRate / 1000 }) : null],
        [t('info.bitrate'), info.audio.bitrate ? fmtRate(info.audio.bitrate) : null],
      ]),
      section(t('info.playback'), [
        [
          t('info.avsync'),
          info.playback.avsync === null
            ? null
            : [
                t('info.seconds', { value: info.playback.avsync.toFixed(3) }),
                t('info.max_s', { max: worstSync.toFixed(3) }),
              ],
        ],
        [t('info.fps_actual'), info.playback.fpsActual ? fmtFps(info.playback.fpsActual) : null],
        [t('info.drop_decoder'), counter(player.dropDecoder)],
        [t('info.drop_vo'), counter(player.dropVo)],
        // Read with the two rows above: which of them moved at the same moment is the diagnosis.
        [t('info.stalls'), stallLine()],
        [
          t('info.cache_ahead'),
          info.playback.cacheAhead === null ? null : t('info.seconds', { value: Math.round(info.playback.cacheAhead) }),
        ],
      ]),
      section(t('torrent.info'), [
        [t('torrent.info_peers'), ts && String(ts.peers)],
        [t('torrent.info_speed'), ts && fmtSpeed(ts.down_bps)],
        [t('torrent.info_downloaded'), ts?.file_size ? `${fmtSize(ts.file_done)} / ${fmtSize(ts.file_size)}` : null],
      ]),
    ].filter((s) => s.rows.length);
  });

  /// The panel as plain text: the rows the viewer is looking at, in their language.
  async function copyInfo() {
    const text = sections
      .map((s) => [s.title, ...s.rows.map(([label, value]) => `${label}: ${typeof value === 'string' ? value : plainLine(value)}`)].join('\n'))
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      showOsd(t('info.copied'));
    } catch (e) {
      console.warn('clipboard write failed:', e);
      showOsd(t('info.copy_failed'));
    }
  }
</script>

<Dialog title={t('info.title')} scrollable {onclose}>
  <!-- Selectable, unlike the rest of the interface: codec and file names are what people copy out of here. -->
  <div class="info-body" data-selectable>
    {#each sections as s (s.title)}
      <div class="info-section">{s.title}</div>
      <div class="card-list">
        {#each s.rows as [label, value] (label)}
          <div class="info-row">
            <span class="info-label">{label}</span>
            <span class="info-value">{#if typeof value === 'string'}{value}{:else}<Parts line={value} wrap />{/if}</span>
          </div>
        {/each}
      </div>
    {/each}
  </div>
  {#snippet footer()}
    <span class="dlg-space"></span>
    <button class="btn-fill info-copy" disabled={!sections.length} onclick={() => void copyInfo()}>
      <Glyph name="copy" />{t('info.copy')}
    </button>
  {/snippet}
</Dialog>

<style>
  .info-body {
    user-select: text;
    -webkit-user-select: text;
  }

  button.info-copy {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .info-section {
    margin: 14px 2px 5px;
    color: var(--fg3);
    font-size: 13px;
    font-weight: 500;
  }

  .info-section:first-child {
    margin-top: 0;
  }

  .info-row {
    display: flex;
    gap: 16px;
    padding: 6px 0;
    border-top: 1px solid var(--line);
    font-size: 13px;
    line-height: 18px;
  }

  .info-row:first-child {
    border-top: none;
  }

  .info-label {
    flex: 0 0 36%;
    min-width: 0;
    color: var(--fg3);
  }

  /* Long and arbitrary, in a dialog of a fixed width: this column has to give. */
  .info-value {
    flex: 1;
    min-width: 0;
    color: var(--fg);
    overflow-wrap: anywhere;
  }
</style>
