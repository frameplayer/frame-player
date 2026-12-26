import Glyph from '$lib/components/start/Glyph.svelte';
import type { GlyphName } from '$lib/components/start/Glyph.svelte';
import { ICONS } from './schema';

export { Glyph };
export type { GlyphName };

/** Fails to compile when a name of the schema is no glyph of the player. */
export function iconOf(raw: unknown): GlyphName | null {
  const names: readonly GlyphName[] = ICONS;
  return names.includes(raw as GlyphName) ? (raw as GlyphName) : null;
}
