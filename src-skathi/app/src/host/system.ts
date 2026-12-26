// What the page asks of the system around the player.
import { call, count } from './calls';
import { signal } from './events';
import { mpv, optional, ytdlp as ytdlpModule } from './native';

/** `#rrggbb` (macOS: NSColor.controlAccentColor; Windows: UISettings), or null. Answered at once: the first paint needs it. */
export function systemAccent(): string | null {
  count('system.systemAccent');
  try {
    return mpv.systemAccent();
  } catch {
    return null;
  }
}
export const systemAccentChanged = signal<string>();

/**
 * How many of the file types open this copy now: `some` is a registration that went part of the way, or
 * another copy that took part of it since. `none` on macOS.
 */
export type HandlerState = 'all' | 'some' | 'none';
const handlerState = (v: unknown): HandlerState => (v === 'all' || v === 'some' ? v : 'none');

/** Windows, read from the registry. */
export async function shellHandlerState(): Promise<HandlerState> {
  count('system.shellHandlerState');
  return handlerState(await optional.shellHandlerState?.());
}
/** Windows, a portable copy only. Throws the host's refusal. */
export async function shellHandlerSet(arg: { on: boolean }): Promise<HandlerState> {
  count('system.shellHandlerSet');
  if (!optional.shellHandlerSet) throw new Error('no shell registration on this host');
  return handlerState(await optional.shellHandlerSet(arg.on));
}

/** An installed copy where the host has no answer (macOS). */
export async function portableState(): Promise<{ portable: boolean; installed: boolean; location: string }> {
  count('system.portableState');
  const st = optional.portableState?.();
  return { portable: st?.portable === true, installed: st?.installed !== false, location: typeof st?.location === 'string' ? st.location : '' };
}

/**
 * Whether the display under the window can show HDR and whether it does now (macOS: the screen's EDR
 * headroom). Null when the call failed: not knowing is not a display that switched to SDR, which the settings
 * would announce.
 */
export async function hdrStatus(): Promise<{ supported: boolean; enabled: boolean } | null> {
  count('system.hdrStatus');
  try {
    const st = await mpv.hdrStatus();
    return st ? { supported: !!st.supported, enabled: !!st.enabled } : null;
  } catch {
    return null;
  }
}

/**
 * What the driver of the adapter the picture is drawn on can do to video by itself (Windows: the D3D11 video
 * processor's vendor extensions, which mpv's `d3d11vpp` switches on; macOS: VideoToolbox's super resolution).
 * A capability of the card and its driver, not of the display. All false when the call failed.
 */
export async function systemUpscalers(): Promise<{
  rtx: boolean;
  rtxHdr: boolean;
  intel: boolean;
  apple: boolean;
  appleMax: { w: number; h: number } | null;
}> {
  count('system.systemUpscalers');
  try {
    const caps = await mpv.systemUpscalers();
    const max = caps?.appleMax;
    const appleMax = max && max.w > 0 && max.h > 0 ? { w: max.w, h: max.h } : null;
    return { rtx: !!caps?.rtx, rtxHdr: !!caps?.rtxHdr, intel: !!caps?.intel, apple: !!caps?.apple && !!appleMax, appleMax };
  } catch {
    return { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
  }
}

/**
 * Whether the NVIDIA driver applies its upscaler and its SDR-to-HDR conversion right now, found by processing
 * a test frame: the driver accepts the request either way, and does nothing while "RTX Video Enhancements" is
 * off in the NVIDIA app. Null for what could not be told, which is not "switched off". `rtxHdrPeak`: the
 * NVIDIA app's "Peak brightness", in nits. `canTurnOn`: `systemUpscalerTurnOn` has a way here.
 */
export async function systemUpscalersActive(): Promise<{ rtx: boolean | null; rtxHdr: boolean | null; rtxHdrPeak: number | null; canTurnOn: boolean }> {
  count('system.systemUpscalersActive');
  const known = (v: unknown) => (typeof v === 'boolean' ? v : null);
  const nits = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  try {
    const st = await mpv.systemUpscalersActive?.();
    return { rtx: known(st?.rtx), rtxHdr: known(st?.rtxHdr), rtxHdrPeak: nits(st?.rtxHdrPeak), canTurnOn: st?.canTurnOn === true };
  } catch {
    return { rtx: null, rtxHdr: null, rtxHdrPeak: null, canTurnOn: false };
  }
}

/**
 * Turn one of them on in the NVIDIA driver, as the NVIDIA app's own switch does: for every program, and it stays.
 * False when it could not be done (`nvidia_switch.rs`).
 */
export async function systemUpscalerTurnOn(kind: 'rtx' | 'rtxHdr'): Promise<boolean> {
  count('system.systemUpscalerTurnOn');
  try {
    return (await mpv.systemUpscalerTurnOn?.(kind)) === true;
  } catch {
    return false;
  }
}

/** As mpv names it: `coreaudio/<id>` or `wasapi/<id>`. */
export interface AudioDevice {
  id: string;
  name: string;
}
const audioDevice = (v: unknown): AudioDevice | null => {
  const d = v as Partial<AudioDevice> | null | undefined;
  return d && typeof d.id === 'string' && d.id && typeof d.name === 'string' ? { id: d.id, name: d.name } : null;
};

/**
 * The system's (`audio_output.rs`), null before the host's first look or where it names none. The first call
 * starts the host's watcher, and `onAudioOutput` hears every change from then on, so subscribe first.
 */
export function audioOutputDefault(): Promise<AudioDevice | null> {
  return call('system.audioOutputDefault', () => audioDevice(optional.audioOutputDefault?.()));
}
/** Null for none the system can name. */
export function onAudioOutput(handler: (device: AudioDevice | null) => void): () => void {
  count('system.onAudioOutput');
  return mpv.on('audio-output', (device) => handler(audioDevice(device)));
}

// yt-dlp, which mpv's ytdl hook runs to open a web page's video (`src-skathi/src/ytdlp.rs`). Installing and
// updating are started and answered by `done`.

export const managesYtdlp = !!ytdlpModule;

const ytdlpWaiting = new Map<number, { resolve: (version: string) => void; reject: (message: string) => void }>();
// From a random start, as in `host/torrents.ts`.
let ytdlpJob = Math.floor(Math.random() * 2 ** 40);
let ytdlpListening = false;

/** Answers the version yt-dlp says it is after it. */
function ytdlpRun(id: string, start: (module: NonNullable<typeof ytdlpModule>, job: number) => void): Promise<string> {
  return call(id, () => {
    const module = ytdlpModule;
    if (!module) return Promise.reject('no yt-dlp in this host');
    if (!ytdlpListening) {
      ytdlpListening = true;
      module.on('done', (answer) => {
        const asked = ytdlpWaiting.get(answer.id);
        if (!asked) return;
        ytdlpWaiting.delete(answer.id);
        if (answer.ok) asked.resolve(String(answer.value ?? ''));
        else asked.reject(String(answer.error ?? 'failed'));
      });
    }
    const n = ++ytdlpJob;
    return new Promise<string>((resolve, reject) => {
      ytdlpWaiting.set(n, { resolve, reject });
      try {
        start(module, n);
      } catch (e) {
        ytdlpWaiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
  });
}

/** `managed`: the player's own copy. `version` is always null: reading it means running yt-dlp. */
export function ytdlpStatus<R = { path: string | null; managed: boolean; version: string | null }>(): Promise<R | null> {
  return call('system.ytdlpStatus', () => (ytdlpModule ? (ytdlpModule.ytdlpStatus() as Promise<R>) : null));
}
/** Into the data folder. */
export function ytdlpInstall(): Promise<string> {
  return ytdlpRun('system.ytdlpInstall', (m, n) => m.ytdlpInstall(n));
}
/** With yt-dlp's own updater. */
export function ytdlpUpdate(): Promise<string> {
  return ytdlpRun('system.ytdlpUpdate', (m, n) => m.ytdlpUpdate(n));
}
/** In whole percent. */
export function onYtdlpProgress(handler: (percent: number) => void): () => void {
  count('system.onYtdlpProgress');
  return ytdlpModule?.on('progress', (percent) => handler(Number(percent))) ?? (() => {});
}

export { oembedTitle } from './catalog';

/**
 * macOS (app_menu.rs), the check marks kept. Nothing while the engine has not built its bar yet:
 * `syncAppMenu` asks again then.
 */
export function setMenuLocale(arg: { locale: string }): Promise<void> {
  return call('system.setMenuLocale', () => {
    optional.appMenu?.(String(arg.locale ?? ''));
  });
}
