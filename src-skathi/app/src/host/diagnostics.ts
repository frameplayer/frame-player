import { os } from 'skathi:os';

import { call } from './calls';
import { graphicsCards, type GraphicsCards } from './graphics';
import { cast, mpv } from './native';

export interface LogState {
  verbose: boolean;
  since: number | null;
  from_env: boolean;
}

export function debugLogState(): Promise<LogState> {
  return call('diagnostics.logState', () => mpv.debugLogState());
}

export function debugLogSet(arg: { on: boolean }): Promise<LogState> {
  return call('diagnostics.logSet', () => mpv.debugLogSet(!!arg.on));
}

/**
 * A name a report must not carry, which `redact.ts` takes out of the text: this machine's, and the
 * televisions' own names (`castSecrets`).
 */
export interface Secret {
  kind: 'home' | 'user' | 'host' | 'device';
  value: string;
}

export interface HostReport {
  os: string;
  arch: string;
  /** The process runs translated (Rosetta, Prism). */
  translated: boolean;
  secrets: Secret[];
  state: LogState;
  /** The tail of the host's own log (`frameplayer.log`): 256 KiB, 1 MiB while the verbose log is on. A run
   *  whose stderr is a terminal has no lines, and `capture` says why. */
  native: { lines: string[]; dropped: number; capture: string } | null;
  /** Of the file mpv was started with, the player's or the one the viewer's mpv.conf named; null without one. */
  mpvLog: { source: 'player' | 'mpv.conf'; tail: string; total: number; shown: number } | null;
  /** The FFmpeg the previews decode with, which is not mpv's. */
  ffmpeg: string | null;
  copy: { installed: boolean; portable: boolean } | null;
  /** Windows only. */
  graphics: GraphicsCards | null;
  /** What "Open log folder" shows selected; null when there is none yet. */
  logFile: string | null;
}

export function diagCollect(): Promise<HostReport> {
  return call('diagnostics.collect', async () => {
    const user = os.homedir.split(/[\\/]/).filter(Boolean).pop() ?? '';
    const secrets: Secret[] = [
      { kind: 'home', value: os.homedir },
      { kind: 'user', value: user },
      { kind: 'host', value: os.hostname },
      // `name.local`, as the network has it.
      { kind: 'host', value: os.hostname.split('.')[0] },
      ...(cast?.castSecrets() ?? []),
    ];
    const system = os.platform === 'darwin' ? 'macOS' : os.platform === 'win32' ? 'Windows' : 'Linux';
    const [native, mpvLog, logFile, graphics] = await Promise.all([mpv.diagNativeTail(), mpv.diagMpvTail(), mpv.diagLogFile(), graphicsCards().catch(() => null)]);
    const build = mpv.diagBuild();
    return {
      os: `${system} ${os.release}`,
      arch: os.arch,
      translated: os.arch !== os.machineArch,
      secrets: secrets.filter((s) => s.value.length > 1),
      state: mpv.debugLogState(),
      native,
      mpvLog,
      ffmpeg: build.ffmpeg || null,
      copy: { installed: build.installed, portable: build.portable === true },
      logFile,
      graphics,
    };
  });
}
