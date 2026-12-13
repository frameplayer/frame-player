/**
 * A sandbox for the tests: the real boot script (`sandbox-boot.js`), run in a context of node's
 * `vm` whose global carries what the engine's worker global is born with. What a test learns here
 * about the boot script and about a plugin's code is therefore learnt from the script the player
 * ships, not from a stand-in for it.
 *
 * Not the engine, in two ways that matter. A `vm` global cannot be given the engine's prototype
 * chain (`DedicatedWorkerGlobalScope`, `WorkerGlobalScope`, `EventTarget`), so everything is the
 * global's own here; and the engine's real globals are not these. That every global of the
 * engine's, on the global and on its prototypes, can be removed is checked in the engine, by the
 * boot script itself at every start: it refuses to run a plugin otherwise.
 *
 * Imports node's `vm`, typed for the check by `node-vm.d.ts`.
 */
import vm from 'node:vm';

import { SANDBOX_BOOT, type SandboxStarter } from './sandbox';

export interface TestSandbox {
  starter: SandboxStarter;
  /** Evaluates an expression in the sandbox's global scope: what a plugin's code could see. */
  peek(expression: string): unknown;
  /** Whether the worker closed itself or was stopped. */
  closed(): boolean;
}

/**
 * `extra` are further globals a worker is born with (the ones under test); `stuck` are names that
 * cannot be deleted or overwritten, as a global the engine holds on to would be.
 */
export function testSandbox(extra: Record<string, unknown> = {}, stuck: Record<string, unknown> = {}): TestSandbox {
  let closed = false;
  let onMessage: (data: unknown) => void = () => {};
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const reached = (name: string) => () => {
    throw new Error(`${name} reached`);
  };

  // Without this realm's `Object.prototype` above it: the boot script walks the chain it finds.
  const global = Object.create(null) as Record<string, unknown>;
  Object.assign(global, {
    addEventListener: (type: string, f: (event: { data: unknown }) => void) => {
      if (type === 'message') listeners.push(f);
    },
    postMessage: (data: unknown) => {
      // As a worker's does: handed over after the current turn, and still delivered when the
      // worker closes itself right after posting.
      if (closed) return;
      queueMicrotask(() => onMessage(data));
    },
    close: () => {
      closed = true;
    },
    importScripts: reached('importScripts'),
    fetch: reached('fetch'),
    XMLHttpRequest: reached('XMLHttpRequest'),
    WebSocket: reached('WebSocket'),
    EventSource: reached('EventSource'),
    Worker: reached('Worker'),
    BroadcastChannel: reached('BroadcastChannel'),
    indexedDB: {},
    navigator: { userAgent: 'test' },
    self: global,
    __sk_std: { os: {}, fs: {} },
    __SK_NETWORK__: {},
    console: { log: reached('console') },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    ...extra,
  });
  for (const [name, value] of Object.entries(stuck)) Object.defineProperty(global, name, { value, writable: false, configurable: false, enumerable: true });
  const context = vm.createContext(global);

  const starter: SandboxStarter = (handler, onError) => {
    onMessage = handler;
    try {
      vm.runInContext(SANDBOX_BOOT, context, { filename: 'sandbox-boot.js' });
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
    return {
      send(text) {
        queueMicrotask(() => {
          if (!closed) for (const f of [...listeners]) f({ data: text });
        });
      },
      stop() {
        closed = true;
      },
    };
  };

  return { starter, peek: (expression) => vm.runInContext(expression, context), closed: () => closed };
}

/** Lets whatever is queued (microtasks, zero timers) run. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
