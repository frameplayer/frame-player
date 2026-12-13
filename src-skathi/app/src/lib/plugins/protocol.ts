/**
 * What crosses between the player and a plugin's worker: JSON texts, one message each.
 *
 * Text and not structured objects, so that a message has a size the player can refuse and a shape
 * it checks before reading. **Nothing a worker sends is believed**: `readMessage` is the only door,
 * it answers null for anything that is not one of the messages below, and what a message asks for
 * is decided afterwards by the player (`runtime.svelte.ts`) and by the host, never by the message.
 * A plugin can make its worker send anything, so nothing here may be a privilege.
 *
 * Pure.
 */

/** A message larger than this is dropped unread, in either direction. */
export const MAX_MESSAGE = 4 * 1024 * 1024;

/** What the player may ask of a plugin: the handlers of `fp.register`. */
export type RequestMethod = 'view' | 'action' | 'search' | 'settings' | 'open';

export type LogLevel = 'info' | 'warn' | 'error';

export type FromPlugin =
  /** The worker's globals are stripped; it waits for `init`. */
  | { t: 'boot' }
  /** The plugin's code ran and registered; `handles` are the handlers it has. */
  | { t: 'ready'; handles: string[] }
  /** The worker cannot run the plugin. `sandbox`: a global could not be removed (nothing of the plugin ran). */
  | { t: 'failed'; stage: 'sandbox' | 'load' | 'start'; error: string }
  | { t: 'log'; level: LogLevel; text: string }
  /** A call of the plugin API; answered with `result`. */
  | { t: 'call'; n: number; method: string; args: unknown }
  /** The answer to a `request`. */
  | { t: 'reply'; n: number; ok: boolean; value: unknown; error: string };

export type ToPlugin =
  | {
      t: 'init';
      api: number;
      id: string;
      appName: string;
      appVersion: string;
      locale: string;
      texts: Record<string, Record<string, string>>;
      code: string;
    }
  | { t: 'request'; n: number; method: RequestMethod; args: unknown }
  /** `n`: the plugin answers with a `reply` once its handler is done (the last word of a film, before the player goes). */
  | { t: 'event'; name: string; data: unknown; n?: number }
  | { t: 'result'; n: number; ok: boolean; value?: unknown; error?: string };

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v : String(v ?? '')).slice(0, max);

/** A worker's message, checked; null for anything else. */
export function readMessage(data: unknown): FromPlugin | null {
  if (typeof data !== 'string' || data.length > MAX_MESSAGE) return null;
  let m: unknown;
  try {
    m = JSON.parse(data);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const msg = m as Record<string, unknown>;
  switch (msg.t) {
    case 'boot':
      return { t: 'boot' };
    case 'ready':
      return { t: 'ready', handles: Array.isArray(msg.handles) ? msg.handles.filter((h) => typeof h === 'string').slice(0, 32) : [] };
    case 'failed': {
      const stage = msg.stage === 'sandbox' || msg.stage === 'start' ? msg.stage : 'load';
      return { t: 'failed', stage, error: text(msg.error, 2000) };
    }
    case 'log': {
      const level = msg.level === 'warn' || msg.level === 'error' ? msg.level : 'info';
      return { t: 'log', level, text: text(msg.text, 4000) };
    }
    case 'call':
      if (!isCount(msg.n) || typeof msg.method !== 'string' || msg.method.length > 64) return null;
      return { t: 'call', n: msg.n, method: msg.method, args: msg.args ?? null };
    case 'reply':
      if (!isCount(msg.n)) return null;
      return { t: 'reply', n: msg.n, ok: msg.ok === true, value: msg.value ?? null, error: text(msg.error, 2000) };
    default:
      return null;
  }
}

/** A message for the worker as text; null when it is too large to send. */
export function writeMessage(message: ToPlugin): string | null {
  let out: string;
  try {
    out = JSON.stringify(message);
  } catch {
    return null;
  }
  return out.length > MAX_MESSAGE ? null : out;
}
