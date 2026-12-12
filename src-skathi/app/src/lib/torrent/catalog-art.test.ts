import { describe, expect, it } from 'vitest';
import { originArt, pickCatalogArt, type ArtCandidate } from './catalog-art';
import type { CatalogOrigin } from './remembered';

const film = (year: number | null, over: Partial<ArtCandidate> = {}): ArtCandidate => ({
  kind: 'movie',
  year,
  poster: '/p.jpg',
  backdrop: '/b.jpg',
  ...over,
});

const origin = (over: Partial<CatalogOrigin> = {}): CatalogOrigin => ({
  url: 'https://example.org/t/1',
  title: 'Clayface',
  original: 'Clayface',
  year: 2026,
  season: null,
  quality: 2160,
  release: 'Clayface (2026) 2160p',
  ...over,
});

describe('pickCatalogArt', () => {
  it('takes the first film of the year', () => {
    expect(pickCatalogArt([film(2026, { backdrop: '/first.jpg' }), film(2026, { backdrop: '/second.jpg' })], origin())).toEqual({
      poster: '/p.jpg',
      backdrop: '/first.jpg',
    });
  });

  it('allows a year either side, and no more', () => {
    expect(pickCatalogArt([film(2025)], origin()).backdrop).toBe('/b.jpg');
    expect(pickCatalogArt([film(2027)], origin()).backdrop).toBe('/b.jpg');
    expect(pickCatalogArt([film(2024)], origin())).toEqual({ poster: null, backdrop: null });
  });

  it('matches a season with a series and a film with a film', () => {
    const series: ArtCandidate = { kind: 'tv', year: 2026, poster: '/tv.jpg', backdrop: '/tvb.jpg' };
    expect(pickCatalogArt([film(2026), series], origin({ season: 1 })).backdrop).toBe('/tvb.jpg');
    expect(pickCatalogArt([series, film(2026)], origin()).backdrop).toBe('/b.jpg');
    // No season: a film first, else a series (one picked while its details failed has none).
    expect(pickCatalogArt([series], origin()).backdrop).toBe('/tvb.jpg');
  });

  it('passes over a result with no picture', () => {
    expect(pickCatalogArt([film(2026, { poster: null, backdrop: null }), film(2026, { poster: '/q.jpg', backdrop: undefined })], origin())).toEqual({
      poster: '/q.jpg',
      backdrop: null,
    });
  });

  it('takes any year when the origin or the result has none', () => {
    expect(pickCatalogArt([film(1999)], origin({ year: null })).backdrop).toBe('/b.jpg');
    expect(pickCatalogArt([film(null)], origin()).backdrop).toBe('/b.jpg');
  });
});

describe('originArt', () => {
  it('is undefined for an origin from before the pictures were kept', () => {
    expect(originArt(origin())).toBeUndefined();
  });

  it('reads what was kept, a missing half as null', () => {
    expect(originArt(origin({ poster: '/p.jpg' }))).toEqual({ poster: '/p.jpg', backdrop: null });
    expect(originArt(origin({ poster: null, backdrop: null }))).toEqual({ poster: null, backdrop: null });
  });
});
