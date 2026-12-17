/** Why a plugin is not running, as the viewer is told: the key of the sentence. Pure. */
import type { MessageKey } from '$lib/i18n.svelte';
import type { EndReason } from './session';

const WORDS: Record<EndReason, MessageKey> = {
  closed: 'plugin.end_closed',
  terminated: 'plugin.end_closed',
  timeout: 'plugin.end_timeout',
  memory: 'plugin.end_memory',
  crashed: 'plugin.end_crashed',
  silent: 'plugin.end_silent',
  flood: 'plugin.end_flood',
  start: 'plugin.end_start',
  unsupported: 'plugin.end_unsupported',
  denied: 'plugin.end_denied',
  stuck: 'plugin.end_stuck',
};

export const endWords = (reason: EndReason): MessageKey => WORDS[reason];
