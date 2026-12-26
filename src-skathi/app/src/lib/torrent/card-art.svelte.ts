/**
 * The picture a torrent's card shows on the start screen until a frame of the film is kept: the
 * catalog's, for a torrent opened from it. The pictures travel with the torrent's catalog origin,
 * so a card asks the catalog for nothing but the image. An origin that has none is looked up once
 * (`lookUpCatalogArt`) and the answer kept, a "none" too. Nothing at all while the catalog is
 * switched off.
 */

import { backdropUrl, canLookUpArt, catalog, lookUpOriginArt, posterUrl } from '$lib/catalog.svelte';
import { type CatalogArt, originArt } from './catalog-art';
import type { TorrentRow } from './disk';
import { rememberedTorrent, setOriginArt } from './remembered';

/// Looked up this run, by info hash: the rows on screen were read before the lookup wrote to the
/// store. Always what the store holds afterwards (`setOriginArt`).
const looked = $state<Record<string, CatalogArt>>({});
/// Asked once per torrent and run, whatever came of it: a failed request is not retried at every
/// redraw of the start screen.
const asked = new Set<string>();

function artOf(row: TorrentRow): CatalogArt | undefined {
  const origin = row.known?.origin;
  const hash = row.info_hash?.toLowerCase();
  if (!origin || !hash) return undefined;
  // The row's own origin first: a reopen from the catalog may have stored pictures after a lookup
  // cached a "none" this run.
  return originArt(origin) ?? looked[hash];
}

export function catalogArt(row: TorrentRow): string | null {
  if (!catalog.enabled || catalog.suppressed) return null;
  const art = artOf(row);
  if (!art) return null;
  return backdropUrl(art.backdrop) ?? posterUrl(art.poster);
}

/**
 * Look up, one at a time, the pictures of torrents whose origin has none. Each search is decided
 * against the store as it is then, not the rows it was handed: a history cleared or an origin
 * refreshed meanwhile sends nothing.
 */
export async function lookUpCatalogArt(rows: readonly TorrentRow[]) {
  for (const row of rows) {
    if (!canLookUpArt()) return;
    const hash = row.info_hash?.toLowerCase();
    if (!hash || asked.has(hash) || looked[hash] || !row.known?.origin || artOf(row)) continue;
    const origin = rememberedTorrent(hash)?.origin;
    if (!origin) continue;
    const kept = originArt(origin);
    if (kept) {
      looked[hash] = kept;
      continue;
    }
    asked.add(hash);
    const art = await lookUpOriginArt(origin);
    if (!art) continue;
    const stored = setOriginArt(hash, art);
    if (stored) looked[hash] = stored;
  }
}
