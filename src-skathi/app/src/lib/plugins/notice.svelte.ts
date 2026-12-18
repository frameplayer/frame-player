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

export function dropPluginNotice(): void {
  clearTimeout(timer);
  pluginNotice.now = null;
}

export function showPluginNotice(notice: PluginNotice): void {
  pluginNotice.now = notice;
  keepPluginNotice(false);
}

/** Not taken away from under the pointer or the keyboard: its time runs again once they leave. */
export function keepPluginNotice(on: boolean): void {
  clearTimeout(timer);
  if (!on && pluginNotice.now) timer = setTimeout(dropPluginNotice, SHOWN_MS);
}
