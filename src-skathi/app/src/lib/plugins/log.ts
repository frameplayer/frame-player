/**
 * What a plugin wrote to its log, and what the player has to say of its runs.
 *
 * For whoever writes or mends the plugin. Kept in memory, shown only in the settings, and in no
 * report: these are the plugin's words about the viewer's library.
 */
import { cleanLine } from './film';

export type LogLevel = 'info' | 'warn' | 'error';

const LINES = 300;
const MAX = 2000;

const logs = new Map<string, string[]>();
const listeners = new Set<(id: string) => void>();

export function logLine(id: string, level: LogLevel, text: unknown): void {
  const lines = logs.get(id) ?? [];
  // A stack keeps its lines, each of them cleaned.
  const body = String(typeof text === 'string' ? text : '').slice(0, MAX).split('\n').slice(0, 20).map((l) => cleanLine(l, 400)).filter(Boolean).join('\n    ');
  lines.push(`${new Date().toTimeString().slice(0, 8)} ${level === 'info' ? '' : `${level}: `}${body}`);
  if (lines.length > LINES) lines.splice(0, lines.length - LINES);
  logs.set(id, lines);
  for (const hear of listeners) hear(id);
}

export const pluginLog = (id: string): string => (logs.get(id) ?? []).join('\n');

export function clearLog(id: string): void {
  logs.delete(id);
  for (const hear of listeners) hear(id);
}

export function onLog(hear: (id: string) => void): () => void {
  listeners.add(hear);
  return () => listeners.delete(hear);
}
