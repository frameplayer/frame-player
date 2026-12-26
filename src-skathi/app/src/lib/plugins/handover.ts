/**
 * What a plugin's film takes over from its own stream when another one replaces it (`playback.svelte.ts`): the
 * viewer chose another variant, or the plugin replaced a stream that failed. One film goes on; only the bytes change.
 *
 * Pure.
 */
import type { CarriedTracks, FilmVariant, PluginSource } from './sources';

/**
 * Where the replacement begins: where the film is now. At its end, a second before it, so that the viewer hears
 * what they changed and the end comes again by itself.
 */
export function carriedPlace(pos: number, dur: number): number {
  const last = dur > 0 ? Math.max(0, dur - 1) : Infinity;
  return Number.isFinite(pos) ? Math.min(Math.max(0, pos), last) : 0;
}

/** The variants of the replacement: what its answer says, and for what it leaves out, what is known already. */
export function variantsAfter(
  from: Pick<PluginSource, 'variants' | 'variant'>,
  said: { variants: FilmVariant[]; variant: string | null },
  chosen: string | null,
): { variants: FilmVariant[]; variant: string | null } {
  return { variants: said.variants.length ? said.variants : (from.variants ?? []), variant: said.variant ?? chosen ?? from.variant ?? null };
}

/**
 * The tracks the replacement opens with. Another variant is another sound, or other subtitles, by the menu it is of:
 * what its plugin names of that kind is the choice the viewer has just made, over the track that played before. The
 * other kind stays the viewer's, as both do with the same variant. `off`: they chose Off, and no subtitles is the choice.
 */
export function tracksAfter(carried: CarriedTracks, over: { variantChanged: boolean; kind: 'audio' | 'subtitle' | 'off'; audioNamed: boolean; subtitleNamed: boolean }): CarriedTracks {
  if (over.kind === 'off') return { ...carried, sub: 'no' };
  if (!over.variantChanged || !(over.kind === 'audio' ? over.audioNamed : over.subtitleNamed)) return carried;
  const after = { ...carried };
  delete after[over.kind === 'audio' ? 'audio' : 'sub'];
  return after;
}

/** The viewer's tracks with what they picked since. */
export const withPicked = (tracks: CarriedTracks | undefined, picked: PluginSource['picked']): CarriedTracks | undefined => (picked ? { ...(tracks ?? { files: [] }), ...picked } : tracks);

/** Of what was picked for a stream that never played, what still stands for the one opened in its place with `carried`. */
export function pickedStill(picked: PluginSource['picked'], carried: CarriedTracks | undefined): PluginSource['picked'] {
  if (!picked) return undefined;
  const { audio, sub } = picked;
  return { ...(audio && carried?.audio === audio ? { audio } : {}), ...(sub && carried?.sub === sub ? { sub } : {}) };
}

/** Why a plugin may not replace its stream, or null when it may. `active`: the film that plays or is being opened. */
export function replaceRefused(
  active: Pick<PluginSource, 'plugin' | 'source' | 'key' | 'session'> | null,
  asked: { plugin: string; source: string; key: string; session: unknown },
  may: { pressed: boolean; failed: boolean; alone: boolean },
): string | null {
  if (!active || active.plugin !== asked.plugin || active.session !== asked.session) return 'that session is not playing';
  if (active.key !== asked.key || active.source !== asked.source) return 'the film has to keep its key and source';
  if (!may.alone) return 'not while casting or watching together';
  if (!may.pressed && !may.failed) return 'a stream is replaced after the viewer’s press, or once after it failed';
  return null;
}
