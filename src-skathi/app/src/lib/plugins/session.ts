/**
 * One running plugin: its sandbox, and the conversation with it.
 *
 * The player asks (`request`: a view, an action, a search) and tells (`event`: what its film is
 * doing, a change of language); the plugin calls the API (`hooks.call` answers). Every wait has an
 * end: a plugin that does not start, or stops answering, is ended rather than waited for, since
 * its worker may be in a loop nothing else can leave.
 *
 * Nothing here knows what a call means or whether the plugin may make it: that is `hooks.call`'s
 * (`runtime.svelte.ts`), and behind it the host's. No runes, no host: tested with a sandbox made
 * of plain functions.
 */
import { readMessage, writeMessage, type LogLevel, type RequestMethod, type ToPlugin } from './protocol';
import type { SandboxPort, SandboxStarter } from './sandbox';

export interface SessionStart {
  id: string;
  api: number;
  appName: string;
  appVersion: string;
  locale: string;
  texts: Record<string, Record<string, string>>;
  code: string;
}

export interface SessionHooks {
  /** A call of the plugin API. What it resolves with is the answer; what it rejects with, the failure's words. */
  call(method: string, args: unknown): Promise<unknown>;
  log(level: LogLevel, text: string): void;
  /** The session ended by itself (it failed, or stopped answering), with the reason in words. Not called for `stop()`. */
  ended(reason: SessionEnd): void;
}

export interface SessionEnd {
  /** `sandbox`: the engine's globals could not be stripped, and nothing of the plugin ran. */
  stage: 'sandbox' | 'load' | 'start' | 'silent' | 'worker';
  error: string;
}

/** From the worker's start to the plugin's `ready`: its code evaluated and its `start` done. */
export const START_TIMEOUT_MS = 20_000;
export const REQUEST_TIMEOUT_MS = 30_000;
/** This many requests in a row without an answer, and the plugin is taken for stuck. */
const SILENT_LIMIT = 3;
/** API calls a plugin may have waiting at once. */
const MAX_CALLS = 32;

type Waiting = { resolve: (value: unknown) => void; reject: (error: string) => void; timer: ReturnType<typeof setTimeout> };

export class Session {
  /** Resolves when the plugin registered; rejects with the reason when it could not start. */
  readonly ready: Promise<void>;
  private port: SandboxPort | null = null;
  private over = false;
  private handles = new Set<string>();
  private requests = new Map<number, Waiting>();
  private next = 0;
  private calls = 0;
  private silent = 0;
  private settle: { resolve: () => void; reject: (error: string) => void } | null = null;
  private startTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    start: SandboxStarter,
    private readonly init: SessionStart,
    private readonly hooks: SessionHooks,
  ) {
    this.ready = new Promise<void>((resolve, reject) => {
      this.settle = { resolve, reject };
    });
    // Nobody may be waiting on it (a plugin started for an event): a failure is `ended`'s to tell.
    this.ready.catch(() => {});
    this.startTimer = setTimeout(() => this.fail({ stage: 'silent', error: 'the plugin did not start' }), START_TIMEOUT_MS);
    try {
      this.port = start(
        (data) => this.onMessage(data),
        (error) => this.fail({ stage: 'worker', error }),
      );
    } catch (e) {
      this.fail({ stage: 'worker', error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Whether the plugin registered a handler of this name. */
  has(method: string): boolean {
    return this.handles.has(method);
  }

  get ended(): boolean {
    return this.over;
  }

  /** Asks the plugin for something and waits for its answer, at most `timeoutMs`. */
  async request(method: RequestMethod, args: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    await this.ready;
    if (this.over) throw 'the plugin stopped';
    if (!this.handles.has(method)) throw `the plugin has no ${method}`;
    const n = ++this.next;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(n);
        reject('the plugin did not answer');
        if (++this.silent >= SILENT_LIMIT) this.fail({ stage: 'silent', error: 'the plugin stopped answering' });
      }, timeoutMs);
      this.requests.set(n, { resolve, reject, timer });
      if (!this.send({ t: 'request', n, method, args })) {
        clearTimeout(timer);
        this.requests.delete(n);
        reject('the request is too large');
      }
    });
  }

  /** Tells the plugin something it does not answer. Dropped before it is ready. */
  event(name: string, data: unknown): void {
    if (this.over || this.settle) return;
    this.send({ t: 'event', name, data });
  }

  /**
   * Tells the plugin something and waits until it has dealt with it, at most `timeoutMs`: for the
   * last word about a film, which the plugin passes on to its server before the player may go.
   * Resolves either way; a plugin that is not up is not waited for.
   */
  told(name: string, data: unknown, timeoutMs: number): Promise<void> {
    if (this.over || this.settle) return Promise.resolve();
    const n = ++this.next;
    return new Promise<void>((resolve) => {
      const done = () => resolve();
      const timer = setTimeout(() => {
        this.requests.delete(n);
        done();
      }, timeoutMs);
      this.requests.set(n, { resolve: done, reject: done, timer });
      if (!this.send({ t: 'event', name, data, n })) {
        clearTimeout(timer);
        this.requests.delete(n);
        done();
      }
    });
  }

  /** Ends the plugin now. Whatever was waiting on it fails. */
  stop(): void {
    this.finish('the plugin stopped');
  }

  private send(message: ToPlugin): boolean {
    const text = writeMessage(message);
    if (text === null || !this.port) return false;
    this.port.send(text);
    return true;
  }

  private finish(error: string): void {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.startTimer);
    this.port?.stop();
    this.port = null;
    this.settle?.reject(error);
    this.settle = null;
    for (const waiting of this.requests.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
    }
    this.requests.clear();
  }

  private fail(reason: SessionEnd): void {
    if (this.over) return;
    this.finish(reason.error);
    this.hooks.ended(reason);
  }

  private onMessage(data: unknown): void {
    if (this.over) return;
    const message = readMessage(data);
    if (!message) return;
    switch (message.t) {
      case 'boot':
        // Only now is the plugin's code sent: the worker's globals are stripped.
        if (this.settle && !this.send({ t: 'init', ...this.init })) this.fail({ stage: 'load', error: 'the plugin is too large to start' });
        break;
      case 'ready':
        if (!this.settle) break;
        clearTimeout(this.startTimer);
        this.handles = new Set(message.handles);
        this.settle.resolve();
        this.settle = null;
        break;
      case 'failed':
        this.fail({ stage: message.stage, error: message.error });
        break;
      case 'log':
        this.hooks.log(message.level, message.text);
        break;
      case 'reply': {
        const waiting = this.requests.get(message.n);
        if (!waiting) break;
        this.requests.delete(message.n);
        clearTimeout(waiting.timer);
        this.silent = 0;
        if (message.ok) waiting.resolve(message.value);
        else waiting.reject(message.error || 'the plugin failed');
        break;
      }
      case 'call': {
        const n = message.n;
        if (this.calls >= MAX_CALLS) {
          this.send({ t: 'result', n, ok: false, error: 'too many calls at once' });
          break;
        }
        this.calls++;
        const answer = (result: ToPlugin) => {
          this.calls--;
          if (this.over) return;
          if (!this.send(result)) this.send({ t: 'result', n, ok: false, error: 'the answer is too large' });
        };
        let asked: Promise<unknown>;
        try {
          asked = this.hooks.call(message.method, message.args);
        } catch (e) {
          asked = Promise.reject(e);
        }
        asked.then(
          (value) => answer({ t: 'result', n, ok: true, value: value ?? null }),
          (e: unknown) => answer({ t: 'result', n, ok: false, error: e instanceof Error ? e.message : String(e) }),
        );
        break;
      }
    }
  }
}
