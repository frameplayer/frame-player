/** A pretended `skathi:isolator` for the tests: isolates whose plugin is an object of functions. */
import type { CreateOptions, IsolateExit, IsolateLike, IsolatorLike } from './seam';

export type FakePlugin = Record<string, (...args: never[]) => unknown>;

export class FakeIsolate implements IsolateLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  /** The host's word about a connection it refused (`skathi:isolator` `onnetwork`). */
  onnetwork: ((event: unknown) => void) | null = null;
  posted: unknown[] = [];
  code = '';
  calls: [string, unknown[]][] = [];
  dead = false;
  /** Its exit has come: until then it holds its place in the engine, even when it no longer takes calls. */
  gone = false;
  /** Its thread spins: nothing asked of it is answered, or (`refuses`) the isolator takes it for ended and says nothing of it. */
  spins: boolean | 'refuses' = false;
  #exit!: (exit: IsolateExit) => void;
  readonly exited = new Promise<IsolateExit>((resolve) => (this.#exit = resolve));
  #die!: (e: Error) => void;
  #death = new Promise<never>((_, reject) => (this.#die = reject));

  constructor(
    readonly options: CreateOptions,
    readonly plugin: FakePlugin,
    private exitDelay: number,
  ) {
    this.#death.catch(() => {});
  }

  define(_: string, source: string | { source: string }): void {
    this.code = typeof source === 'string' ? source : source.source;
  }

  async import() {
    if (this.spins === 'refuses') throw Object.assign(new Error('The isolate has terminated'), { code: 'terminated' });
    if (this.spins) await this.#death;
    const { plugin } = this;
    return {
      exports: Object.keys(plugin).sort(),
      call: (name: string, ...args: unknown[]) => {
        if (this.dead) return Promise.reject(Object.assign(new Error('gone'), { code: 'terminated' }));
        this.calls.push([name, args]);
        return Promise.race([Promise.resolve().then(() => plugin[name](...(args as never[]))), this.#death]);
      },
    };
  }

  postMessage(message: unknown): void {
    if (this.dead) throw new Error('gone');
    this.posted.push(message);
  }

  send(data: unknown): void {
    this.onmessage?.({ data });
  }

  finish(exit: IsolateExit): void {
    if (this.dead) return;
    this.dead = true;
    this.#die(Object.assign(new Error(`isolate ended: ${exit.reason}`), { code: exit.reason }));
    const exited = () => {
      this.gone = true;
      this.#exit(exit);
    };
    if (this.exitDelay) setTimeout(exited, this.exitDelay);
    else exited();
  }

  terminate(): Promise<IsolateExit> {
    this.finish({ reason: 'terminated' });
    return this.exited;
  }
}

export class FakeIsolator implements IsolatorLike {
  made: FakeIsolate[] = [];
  /** How long `create` takes, and how long an isolate takes to be gone. */
  createDelay = 0;
  exitDelay = 0;
  refuse: Error | null = null;
  available = true;
  /** The most that held a place at once (made and not exited yet), counted as each is made. */
  most = 0;

  constructor(public plugin: () => FakePlugin = () => ({ fpStart: () => ({}) })) {}

  supports(_level?: string): { available: boolean; reason?: string } {
    return this.available ? { available: true } : { available: false, reason: 'not on this system' };
  }

  async create(options: CreateOptions): Promise<FakeIsolate> {
    if (this.createDelay) await new Promise((resolve) => setTimeout(resolve, this.createDelay));
    if (this.refuse) throw this.refuse;
    const isolate = new FakeIsolate(options, this.plugin(), this.exitDelay);
    this.made.push(isolate);
    this.most = Math.max(this.most, this.made.filter((i) => !i.gone).length);
    return isolate;
  }

  /** The isolates that still run. */
  get alive(): FakeIsolate[] {
    return this.made.filter((i) => !i.dead);
  }
}
