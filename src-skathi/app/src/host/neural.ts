// The networks for animation (`native:neural`, `src-skathi/src/neural_module.rs`): whether this player can
// run them, their download from the author's repository, and what the engine behind libmpv's `fphost`
// filter is doing. An install is started with a number and answered by the module's `done` event, its
// percent coming as `progress` between, as yt-dlp's is (`host/system.ts`).
import { call, count } from './calls';
import { neural as module } from './native';

export interface NeuralInfo {
  /** This system and this libmpv can run them. */
  supported: boolean;
  /** They are on this machine, whole. */
  installed: boolean;
  /** What there is to download. */
  bytes: number;
  /** Microsoft's DirectML is part of it: this Windows has none new enough. */
  library: boolean;
}

/** What the filter in use is doing: `engines` 2 when the GPU helps the neural engine, `ms` what a frame takes. */
export interface NeuralState {
  state: 'idle' | 'preparing' | 'running' | 'slow' | 'resting' | 'size' | 'format' | 'failed';
  model: string | null;
  engines: number;
  ms: number | null;
  error: string | null;
}

/**
 * What the filter that makes frames between the film's own is doing. `rate` is how many frames one of the film
 * becomes (null: it stays one), `fps` the film's as it is played, the speed counted in; `enough`: the film has as many as the display shows.
 */
export interface MotionState {
  state: 'idle' | 'preparing' | 'running' | 'slow' | 'enough' | 'format' | 'time' | 'dolbyvision' | 'failed';
  fps: number;
  rate: number | null;
  lines: number | null;
  ms: number | null;
  error: string | null;
}

const waiting = new Map<number, { resolve: () => void; reject: (message: string) => void }>();
// From a random start: a download started before a reload answers into the new page's numbering.
let job = Math.floor(Math.random() * 2 ** 40);
let listening = false;

export function neuralInfo(): Promise<NeuralInfo> {
  return call('neural.info', () => (module ? module.neuralInfo() : { supported: false, installed: false, bytes: 0, library: false }));
}

/** Downloads the networks. Rejects with the reason; `cancelled` is `neuralCancel`'s. */
export function neuralInstall(): Promise<void> {
  return call('neural.install', () => {
    const host = module;
    if (!host) return Promise.reject('no networks in this host');
    if (!listening) {
      listening = true;
      host.on('done', (answer) => {
        const asked = waiting.get(answer.id);
        if (!asked) return;
        waiting.delete(answer.id);
        if (answer.ok) asked.resolve();
        else asked.reject(String(answer.error ?? 'failed'));
      });
    }
    const n = ++job;
    return new Promise<void>((resolve, reject) => {
      waiting.set(n, { resolve, reject });
      try {
        host.neuralInstall(n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
  });
}

export function neuralCancel(): void {
  count('neural.cancel');
  module?.neuralCancel();
}

/** Deletes them; the error, or null. The filter is taken out first. */
export function neuralRemove(): Promise<string | null> {
  return call('neural.remove', () => (module ? module.neuralRemove() : null));
}

/** Null while no filter is in. */
export function neuralState(): NeuralState | null {
  count('neural.state');
  return module?.neuralState() ?? null;
}

export function neuralSpeed(speed: number): void {
  count('neural.speed');
  module?.neuralSpeed(speed);
}

/** Whether the picture is drawn larger than it was decoded; without that the engine rests. */
export function neuralWanted(wanted: boolean): void {
  count('neural.wanted');
  module?.neuralWanted(wanted);
}

/** The download's progress, in whole percent. */
export function onNeuralProgress(handler: (percent: number) => void): () => void {
  count('neural.onProgress');
  return module?.on('progress', (percent) => handler(Number(percent))) ?? (() => {});
}

export function onNeuralState(handler: (state: NeuralState | null) => void): () => void {
  count('neural.onState');
  return module?.on('state', handler) ?? (() => {});
}

/** Asked once mpv is up: before that the host cannot know whether its libmpv has the filter. */
export function motionSupported(): Promise<boolean> {
  return call('motion.supported', () => (module ? module.motionSupported() : false));
}

/** Null while no filter is in. */
export function motionState(): MotionState | null {
  count('motion.state');
  return module?.motionState() ?? null;
}

/** The speed, and whether the film stands: then only its own frames are shown.
 *  `crowded`: mpv drops frames, and fewer are asked for. The host looks at the battery here. */
export function motionShow(speed: number, still: boolean, crowded: boolean): void {
  count('motion.show');
  module?.motionShow(speed, still, crowded);
}

export function onMotionState(handler: (state: MotionState | null) => void): () => void {
  count('motion.onState');
  return module?.on('motion', handler) ?? (() => {});
}
