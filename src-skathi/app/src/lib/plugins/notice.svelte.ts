/**
 * What is said when a plugin does not play what the viewer asked for: one line and one button, over whatever is on
 * screen (`PluginNotice.svelte`). One at a time; the next request takes it away, and so does its own time.
 */
import type { MessageKey } from '$lib/i18n.svelte';

import type { RefusedAction } from './refusal';

/** As long as a sentence and a button take to be read and reached. */
const SHOWN_MS = 12_000;

export interface PluginNotice {
  plugin: string;
  words: MessageKey;
  action: RefusedAction;
  /** The same request again. */
  retry: () => void;
}

class Notice {
  now = $state.raw<PluginNotice | null>(null);
}

export const pluginNotice = new Notice();
let timer: ReturnType<typeof setTimeout> | undefined;
/** What is on it now: the pointer, the keyboard, or both. */
const held = new Set<'pointer' | 'focus'>();

export function dropPluginNotice(): void {
  clearTimeout(timer);
  held.clear();
  pluginNotice.now = null;
}

export function showPluginNotice(notice: PluginNotice): void {
  pluginNotice.now = notice;
  runOut();
}

function runOut(): void {
  clearTimeout(timer);
  if (!held.size && pluginNotice.now) timer = setTimeout(dropPluginNotice, SHOWN_MS);
}

/** Not taken away from under the pointer or the keyboard: its time runs again once both have left. */
export function keepPluginNotice(by: 'pointer' | 'focus', on: boolean): void {
  if (on) held.add(by);
  else held.delete(by);
  runOut();
}
