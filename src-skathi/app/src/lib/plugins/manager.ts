/**
 * Which plugins are running, and why.
 *
 * - **Started when something of a plugin's is first wanted**, never at the player's start: its
 *   section, its settings, a card of its film.
 * - **Held** by what uses it: a surface on screen, its film playing. Held by nothing, it is stopped
 *   after a while (`IDLE_MS`), and started again the next time.
 * - **Started again by itself** only while something holds it, only after an end that is not the
 *   code's own word (a crash, a limit, silence), and at most `RESTARTS` times in `RESTART_WINDOW_MS`.
 *   Otherwise it stays ended, said so where its interface was, until the viewer presses Restart.
 * - **No isolate outlives its plugin being switched off.** `stop` ends one at whatever point it is,
 *   and a start under way asks again after every wait whether the plugin may still run.
 * - **One isolate of a plugin at a time**: the next is made when the last is gone, because both
 *   would write one partition.
 * - **No more at once than the engine has room for** (`AT_ONCE`): one more ends the one unheld
 *   longest, rather than failing to start.
 * - **One that ran out of time or memory at `vm` runs in a process of its own from then on**, for as
 *   long as the player runs: there the system ends it. One that outlives its own end at `vm` (as a loop over
 *   host constructors did before argon-chat/skathi#443 was fixed) holds its partition, and is not started while it does (`stuck`).
 *
 * No runes and no host, like `session.ts`.
 */
import { PluginEndedError, Session, type EndReason, type Launch, type SessionEnd } from './session';
import type { IsolatorLike, NetworkEvent } from './seam';
import type { Level } from './types';

export const IDLE_MS = 5 * 60_000;
export const RESTARTS = 3;
export const RESTART_WINDOW_MS = 10 * 60_000;
/** Before each of them: a plugin that falls at once does not spend its three in a second. */
const RESTART_DELAY_MS = [0, 1000, 5000];
/** Isolates Skathi has room for, by level. */
export const AT_ONCE: Record<Level, number> = { vm: 16, process: 8 };

const AGAIN = new Set<EndReason>(['timeout', 'memory', 'crashed', 'silent', 'flood']);

export type State =
  | { phase: 'starting' }
  | { phase: 'ready' }
  | { phase: 'failed'; end: SessionEnd; /** Being started again by itself. */ again: boolean };

export interface ManagerDeps {
  isolator(): IsolatorLike | null;
  /** Whether this plugin may run now: installed, agreed to, on. */
  mayRun(id: string): boolean;
  /** Its code and its grants, read for each start. `apart`: in a process of its own, whatever the viewer chose. */
  launch(id: string, apart: boolean): Promise<Launch>;
  message(id: string, data: unknown): void;
  log(id: string, level: 'info' | 'warn' | 'error', text: string): void;
  /** What the host refused of its connections (`session.ts`). */
  network?(id: string, event: NetworkEvent): void;
  /** Null: neither running nor failed. */
  changed(id: string, state: State | null): void;
  /** A new isolate is through its start: what was on screen is drawn again. */
  ready(id: string, session: Session): void;
}

interface Entry {
  session: Session | null;
  starting: Promise<Session> | null;
  /** Settles when the last isolate of it is gone, or was waited for long enough: `last` says which. */
  gone: Promise<void>;
  last: Session | null;
  holds: Map<string, number>;
  idle: ReturnType<typeof setTimeout> | undefined;
  again: ReturnType<typeof setTimeout> | undefined;
  restarts: number[];
  /** The level of the session. */
  level: Level;
  /** It ran out of time or memory at `vm`. */
  apart: boolean;
  /** When it was last wanted, as a count. */
  used: number;
  /** Moves on at each stop: a start begun before it does not go on. */
  turn: number;
}

class StuckError extends Error {
  constructor() {
    super('its code was ended and still runs');
  }
}

const offError = () => new Error('the plugin is off');

export class PluginManager {
  #entries = new Map<string, Entry>();
  #uses = 0;

  constructor(private deps: ManagerDeps) {}

  #entry(id: string): Entry {
    let entry = this.#entries.get(id);
    if (!entry) {
      entry = { session: null, starting: null, gone: Promise.resolve(), last: null, holds: new Map(), idle: undefined, again: undefined, restarts: [], level: 'vm', apart: false, used: 0, turn: 0 };
      this.#entries.set(id, entry);
    }
    return entry;
  }

  /** The running session; nothing is started. */
  live(id: string): Session | null {
    const session = this.#entries.get(id)?.session;
    return session && !session.end ? session : null;
  }

  /** The plugin's session through its start, made if there is none. */
  async ensure(id: string): Promise<Session> {
    const entry = this.#entry(id);
    this.#touch(id, entry);
    const live = this.live(id);
    if (live) {
      await live.ready;
      return live;
    }
    if (!this.deps.mayRun(id)) throw offError();
    if (!entry.starting) {
      const starting: Promise<Session> = this.#start(id, entry).finally(() => {
        if (entry.starting === starting) entry.starting = null;
      });
      entry.starting = starting;
    }
    return entry.starting;
  }

  async #start(id: string, entry: Entry): Promise<Session> {
    const turn = entry.turn;
    clearTimeout(entry.again);
    entry.again = undefined;
    const still = () => {
      if (entry.turn !== turn || !this.deps.mayRun(id)) throw offError();
    };
    this.deps.changed(id, { phase: 'starting' });
    let session: Session | null = null;
    try {
      const isolator = this.deps.isolator();
      if (!isolator) throw new Error('this build cannot run plugins');
      await entry.gone;
      still();
      if (entry.last?.stuck) throw new StuckError();
      const launch = await this.deps.launch(id, entry.apart && isolator.supports('process').available);
      still();
      const { level } = launch.options;
      // Asked again after each wait, and with nothing awaited between the last answer and the isolate.
      for (let full = this.#full(id, level); full; full = this.#full(id, level)) {
        await full;
        still();
      }
      session = new Session(isolator, launch, {
        message: (data) => this.deps.message(id, data),
        log: (level, text) => this.deps.log(id, level, text),
        network: (event) => this.deps.network?.(id, event),
        held: () => entry.holds.size > 0,
        ended: (end) => this.#ended(id, entry, session, end),
      });
      const made = session;
      entry.session = made;
      entry.level = level;
      entry.gone = made.gone;
      entry.last = made;
      await session.ready;
      still();
      this.deps.changed(id, { phase: 'ready' });
      this.deps.ready(id, session);
      this.#touch(id, entry);
      return session;
    } catch (e) {
      // An end is reported where it happens (`#ended`); a start that never got an isolate is here.
      if (!session && entry.turn === turn) {
        const end: SessionEnd = { reason: e instanceof StuckError ? 'stuck' : 'start', detail: e instanceof Error ? e.message : String(e) };
        this.deps.log(id, 'error', `not started: ${end.detail}`);
        this.deps.changed(id, { phase: 'failed', end, again: false });
      }
      throw e;
    }
  }

  /** Null when one more isolate fits, else what to wait for: the one unheld longest goes. With none to spare the engine has the last word. */
  #full(id: string, level: Level): Promise<unknown> | null {
    // One that was ended has its room until it is gone, and one that did not go (`stuck`) keeps it: its isolate
    // still runs, and the engine counts it.
    const others = [...this.#entries].filter(([other, e]) => other !== id && e.level === level && (e.session || e.last?.going || e.last?.stuck));
    if (others.length < AT_ONCE[level]) return null;
    // Waited for while its end may still come; a stuck one's wait is over already, and is not waited on again.
    const going = others.filter(([, e]) => !e.session && e.last?.going && !e.last.stuck);
    if (going.length) return Promise.race(going.map(([, e]) => e.gone));
    const idle = others.filter(([, e]) => e.session && !e.holds.size).sort(([, a], [, b]) => a.used - b.used);
    const spare = idle.find(([, e]) => !e.starting);
    if (spare) return this.stop(spare[0]);
    // Whoever is still starting was asked for a moment ago: its turn first.
    return idle.length ? Promise.race(idle.map(([, e]) => e.starting?.catch(() => {}))) : null;
  }

  #ended(id: string, entry: Entry, session: Session | null, end: SessionEnd): void {
    // `session` is null only when a start fails before its constructor returned, which it cannot.
    if (session && entry.session !== session) return;
    entry.session = null;
    clearTimeout(entry.idle);
    if (end.reason === 'terminated') {
      this.deps.changed(id, null);
      return;
    }
    this.deps.log(id, 'error', `ended: ${end.reason}${end.detail ? ` (${end.detail})` : ''}`);
    if (entry.level === 'vm' && (end.reason === 'timeout' || end.reason === 'memory') && !entry.apart) {
      entry.apart = true;
      this.deps.log(id, 'info', 'runs in a process of its own from its next start on');
    }
    const now = Date.now();
    entry.restarts = entry.restarts.filter((at) => now - at < RESTART_WINDOW_MS);
    const again = AGAIN.has(end.reason) && entry.holds.size > 0 && entry.restarts.length < RESTARTS && this.deps.mayRun(id);
    this.deps.changed(id, { phase: 'failed', end, again });
    if (!again) return;
    const delay = RESTART_DELAY_MS[entry.restarts.length];
    const turn = entry.turn;
    entry.again = setTimeout(() => {
      entry.again = undefined;
      // Let go of, switched off or started by somebody meanwhile.
      if (entry.turn !== turn || entry.session || entry.starting) return;
      if (!entry.holds.size || !this.deps.mayRun(id)) {
        this.deps.changed(id, { phase: 'failed', end, again: false });
        return;
      }
      // Counted as it starts: one that was let go of before its time is no start.
      entry.restarts.push(now);
      this.ensure(id).catch(() => {});
    }, delay);
  }

  /** The viewer's Restart, and a start with new grants: an end and a start, whatever state it is in. */
  async restart(id: string, byViewer = true): Promise<Session> {
    if (byViewer) this.#entry(id).restarts = [];
    this.stop(id);
    return this.ensure(id);
  }

  /**
   * Ends a plugin now. What holds it stays noted: its surfaces are still there to be drawn again.
   * At once for everybody who asks (`live` is null when this returns); the promise is the isolate's own end.
   */
  stop(id: string): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) return Promise.resolve();
    entry.turn++;
    clearTimeout(entry.idle);
    clearTimeout(entry.again);
    entry.again = undefined;
    entry.starting = null;
    const session = entry.session;
    entry.session = null;
    void session?.stop();
    this.deps.changed(id, null);
    return entry.gone;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#entries.keys()].map((id) => this.stop(id)));
  }

  /** Something uses it: not stopped for being idle until `release` is called as often. */
  hold(id: string, what: string): void {
    const entry = this.#entry(id);
    const first = !entry.holds.size;
    entry.holds.set(what, (entry.holds.get(what) ?? 0) + 1);
    clearTimeout(entry.idle);
    if (first) entry.session?.held();
  }

  release(id: string, what: string): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    const left = (entry.holds.get(what) ?? 0) - 1;
    if (left > 0) entry.holds.set(what, left);
    else entry.holds.delete(what);
    this.#touch(id, entry);
  }

  /** Its last isolate was ended and did not go (`Session.stuck`): its files may still be read by it. */
  stuck(id: string): boolean {
    return this.#entries.get(id)?.last?.stuck ?? false;
  }

  held(id: string): boolean {
    return (this.#entries.get(id)?.holds.size ?? 0) > 0;
  }

  /** It was just used: counted from now. */
  #touch(id: string, entry: Entry): void {
    entry.used = ++this.#uses;
    clearTimeout(entry.idle);
    if (entry.holds.size) return;
    entry.idle = setTimeout(() => {
      if (!entry.holds.size) void this.stop(id);
    }, IDLE_MS);
  }

  ids(): string[] {
    return [...this.#entries.entries()].filter(([, e]) => e.session || e.starting).map(([id]) => id);
  }
}

export { PluginEndedError };
