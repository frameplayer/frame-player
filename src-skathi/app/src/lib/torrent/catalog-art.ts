/**
 * The catalog's pictures of a torrent opened from it: what its start-screen card shows until a
 * frame of the film is kept (`card-art.svelte.ts`). Pure, and tested.
 */

import type { CatalogOrigin } from './remembered';

/** A title's pictures as TMDB paths (`/abc.jpg`); null where it has none. */
export interface CatalogArt {
  poster: string | null;
  /// The wide still, which fills the card's 16:9 slot as a frame does; the upright poster is the
  /// fallback, standing in the middle of it.
  backdrop: string | null;
}

/** What `pickCatalogArt` reads of a search result. */
export interface ArtCandidate {
  kind: 'movie' | 'tv';
  year: number | null;
  poster: string | null;
  backdrop?: string | null;
}

/**
 * The pictures of the first result that is the origin's title: a series when the release was a
 * season, a film otherwise (else a series), and the same year give or take one (a release is often dated by its
 * premiere, TMDB by its first showing somewhere). A result with no picture at all is passed over.
 * None found: both null, which the caller remembers, so the search is not made again.
 */
export function pickCatalogArt(list: readonly ArtCandidate[], origin: Pick<CatalogOrigin, 'season' | 'year'>): CatalogArt {
  const near = (year: number | null) => origin.year === null || year === null || Math.abs(year - origin.year) <= 1;
  const of = (kind: ArtCandidate['kind']) => list.find((i) => i.kind === kind && near(i.year) && (i.poster || i.backdrop));
  // No season is not proof of a film: a series picked while its details failed was remembered
  // without one. A film is preferred then, and a series of the name and year still answers.
  const hit = origin.season !== null ? of('tv') : (of('movie') ?? of('tv'));
  return { poster: hit?.poster ?? null, backdrop: hit?.backdrop ?? null };
}

/** The origin's stored pictures, or undefined for an origin written before they were kept. */
export function originArt(origin: CatalogOrigin): CatalogArt | undefined {
  if (origin.poster === undefined && origin.backdrop === undefined) return undefined;
  return { poster: origin.poster ?? null, backdrop: origin.backdrop ?? null };
}
