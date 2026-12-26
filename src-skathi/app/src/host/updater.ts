// The host's Velopack update (`src-skathi/src/update.rs`): a check, a download whose progress the page polls,
// and the restart that applies it. A development build, a host without the calls, and a feed that fails its
// signature all answer "nothing newer".
import { call } from './calls';
import { optional } from './native';

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'preparing' | 'ready' | 'failed';

export interface UpdateState {
  phase: UpdatePhase;
  /** From `available` on. */
  version: string | null;
  /** Markdown, when the package carries them. */
  notes: string | null;
  /** Whole percent while downloading; 100 when ready. */
  percent: number | null;
  /** For the console. */
  error: string | null;
  /** macOS: why this copy cannot replace itself (run from the disk image). */
  blocked: string | null;
  /** Windows: not updated in the background. */
  portable: boolean;
}

export const IDLE: UpdateState = { phase: 'idle', version: null, notes: null, percent: null, error: null, blocked: null, portable: false };

/** Held to the shape above whatever an older or newer host sends. */
export function readState(v: unknown): UpdateState {
  if (!v || typeof v !== 'object') return IDLE;
  const o = v as Record<string, unknown>;
  const phases: UpdatePhase[] = ['idle', 'checking', 'available', 'downloading', 'preparing', 'ready', 'failed'];
  const phase = phases.includes(o.phase as UpdatePhase) ? (o.phase as UpdatePhase) : 'idle';
  const str = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);
  const pct = typeof o.percent === 'number' && Number.isFinite(o.percent) ? Math.max(0, Math.min(100, Math.round(o.percent))) : null;
  return { phase, version: str(o.version), notes: str(o.notes), percent: pct, error: str(o.error), blocked: str(o.blocked), portable: o.portable === true };
}

export interface InstalledNotes {
  /** Null for a development build. */
  version: string | null;
  /** Markdown. */
  notes: string | null;
  /** The restart of an update. */
  restarted: boolean;
}

/** Read from its package (no network). */
export function installedNotes(): Promise<InstalledNotes> {
  return call('updater.installedNotes', async () => {
    const v = (await optional.updateInstalledNotes?.()) as Record<string, unknown> | null | undefined;
    const str = (x: unknown) => (typeof x === 'string' && x.trim() !== '' ? x : null);
    return { version: str(v?.version), notes: str(v?.notes), restarted: v?.restarted === true };
  });
}

export function updateCheck(): Promise<UpdateState> {
  return call('updater.check', async () => readState(await optional.updateCheck?.()));
}

/**
 * Resolves at once (`downloading`). The download goes on to `preparing` (the patch and the checks, no
 * percent) and ends `ready` or `failed`: {@link updateState} says which.
 */
export function updateDownload(): Promise<UpdateState> {
  // An older host answers with a promise of the state.
  return call('updater.download', async () => readState(await optional.updateDownload?.()));
}

export const downloading = (s: UpdateState) => s.phase === 'downloading' || s.phase === 'preparing';

/** Without asking the feed: polled during a download. */
export function updateState(): Promise<UpdateState> {
  return call('updater.state', () => readState(optional.updateState?.()));
}

/** The host closes the window and the new version starts. */
export function updateApply(): Promise<void> {
  return call('updater.apply', () => {
    if (!optional.updateApply) throw 'this host has no update';
    optional.updateApply();
  });
}
