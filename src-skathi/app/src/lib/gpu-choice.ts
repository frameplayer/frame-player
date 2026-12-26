/**
 * The graphics card's row (Settings, Video; Windows), the part without state.
 */
import type { GraphicsCards } from '$host/graphics';

/**
 * Whether there is something to choose. One card is no choice, unless another was chosen and is away: the row
 * then says so, and is the way back to Automatic.
 */
export function worthChoosing(c: GraphicsCards | null): boolean {
  return !!c && (c.cards.length > 1 || (!!c.chosen && !c.cards.some((card) => card.key === c.chosen?.key)));
}

/** The issue report's line: the card in use, and how it came to be that one. */
export function graphicsLine(c: GraphicsCards): string {
  // By the keys: a new driver may call the card something else than the name that was kept.
  const how = c.opener ? 'as the window that opened this one' : !c.chosen ? 'automatic' : c.problem ? `chosen ${c.chosen.label}: ${c.problem}` : c.activeKey === c.chosen.key ? 'chosen' : c.restart ? `${c.chosen.label} from the next start` : `${c.chosen.label} chosen, not used`;
  return `${c.active ?? '?'} (${how}), ${c.cards.length} in the machine`;
}
