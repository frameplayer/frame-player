/**
 * One plugin's code, running: an isolate from its creation to its end.
 *
 * The plugin's module is called by name (`fpStart`, `fpMount`, …) and answers; what it draws comes
 * back as messages. **Every call has a time it must be answered in.** The isolate's own limit stops
 * code that never yields; a promise that never settles is not that, and nothing else would notice
 * it. One slow answer is a slow server, three in a row with no answer between them is a plugin that
 * is no longer there (`silent`).
 *
 * **There is one end.** Whatever it was (the code closed itself, ran out of time or memory, the
 * process crashed, the player stopped it), `ended` is told once, every call waiting is rejected, and
 * nothing the isolate still sends is listened to. `stop` works at any moment of the start, and its
 * promise is the isolate's actual end: the same plugin is not started again before that, or two
 * isolates would write one partition. An end stopped code does not honour (as a loop over host
 * constructors at `vm` did before argon-chat/skathi#443 was fixed) is waited for `GONE_MS` and no
 * longer; `stuck` then says so: it still holds the plugin's partition, so `manager.ts` starts the plugin no more until it goes.
 *
 * No runes and no host: `seam.ts` hands it the isolator, the tests a pretended one.
 */
import { asObject, cleanLine } from './film';
import type { CreateOptions, IsolateExit, IsolateLike, IsolatorLike, ModuleLike, NetworkEvent } from './seam';

/** To be created, loaded and through its own start. */
export const START_MS = 20_000;
/** How long after its end the isolate's last word is waited for (argon-chat/skathi#443: it may never come). */
export const GONE_MS = 10_000;
/** For one call to be answered. */
export const CALL_MS = 30_000;
/** How long after a refused call the isolate's own word of its end is waited for. */
const END_MS = 500;
const SILENT_AFTER = 3;
/** After something was asked of the plugin: whether its thread still turns. The isolate's own limit misses
 * code that spins in host constructors (argon-chat/skathi#443), and a call's time is a slow server's. */
export const BEAT_MS = 4_000;
/** What it has to answer in, twice over: a machine that slept lets one timer fire late, not two. */
export const BEAT_WAIT_MS = 4_000;
/** After it answered, for as long as something holds it (a page of its, its film): code may begin to spin by
 * itself, in a timer or at a server's answer. One held by nothing is stopped for being idle, and is not asked. */
export const HELD_BEAT_MS = 30_000;
/** Messages in one second past which the page is not listening to a plugin but being held by it. */
const FLOOD = 3000;

export type EndReason =
  | IsolateExit['reason']
  /** It stopped answering. */
  | 'silent'
  /** It sent more than anybody reads. */
  | 'flood'
  /** Its code did not load, or its own start failed. */
  | 'start'
  /** This machine cannot run it at the level the viewer chose. */
  | 'unsupported'
  /** The player refused its grants. */
  | 'denied'
  /** Its last isolate was ended and runs on. */
  | 'stuck';

export interface SessionEnd {
  reason: EndReason;
  /** For the log, in the engine's or the plugin's words. */
  detail: string;
}

export class PluginEndedError extends Error {
  constructor(readonly end: SessionEnd) {
    super(`the plugin has ended (${end.reason})`);
  }
}

export interface SessionHooks {
  /** A message of the isolate's, unread. */
  message(data: unknown): void;
  log(level: 'info' | 'warn' | 'error', text: string): void;
  /** What the host refused of its connections: told to the player and never to the plugin. */
  network?(event: NetworkEvent): void;
  /** Something of the player's uses it now. */
  held(): boolean;
  /** The end, whoever made it. */
  ended(end: SessionEnd): void;
}

export interface Launch {
  options: CreateOptions;
  code: string;
  /** What `fpStart` is given. */
  init: unknown;
}

const text = (e: unknown): string => cleanLine(e instanceof Error ? e.message : String(e), 500);

export class Session {
  /** Resolves when the plugin is through its own start; rejects with the end when it never gets there. */
  readonly ready: Promise<void>;
  /** Resolves when nothing of it runs any more, or when that was waited for long enough. Never rejects. */
  readonly gone: Promise<void>;
  /** It was ended and did not go: something of it runs on, until the player is started again or it ends after all. */
  stuck = false;
  end: SessionEnd | null = null;
  /** What `fpStart` answered: which of its parts the plugin has. */
  has: Record<string, unknown> = {};

  #created!: Promise<IsolateLike>;
  #settle!: () => void;
  #gone = false;
  #isolate: IsolateLike | null = null;
  #module: ModuleLike | null = null;
  /** Everything that waits, rejected at the end. */
  #waits = new Set<(error: Error) => void>();
  #unanswered = 0;
  #second = 0;
  #count = 0;
  #beat: ReturnType<typeof setTimeout> | undefined;
  /** The beat waited for is the slow one, of a plugin nothing was asked of. */
  #resting = false;

  constructor(
    isolator: IsolatorLike,
    launch: Launch,
    private hooks: SessionHooks,
  ) {
    this.gone = new Promise((resolve) => {
      this.#settle = () => {
        this.#gone = true;
        this.stuck = false;
        resolve();
      };
    });
    const started = this.#start(isolator, launch);
    // The isolate's own end, when one was made; nothing to wait for when it never was.
    void started.created.then(
      (isolate) => isolate.exited.then(this.#settle, this.#settle),
      () => this.#settle(),
    );
    this.ready = started.ready;
    this.ready.catch(() => {});
  }

  #start(isolator: IsolatorLike, { options, code, init }: Launch): { created: Promise<IsolateLike>; ready: Promise<void> } {
    const support = isolator.supports(options.level);
    const created = support.available
      ? // Inside a promise, so that a refusal thrown at once is one like a later one.
        Promise.resolve().then(() => isolator.create(options))
      : Promise.reject(Object.assign(new Error(support.reason ?? 'not available here'), { code: 'unsupported' }));
    const ready = (async () => {
      let stage: EndReason = 'start';
      // One time for all of it, not one for each step.
      const until = performance.now() + START_MS;
      const left = () => Math.max(0, until - performance.now());
      try {
        const isolate = await this.#within(created, left(), 'was not created in time');
        this.#isolate = isolate;
        isolate.onmessage = (event) => this.#hear(event.data);
        isolate.onerror = (event) => {
          if (!this.end) this.hooks.log('error', cleanLine(event.message, 2000));
        };
        if ('onnetwork' in isolate) isolate.onnetwork = (event) => void (!this.end && this.hooks.network?.(readNetwork(event)));
        void isolate.exited.then(
          (exit) => this.#finish({ reason: exit.reason, detail: exitDetail(exit) }),
          (e) => this.#finish({ reason: 'crashed', detail: text(e) }),
        );
        isolate.define('plugin', { source: code, url: `plugin://${options.partition}/main.js` });
        this.#module = await this.#within(isolate.import('plugin'), left(), 'its code did not load in time');
        if (!this.#module.exports.includes('fpStart')) throw new Error('its code is not a plugin built for this player (no fpStart)');
        this.#watch();
        this.has = asObject(await this.#within(this.#module.call('fpStart', init), left(), 'its start did not end in time'));
        this.#check();
      } catch (e) {
        if (e instanceof PluginEndedError) throw e;
        const refused = (e as { code?: unknown })?.code;
        // At `process` such an end may reject the call with a plain error, no code on it: the isolate says which it was.
        if (refused === undefined && this.#isolate && !(e instanceof LateError)) {
          await this.#within(new Promise<never>(() => {}), END_MS, '').catch(() => {});
          if (this.end) throw new PluginEndedError(this.end);
        }
        if (refused === 'unsupported' || refused === 'denied') stage = refused;
        // An end of the isolate's own (`timeout`, `memory`) rejects the call first and is reported a moment after.
        else if (refused === 'timeout' || refused === 'memory' || refused === 'crashed' || refused === 'closed') stage = refused;
        this.#finish({ reason: stage, detail: text(e) });
        void this.#terminate(created);
        throw new PluginEndedError(this.end as SessionEnd);
      }
    })();
    this.#created = created;
    return { created, ready };
  }

  /** Ends an isolate that is there, or one that is still being made. */
  async #terminate(created: Promise<IsolateLike>): Promise<void> {
    try {
      await (await created).terminate();
    } catch {
      // Never made, or gone already.
    }
  }

  #check(): void {
    if (this.end) throw new PluginEndedError(this.end);
  }

  async #within<T>(work: Promise<T>, ms: number, late: string): Promise<T> {
    // The work may settle after nobody waits for it.
    work.catch(() => {});
    this.#check();
    let out!: (error: Error) => void;
    const ended = new Promise<never>((_, reject) => (out = reject));
    this.#waits.add(out);
    const timer = setTimeout(() => out(new LateError(late)), ms);
    try {
      const value = await Promise.race([work, ended]);
      this.#check();
      return value;
    } finally {
      clearTimeout(timer);
      this.#waits.delete(out);
    }
  }

  #hear(data: unknown): void {
    if (this.end) return;
    const second = Math.floor(performance.now() / 1000);
    if (second !== this.#second) {
      this.#second = second;
      this.#count = 0;
    }
    if (++this.#count > FLOOD) {
      void this.#kill({ reason: 'flood', detail: `more than ${FLOOD} messages in a second` });
      return;
    }
    this.hooks.message(data);
  }

  #finish(end: SessionEnd): void {
    if (this.end) return;
    this.end = end;
    this.#module = null;
    clearTimeout(this.#beat);
    for (const reject of this.#waits) reject(new PluginEndedError(end));
    setTimeout(() => {
      if (this.#gone) return;
      this.#settle();
      this.stuck = true;
      this.hooks.log('warn', 'it was ended and still runs');
    }, GONE_MS);
    this.hooks.ended(end);
  }

  #kill(end: SessionEnd): Promise<void> {
    this.#finish(end);
    void this.#terminate(this.#created);
    return this.gone;
  }

  /** Once for everything asked of it in a while: a module it already has is asked for again, which only its own thread answers. */
  #watch(resting = false): void {
    if (this.end || (this.#beat !== undefined && !this.#resting)) return;
    clearTimeout(this.#beat);
    this.#resting = resting;
    this.#beat = setTimeout(() => {
      this.#resting = false;
      const isolate = this.#isolate;
      if (this.end || !isolate) return;
      const spins = () => void this.#kill({ reason: 'timeout', detail: 'its code does not stop' });
      const wait = (left: number) => {
        this.#beat = setTimeout(() => (left ? wait(left - 1) : spins()), BEAT_WAIT_MS);
      };
      wait(1);
      isolate.import('plugin').then(
        () => {
          clearTimeout(this.#beat);
          this.#beat = undefined;
          if (this.hooks.held()) this.#watch(true);
        },
        () => {
          // Ended, and its end is a moment behind; or ended by its own limit and spinning on, when that end never comes.
          if (this.end) return;
          clearTimeout(this.#beat);
          this.#beat = setTimeout(spins, END_MS);
        },
      );
    }, resting ? HELD_BEAT_MS : BEAT_MS);
  }

  /** Something of the player's began to use it: from now on it is looked after, with nothing asked of it. */
  held(): void {
    // One that is starting is asked when it is through.
    if (this.#module) this.#watch(true);
  }

  /** Whether something of it may run still, after its end. */
  get going(): boolean {
    return !this.#gone;
  }

  /** Whether the plugin's module has this function. Known once it is ready. */
  can(name: string): boolean {
    return this.#module?.exports.includes(name) ?? false;
  }

  /**
   * Calls the plugin, after its start. Rejects when it refuses, is late, or ends. `counted`: whether being late
   * counts towards `SILENT_AFTER`; not for a call the player cuts short by its own choice.
   */
  async call(name: string, args: readonly unknown[], ms = CALL_MS, counted = true): Promise<unknown> {
    await this.ready;
    this.#check();
    const module = this.#module as ModuleLike;
    if (!module.exports.includes(name)) throw new Error(`the plugin does not have ${name}`);
    this.#watch();
    try {
      const value = await this.#within(module.call(name, ...args), ms, `${name} was not answered in time`);
      this.#unanswered = 0;
      return value;
    } catch (e) {
      if (!(e instanceof LateError)) {
        // A refusal is an answer.
        if (!(e instanceof PluginEndedError)) this.#unanswered = 0;
      } else if (counted && ++this.#unanswered >= SILENT_AFTER) {
        void this.#kill({ reason: 'silent', detail: `${SILENT_AFTER} calls in a row were not answered` });
      }
      throw e;
    }
  }

  /** One message to the isolate; nothing when it is gone. */
  post(message: unknown): void {
    if (this.end || !this.#isolate) return;
    try {
      this.#isolate.postMessage(message);
      this.#watch();
    } catch (e) {
      this.hooks.log('warn', `a message was not sent: ${text(e)}`);
    }
  }

  /** Ends it now, at whatever point it is. Resolves when nothing of it runs. */
  stop(): Promise<void> {
    return this.#kill({ reason: 'terminated', detail: 'stopped by the player' });
  }
}

class LateError extends Error {}

/** The event's own fields, read as what they are: it is the host's, and still not taken as it came. */
function readNetwork(event: unknown): NetworkEvent {
  const e = asObject(event);
  const word = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  if (e.kind === 'certificate-refused') return { kind: 'certificate-refused', origin: word(e.origin, 300), fingerprint: word(e.fingerprint, 100) };
  if (e.kind === 'address-refused') return { kind: 'address-refused', host: word(e.host, 300), address: word(e.address, 100), port: Number(e.port) || 0 };
  return { kind: 'reports-dropped', count: Number(e.count) || 0 };
}

function exitDetail(exit: IsolateExit): string {
  const code = exit.exitCode === undefined ? '' : `exit code ${exit.exitCode}`;
  const storage = exit.storageError ? `its storage was not written: ${cleanLine(exit.storageError, 200)}` : '';
  return [code, storage].filter(Boolean).join('; ');
}
