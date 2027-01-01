/**
 * The issue report: gathered by one button, shown whole, and only then copied,
 * saved or attached.
 *
 * **The ninth privacy enforcement point** (docs/rules/sources-and-privacy.md). The
 * redaction (`redact.ts`) runs over the **assembled** text, so no source of lines
 * gets around it, and nothing leaves on its own: the dialog shows the very string
 * that is sent. The issue link carries the version and the OS, never the report.
 *
 * Also the verbose log's switch, a process global of the host's: not remembered,
 * and read again on start.
 */

import { getVersion } from '$host/app';
import { feedbackSend } from '$host/catalog';
import { debugLogSet, debugLogState, diagCollect, type HostReport, type LogState } from '$host/diagnostics';
import { getProperty } from '$host/mpv';

import { output } from './audio-output.svelte';
import { cast, lastCastSession } from './cast.svelte';
import { consoleLines, resizeLoopCount, setVerboseConsole } from './console-log';
import { extensionOf, formatTime } from './format';
import { graphicsLine } from './gpu-choice';
import { locale, t } from './i18n.svelte';
import { REPO_URL } from './links';
import { isNetworkSource, player, userConfOptionNames } from './player.svelte';
import { playlist } from './playlist.svelte';
import { plugins } from './plugins/runtime.svelte';
import { carriedSecrets, isPluginSource } from './plugins/sources';
import { redact, type Literal, type LiteralKind } from './redact';
import { assemble, feedbackBody, redactedLine, settingsLines, splitCompat, utc, type FeedbackKind, type ReportParts } from './report-text';
import { isLocalFile, parseTorrentUrl } from './source';
import { displayName as roomName, wire } from './sync/wire.svelte';
import { torrent } from './torrent/state.svelte';
import { fmtSize, fmtSpeed } from './units';

/**
 * The room's half of the report, supplied by `sync/apply.svelte.ts`, which only
 * the page may import.
 */
let roomRows: () => Array<[string, string]> | null = () => null;
export function provideRoomRows(rows: () => Array<[string, string]> | null) {
  roomRows = rows;
}

class DebugLog {
  on = $state(false);
  /// When it was turned on, ms since the epoch.
  since = $state<number | null>(null);
  /// Turned on by `FP_CAST_DEBUG` rather than by the switch.
  fromEnv = $state(false);
}

export const debugLog = new DebugLog();

/// A send in flight, outside the dialog: closing it does not cancel the host's request, and a reopened
/// one must not offer Send for the same words.
class Outbox {
  sending = $state(false);
}

export const outbox = new Outbox();

function applyState(s: LogState) {
  debugLog.on = s.verbose;
  debugLog.since = s.since;
  debugLog.fromEnv = s.from_env;
  setVerboseConsole(s.verbose);
}

/// Once at start: the environment may have set it.
export async function syncDebugLog() {
  try {
    applyState(await debugLogState());
  } catch (e) {
    console.warn('debug_log_state failed:', e);
  }
}

export async function setDebugLog(on: boolean) {
  try {
    applyState(await debugLogSet({ on }));
    console.info(`[logs] verbose log ${on ? 'on' : 'off'}`);
  } catch (e) {
    console.warn('debug_log_set failed:', e);
  }
}

/// The preferences worth seeing: not the history stores, a record of what was watched, nor the
/// per-device or per-file ones, keyed by names and paths.
const SETTINGS_STORES = [
  'locale',
  'window',
  'playlist',
  'seek',
  'thumbs',
  'frameStep',
  'loop',
  'normalise',
  'sdrcolor',
  'volume',
  'torrent',
  'castMode',
  'castCacheCap',
  'catalog',
  'tmdb',
  'indexer',
  'indexerApiKey',
  'relay',
  'handler',
  'history',
  'keys',
];

function storedSettings(): string[] {
  return settingsLines(
    SETTINGS_STORES.map((name) => {
      try {
        return [name, localStorage.getItem(`frameplayer.${name}`)] as [string, string | null];
      } catch {
        return [name, null] as [string, string | null];
      }
    }),
  );
}

async function prop(name: string): Promise<string | null> {
  try {
    const v = await getProperty(name, 'string');
    return typeof v === 'string' && v !== '' ? v : null;
  } catch {
    return null;
  }
}

/// What the source *is*, never which one.
function sourceKind(path: string | null): string {
  if (!path) return 'nothing open';
  const ext = extensionOf(path.split(/[?#]/)[0]);
  const dotted = ext ? ` (.${ext})` : '';
  if (parseTorrentUrl(path)) return `torrent${dotted}`;
  if (isLocalFile(path)) return `local file${dotted}`;
  // Before the stream it also is: whose film it is says which code opened it.
  if (isPluginSource(path)) return `a plugin's stream${dotted}`;
  if (isNetworkSource(path)) return `network stream (${path.split(':')[0]})`;
  return 'other';
}

async function playbackRows(): Promise<Array<[string, string]>> {
  const rows: Array<[string, string]> = [['Source', sourceKind(player.filePath)]];
  if (!player.filePath) return rows;
  const [format, codec, pix, gamma, prim, fps, w, h, audio, hwdec] = await Promise.all([
    prop('file-format'),
    prop('video-format'),
    prop('video-params/pixelformat'),
    prop('video-params/gamma'),
    prop('video-params/primaries'),
    prop('container-fps'),
    prop('width'),
    prop('height'),
    prop('audio-codec-name'),
    prop('hwdec-current'),
  ]);
  if (format) rows.push(['Container', format]);
  if (codec) {
    const size = w && h ? ` ${w}x${h}` : '';
    const color = [pix, gamma, prim].filter(Boolean).join(', ');
    const rate = fps ? `, ${Number(fps).toFixed(3)} fps` : '';
    rows.push(['Video', `${codec}${size}${color ? ` (${color})` : ''}${rate}`]);
  }
  if (audio) rows.push(['Audio', audio]);
  rows.push(['Decoding', hwdec && hwdec !== 'no' ? `hardware (${hwdec})` : 'software']);
  // The swarm, in numbers: a torrent that never started is a common report. Read again: the file may
  // have closed while the properties were read.
  const path = player.filePath;
  const s = path && parseTorrentUrl(path) ? torrent.status : null;
  if (s) {
    rows.push([
      'Torrent',
      `${s.state}${s.error ? ` (${s.error})` : ''}, ${s.peers} peers connected of ${s.peers_seen} seen, ` +
        `down ${fmtSpeed(s.down_bps)}, ${fmtSize(s.file_done)} of ${fmtSize(s.file_size)} of this file`,
    ]);
  }
  rows.push([
    'Position',
    `${player.paused ? 'paused' : 'playing'} at ${formatTime(player.timePos)} of ${formatTime(player.duration)}` +
      `, speed ${player.speed}, queue ${player.playlistCount}`,
  ]);
  return rows;
}

function castingRows(): Array<[string, string]> | null {
  const r = lastCastSession();
  if (!r) return null;
  const rows: Array<[string, string]> = [
    ['Transport', r.transport === 'cast' ? 'Google Cast' : r.transport === 'dlna' ? 'DLNA' : 'AirPlay'],
    ['Model', r.model || 'not announced'],
  ];
  if (r.capabilities) rows.push(['Capabilities', r.capabilities]);
  if (r.container) rows.push(['Container', `${r.container}${r.verdict ? ` → ${r.verdict}` : ''}`]);
  if (r.mime) rows.push(['Sent as', r.mime]);
  if (r.conversion) rows.push(['Conversion', r.conversion]);
  if (r.link) rows.push(['Connection', r.link]);
  rows.push(['Last state', `${r.state}${r.error ? ` (${r.error})` : ''}, ${r.fetches} fetches by the device`]);
  rows.push(['Started', utc(new Date(r.startedAt))]);
  rows.push(['Ended', r.endedAt ? `${utc(new Date(r.endedAt))}${r.ending ? ` — "${r.ending}"` : ''}` : 'still running']);
  return rows;
}

/// Everything the player knows that a report must not name: names are not shapes (see redact.ts). One
/// that is also a model stays, since a Chromecast under its factory name is named after its model.
function literals(collected: HostReport): Literal[] {
  const out: Literal[] = [...collected.secrets];
  const add = (kind: LiteralKind, value: string | null | undefined) => {
    if (value) out.push({ kind, value });
  };
  add('file', player.filePath);
  add('title', player.mediaTitle);
  add('file', player.filename);
  for (const e of playlist.entries) {
    add('file', e.path);
    add('title', e.title);
  }
  add('device', cast.deviceName);
  for (const d of cast.devices) add('device', d.name);
  for (const d of cast.dlnaDevices) add('device', d.name);
  try {
    const profiles = JSON.parse(localStorage.getItem('frameplayer.tv-devices') ?? '{}') as Record<
      string,
      { name?: string }
    >;
    for (const p of Object.values(profiles)) add('device', p.name);
  } catch {
    // The shapes still apply.
  }
  // A plugin's film is opened with its headers, which mpv writes into its log with its other options.
  for (const value of carriedSecrets()) add('secret', value);
  // The servers the viewer let a plugin reach: a name standing alone in a log line is not a shape.
  for (const plugin of plugins.list) {
    for (const origin of plugin.origins) {
      try {
        add('host', new URL(origin).hostname);
      } catch {
        // Not an address: nothing to name.
      }
    }
  }
  add('user', roomName());
  // The room's other members; the report names them by number.
  for (const m of wire.members) add('user', m.name);
  // A Bluetooth output is named by its owner; so is every one with an offset remembered.
  add('device', output.name);
  try {
    const offsets = JSON.parse(localStorage.getItem('frameplayer.audioOffsets') ?? '{}') as Record<
      string,
      { name?: string }
    >;
    for (const o of Object.values(offsets)) add('device', o.name);
  } catch {
    // As above.
  }

  const models = [
    ...cast.devices.map((d) => d.model),
    ...cast.dlnaDevices.map((d) => d.model),
    lastCastSession()?.model ?? '',
  ]
    .filter(Boolean)
    .map((m) => m.toLowerCase());
  return out.filter(
    (l) => l.kind !== 'device' || !models.some((m) => m.includes(l.value.trim().toLowerCase())),
  );
}

export interface Report {
  text: string;
  version: string;
  os: string;
  /// The player's own log and mpv's are in it.
  logs: boolean;
  /// The file "Open log folder" shows; null when there is none yet.
  logFile: string | null;
}

export async function buildReport(): Promise<Report> {
  const [collected, version, mpvVersion, ffmpegVersion, vo, ao, hwdecSetting] = await Promise.all([
    diagCollect(),
    getVersion().catch(() => '?'),
    prop('mpv-version'),
    prop('ffmpeg-version'),
    prop('current-vo'),
    prop('current-ao'),
    prop('hwdec'),
  ]);
  applyState(collected.state);

  // Rosetta on a Mac; on Windows, an x64 copy on an ARM64 machine.
  const emulated = collected.os.startsWith('macOS') ? ' (Rosetta)' : ' (emulated on ARM64)';
  const os = `${collected.os}, ${collected.arch}${collected.translated ? emulated : ''}`;
  const conf = userConfOptionNames();
  const since = debugLog.since ? ` since ${utc(new Date(debugLog.since))}` : '';
  const summary: Array<[string, string]> = [
    ['Version', version],
    ['OS', os],
    ['mpv', mpvVersion ?? (player.ready ? '?' : `not started${player.initError ? ` (${player.initError})` : ''}`)],
    ['FFmpeg', `${ffmpegVersion ?? '?'} (mpv)${collected.ffmpeg ? `, ${collected.ffmpeg} (thumbnails)` : ''}`],
    ['Video output', `${vo ?? '-'}, hwdec setting ${hwdecSetting ?? '-'}`],
    ['Audio output', ao ?? '-'],
    ['Interface', locale()],
    [
      'Verbose log',
      debugLog.on ? `on${since}${debugLog.fromEnv ? ' (FP_CAST_DEBUG)' : ''}` : 'off',
    ],
    ['mpv.conf', conf.length ? `sets ${conf.join(', ')}` : 'nothing'],
  ];
  if (collected.copy) {
    const { installed, portable } = collected.copy;
    summary.splice(2, 0, ['Copy', `${installed ? 'installed' : 'not installed'}${portable ? ', portable' : ''}`]);
  }
  // Windows: a fault may be one card's on a machine with two.
  if (collected.graphics) summary.push(['Graphics card', graphicsLine(collected.graphics)]);
  // Their code runs beside the player's. Nothing a plugin said or showed is in the report.
  const on = plugins.active;
  if (on.length) summary.push(['Plugins', on.map((p) => `${p.manifest.id} ${p.manifest.version}`).join(', ')]);
  if (player.confError) summary.push(['mpv.conf refused', player.confError]);
  if (resizeLoopCount()) summary.push(['ResizeObserver loop', String(resizeLoopCount())]);

  const mpvLog = collected.mpvLog;
  const frontendLog = consoleLines();
  const frontend = splitCompat(frontendLog.lines);
  const parts: ReportParts = {
    generatedAt: new Date(),
    summary,
    playback: await playbackRows(),
    casting: castingRows(),
    room: roomRows(),
    settings: storedSettings(),
    frontend: { lines: frontend.lines, dropped: frontendLog.dropped },
    native: collected.native,
    mpv: mpvLog && {
      ...mpvLog,
      source: mpvLog.source === 'mpv.conf' ? 'the file mpv.conf names' : "the player's",
    },
    mpvNote: collected.native ? '(no log file found)' : '(this version does not collect it)',
    compat: frontend.compat,
  };
  const { text, counts } = redact(assemble(parts), literals(collected));
  return {
    text: text + redactedLine(counts),
    version,
    os: collected.os,
    logs: collected.native !== null,
    logFile: collected.logFile,
  };
}

/// A new issue on GitHub. The report does not fit in a URL, which is also sent before anyone looks at it:
/// it carries the version and the OS, and asks for the saved file to be attached.
export function issueUrl(report: Report): string {
  const title = t('report.issue_title', { version: report.version });
  const body = t('report.issue_body', { version: report.version, os: report.os });
  return `${REPO_URL}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

/// Answers the short id the viewer can quote; a failure is the host's word for it (`too_many`,
/// `too_large`, `refused`, `unreachable`, `unconfirmed`, `no_answer`).
export async function sendFeedback(p: {
  kind: FeedbackKind;
  message: string;
  email: string;
  /// Null for an idea whose report could not be collected: an idea does not carry it anyway.
  report: Report | null;
}): Promise<string> {
  const body = feedbackBody({
    kind: p.kind,
    message: p.message,
    email: p.email,
    report: p.report?.text ?? null,
    version: p.report?.version ?? (await getVersion().catch(() => 'unknown')),
    os: p.report?.os ?? 'unknown',
  });
  // For the log a later report carries: the kind and the size, never the words, the address or the
  // reference.
  console.log(`[report] send: ${p.kind}, ${Math.ceil(body.length / 1024)} KiB`);
  try {
    const { id } = await feedbackSend({ body });
    console.log('[report] send: sent');
    return id;
  } catch (e) {
    console.warn(`[report] send: not sent (${String(e)})`);
    throw e;
  }
}

/// The id as the viewer reads it: two groups of four.
export function readableId(id: string): string {
  return id.length === 8 ? `${id.slice(0, 4)}-${id.slice(4)}` : id;
}

export function reportFileName(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `frame-player-report-${stamp}.txt`;
}
