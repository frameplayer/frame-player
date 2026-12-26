/**
 * The frontend's half of the issue report's log: `console.*`, and anything thrown that nobody
 * caught, into a ring. `error`, `warn` and `log` are always kept; `info` and `debug` only while the
 * verbose log is on.
 *
 * A leaf on purpose: installed before anything else runs, it may import nothing that would start
 * the rest of the app, so the verbose flag is pushed into it (`setVerboseConsole`).
 */

const NORMAL = { lines: 5_000, bytes: 1 << 20 };
const VERBOSE = { lines: 20_000, bytes: 4 << 20 };
/// One argument is cut here: an object logged whole is useful for its first screen.
const ARG_MAX = 2_000;

let verbose = false;
let lines: string[] = [];
let bytes = 0;
let dropped = 0;
let installed = false;
let resizeLoops = 0;

/// The engine's note that a ResizeObserver callback changed a size it then had to deliver in the
/// next frame. Benign, and raised as an `error` event twice on every step of a window resize, so it
/// is counted instead (`resizeLoopCount`).
const RESIZE_LOOP = 'ResizeObserver loop completed with undelivered notifications.';

export function isResizeLoop(message: unknown): boolean {
  return message === RESIZE_LOOP;
}

export function resizeLoopCount(): number {
  return resizeLoops;
}

/// For lines that are written only then (`menu-log.ts`).
export function verboseConsole(): boolean {
  return verbose;
}

export function setVerboseConsole(on: boolean) {
  verbose = on;
  trim();
}

/// Oldest first, and how many fell off the front.
export function consoleLines(): { lines: string[]; dropped: number } {
  return { lines: [...lines], dropped };
}

function trim() {
  const caps = verbose ? VERBOSE : NORMAL;
  let drop = 0;
  while (lines.length - drop > caps.lines || (bytes > caps.bytes && lines.length - drop > 1)) {
    bytes -= lines[drop].length;
    drop++;
  }
  if (drop) {
    lines = lines.slice(drop);
    dropped += drop;
  }
}

/// `HH:MM:SS.mmm` in UTC, as the host's ring stamps its lines.
function clock(): string {
  return new Date().toISOString().slice(11, 23);
}

function describe(arg: unknown): string {
  let text: string;
  if (typeof arg === 'string') text = arg;
  else if (arg instanceof Error) text = arg.stack ? `${arg.message}\n${arg.stack}` : `${arg.name}: ${arg.message}`;
  else {
    try {
      text = JSON.stringify(arg) ?? String(arg);
    } catch {
      text = String(arg);
    }
  }
  return text.length > ARG_MAX ? `${text.slice(0, ARG_MAX)} …[+${text.length - ARG_MAX}]` : text;
}

export function record(level: string, args: unknown[]) {
  const line = `${clock()} [${level}] ${args.map(describe).join(' ')}`;
  lines.push(line);
  bytes += line.length;
  trim();
}

/** Idempotent: HMR re-runs the caller, and a second wrap would record every line twice. */
export function installConsoleLog() {
  if (installed || typeof console === 'undefined') return;
  installed = true;
  for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      if (verbose || (level !== 'info' && level !== 'debug')) record(level, args);
      original(...args);
    };
  }
  if (typeof window !== 'undefined') {
    // It never reaches `console.error` on its own in a production build.
    window.addEventListener('error', (e) => {
      if (!e.error && isResizeLoop(e.message)) resizeLoops++;
      else record('uncaught', [e.error ?? e.message]);
    });
    window.addEventListener('unhandledrejection', (e) => record('unhandled', [e.reason]));
  }
}
