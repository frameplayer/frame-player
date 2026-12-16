/** The player's line icons, as the schema names them. */
import Glyph from '$lib/components/start/Glyph.svelte';
import type { GlyphName } from '$lib/components/start/Glyph.svelte';
import { ICONS } from './schema';

export { Glyph };
export type { GlyphName };

/** A prop's icon. Every name of the schema is a glyph of the player: this fails to compile where one is not. */
export function iconOf(raw: unknown): GlyphName | null {
  const names: readonly GlyphName[] = ICONS;
  return names.includes(raw as GlyphName) ? (raw as GlyphName) : null;
}
