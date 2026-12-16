/**
 * The consent sheet's one sentence for what costs nothing: "It can also keep its own settings on this
 * computer, show short notices". The words are the player's, one phrase for each quiet line, joined as
 * the viewer's language joins a list.
 */
import { joinList, t, type MessageKey } from '$lib/i18n.svelte';
import type { ConsentLine, LineId } from './permissions';

/** A quiet line's phrase; only the lines of the `info` tier are ever quiet. */
const CAN: Partial<Record<LineId, MessageKey>> = {
  storage: 'plugin.can_storage',
  synced: 'plugin.can_synced',
  sections: 'plugin.can_sections',
  toast: 'plugin.can_toast',
  image: 'plugin.can_image',
};

/** The sentence for `quiet` (`sheetLines`), or nothing when there is none. */
export function alsoCan(quiet: readonly ConsentLine[]): string {
  const phrases = quiet.flatMap((line) => {
    const key = CAN[line.id];
    return key ? [t(key)] : [];
  });
  return phrases.length ? t('plugin.ask_can', { list: joinList(phrases) }) : '';
}
