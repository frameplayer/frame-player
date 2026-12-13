/**
 * Where a plugin's code runs: a dedicated worker of the engine, started from `sandbox-boot.js`.
 *
 * A worker is a JavaScript machine of its own, on a thread of its own: it has none of the page's
 * objects, none of the host's modules (`native:*` are the window's alone), and nothing but text
 * crosses between it and the page. What a worker of the engine does have by birth (`fetch`,
 * sockets, the engine's own modules) the boot script takes away before the plugin's code is even
 * sent (see that file). Ending the worker ends the plugin, endless loop or not.
 *
 * The page never evaluates a plugin's code and never hands it an object of its own.
 */
import BOOT from './sandbox-boot.js?raw';

/** The worker's whole script. The plugin's code is not part of it. */
export const SANDBOX_BOOT: string = BOOT;

/** One end of the channel to a running sandbox. */
export interface SandboxPort {
  send(text: string): void;
  /** Ends the worker at once, whatever it is doing. */
  stop(): void;
}

/** Starts a sandbox; `onMessage` gets what it posts, unread, and `onError` an error of the worker itself. */
export type SandboxStarter = (onMessage: (data: unknown) => void, onError: (text: string) => void) => SandboxPort;

/** Whether the engine can run a sandbox at all. */
export function canSandbox(): boolean {
  return typeof Worker === 'function' && typeof Blob === 'function' && typeof URL.createObjectURL === 'function';
}

export const startWorker: SandboxStarter = (onMessage, onError) => {
  const url = URL.createObjectURL(new Blob([SANDBOX_BOOT], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = (event) => onMessage(event.data);
  worker.onerror = (event) => onError(typeof event.message === 'string' && event.message ? event.message : 'the worker failed');
  let stopped = false;
  return {
    send(text) {
      if (!stopped) worker.postMessage(text);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
};
