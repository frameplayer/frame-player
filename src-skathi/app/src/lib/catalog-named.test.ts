/** A title named from outside, and what the viewer does while its answers are on their way. */
import { expect, it, vi } from 'vitest';

const asked: string[] = [];
const { torrents, lists, detailed, opened } = vi.hoisted(() => ({
  torrents: vi.fn(),
  lists: vi.fn(async (): Promise<unknown> => []),
  detailed: vi.fn(async (): Promise<unknown> => Promise.reject(new Error('404'))),
  opened: vi.fn(async () => {}),
}));
vi.mock('./open.svelte', async (orig) => ({ ...(await orig<typeof import('./open.svelte')>()), openTorrent: opened }));
vi.mock('$host/catalog', async (orig) => ({
  ...(await orig<typeof import('$host/catalog')>()),
  catalogConfig: vi.fn(async () => null),
  catalogReady: vi.fn(async () => true),
  catalogSearch: vi.fn(async ({ query }: { query: string }) => {
    asked.push(query);
    return [];
  }),
  catalogTorrent: torrents,
  catalogReleases: lists,
  catalogDetails: detailed,
}));

import { catalog, closeCatalog, openNamedTitle, pickTitle, playRelease } from './catalog.svelte';

it('asks nothing more and raises nothing once the catalog is off', async () => {
  const named = { title: 'Фьорд', original: 'Fjord', year: 2026, kind: null };
  catalog.enabled = true;
  await openNamedTitle(named);
  expect(asked).toEqual(['Fjord', 'Фьорд']);
  expect(catalog.open).toBe(true);

  catalog.open = false;
  asked.length = 0;
  const lookup = openNamedTitle(named);
  catalog.enabled = false;
  await lookup;
  expect(asked).toEqual([]);
  expect(catalog.open).toBe(false);
});

const release = (title: string) => ({ title, torrent: null, magnet: `magnet:?xt=urn:btih:${title}`, url: null, quality: null }) as never;

it('closes the caller’s sheet for a release that opens after Back', async () => {
  catalog.enabled = true;
  const played = vi.fn();
  await openNamedTitle({ title: 'Фьорд', original: 'Fjord', year: 2026, kind: null }, { played });
  let answer!: (got: unknown) => void;
  torrents.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const playing = playRelease({ ...(release('a') as object), torrent: 'https://index.example.org/a.torrent' } as never, () => {});
  closeCatalog();
  answer({ magnet: 'magnet:?xt=urn:btih:a', info_hash: null, name: null });
  await playing;
  expect(played).toHaveBeenCalledTimes(1);
});

it('does not show the releases of the title before under the one picked now', async () => {
  catalog.suggested = 'https://index.example.org';
  let first!: (list: unknown) => void;
  lists.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
  const title = (id: number) => ({ id, kind: 'movie', title: `T${id}`, original_title: `T${id}`, year: 2026, poster: null }) as never;
  const one = pickTitle(title(1));
  await vi.waitFor(() => expect(lists).toHaveBeenCalledTimes(1));
  let details!: (got: unknown) => void;
  detailed.mockReturnValueOnce(new Promise((resolve) => (details = resolve)));
  const two = pickTitle(title(2));
  first([release('one')]);
  await one;
  expect(catalog.releases).toEqual([]);
  expect(catalog.releasePhase).toBe('loading');
  details({ ...(title(2) as object), seasons: [], runtime: null, genres: [] });
  await two;
  expect(catalog.releasePhase).toBe('ready');
});
