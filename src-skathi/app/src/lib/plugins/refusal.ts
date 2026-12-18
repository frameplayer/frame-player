/**
 * Why a plugin does not play what the viewer asked for, when it says so (`{ refused, action }` from its `open`): a
 * reason of a fixed few, said in the player's own words, and what its button does. Nothing a plugin writes is shown.
 *
 * Pure.
 */
import type { MessageKey } from '$lib/i18n.svelte';

import { asObject, cleanLine } from './film';

const REASONS = {
  'sign-in': 'plugin.refused_sign_in',
  'no-access': 'plugin.refused_no_access',
  'no-variant': 'plugin.refused_no_variant',
  unavailable: 'plugin.refused_unavailable',
  network: 'plugin.refused_network',
} as const satisfies Record<string, MessageKey>;

/** What the notice's button does. */
export type RefusedAction = { kind: 'settings' } | { kind: 'retry' } | { kind: 'section'; section: string; route?: string };

export interface Refused {
  /** The sentence, which takes the plugin's `name`; null for a reason this player does not know. */
  words: MessageKey | null;
  action: RefusedAction | null;
  /** What was not understood, for the plugin's log. */
  odd: string | null;
}

/** The plugin's own note to itself of where in a section to begin: as long as a search may be with its filters. */
const MAX_ROUTE = 2000;

/** The refusal in a plugin's answer, or null when it is not one. `sections`: the ids its manifest has. */
export function readRefusal(answer: Record<string, unknown>, sections: readonly string[]): Refused | null {
  if (answer.refused === undefined || answer.refused === null) return null;
  const said = typeof answer.refused === 'string' ? answer.refused : '';
  const words = Object.hasOwn(REASONS, said) ? REASONS[said as keyof typeof REASONS] : null;
  const odd = words ? [] : [`an unknown reason "${cleanLine(said, 40)}"`];
  let action: RefusedAction | null = null;
  const { section, route } = asObject(answer.action);
  if (answer.action === 'settings' || answer.action === 'retry') action = { kind: answer.action };
  else if (typeof section === 'string' && sections.includes(section) && (route === undefined || (typeof route === 'string' && route.length <= MAX_ROUTE)))
    action = { kind: 'section', section, ...(route === undefined ? {} : { route }) };
  else if (answer.action !== undefined && answer.action !== null) odd.push('an action it cannot have');
  return { words, action, odd: odd.length ? odd.join(', ') : null };
}
