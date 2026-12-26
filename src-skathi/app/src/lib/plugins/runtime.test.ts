/**
 * The plugin system as the page runs it, with the host, the isolator and the drawing pretended:
 * what a plugin is given, what it may do and when, and what is left of it once it is off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The films handed to mpv: their addresses, and those with what makes each opening's its own. */
const opened: string[] = [];
const full: string[] = [];
/** Of each, whether it went on with the film that played: its pause is then left alone. */
const taken: boolean[] = [];
const latest = () => full.at(-1) as string;
/** What the player does before a file is handed to mpv, when a test makes it last. */
let preparing: Promise<void> | undefined;
const blanked: [string[], string][] = [];
const said: unknown[][] = [];
vi.mock('$lib/player.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/player.svelte')>()),
  loadFiles: vi.fn(async (paths: string[], claim: { stale: boolean }, _play?: boolean, takeOver?: () => Promise<boolean>) => {
    await preparing;
    if (claim.stale) return false;
    // As the player's own: a film plays, and one that takes over when it is told to.
    if (!takeOver || (await takeOver())) player.paused = false;
    taken.push(!!takeOver);
    full.push(...paths);
    opened.push(...paths.map((path) => path.split('#')[0]));
    return true;
  }),
}));
vi.mock('$lib/osd.svelte', async (orig) => ({ ...(await orig<typeof import('$lib/osd.svelte')>()), showOsd: vi.fn((...args: unknown[]) => void said.push(args)) }));
const browsed: string[] = [];
vi.mock('$host/app', async (orig) => ({ ...(await orig<typeof import('$host/app')>()), openUrl: vi.fn(async (url: string) => void browsed.push(url)) }));
vi.mock('$host/dialogs', async (orig) => ({ ...(await orig<typeof import('$host/dialogs')>()), open: vi.fn(async () => '/packages/shelf.fpplugin') }));
// It imports a component of Skathi's, which Node does not have.
vi.mock('$lib/overlays.svelte', async (orig) => ({ ...(await orig<typeof import('$lib/overlays.svelte')>()), openSettingsAt: vi.fn() }));
vi.mock('$host/settings-window', () => ({ canHostWindow: () => false, forcedSettingsPlace: () => null, windowFrame: () => null, playerMinimized: () => false, restorePlayer: () => {} }));
const commands: string[] = [];
vi.mock('$host/mpv', async (orig) => ({ ...(await orig<typeof import('$host/mpv')>()), command: vi.fn(async (name: string) => void commands.push(name)) }));
const raised: { title: string }[] = [];
let still = () => true;
let chosen = () => {};
vi.mock('$lib/catalog.svelte', async (orig) => ({ ...(await orig<typeof import('$lib/catalog.svelte')>()), openNamedTitle: vi.fn(async (named: { title: string }, arrival: { still: () => boolean; played: () => void }) => {
    raised.push(named);
    chosen = arrival.played;
    still = arrival.still;
  }) }));

import { open as openDialog } from '$host/dialogs';
import { APP_NAME } from '$lib/app-name';
import { beforeQuit } from '$lib/before-quit';
import { catalog } from '$lib/catalog.svelte';
import { dismissEnd, endOfFile, noteLocalPosition, onReachedEnd, resetEnd, resetSkipGuard } from '$lib/endscreen.svelte';
import { ownRecordOf, persistPosition } from '$lib/history.svelte';
import { t } from '$lib/i18n.svelte';
import { opening } from '$lib/open.svelte';
import { playlist } from '$lib/playlist.svelte';
import { wire } from '$lib/sync/wire.svelte';
import { restoreTrackChoice, viewerAttaches } from '$lib/tracks.svelte';
import { closeTopmost, overlays } from '$lib/overlays.svelte';
import { beginOpen, player, type Track } from '$lib/player.svelte';
import { cycleSubtitles, pickSubtitle, pickSubtitleVariant, settleOff, subtitles, toggleSubtitles } from '$lib/subtitle-choice.svelte';

import { FakeIsolator, type FakeIsolate, type FakePlugin } from './fake-isolator';
import { pluginLog } from './log';
import { initPluginPlayback, pluginFileLoaded, pluginLoadFailed, pluginPropertyChanged, pluginStreamReturns, chooseVariant, replacementFailed } from './playback.svelte';
import { answerPluginAsk, forgetGestures, initPlugins, installPluginFromFile, loadDevPlugin, manager, noteGesture, pluginById, plugins, refreshPlugins, removePlugin, revokePluginOrigin, setPluginEnabled, setPluginLevel, setPluginPermission } from './runtime.svelte';
import { connectPlugins, type FilmCookies, type PluginHost, type SurfaceOptions } from './seam';
import { dropPluginNotice, keepPluginNotice, pluginNotice } from './notice.svelte';
import { closePluginSection, initPluginSection, openPluginSection, parkPluginSection, pluginSection, setQuery, unparkPluginSection, unwindPluginSection } from './section.svelte';
import { filmToRead, noteGone, openPluginRef, optionsFor, pluginSourceOf, pluginTrackPicked, refOf, type FilmVariant } from './sources';
import { filmVariants, offeredVariants, switchPending } from './variants.svelte';
import { closeSurface, initPluginSurfaces, openSurface } from './surfaces.svelte';
import type { Choice } from './grants';
import { linkInstall, offerPluginLink } from './link-install.svelte';
import type { Manifest, Permission, PluginRecord } from './types';
import { checkPluginUpdates, FIRST_MS, initPluginUpdates, pluginUpdates, setPluginAutoUpdate, TICK_MS, updateOf, updatePlugin } from './updates.svelte';

const ID = 'org.example.shelf';
const FILM = 'https://media.example.org/films/1.mkv?key=s3cret';

const manifest = (over: Partial<Manifest> = {}): Manifest => ({
  id: ID, name: 'Shelf', version: '1.0.0', api: 1, hosts: ['media.example.org'], userHosts: true,
  permissions: [{ name: 'net' }, { name: 'player.open' }, { name: 'playback' }, { name: 'toast' }, { name: 'catalog.open' }],
  sections: [{ id: 'home', title: 'Films', search: true }], ...over,
});
const record = (over: Partial<PluginRecord> = {}): PluginRecord => ({
  manifest: manifest(), locales: { ru: { 'manifest.name': 'Полка' } }, hash: 'h1', approved: true, on: true, level: 'vm', origins: [], ...over,
});

let disk: PluginRecord[];
let next: PluginRecord;
let cookies: FilmCookies | null;
/** What each name leads to on the network, as the host would resolve it. */
let addressesOf: Record<string, string[] | null> = {};
/** The names the host was asked to look up. */
const lookups: string[] = [];
let isolator: FakeIsolator;
let views: { options: SurfaceOptions; applied: unknown[]; destroyed: boolean; held: boolean; back: () => boolean }[];
const find = (id: string) => disk.find((r) => r.manifest.id === id) as PluginRecord;

/** The package of a repository's latest release, as GitHub names its address. */
const released = (repository: string) => `https://github.com/${repository}/releases/download/v2.0.0/shelf.fpplugin`;
const host: PluginHost = {
  list: async () => structuredClone(disk),
  inspect: async () => ({ manifest: next.manifest, locales: next.locales, hash: next.hash }),
  install: async (_, hash, choice, _incumbent, on) => {
    if (hash !== next.hash) throw new Error('not the package that was looked at');
    const old = find(ID);
    disk = disk.filter((r) => r !== old).concat(withSheet({ ...next, on: old ? old.on && !old.dev : on, approved: true, origins: old?.origins ?? [] }, choice));
    return structuredClone(find(ID));
  },
  // As the host's: an approval and the sheet's switches are one change.
  setEnabled: async (id, on, _, choice) => {
    Object.assign(find(id), on ? { ...withSheet(find(id), choice), on, approved: true } : { on });
    return structuredClone(find(id));
  },
  remove: async (id) => void (disk = disk.filter((r) => r.manifest.id !== id)),
  source: async (id) => ({ code: 'code', locales: find(id).locales, hash: find(id).hash }),
  grantOrigin: async (id, origin) => [...(find(id).origins = [...new Set([...find(id).origins, origin])])],
  revokeOrigin: async (id, origin) => [...(find(id).origins = find(id).origins.filter((o) => o !== origin))],
  setLevel: async (id, level) => void (find(id).level = level),
  setPermission: async (id, permission, on) => {
    const was = (find(id).refused ?? []).filter((p) => p !== permission);
    find(id).refused = on ? was : [...was, permission];
  },
  filmCookies: async () => cookies,
  pictures: async (id) => `http://127.0.0.1:9/p/${id}/`,
  filmProxy: async () => 'http://fp:ticket@127.0.0.1:9',
  refusals: async () => [],
  blankLog: async (values, url) => void blanked.push([values, url]),
  devLinks: async () => [],
  devLink: async () => structuredClone(next),
  devFolder: async () => structuredClone(next),
  fetchLink: async (url) => ({ ticket: (issued = 't-link'), inspection: { manifest: next.manifest, locales: next.locales, hash: next.hash, from: url }, catalog: false, url }),
  fetchGithub: async (repository) => ({ ticket: (issued = 't-link'), inspection: { manifest: next.manifest, locales: next.locales, hash: next.hash, from: released(repository) }, catalog: false, url: released(repository) }),
  // As the host's: the index's entry now must still be the release the card showed, or nothing is downloaded.
  fetchCatalog: async (_id, shown) => {
    if (shown.hash !== listed.hash || shown.package !== listed.package) throw new Error(`plugin-failure:{"kind":"catalogChanged","id":"${_id}"}`);
    return { ticket: (issued = 't-catalog'), inspection: { manifest: next.manifest, locales: next.locales, hash: next.hash }, catalog: true, url: listed.package };
  },
  catalogCard: async (id) => ({
    id, version: listed.version, package: listed.package, hash: listed.hash, name: 'Shelf', names: { ru: 'Полка' }, description: { en: 'Films from home.' }, author: 'Example Author', glyph: 'M4 4h16v16H4z',
    category: 'own-server', hosts: ['media.example.org'], userHosts: true, avatar: { mime: 'image/webp', data: 'UklGRg==' },
  }),
  // As the host's: what is listed later than the files on disk.
  catalogUpdates: async () => {
    indexReads += 1;
    const have = find(ID);
    return have && have.manifest.version !== listed.version ? [{ id: ID, installed: have.manifest.version, ...listed }] : [];
  },
  // As the host's: a ticket is taken by the installation whatever comes of it, and installs once.
  installFetched: async (ticket, hash, choice, on) => {
    if (ticket !== issued) throw new Error('plugin-failure:{"kind":"gone"}');
    issued = null;
    return host.install('', hash, choice, '', on);
  },
  forgetFetched: async (ticket) => {
    if (ticket === issued) issued = null;
    forgotten.push(ticket);
  },
  privateAddresses: async (origin) => {
    lookups.push(origin);
    if (addressesOf[origin] === null) throw new Error('not found');
    return addressesOf[origin] ?? [];
  },
  pinOrigin: async (id, origin, fingerprint) => void (find(id).pins = { ...find(id).pins, [origin]: [fingerprint] }),
};
const forgotten: string[] = [];
let indexReads = 0;
/** The release the signed index lists now. */
let listed = { version: '2.0.0', package: 'https://plugins.example.com/shelf-2.0.0.fpplugin', hash: 'sha256:h2' };
/** The download the host keeps for its sheet, by its ticket. */
let issued: string | null = null;

/** The record with a consent sheet's switches in it, as the host saves them with an approval. */
function withSheet(record: PluginRecord, choice: Choice): PluginRecord {
  const named = Object.keys(choice) as Permission[];
  const refused = [...(record.refused ?? []).filter((p) => !named.includes(p)), ...named.filter((p) => choice[p] === false)];
  return { ...record, refused };
}

/** `work` while this function of the host's fails. */
async function failing(name: 'list' | 'remove' | 'setPermission' | 'revokeOrigin' | 'install' | 'installFetched' | 'setEnabled', work: () => Promise<void>): Promise<void> {
  const spy = vi.spyOn(host, name).mockRejectedValueOnce(new Error('the disk is full'));
  await work();
  spy.mockRestore();
}

type Player = Record<string, (...args: unknown[]) => Promise<unknown>>;
const playerOf = (isolate: FakeIsolate) => isolate.options.expose.player as unknown as Player;
const now = () => isolator.alive[0] as FakeIsolate;
const callsOf = (isolate: FakeIsolate, name: string) => isolate.calls.filter(([n]) => n === name).map(([, args]) => args[0] as Record<string, unknown>);
const settle = () => vi.advanceTimersByTimeAsync(0);
const guest = (over: FakePlugin = {}): FakePlugin => ({ fpStart: () => ({ playback: true }), fpMount: () => undefined, fpUnmount: () => undefined, fpOpen: () => undefined, fpPlayback: () => undefined, ...over });

vi.stubGlobal('document', { createElement: () => ({ className: '', style: {}, inert: false, replaceChildren() {}, appendChild() {}, setAttribute() {}, remove() {} }) });
connectPlugins({
  host,
  isolator: { create: (o) => isolator.create(o), supports: () => isolator.supports() },
  mountSurface: (_, __, options) => {
    const view = { options, applied: [] as unknown[], destroyed: false, held: false, back: () => false };
    views.push(view);
    return { apply: (b) => void view.applied.push(b), moved: () => {}, back: () => view.back(), hold: () => void (view.held = true), destroy: () => void (view.destroyed = true) };
  },
});
initPluginSurfaces();
initPluginPlayback();
try {
  initPluginSection();
} catch {
  // It registers its calls first; its `$effect`s have no component here.
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  commands.length = opened.length = taken.length = full.length = said.length = raised.length = browsed.length = 0;
  addressesOf = {};
  lookups.length = 0;
  views = [];
  cookies = null;
  isolator = new FakeIsolator(() => guest());
  disk = [record()];
  next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0' }) });
  listed = { version: '2.0.0', package: 'https://plugins.example.com/shelf-2.0.0.fpplugin', hash: 'sha256:h2' };
  initPlugins();
  await settle();
});

afterEach(async () => {
  answerPluginAsk(false);
  player.filePath = '';
  player.filename = null;
  pluginPropertyChanged('filename');
  // A film handed to mpv that the test never loaded is not the next test's.
  pluginLoadFailed();
  closePluginSection();
  await manager.stopAll();
  forgetGestures();
  vi.useRealTimers();
});

describe('updates from the catalog', () => {
  const DAY = 24 * 60 * 60_000;
  const offer = () => updateOf(pluginById(ID) as PluginRecord);
  /** Installed from the catalog; the inspection of a download says what it replaces, as the host's does. */
  const fromCatalog = async (over: Partial<PluginRecord> = {}) => {
    disk = [record({ catalog: true, ...over })];
    await refreshPlugins();
  };
  beforeEach(async () => {
    indexReads = 0;
    forgotten.length = 0;
    issued = null;
    setPluginAutoUpdate(false);
    pluginUpdates.checked = null;
    await fromCatalog();
    initPluginUpdates();
  });

  it('are looked for soon after the start and once a day, and offered, not installed', async () => {
    const fetch = vi.spyOn(host, 'fetchCatalog');
    await vi.advanceTimersByTimeAsync(FIRST_MS - 1);
    expect(indexReads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(indexReads).toBe(1);
    expect(offer()).toMatchObject({ version: '2.0.0' });
    // The next start the same day: the offer stands, and the site is not asked again.
    pluginUpdates.found = [];
    initPluginUpdates();
    expect(offer()).toMatchObject({ version: '2.0.0' });
    await vi.advanceTimersByTimeAsync(DAY / 2);
    expect(indexReads).toBe(1);
    await vi.advanceTimersByTimeAsync(DAY / 2 + TICK_MS);
    expect(indexReads).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('are not asked for with no plugin the catalog could update', async () => {
    await fromCatalog({ dev: true });
    await vi.advanceTimersByTimeAsync(DAY);
    expect(indexReads).toBe(0);
  });

  it('that could not be looked for are tried again in an hour, and a press says so', async () => {
    const read = vi.spyOn(host, 'catalogUpdates').mockRejectedValue(new Error('plugin-failure:{"kind":"catalogUnavailable"}'));
    await checkPluginUpdates();
    expect(pluginUpdates.checked).toBe('failed');
    await vi.advanceTimersByTimeAsync(FIRST_MS + TICK_MS);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(read).toHaveBeenCalledTimes(2);
    read.mockRestore();
  });

  it('at a press go straight to the sheet, and the offer goes with the installation', async () => {
    await checkPluginUpdates();
    const work = updatePlugin(ID);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'install', downloaded: { catalog: true, from: { category: 'own-server' } } });
    answerPluginAsk(true);
    await work;
    expect(pluginById(ID)).toMatchObject({ hash: 'h2', on: true });
    expect(offer()).toBeNull();
    expect(linkInstall.linking).toBe(false);
  });

  it('install themselves when allowed and nothing new is asked for', async () => {
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(plugins.ask).toBeNull();
    expect(pluginById(ID)).toMatchObject({ hash: 'h2', on: true });
    expect(offer()).toBeNull();
    expect(plugins.busy).toBe(false);
  });

  it.each<[string, Partial<Manifest>]>([
    ['a host', { hosts: ['media.example.org', 'other.example.org'] }],
    ['a permission', { permissions: [...manifest().permissions, { name: 'secrets' }] }],
    ['an optional permission', { permissions: [...manifest().permissions, { name: 'browser', optional: true }] }],
  ])('never install themselves with %s more, and the download is not repeated', async (_, more) => {
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', ...more }) });
    const fetch = vi.spyOn(host, 'fetchCatalog');
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS + DAY + TICK_MS);
    expect(pluginById(ID)?.hash).toBe('h1');
    expect(plugins.ask).toBeNull();
    expect(forgotten).toEqual(['t-catalog']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(offer()).toMatchObject({ version: '2.0.0', asks: '' });
    fetch.mockRestore();
  });

  it('ask about a permission the viewer withholds that the new version cannot do without', async () => {
    await fromCatalog({ manifest: manifest({ permissions: [...manifest().permissions, { name: 'secrets', optional: true }] }), refused: ['secrets'] });
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', permissions: [...manifest().permissions, { name: 'secrets' }] }) });
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(pluginById(ID)?.hash).toBe('h1');
  });

  it.each<[string, Partial<PluginRecord>]>([
    ['came from elsewhere', { catalog: undefined }],
    ['was changed since it was agreed to', { approved: false }],
  ])('never install themselves over a plugin that %s', async (_, over) => {
    await fromCatalog(over);
    const fetch = vi.spyOn(host, 'fetchCatalog');
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(offer()).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('wait while the plugin is on screen', async () => {
    openPluginSection(ID, 'home');
    await settle();
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(pluginById(ID)?.hash).toBe('h1');
    closePluginSection();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(pluginById(ID)?.hash).toBe('h2');
  });

  it('let the download go when the plugin was opened meanwhile', async () => {
    const real = host.fetchCatalog;
    const fetch = vi.spyOn(host, 'fetchCatalog').mockImplementationOnce(async (id, shown) => {
      openPluginSection(ID, 'home');
      return real(id, shown);
    });
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(forgotten).toEqual(['t-catalog']);
    expect(pluginById(ID)?.hash).toBe('h1');
    fetch.mockRestore();
  });

  /** The automatic update, with `meanwhile` happening as its package downloads. */
  const updatedWhile = async (meanwhile: () => void) => {
    const real = host.fetchCatalog;
    const fetch = vi.spyOn(host, 'fetchCatalog').mockImplementationOnce(async (id, shown) => {
      meanwhile();
      return real(id, shown);
    });
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    fetch.mockRestore();
  };

  it('stop when they are switched off while the package downloads', async () => {
    await updatedWhile(() => setPluginAutoUpdate(false));
    expect(pluginById(ID)?.hash).toBe('h1');
    expect(forgotten).toEqual(['t-catalog']);
  });

  it('wait for a film on its way', async () => {
    await updatedWhile(() => (opening.busy = true));
    opening.busy = false;
    expect(pluginById(ID)?.hash).toBe('h1');
  });

  it('ask about a package that comes from another place', async () => {
    await fromCatalog({ from: 'https://elsewhere.example.net/shelf-1.0.0.fpplugin' });
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(pluginById(ID)?.hash).toBe('h1');
    expect(offer()?.asks).toBe('');
  });

  it('are tried again once the viewer gives what the new version needs', async () => {
    const asks = [...manifest().permissions, { name: 'secrets' as const }];
    await fromCatalog({ manifest: manifest({ permissions: [...manifest().permissions, { name: 'secrets', optional: true }] }), refused: ['secrets'] });
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', permissions: asks }) });
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(offer()?.asks).toBe('secrets');
    await setPluginPermission(pluginById(ID) as PluginRecord, 'secrets', true);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(pluginById(ID)?.hash).toBe('h2');
  });

  it('leave the new code running where the plugin was opened as it was replaced', async () => {
    const real = host.installFetched;
    const install = vi.spyOn(host, 'installFetched').mockImplementationOnce(async (...args) => {
      openPluginSection(ID, 'home');
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 10));
      return real(...args);
    });
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS + 20);
    expect(pluginById(ID)?.hash).toBe('h2');
    expect(isolator.alive).toHaveLength(1);
    expect(now().options.name).toContain('h2');
    install.mockRestore();
  });

  it('take back a failed answer once a later check is answered', async () => {
    const read = vi.spyOn(host, 'catalogUpdates').mockRejectedValueOnce(new Error('x'));
    await checkPluginUpdates();
    expect(pluginUpdates.checked).toBe('failed');
    await vi.advanceTimersByTimeAsync(FIRST_MS + 60 * 60_000 + TICK_MS);
    expect(pluginUpdates.checked).toBe('done');
    read.mockRestore();
  });

  it('that fail say nothing and are tried again in an hour', async () => {
    const fetch = vi.spyOn(host, 'fetchCatalog').mockRejectedValue(new Error('plugin-failure:{"kind":"slow","host":""}'));
    setPluginAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_MS + TICK_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(plugins.error).toBe('');
    fetch.mockRestore();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(pluginById(ID)?.hash).toBe('h2');
  });
});

/** The film as mpv has it: opened, with its place and its length. */
function playing(url: string, at: number, length: number) {
  player.filePath = url;
  player.filename = 'film';
  player.duration = length;
  pluginFileLoaded();
  player.timePos = at;
  pluginPropertyChanged('time-pos');
}

describe('a plugin’s section', () => {
  it('starts the plugin when it is opened, mounts it, and lets it go when it is closed', async () => {
    expect(isolator.made).toHaveLength(0);
    openPluginSection(ID, 'home');
    await settle();
    expect(isolator.alive).toHaveLength(1);
    const surface = pluginSection.open?.surface.n;
    expect(now().calls.find(([n]) => n === 'fpMount')?.[1]).toEqual([surface, { kind: 'section', id: 'home' }]);
    closePluginSection();
    await settle();
    expect(now().calls.at(-1)).toEqual(['fpUnmount', [surface]]);
    expect(views[0].destroyed).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(isolator.alive).toHaveLength(0);
  });

  it('draws what comes for it, and nothing that comes for another surface', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const n = pluginSection.open?.surface.n as number;
    now().send({ t: 'ops', s: n + 1, b: new ArrayBuffer(1) });
    now().send({ t: 'ops', s: 'x', b: new ArrayBuffer(1) });
    now().send(null);
    expect(views[0].applied).toHaveLength(0);
    now().send({ t: 'ops', s: n, b: new ArrayBuffer(1) });
    now().send({ t: 'title', s: n, title: 'A‮page' });
    expect(views[0].applied).toHaveLength(1);
    expect(pluginSection.shown?.drawn).toBe(true);
    expect(pluginSection.shown?.title).toBe('A page');
  });

  it('is empty, and not on its way, when the plugin mounted it with nothing in it', async () => {
    openPluginSection(ID, 'home');
    await settle();
    expect(views[0].applied).toHaveLength(0);
    expect(pluginSection.shown?.drawn).toBe(true);
  });

  it('closes after the settings over it, and before what is under it', async () => {
    openPluginSection(ID, 'home');
    overlays.settings = true;
    overlays.settingsApart = false;
    closeTopmost();
    expect(overlays.settings).toBe(false);
    expect(pluginSection.open).not.toBeNull();
    closeTopmost();
    expect(pluginSection.open).toBeNull();
  });

  it('gives Escape to the page’s own way back first, and then to the search and the section', async () => {
    openPluginSection(ID, 'home');
    await settle();
    setQuery('river');
    await vi.advanceTimersByTimeAsync(400);
    const [section, found] = views;
    const backs: string[] = [];
    const once = (name: string) => () => backs[backs.push(name) - 2] !== name;
    section.back = once('section');
    found.back = once('found');
    closeTopmost();
    // The page did not react: Escape is the player's again.
    expect(pluginSection.query).toBe('river');
    closeTopmost();
    expect(pluginSection.query).toBe('');
    expect(pluginSection.open).not.toBeNull();
    closeTopmost();
    expect(backs).toEqual(['found', 'found', 'section']);
    // A page that failed is not on screen.
    now().send({ t: 'error', s: pluginSection.open?.surface.n, message: 'gone', fatal: true });
    closeTopmost();
    expect(backs).toHaveLength(3);
    expect(pluginSection.open).toBeNull();
  });

  it('takes the way back for the viewer’s press', async () => {
    openPluginSection(ID, 'home');
    await settle();
    forgetGestures();
    await expect(playerOf(now()).open({ key: '1', url: FILM })).rejects.toThrow('press');
    views[0].options.post({ t: 'ev', s: 1, n: 2, e: 'back', v: {} });
    await playerOf(now()).open({ key: '1', url: FILM });
    expect(opened).toEqual([FILM]);
  });

  it('takes a card’s play button for the viewer’s press', async () => {
    openPluginSection(ID, 'home');
    await settle();
    forgetGestures();
    views[0].options.post({ t: 'ev', s: 1, n: 2, e: 'play', v: {} });
    await playerOf(now()).open({ key: '1', url: FILM });
    expect(opened).toEqual([FILM]);
  });

  it('takes a choice in a card’s menu for the viewer’s press, which a page in the browser may follow', async () => {
    // A plugin of its own: the pages a minute are counted by plugin, and another test opens them all.
    const id = 'org.example.menu';
    disk = [record({ manifest: manifest({ id, permissions: [...manifest().permissions, { name: 'browser' }] }) })];
    await refreshPlugins();
    openPluginSection(id, 'home');
    await settle();
    forgetGestures();
    const { openExternal } = playerOf(now());
    await expect(openExternal('https://example.org/film/123')).rejects.toThrow('press');
    views[0].options.post({ t: 'ev', s: 1, n: 2, e: 'menu', v: { id: 'site' } });
    await openExternal('https://example.org/film/123');
    expect(browsed).toEqual(['https://example.org/film/123']);
  });

  it('tells the plugin at its start which permissions it has, the withheld left out', async () => {
    disk = [record({ refused: ['playback'] })];
    await refreshPlugins();
    openPluginSection(ID, 'home');
    await settle();
    expect(callsOf(now(), 'fpStart')[0].capabilities).toEqual(['net', 'player.open', 'catalog.open', 'toast']);
    await setPluginPermission(pluginById(ID) as PluginRecord, 'playback', true);
    await settle();
    expect(isolator.made).toHaveLength(2);
    expect(callsOf(now(), 'fpStart')[0].capabilities).toContain('playback');
  });

  it('is drawn again in its place after a crash', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const surface = pluginSection.open?.surface;
    now().finish({ reason: 'crashed' });
    await settle();
    expect(isolator.made).toHaveLength(2);
    expect(pluginSection.open?.surface).toBe(surface);
    expect(now().calls.some(([n, args]) => n === 'fpMount' && args[0] === surface?.n)).toBe(true);
  });

  it('keeps its last drawing, deaf, in the settings until the next isolate has drawn its own', async () => {
    const surface = openSurface(ID, { kind: 'settings' });
    try {
      await settle();
      now().send({ t: 'ops', s: surface.n, b: new ArrayBuffer(1) });
      expect(surface.drawn).toBe(true);
      let mounted = () => {};
      isolator.plugin = () => guest({ fpMount: () => new Promise<void>((done) => (mounted = done)) });
      // As a permission given or taken back does.
      void manager.restart(ID).catch(() => {});
      await settle();
      expect(isolator.made).toHaveLength(2);
      // The slot shows what it showed: no placeholder in between.
      expect(surface.drawn).toBe(true);
      expect(views[0].destroyed).toBe(false);
      expect(views[0].held).toBe(true);
      expect(views[0].options.post({ t: 'ev', s: surface.n, n: 1, e: 'press', v: {} })).toBe(false);
      // Another one before that one drew: the drawing kept is still the first, and the one that never drew goes.
      void manager.restart(ID).catch(() => {});
      await settle();
      expect(isolator.made).toHaveLength(3);
      expect(views[0].destroyed).toBe(false);
      expect(views[1].destroyed).toBe(true);
      expect(surface.drawn).toBe(true);
      mounted();
      await settle();
      expect(views[0].destroyed).toBe(true);
      expect(views[2].destroyed).toBe(false);
      expect(surface.drawn).toBe(true);
    } finally {
      closeSurface(surface);
    }
  });

  it('lets the kept drawing go when the next isolate ends before it drew', async () => {
    const surface = openSurface(ID, { kind: 'settings' });
    try {
      await settle();
      now().send({ t: 'ops', s: surface.n, b: new ArrayBuffer(1) });
      isolator.plugin = () => guest({ fpMount: () => new Promise<void>(() => {}) });
      void manager.restart(ID).catch(() => {});
      await settle();
      expect(views[0].destroyed).toBe(false);
      await setPluginEnabled(pluginById(ID)!, false);
      await settle();
      expect(views[0].destroyed).toBe(true);
      expect(views[1].destroyed).toBe(true);
      expect(surface.drawn).toBe(false);
    } finally {
      closeSurface(surface);
    }
  });

  it('says what the plugin failed with when it cannot be mounted', async () => {
    isolator.plugin = () => guest({ fpMount: () => Promise.reject(new Error('no such page')) });
    openPluginSection(ID, 'home');
    await settle();
    expect(pluginSection.shown?.error).toBe('no such page');
    expect(isolator.alive).toHaveLength(1);
  });

  it('shows pictures only from where the plugin may reach', async () => {
    openPluginSection(ID, 'home');
    await settle();
    expect(views[0].options.allowedImage('https://media.example.org/p.jpg')).toBe(true);
    expect(views[0].options.allowedImage('https://tracker.example.net/p.gif')).toBe(false);
  });

  it('is put aside as it is for its film, and comes back', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const surface = pluginSection.open?.surface;
    parkPluginSection();
    expect(pluginSection.open).toBeNull();
    expect(views[0].destroyed).toBe(false);
    unparkPluginSection();
    expect(pluginSection.open?.surface).toBe(surface);
    expect(unwindPluginSection()).toBe(true);
    expect(pluginSection.open).toBeNull();
    expect(views[0].destroyed).toBe(true);
  });
});

it('searches on where a film cut a search short, and not again where it was done', async () => {
  openPluginSection(ID, 'home');
  const words = () => callsOf(now(), 'fpMount').length && now().calls.filter(([n]) => n === 'fpMount').map(([, args]) => (args[1] as { query?: string }).query).filter(Boolean);
  setQuery('river');
  await vi.advanceTimersByTimeAsync(400);
  parkPluginSection();
  unparkPluginSection();
  await settle();
  expect(words()).toEqual(['river']);
  setQuery('winter');
  forgetGestures();
  parkPluginSection();
  await vi.advanceTimersByTimeAsync(400);
  unparkPluginSection();
  await settle();
  expect(words()).toEqual(['river', 'winter']);
  expect(pluginSection.next).not.toBeNull();
  // Coming back is no press.
  await expect(playerOf(now()).open({ key: '1', url: FILM })).rejects.toThrow('press');
});

describe('switching a plugin off', () => {
  it('ends it at once, whatever it was doing, and refuses what it still asks', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const isolate = now();
    const call = playerOf(isolate);
    const off = setPluginEnabled(pluginById(ID) as PluginRecord, false);
    expect(manager.live(ID)).toBeNull();
    expect(plugins.active).toHaveLength(0);
    await expect(call.open({ key: '1', url: FILM })).rejects.toThrow('off');
    await off;
    expect(isolate.dead).toBe(true);
    expect(opened).toEqual([]);
  });

  it('holds for a film being opened at that moment', async () => {
    openPluginSection(ID, 'home');
    await settle();
    host.filmCookies = () => new Promise((resolve) => setTimeout(() => resolve(null), 50));
    const film = playerOf(now()).open({ key: '1', url: FILM });
    film.catch(() => {});
    await settle();
    void setPluginEnabled(pluginById(ID) as PluginRecord, false);
    await vi.advanceTimersByTimeAsync(60);
    await expect(film).rejects.toThrow('off');
    expect(opened).toEqual([]);
    host.filmCookies = async () => cookies;
  });

  it('is undone on the page when the host could not', async () => {
    const was = host.setEnabled;
    host.setEnabled = () => Promise.reject(new Error('the disk is full'));
    await setPluginEnabled(pluginById(ID) as PluginRecord, false);
    host.setEnabled = was;
    expect(plugins.error).toBe('the disk is full');
    expect(plugins.active).toHaveLength(1);
  });

  it('takes a list that cannot be read for no news: what runs goes on', async () => {
    openPluginSection(ID, 'home');
    await settle();
    await failing('list', refreshPlugins);
    expect(plugins.list).toHaveLength(1);
    expect(isolator.alive).toHaveLength(1);
  });

  it('ends one the host no longer lists', async () => {
    openPluginSection(ID, 'home');
    await settle();
    disk = [];
    await refreshPlugins();
    await settle();
    expect(isolator.alive).toHaveLength(0);
  });
});

describe('installing', () => {
  it('holds a link back from the picker to the end of the picked file’s sheet', async () => {
    let pick: (path: string) => void = () => {};
    vi.mocked(openDialog).mockImplementationOnce(() => new Promise((resolve) => (pick = resolve)));
    const work = installPluginFromFile();
    await settle();
    expect(plugins.picking).toBe(true);
    // A link that arrives while the picker is open puts no question, which would take the sheet's place.
    await offerPluginLink({ kind: 'url', url: 'https://plugins.example.com/a.fpplugin', hash: `sha256:${'ab'.repeat(32)}` });
    expect(plugins.ask).toBeNull();
    pick('/packages/shelf.fpplugin');
    await settle();
    expect(plugins.ask?.kind).toBe('install');
    expect(plugins.picking).toBe(true);
    answerPluginAsk(true);
    await work;
    expect(plugins.picking).toBe(false);
    expect(pluginById(ID)?.hash).toBe('h2');
  });

  it('asks first, and leaves everything as it is on a no', async () => {
    const work = installPluginFromFile();
    await settle();
    expect(plugins.ask?.kind).toBe('install');
    answerPluginAsk(false);
    await work;
    expect(pluginById(ID)?.manifest.version).toBe('1.0.0');
  });

  it('updates a running plugin: the old code is gone before the new starts, and it stays on', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const old = now();
    const work = installPluginFromFile();
    await settle();
    expect(old.dead).toBe(false);
    answerPluginAsk(true);
    await work;
    await settle();
    expect(old.dead).toBe(true);
    expect(pluginById(ID)).toMatchObject({ on: true, approved: true, hash: 'h2' });
    expect(isolator.alive).toHaveLength(1);
    expect(now().calls.some(([n]) => n === 'fpMount')).toBe(true);
  });

  it('changes no file of a plugin whose old code does not stop', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const install = vi.spyOn(host, 'install');
    // Waited for until `GONE_MS`, and still there (`manager.test.ts` has the wait itself).
    const stuck = vi.spyOn(manager, 'stuck').mockReturnValue(true);
    const work = installPluginFromFile();
    await settle();
    answerPluginAsk(true);
    await work;
    stuck.mockRestore();
    expect(install).not.toHaveBeenCalled();
    expect(plugins.error).not.toBe('');
    expect(pluginById(ID)?.hash).not.toBe('h2');
    install.mockRestore();
  });

  it('leaves the switch to the host, which keeps it', async () => {
    const set = vi.spyOn(host, 'setEnabled');
    const work = installPluginFromFile();
    await settle();
    answerPluginAsk(true);
    await work;
    expect(set).not.toHaveBeenCalled();
    expect(pluginById(ID)).toMatchObject({ on: true, hash: 'h2' });
    // A package in the place of a developer's folder comes off.
    disk = [record({ dev: true })];
    await refreshPlugins();
    const again = installPluginFromFile();
    await settle();
    answerPluginAsk(true);
    await again;
    expect(set).toHaveBeenCalledTimes(1);
    expect(pluginById(ID)).toMatchObject({ on: true, hash: 'h2' });
    set.mockRestore();
  });

  it('says a package over a developer’s folder is installed and off when it cannot be switched back on', async () => {
    disk = [record({ dev: true })];
    await refreshPlugins();
    const set = vi.spyOn(host, 'setEnabled').mockRejectedValueOnce(new Error('plugin-failure:{"kind":"locked"}'));
    const work = installPluginFromFile();
    await settle();
    answerPluginAsk(true);
    await work;
    // Not "nothing was changed": the package is installed, off.
    expect(plugins.error).toBe(t('plugin.installed_left_off', { id: ID }));
    expect(pluginById(ID)).toMatchObject({ on: false, hash: 'h2' });
    set.mockRestore();
  });

  it('switches on only the record the sheet showed as replaced, never the list’s older copy', async () => {
    const set = vi.spyOn(host, 'setEnabled');
    const inspect = vi.spyOn(host, 'inspect');
    // The list holds it on; another player removed it before the package was looked at: a new plugin.
    expect(pluginById(ID)?.on).toBe(true);
    disk = [];
    inspect.mockResolvedValueOnce({ manifest: next.manifest, locales: next.locales, hash: next.hash, installed: null, incumbent: 'none' });
    const work = installPluginFromFile();
    await settle();
    answerPluginAsk(true);
    await work;
    expect(set).not.toHaveBeenCalled();
    expect(pluginById(ID)).toMatchObject({ on: false, hash: 'h2' });
    // Switched off by another player before the look: the host keeps it off, and so does the page.
    disk = [record()];
    await refreshPlugins();
    find(ID).on = false;
    inspect.mockResolvedValueOnce({ manifest: next.manifest, locales: next.locales, hash: next.hash, installed: record({ on: false }), incumbent: 'off' });
    const again = installPluginFromFile();
    await settle();
    answerPluginAsk(true);
    await again;
    expect(set).not.toHaveBeenCalled();
    expect(pluginById(ID)).toMatchObject({ on: false, hash: 'h2' });
    set.mockRestore();
    inspect.mockRestore();
  });

  it('switches a new plugin on only when the answer said so, and never an update', async () => {
    const set = vi.spyOn(host, 'setEnabled');
    const install = vi.spyOn(host, 'install');
    disk = [];
    await refreshPlugins();
    const work = installPluginFromFile();
    await settle();
    answerPluginAsk(true, {}, true);
    await work;
    // In the installation's own change: a second one could meet another player's plugin under the id.
    expect(install.mock.lastCall?.[4]).toBe(true);
    expect(pluginById(ID)).toMatchObject({ on: true, approved: true, hash: 'h2' });
    // The sheet of an update has no such answer; one that came all the same changes no switch.
    disk = [record({ on: false })];
    await refreshPlugins();
    const again = installPluginFromFile();
    await settle();
    answerPluginAsk(true, {}, true);
    await again;
    expect(install.mock.lastCall?.[4]).toBe(false);
    expect(set).not.toHaveBeenCalled();
    expect(pluginById(ID)).toMatchObject({ on: false, hash: 'h2' });
    set.mockRestore();
    install.mockRestore();
  });

  it('gives what the sheet’s switches gave with the approval itself, before anything of it runs', async () => {
    const asks = [{ name: 'net' }, { name: 'toast', optional: true }, { name: 'catalog.open', optional: true }] as Manifest['permissions'];
    disk = [];
    await refreshPlugins();
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', permissions: asks }), refused: ['toast', 'catalog.open'] });
    const install = vi.spyOn(host, 'install');
    const told = vi.spyOn(host, 'setPermission');
    const work = installPluginFromFile();
    await settle();
    answerPluginAsk(true, { toast: true, 'catalog.open': false });
    await work;
    expect(install.mock.calls.at(-1)?.[2]).toEqual({ toast: true, 'catalog.open': false });
    expect(pluginById(ID)?.refused).toEqual(['catalog.open']);
    // An update keeps what was given; what is switched off on its sheet is taken back.
    next = record({ hash: 'h3', manifest: manifest({ version: '3.0.0', permissions: asks }), refused: ['catalog.open'] });
    const again = installPluginFromFile();
    await settle();
    answerPluginAsk(true, { toast: false, 'catalog.open': false });
    await again;
    expect(pluginById(ID)?.refused?.toSorted()).toEqual(['catalog.open', 'toast']);
    // Never a second call after the approval, which could fail and leave it approved with more.
    expect(told).not.toHaveBeenCalled();
    install.mockRestore();
    told.mockRestore();
  });

  it('keeps the old files and what was agreed to for them when the host could not take an update', async () => {
    const asks = [{ name: 'net' }, { name: 'toast', optional: true }] as Manifest['permissions'];
    disk = [record({ manifest: manifest({ permissions: asks }) })];
    await refreshPlugins();
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', permissions: asks }) });
    const work = installPluginFromFile();
    await settle();
    await failing('install', async () => {
      answerPluginAsk(true, { toast: false });
      await work;
    });
    expect(plugins.error).toBe('the disk is full');
    expect(find(ID)).toMatchObject({ hash: 'h1', approved: true });
    expect(pluginById(ID)?.hash).toBe('h1');
  });

  it('asks again, and starts nothing, when the host could not take the approval with the sheet’s switches', async () => {
    const asks = [{ name: 'net' }, { name: 'toast', optional: true }] as Manifest['permissions'];
    // Given before, as files that changed since keep it; the sheet takes it back.
    disk = [record({ manifest: manifest({ permissions: asks }), on: false, approved: false })];
    await refreshPlugins();
    const work = setPluginEnabled(pluginById(ID) as PluginRecord, true);
    await settle();
    expect(plugins.ask?.kind).toBe('enable');
    await failing('setEnabled', async () => {
      answerPluginAsk(true, { toast: false });
      await work;
    });
    await settle();
    expect(plugins.error).toBe('the disk is full');
    expect(find(ID)).toMatchObject({ on: false, approved: false });
    expect(pluginById(ID)).toMatchObject({ on: false, approved: false });
    expect(isolator.alive).toHaveLength(0);
    // The next switch shows the sheet again, and what it withholds is saved with the approval.
    const again = setPluginEnabled(pluginById(ID) as PluginRecord, true);
    await settle();
    expect(plugins.ask?.kind).toBe('enable');
    answerPluginAsk(true, { toast: false });
    await again;
    expect(find(ID)).toMatchObject({ on: true, approved: true, refused: ['toast'] });
    expect(pluginById(ID)?.refused).toEqual(['toast']);
  });

  it('loads a developer’s folder over the one that runs: its open page is the new code’s', async () => {
    disk = [record({ dev: true })];
    await refreshPlugins();
    openPluginSection(ID, 'home');
    await settle();
    const old = now();
    next = { ...next, dev: true, on: true, approved: true };
    disk = [next];
    await loadDevPlugin('/work/shelf');
    await settle();
    expect(old.dead).toBe(true);
    expect(isolator.alive).toHaveLength(1);
    expect(now().calls.some(([n]) => n === 'fpMount')).toBe(true);
  });

  it('lists a package it cannot read as one that cannot run', async () => {
    disk = [record({ manifest: { ...manifest(), hosts: ['*'] } })];
    await refreshPlugins();
    expect(pluginById(ID)?.problem).toContain('not a host name');
    expect(plugins.active).toHaveLength(0);
    openPluginSection(ID, 'home');
    await settle();
    expect(isolator.made).toHaveLength(0);
  });

  it('removes the plugin with what the player kept of its films', async () => {
    noteGesture(ID);
    await manager.ensure(ID);
    await playerOf(now()).open({ key: '1', url: FILM, title: 'A film' });
    playing(latest(), 500, 3600);
    persistPosition(latest(), 500, 3600);
    expect(ownRecordOf(`plugin://${ID}/_/1`)?.pos).toBe(500);
    await removePlugin(pluginById(ID) as PluginRecord);
    expect(ownRecordOf(`plugin://${ID}/_/1`)).toBeNull();
    expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) as string)).join()).not.toContain('org.example.shelf');
    expect(plugins.list).toHaveLength(0);
  });
});

it('switched off while the player prepares its film sends nothing to mpv', async () => {
  noteGesture(ID);
  await manager.ensure(ID);
  const { loadFiles } = await import('$lib/player.svelte');
  let go: () => void = () => {};
  vi.mocked(loadFiles).mockImplementationOnce(async (paths: string[], claim?: { stale: boolean }) => {
    await new Promise<void>((resolve) => (go = resolve));
    if (claim?.stale) return false;
    full.push(...paths);
    return true;
  });
  const asked = playerOf(now()).open({ key: '1', url: FILM, title: 'A film' }).catch((e: unknown) => e);
  await settle();
  const off = setPluginEnabled(pluginById(ID) as PluginRecord, false);
  await settle();
  go();
  expect(await asked).toBeInstanceOf(Error);
  await off;
  expect(full).toHaveLength(0);
});

describe('a plugin link', () => {
  const hash = `sha256:${'ab'.repeat(32)}`;
  const url = 'https://plugins.example.com/releases/shelf-2.0.0.fpplugin';
  // The limit's clock goes on from one test to the next: each starts minutes after the last.
  let clock = Date.UTC(2026, 0, 1);
  beforeEach(() => {
    forgotten.length = 0;
    vi.setSystemTime((clock += 10 * 60_000));
  });

  it('only asks, and fetches nothing, until the viewer says yes', async () => {
    const fetch = vi.spyOn(host, 'fetchLink');
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    // A link's own address says nothing of what it is: no card before the press.
    expect(plugins.ask).toEqual({ kind: 'link', link: { kind: 'url', url, hash }, card: null });
    expect(fetch).not.toHaveBeenCalled();
    answerPluginAsk(true);
    await settle();
    expect(fetch).toHaveBeenCalledWith(url, hash);
    // The sheet a file gets, saying where it came from: a link, not the catalog.
    expect(plugins.ask).toMatchObject({ kind: 'install', downloaded: { catalog: false, url } });
    expect(linkInstall.fetching).toBe('plugins.example.com');
    answerPluginAsk(true);
    await work;
    expect(pluginById(ID)).toMatchObject({ hash: 'h2' });
    expect(linkInstall.fetching).toBeNull();
    // Taken by the installation: nothing is left to forget.
    expect(issued).toBeNull();
    expect(forgotten).toEqual([]);
    fetch.mockRestore();
  });

  it('holds a plugin’s certificate question until the link’s own sheet is answered', async () => {
    const NAS = 'https://nas.example.com:8920';
    const print = 'ef'.repeat(32);
    disk = [record({ origins: [NAS] })];
    await refreshPlugins();
    await manager.ensure(ID);
    const real = host.fetchLink;
    let arrive = () => {};
    const fetch = vi.spyOn(host, 'fetchLink').mockImplementationOnce((u, h) => new Promise((resolve) => (arrive = () => resolve(real(u, h)))));
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    answerPluginAsk(true);
    await settle();
    // While the package downloads, the plugin meets a certificate and the viewer presses in it.
    (now() as FakeIsolate & { onnetwork?: (e: unknown) => void }).onnetwork?.({ kind: 'certificate-refused', origin: NAS, fingerprint: print });
    noteGesture(ID);
    await settle();
    expect(plugins.ask).toBeNull();
    arrive();
    await settle();
    expect(plugins.ask?.kind).toBe('install');
    answerPluginAsk(false);
    await work;
    // Not lost: put at the next press.
    noteGesture(ID);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'certificate', origin: NAS, fingerprint: print });
    fetch.mockRestore();
  });

  it('refuses a plugin’s address question for now while the link downloads, and asks it at the next request', async () => {
    const HOME = 'http://192.168.1.20:8420';
    await manager.ensure(ID);
    const real = host.fetchLink;
    let arrive = () => {};
    const fetch = vi.spyOn(host, 'fetchLink').mockImplementationOnce((u, h) => new Promise((resolve) => (arrive = () => resolve(real(u, h)))));
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    answerPluginAsk(true);
    await settle();
    // While the package downloads, the viewer presses in the plugin and it asks for an address.
    noteGesture(ID);
    expect(await playerOf(now()).requestOrigin(HOME)).toBe(false);
    expect(plugins.ask).toBeNull();
    arrive();
    await settle();
    // The link still gets its sheet.
    expect(plugins.ask?.kind).toBe('install');
    answerPluginAsk(false);
    await work;
    // Asked for again, it is asked about.
    noteGesture(ID);
    void playerOf(now()).requestOrigin(HOME);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'origin', origin: HOME });
    fetch.mockRestore();
  });

  it('saves what the sheet withholds with the approval of the download, and nothing after it', async () => {
    const asks = [{ name: 'net' }, { name: 'toast', optional: true }] as Manifest['permissions'];
    disk = [];
    await refreshPlugins();
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', permissions: asks }) });
    const installed = vi.spyOn(host, 'installFetched');
    const told = vi.spyOn(host, 'setPermission');
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    answerPluginAsk(true);
    await settle();
    expect(plugins.ask?.kind).toBe('install');
    answerPluginAsk(true, { toast: false });
    await work;
    expect(installed).toHaveBeenCalledWith('t-link', 'h2', { toast: false }, false);
    expect(find(ID)).toMatchObject({ approved: true, on: false, refused: ['toast'] });
    expect(pluginById(ID)?.refused).toEqual(['toast']);
    expect(told).not.toHaveBeenCalled();
    installed.mockRestore();
    told.mockRestore();
  });

  it('leaves a new plugin unapproved when the host could not install the download', async () => {
    const asks = [{ name: 'net' }, { name: 'toast', optional: true }] as Manifest['permissions'];
    disk = [];
    await refreshPlugins();
    next = record({ hash: 'h2', manifest: manifest({ version: '2.0.0', permissions: asks }) });
    const told = vi.spyOn(host, 'setPermission');
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    answerPluginAsk(true);
    await settle();
    await failing('installFetched', async () => {
      answerPluginAsk(true, { toast: false });
      await settle();
    });
    if (plugins.ask?.kind === 'notice') answerPluginAsk(false);
    await work;
    expect(plugins.error).toBe('the disk is full');
    expect(disk).toEqual([]);
    expect(pluginById(ID)).toBeUndefined();
    expect(told).not.toHaveBeenCalled();
    expect(isolator.alive).toHaveLength(0);
    told.mockRestore();
  });

  it('lets the download go when the installation stops before it is handed over', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const stuck = vi.spyOn(manager, 'stuck').mockReturnValue(true);
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    answerPluginAsk(true);
    await settle();
    expect(plugins.ask?.kind).toBe('install');
    answerPluginAsk(true);
    await settle();
    // The old code did not end: nothing is installed, the viewer is told, and the download goes.
    expect(plugins.ask).toEqual({ kind: 'notice', message: t('plugin.end_stuck') });
    expect(forgotten).toEqual(['t-link']);
    expect(issued).toBeNull();
    answerPluginAsk(false);
    await work;
    stuck.mockRestore();
    expect(pluginById(ID)?.hash).toBe('h1');
  });

  it('is the catalog’s only by the host’s word, and a no lets the download go', async () => {
    const fetch = vi.spyOn(host, 'fetchCatalog');
    const work = offerPluginLink({ kind: 'catalog', id: ID });
    await settle();
    // The card is the signed index's, read before the question; nothing is downloaded yet.
    expect(plugins.ask).toMatchObject({ kind: 'link', link: { kind: 'catalog', id: ID }, card: { id: ID, name: 'Полка', category: 'own-server', userHosts: true } });
    expect(fetch).not.toHaveBeenCalled();
    answerPluginAsk(true);
    await settle();
    // The sheet keeps the index's category and picture for the files the index names.
    expect(plugins.ask).toMatchObject({ kind: 'install', downloaded: { catalog: true, from: { category: 'own-server', avatar: { mime: 'image/webp' } } } });
    fetch.mockRestore();
    answerPluginAsk(false);
    await work;
    expect(forgotten).toEqual(['t-catalog']);
    expect(pluginById(ID)?.hash).toBe('h1');
  });

  it('downloads only the release its question showed, and asks again when the index lists another', async () => {
    const fetch = vi.spyOn(host, 'fetchCatalog');
    const work = offerPluginLink({ kind: 'catalog', id: ID });
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'link', card: { version: '2.0.0', release: { hash: 'sha256:h2' } } });
    // A later verified index lists another release, from another host, while the question is up.
    listed = { version: '2.1.0', package: 'https://elsewhere.example.net/shelf-2.1.0.fpplugin', hash: 'sha256:h3' };
    next = record({ hash: 'h3', manifest: manifest({ version: '2.1.0' }) });
    answerPluginAsk(true);
    await settle();
    // The press was for 2.0.0: nothing was downloaded, and the viewer is shown the new release first.
    expect(fetch).toHaveBeenCalledWith(ID, { package: 'https://plugins.example.com/shelf-2.0.0.fpplugin', hash: 'sha256:h2' });
    expect(issued).toBeNull();
    expect(plugins.ask).toMatchObject({ kind: 'link', card: { version: '2.1.0', release: { hash: 'sha256:h3', package: listed.package } } });
    answerPluginAsk(true);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'install', downloaded: { catalog: true, url: listed.package, from: { category: 'own-server' } } });
    fetch.mockRestore();
    answerPluginAsk(false);
    await work;
  });

  it('keeps the card’s picture off the sheet of files other than the release it showed', async () => {
    const work = offerPluginLink({ kind: 'catalog', id: ID });
    await settle();
    // The host's index check passes (same address and listed hash), but the files read are others.
    next = record({ hash: 'h9', manifest: manifest({ version: '2.0.0' }) });
    answerPluginAsk(true);
    await settle();
    expect(plugins.ask?.kind).toBe('install');
    expect(plugins.ask && 'downloaded' in plugins.ask ? plugins.ask.downloaded?.from : 'none').toBeUndefined();
    answerPluginAsk(false);
    await work;
  });

  it('drops a second link while the first is asked, and is quiet for a while after a no', async () => {
    const first = offerPluginLink({ kind: 'catalog', id: ID });
    await settle();
    await offerPluginLink({ kind: 'url', url, hash });
    expect(plugins.ask).toMatchObject({ kind: 'link', link: { kind: 'catalog' } });
    answerPluginAsk(false);
    await first;
    await offerPluginLink({ kind: 'url', url, hash });
    expect(plugins.ask).toBeNull();
    vi.advanceTimersByTime(10_000);
    const later = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    expect(plugins.ask?.kind).toBe('link');
    answerPluginAsk(false);
    await later;
  });

  it('says why when the catalog cannot be read, and asks nothing', async () => {
    const card = vi.spyOn(host, 'catalogCard').mockRejectedValueOnce(new Error('plugin-failure:{"kind":"catalogUnavailable"}'));
    const work = offerPluginLink({ kind: 'catalog', id: ID });
    await settle();
    expect(plugins.ask).toEqual({ kind: 'notice', message: t('plugin.fail_catalog_unavailable', { app: APP_NAME }) });
    answerPluginAsk(false);
    await work;
    expect(linkInstall.reading).toBe(false);
    card.mockRestore();
  });

  it('asks about a repository by its name, and takes what GitHub says it released', async () => {
    const fetch = vi.spyOn(host, 'fetchGithub');
    const link = { kind: 'github' as const, repository: 'anna/shelf' };
    const work = offerPluginLink(link);
    await settle();
    expect(plugins.ask).toEqual({ kind: 'link', link, card: null });
    expect(fetch).not.toHaveBeenCalled();
    answerPluginAsk(true);
    await settle();
    expect(fetch).toHaveBeenCalledWith('anna/shelf');
    expect(linkInstall.fetching).toBe('github.com');
    expect(plugins.ask).toMatchObject({ kind: 'install', downloaded: { catalog: false, url: released('anna/shelf') } });
    answerPluginAsk(true);
    await work;
    expect(pluginById(ID)).toMatchObject({ hash: 'h2' });
    fetch.mockRestore();
  });

  it('says why when the host refused the download', async () => {
    const fetch = vi.spyOn(host, 'fetchLink').mockRejectedValueOnce(new Error('plugin-failure:{"kind":"refused","host":"plugins.example.com","status":404}'));
    const work = offerPluginLink({ kind: 'url', url, hash });
    await settle();
    answerPluginAsk(true);
    await settle();
    expect(plugins.ask).toEqual({ kind: 'notice', message: t('plugin.fail_refused', { host: 'plugins.example.com', status: 404 }) });
    expect(plugins.error).toBe(t('plugin.fail_refused', { host: 'plugins.example.com', status: 404 }));
    answerPluginAsk(false);
    await work;
    expect(pluginById(ID)?.hash).toBe('h1');
    fetch.mockRestore();
  });
});

describe('a removal', () => {
  const REF = `plugin://${ID}/_/1`;
  const LEAVING = 'frameplayer.pluginsLeaving';
  const original = Object.getPrototypeOf(localStorage).setItem as Storage['setItem'];
  const watched = async () => {
    noteGesture(ID);
    await manager.ensure(ID);
    await playerOf(now()).open({ key: '1', url: FILM, title: 'A film' });
    persistPosition(latest(), 500, 3600);
  };

  it('that the host could not do leaves the plugin on, and its films', async () => {
    await watched();
    await failing('remove', () => removePlugin(pluginById(ID) as PluginRecord));
    expect(plugins.error).toBe('the disk is full');
    expect(plugins.active).toHaveLength(1);
    expect(ownRecordOf(REF)?.pos).toBe(500);
    await refreshPlugins();
    expect(ownRecordOf(REF)?.pos).toBe(500);
  });

  it('that the player cannot note down is not made: the plugin and its films stay', async () => {
    await watched();
    const removed = vi.spyOn(host, 'remove');
    const set = vi.spyOn(Object.getPrototypeOf(localStorage), 'setItem').mockImplementation(function (this: Storage, ...args: unknown[]) {
      if (args[0] === LEAVING) throw new Error('full');
      return original.apply(this, args as [string, string]);
    });
    await removePlugin(pluginById(ID) as PluginRecord);
    set.mockRestore();
    expect(plugins.error).not.toBe('');
    expect(removed).not.toHaveBeenCalled();
    expect(plugins.list).toHaveLength(1);
    expect(ownRecordOf(REF)?.pos).toBe(500);
  });

  it('that the player ended in is finished by the next run', async () => {
    await watched();
    const was = host.remove;
    let done: () => void = () => {};
    host.remove = async (id) => {
      await was(id);
      return new Promise((resolve) => (done = resolve));
    };
    const work = removePlugin(pluginById(ID) as PluginRecord);
    await settle();
    host.remove = was;
    expect(ownRecordOf(REF)?.pos).toBe(500);
    const kept = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) as string).map((key) => [key, localStorage.getItem(key) as string]);
    expect(localStorage.getItem(LEAVING)).toContain(ID);
    done();
    await work;
    // The next run, with what storage had at that moment.
    for (const [key, value] of kept) localStorage.setItem(key, value);
    expect(ownRecordOf(REF)?.pos).toBe(500);
    await refreshPlugins();
    expect(ownRecordOf(REF)).toBeNull();
    expect(localStorage.getItem(LEAVING)).toBeNull();
  });

  it('closes its film first, and nothing of it is written or told under the plugin that comes after it', async () => {
    await watched();
    playing(latest(), 500, 3600);
    const film = latest();
    await removePlugin(pluginById(ID) as PluginRecord);
    expect(commands).toContain('stop');
    expect(ownRecordOf(REF)).toBeNull();
    commands.length = 0;
    // Another film is left alone.
    player.filePath = '/films/mine.mkv';
    disk = [record()];
    await refreshPlugins();
    await removePlugin(pluginById(ID) as PluginRecord);
    expect(commands).not.toContain('stop');
    expect(refOf(film)).toBe(REF);
  });

  it('is not over while a store keeps something: tried again, and nothing is installed under its id before', async () => {
    await watched();
    const set = vi.spyOn(Object.getPrototypeOf(localStorage), 'setItem').mockImplementation(function (this: Storage, ...args: unknown[]) {
      if (args[0] === 'frameplayer.positions') throw new Error('full');
      return original.apply(this, args as [string, string]);
    });
    await removePlugin(pluginById(ID) as PluginRecord);
    expect(plugins.error).not.toBe('');
    expect(plugins.list).toHaveLength(0);
    expect(localStorage.getItem(LEAVING)).toContain(ID);
    await installPluginFromFile();
    expect(plugins.ask).toBeNull();
    expect(plugins.list).toHaveLength(0);
    set.mockRestore();
    await refreshPlugins();
    expect(ownRecordOf(REF)).toBeNull();
    expect(localStorage.getItem(LEAVING)).toBeNull();
  });
});

describe('what a plugin may call', () => {
  it('is what it declares, and no more', async () => {
    disk = [record({ manifest: manifest({ userHosts: false, permissions: [{ name: 'net' }] }) })];
    await refreshPlugins();
    await manager.ensure(ID);
    expect(Object.keys(playerOf(now()))).toEqual(['log']);
  });

  it('loses an optional permission the viewer takes back, and starts again without it', async () => {
    disk = [record({ manifest: manifest({ permissions: [{ name: 'net' }, { name: 'toast', optional: true }] }) })];
    await refreshPlugins();
    openPluginSection(ID, 'home');
    await settle();
    expect(Object.keys(playerOf(now()))).toContain('toast');
    await setPluginPermission(pluginById(ID) as PluginRecord, 'toast', false);
    await settle();
    expect(isolator.made).toHaveLength(2);
    expect(Object.keys(playerOf(now()))).not.toContain('toast');
    // Nor is it back with the next reading of the list.
    await refreshPlugins();
    await manager.stopAll();
    await manager.ensure(ID);
    expect(Object.keys(playerOf(now()))).not.toContain('toast');
  });

  it('has a permission back on the page when the host could not take it', async () => {
    disk = [record({ manifest: manifest({ permissions: [{ name: 'net' }, { name: 'toast', optional: true }] }) })];
    await refreshPlugins();
    await failing('setPermission', () => setPluginPermission(pluginById(ID) as PluginRecord, 'toast', false));
    expect(plugins.error).toBe('the disk is full');
    expect(pluginById(ID)?.refused).toBeUndefined();
  });

  it('puts its films on only in the wake of a press', async () => {
    await manager.ensure(ID);
    const { open } = playerOf(now());
    await expect(open({ key: '1', url: FILM })).rejects.toThrow('press');
    noteGesture(ID);
    await vi.advanceTimersByTimeAsync(60_001);
    await expect(open({ key: '1', url: FILM })).rejects.toThrow('press');
    noteGesture(ID);
    expect(await open({ key: '1', url: FILM })).toEqual({ session: expect.any(Number) });
    expect(opened).toEqual([FILM]);
  });

  it('does not put a late film over something the viewer opened meanwhile', async () => {
    await manager.ensure(ID);
    noteGesture(ID);
    player.filePath = '/films/mine.mkv';
    pluginFileLoaded();
    await expect(playerOf(now()).open({ key: '1', url: FILM })).rejects.toThrow('press');
  });

  it('cannot open an address it may not reach, or name an mpv option', async () => {
    await manager.ensure(ID);
    noteGesture(ID);
    const { open } = playerOf(now());
    for (const url of ['https://other.example.net/1.mkv', 'file:///etc/passwd', 'http://media.example.org/1.mkv', 'memory://x']) {
      await expect(open({ key: '1', url })).rejects.toThrow();
    }
    expect(opened).toEqual([]);
    await open({ key: '1', url: FILM, title: 'a,script=/tmp/x.lua', headers: { 'X-A': 'b,log-file=/tmp/y' } });
    expect(optionsFor(latest())).toContain('%19%a,script=/tmp/x.lua');
  });

  it('gives mpv its own session, each cookie held to its host, unless it wrote a Cookie itself', async () => {
    await manager.ensure(ID);
    noteGesture(ID);
    cookies = { file: 'hex://6162', values: ['sid=abc'] };
    const asked = vi.spyOn(host, 'filmCookies');
    const { open } = playerOf(now());
    await open({ key: '1', url: FILM, headers: { 'X-Token': 't', 'X-List': 'one,two' } });
    expect(asked).toHaveBeenLastCalledWith(ID, FILM, ['https://media.example.org/']);
    expect(optionsFor(latest())).toContain('http-header-fields=%27%X-Token: t,X-List: one\\,two,cookies=%3%yes,cookies-file=%10%hex://6162');
    // mpv writes all of it to its log: blanked there once the film is open, or has failed to.
    blanked.length = 0;
    await vi.advanceTimersByTimeAsync(3000);
    expect(blanked).toHaveLength(1);
    expect(blanked[0][1]).toBe(FILM);
    expect(blanked[0][0]).toEqual(expect.arrayContaining(['http://fp:ticket@127.0.0.1:9', 'sid=abc', 'hex://6162', 'one\\,two']));
    await open({ key: '1', url: FILM, headers: { cookie: 'sid=own' } });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(optionsFor(latest())).toContain('cookies=%2%no');
  });

  it('shows a word under its own name, one at a time', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const { toast } = playerOf(now());
    expect(await toast('Added\n‮to the list')).toBe(true);
    expect(await toast('Again')).toBe(false);
    expect(said).toEqual([['Added to the list', { sub: 'Shelf' }]]);
  });

  it('writes to its log, which is cut and cleaned', async () => {
    await manager.ensure(ID);
    await playerOf(now()).log('warn', 'a\u0007b'.padEnd(5000, 'x'));
    await playerOf(now()).log({}, { a: 1 });
    // The line alone: the log holds those of the tests before as well.
    const line = pluginLog(ID).split('\n').find((l) => l.includes('warn: a b')) ?? '';
    expect(line).not.toBe('');
    expect(line.length).toBeLessThan(1000);
  });

  it('opens an https page in the browser at a press, a few a minute, and says which server', async () => {
    disk = [record({ manifest: manifest({ permissions: [...manifest().permissions, { name: 'browser' }] }) })];
    await refreshPlugins();
    await manager.ensure(ID);
    const { openExternal } = playerOf(now());
    await expect(openExternal('https://sign-in.example.com/pin?code=1234')).rejects.toThrow('press');
    noteGesture(ID);
    await expect(openExternal('http://sign-in.example.com/')).rejects.toThrow('https');
    await expect(openExternal('javascript:alert(1)')).rejects.toThrow('https');
    await openExternal('https://sign-in.example.com/pin?code=1234');
    expect(browsed).toEqual(['https://sign-in.example.com/pin?code=1234']);
    expect(pluginLog(ID)).toContain('sign-in.example.com');
    expect(pluginLog(ID)).not.toContain('1234');
    await openExternal('https://sign-in.example.com/2');
    await openExternal('https://sign-in.example.com/3');
    await expect(openExternal('https://sign-in.example.com/4')).rejects.toThrow('a minute');
    expect(browsed).toHaveLength(3);
  });

  it('opens an http page only of a server the viewer allowed the plugin', async () => {
    // Ids of their own here and below: the pages a minute are counted for each plugin, across these tests.
    const own = 'http://192.168.1.20:8096';
    disk = [record({ manifest: manifest({ id: 'own.page', permissions: [...manifest().permissions, { name: 'browser' }] }), origins: [own] })];
    await refreshPlugins();
    await manager.ensure('own.page');
    const { openExternal } = playerOf(now());
    await expect(openExternal(`${own}/web/#/code`)).rejects.toThrow('press');
    noteGesture('own.page');
    // Another port, another server, a name and password in the address: none is what the viewer allowed.
    for (const other of ['http://192.168.1.20:8097/', 'http://192.168.1.21:8096/', 'http://me:pw@192.168.1.20:8096/']) {
      await expect(openExternal(other)).rejects.toThrow('https');
    }
    await openExternal(`${own}/web/#/code`);
    expect(browsed).toEqual([`${own}/web/#/code`]);
  });

  it('opens an http page of a server on port 80, written or not', async () => {
    disk = [record({ manifest: manifest({ id: 'own.page80', permissions: [...manifest().permissions, { name: 'browser' }] }), origins: ['http://media.home:80'] })];
    await refreshPlugins();
    await manager.ensure('own.page80');
    const { openExternal } = playerOf(now());
    noteGesture('own.page80');
    await openExternal('http://media.home/web/');
    await openExternal('http://media.home:80/web/');
    await expect(openExternal('http://media.home:8080/web/')).rejects.toThrow('https');
    expect(browsed).toEqual(['http://media.home/web/', 'http://media.home/web/']);
  });

  it('opens no http page for a plugin that no longer asks for the viewer’s addresses', async () => {
    const own = 'http://192.168.1.20:8096';
    disk = [record({ manifest: manifest({ id: 'own.page2', userHosts: false, permissions: [...manifest().permissions, { name: 'browser' }] }), origins: [own] })];
    await refreshPlugins();
    await manager.ensure('own.page2');
    const { openExternal } = playerOf(now());
    noteGesture('own.page2');
    await expect(openExternal(`${own}/web/`)).rejects.toThrow('https');
    expect(browsed).toEqual([]);
  });

  it('cannot open a page without asking for the browser', async () => {
    await manager.ensure(ID);
    expect(playerOf(now()).openExternal).toBeUndefined();
  });

  it('goes no further than the host for a call named after an object’s own', async () => {
    await manager.ensure(ID);
    expect(playerOf(now()).constructor).toBe(Object);
    expect(Object.hasOwn(playerOf(now()), 'constructor')).toBe(false);
  });
});

describe('an address the viewer gives', () => {
  const HOME = 'http://192.168.1.20:8420';

  it('is asked about, and is the next isolate’s: told which one, its page drawn again', async () => {
    openPluginSection(ID, 'home');
    await settle();
    const first = now();
    const answer = playerOf(first).requestOrigin(`${HOME}/web/index.html`);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'origin', origin: HOME });
    answerPluginAsk(true);
    await settle();
    void answer;
    expect(first.dead).toBe(true);
    expect(isolator.alive).toHaveLength(1);
    expect(now().options.net?.fetch).toContain(`${HOME}/*`);
    expect(callsOf(now(), 'fpStart')[0]).toMatchObject({ granted: HOME, origins: [HOME] });
    expect(now().calls.some(([n]) => n === 'fpMount')).toBe(true);
    expect(await playerOf(now()).requestOrigin(HOME)).toBe(true);
    expect(plugins.ask).toBeNull();
  });

  it('is not asked about without a press, nor refused silently when it can never work', async () => {
    await manager.ensure(ID);
    const { requestOrigin } = playerOf(now());
    expect(await requestOrigin(HOME)).toBe(false);
    noteGesture(ID);
    await expect(requestOrigin('ftp://media.example.org')).rejects.toThrow();
    expect(plugins.ask).toBeNull();
  });

  it('by a home network’s name is refused, before anybody is asked, when it is not found or leads out of this network', async () => {
    await manager.ensure(ID);
    const { requestOrigin } = playerOf(now());
    const names = ['http://media-box:8420', 'http://media.local:80', 'http://media.lan:80', 'http://nas.home.arpa:80', 'http://nas.internal:80', 'http://media.local.:80'];
    // Without a press a plugin does not learn which names the network has.
    for (const name of names) expect(await requestOrigin(name)).toBe(false);
    expect(lookups).toEqual([]);
    noteGesture(ID);
    for (const name of names) {
      // A public address alone: the host gives none of this network.
      await expect(requestOrigin(name)).rejects.toThrow(/leads to no address of this network.*digits/);
      addressesOf[name] = null;
      await expect(requestOrigin(name)).rejects.toThrow(/not found on this network.*digits/);
    }
    expect(plugins.ask).toBeNull();
    expect(pluginById(ID)?.origins).toEqual([]);
    // Nor while another question is open: this one could not be put.
    addressesOf[names[0]] = ['192.168.1.20'];
    const first = requestOrigin(names[0]);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'origin' });
    lookups.length = 0;
    expect(await requestOrigin(names[1])).toBe(false);
    expect(lookups).toEqual([]);
    answerPluginAsk(false);
    expect(await first).toBe(false);
  });

  it('by a home network’s name granted before is not refused where it leads out of this network', async () => {
    const NAS = 'http://media-box:8420';
    disk = [record({ origins: [NAS] })];
    await refreshPlugins();
    await manager.ensure(ID);
    expect(await playerOf(now()).requestOrigin(NAS)).toBe(true);
  });

  it.each(['http://nas.example.com:8420', 'http://media-box:8420', 'http://media.local:8420', 'http://media.local.:8420'])('by name (%s) is granted with the addresses of this network it leads to, and asked about again when it leads elsewhere', async (NAS) => {
    addressesOf[NAS] = ['192.168.1.20'];
    await manager.ensure(ID);
    noteGesture(ID);
    const answer = playerOf(now()).requestOrigin(`${NAS}/web/`);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'origin', origin: NAS, addresses: ['192.168.1.20'] });
    answerPluginAsk(true);
    await answer;
    await settle();
    expect(pluginById(ID)?.addresses?.[NAS]).toEqual(['http://192.168.1.20:8420']);
    expect(now().options.net?.fetch).toEqual(expect.arrayContaining([`${NAS}/*`, 'http://192.168.1.20:8420/*']));
    expect(await playerOf(now()).requestOrigin(NAS)).toBe(true);
    // The name moved: nothing without a press, the viewer asked about the new address with one.
    addressesOf[NAS] = ['192.168.1.30'];
    forgetGestures();
    expect(await playerOf(now()).requestOrigin(NAS)).toBe(false);
    noteGesture(ID);
    void playerOf(now()).requestOrigin(NAS);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'origin', origin: NAS, addresses: ['192.168.1.30'] });
  });

  it('whose certificate the system does not trust is pinned once the viewer accepts it, and a named server never is', async () => {
    const NAS = 'https://nas.example.com:8920';
    const print = 'ab'.repeat(32);
    disk = [record({ origins: [NAS] })];
    await refreshPlugins();
    await manager.ensure(ID);
    const first = now() as FakeIsolate & { onnetwork?: (e: unknown) => void };
    first.onnetwork?.({ kind: 'certificate-refused', origin: 'https://media.example.org', fingerprint: print });
    expect(plugins.ask).toBeNull();
    first.onnetwork?.({ kind: 'certificate-refused', origin: NAS, fingerprint: print.toUpperCase().replace(/(..)(?!$)/g, '$1:') });
    await settle();
    // Asked at the viewer's next press in the plugin, not out of nowhere.
    expect(plugins.ask).toBeNull();
    noteGesture(ID);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'certificate', origin: NAS, fingerprint: print, changed: false });
    first.onnetwork?.({ kind: 'certificate-refused', origin: NAS, fingerprint: print });
    answerPluginAsk(true);
    await settle();
    expect(find(ID).pins).toEqual({ [NAS]: [print] });
    expect(first.dead).toBe(true);
    // Heard again while the sheet was open: not asked a second time.
    noteGesture(ID);
    await settle();
    expect(plugins.ask).toBeNull();
    expect(now().options.net?.pins).toEqual({ [NAS]: [print] });
    expect(pluginLog(ID)).not.toContain('nas.example.com');
  });

  it('whose certificate could not be saved is asked about again at the next press', async () => {
    const NAS = 'https://nas.example.com:8920';
    const print = 'cd'.repeat(32);
    disk = [record({ origins: [NAS] })];
    await refreshPlugins();
    await manager.ensure(ID);
    const first = now() as FakeIsolate & { onnetwork?: (e: unknown) => void };
    first.onnetwork?.({ kind: 'certificate-refused', origin: NAS, fingerprint: print });
    noteGesture(ID);
    await settle();
    const pin = vi.spyOn(host, 'pinOrigin').mockRejectedValueOnce(new Error('the disk is full'));
    answerPluginAsk(true);
    await settle();
    pin.mockRestore();
    expect(find(ID).pins ?? {}).toEqual({});
    expect(first.dead).toBe(false);
    expect(pluginLog(ID)).toContain('not saved');
    noteGesture(ID);
    await settle();
    expect(plugins.ask).toMatchObject({ kind: 'certificate', origin: NAS, fingerprint: print });
    answerPluginAsk(true);
    await settle();
    expect(find(ID).pins).toEqual({ [NAS]: [print] });
  });

  it('is not written to the log when a connection to it is refused', async () => {
    await manager.ensure(ID);
    const isolate = now() as FakeIsolate & { onnetwork?: (e: unknown) => void };
    isolate.onnetwork?.({ kind: 'address-refused', host: 'nas.example.com', address: '192.168.1.40', port: 8420 });
    expect(pluginLog(ID)).toContain('requestOrigin');
    expect(pluginLog(ID)).not.toMatch(/nas\.example|192\.168/);
  });

  it('is in no start from the moment it is taken back, and stays when the host could not', async () => {
    disk = [record({ origins: [HOME] })];
    await refreshPlugins();
    const was = host.revokeOrigin;
    let done: () => void = () => {};
    host.revokeOrigin = async (id, origin) => {
      await new Promise<void>((resolve) => (done = resolve));
      return was(id, origin);
    };
    const work = revokePluginOrigin(pluginById(ID) as PluginRecord, HOME);
    await settle();
    openPluginSection(ID, 'home');
    await settle();
    expect(now().options.net?.fetch).toEqual(['https://media.example.org/*']);
    done();
    await work;
    host.revokeOrigin = was;
    expect(isolator.alive).toHaveLength(1);
    expect(now().options.net?.fetch).toEqual(['https://media.example.org/*']);

    disk = [record({ origins: [HOME] })];
    await refreshPlugins();
    await failing('revokeOrigin', () => revokePluginOrigin(pluginById(ID) as PluginRecord, HOME));
    expect(pluginById(ID)?.origins).toEqual([HOME]);
  });

  it('taken back is not brought back by a list asked for before that, nor by one of before the host wrote it', async () => {
    disk = [record({ origins: [HOME] })];
    await refreshPlugins();
    const answers: (() => void)[] = [];
    const list = vi.spyOn(host, 'list').mockImplementation(() => {
      const then = structuredClone(disk);
      return new Promise((resolve) => answers.push(() => resolve(then)));
    });
    const revoke = host.revokeOrigin;
    let wrote: () => void = () => {};
    host.revokeOrigin = async (id, origin) => {
      await new Promise<void>((resolve) => (wrote = resolve));
      return revoke(id, origin);
    };
    const before = refreshPlugins();
    const work = revokePluginOrigin(pluginById(ID) as PluginRecord, HOME);
    const during = refreshPlugins();
    await settle();
    answers.shift()?.();
    await settle();
    expect(pluginById(ID)?.origins).toEqual([]);
    wrote();
    await work;
    for (let i = 0; i < 6; i++) {
      answers.splice(0).forEach((answer) => answer());
      await settle();
      expect(pluginById(ID)?.origins).toEqual([]);
    }
    await Promise.all([before, during]);
    host.revokeOrigin = revoke;
    list.mockRestore();
  });

  it('taken back is not brought back by a list read while its isolate is waited for', async () => {
    disk = [record({ origins: [HOME] })];
    await refreshPlugins();
    const stop = manager.stop.bind(manager);
    let gone: () => void = () => {};
    const slow = vi.spyOn(manager, 'stop').mockImplementation(async (...args) => {
      await new Promise<void>((resolve) => (gone = resolve));
      return stop(...args);
    });
    const work = revokePluginOrigin(pluginById(ID) as PluginRecord, HOME);
    const during = refreshPlugins();
    await settle();
    expect(pluginById(ID)?.origins).toEqual([]);
    gone();
    slow.mockRestore();
    await Promise.all([work, during]);
    expect(pluginById(ID)?.origins).toEqual([]);
  });

  it('takes the addresses its name led to and the certificates accepted for them before the host is asked', async () => {
    const NAS = 'https://nas.example.com:443';
    const AT = 'https://192.168.1.40:443';
    const OTHER = 'https://192.168.1.50:443';
    const pin = ['a'.repeat(64)];
    disk = [record({ origins: [NAS, OTHER], addresses: { [NAS]: [AT] }, pins: { [NAS]: pin, [AT]: pin, [OTHER]: pin } })];
    await refreshPlugins();
    const was = host.revokeOrigin;
    let done: () => void = () => {};
    host.revokeOrigin = async (id, origin) => {
      await new Promise<void>((resolve) => (done = resolve));
      return was(id, origin);
    };
    const work = revokePluginOrigin(pluginById(ID) as PluginRecord, NAS);
    await settle();
    expect(pluginById(ID)?.addresses).toEqual({});
    expect(pluginById(ID)?.pins).toEqual({ [OTHER]: pin });
    done();
    await work;
    host.revokeOrigin = was;
  });

  it('is gone from the plugin the moment it is taken back', async () => {
    disk = [record({ origins: [HOME] })];
    await refreshPlugins();
    openPluginSection(ID, 'home');
    await settle();
    const first = now();
    await revokePluginOrigin(pluginById(ID) as PluginRecord, HOME);
    await settle();
    expect(first.dead).toBe(true);
    expect(now().options.net?.fetch).toEqual(['https://media.example.org/*']);
  });
});

it('runs at the level the viewer chose, from the next isolate on', async () => {
  openPluginSection(ID, 'home');
  await settle();
  await setPluginLevel(pluginById(ID) as PluginRecord, 'process');
  await settle();
  expect(isolator.made.map((i) => i.options.level)).toEqual(['vm', 'process']);
  expect(isolator.alive).toHaveLength(1);
});

it('does not go on at a level that was not written down', async () => {
  const was = host.setLevel;
  let fail: () => void = () => {};
  host.setLevel = () => new Promise((_, reject) => (fail = () => reject(new Error('the disk is full'))));
  const work = setPluginLevel(pluginById(ID) as PluginRecord, 'process');
  openPluginSection(ID, 'home');
  await settle();
  expect(now().options.level).toBe('process');
  fail();
  await work;
  await settle();
  host.setLevel = was;
  expect(isolator.alive.map((i) => i.options.level)).toEqual(['vm']);
});

it('runs at the level chosen while it was starting', async () => {
  const was = host.pictures;
  host.pictures = (id) => new Promise((resolve) => setTimeout(() => resolve(`http://127.0.0.1:9/p/${id}/`), 50));
  openPluginSection(ID, 'home');
  await settle();
  const work = setPluginLevel(pluginById(ID) as PluginRecord, 'process');
  await vi.advanceTimersByTimeAsync(200);
  await work;
  host.pictures = was;
  expect(isolator.made.map((i) => i.options.level)).toEqual(['process']);
});

describe('a film of a plugin’s', () => {
  const start = async (over: Record<string, unknown> = {}) => {
    await manager.ensure(ID);
    noteGesture(ID);
    await playerOf(now()).open({ key: '1', source: 's', group: 'g', url: FILM, title: 'A film', ...over });
  };
  const events = () => callsOf(now(), 'fpPlayback').map((e) => `${e.type} ${e.position}`);

  it('is reported from its start to its end, and what plays after it is not', async () => {
    await start();
    playing(latest(), 12, 100);
    player.timePos = 80;
    pluginPropertyChanged('time-pos');
    await settle();
    player.eofReached = true;
    pluginPropertyChanged('eof-reached');
    await settle();
    expect(events()).toEqual(['started 12', 'progress 80', 'ended 100']);
    expect(callsOf(now(), 'fpPlayback')[0]).toMatchObject({ key: '1', source: 's', group: 'g', duration: 100 });
    player.eofReached = false;
    playing('/films/mine.mkv', 5, 50);
    pluginPropertyChanged('pause');
    await settle();
    expect(events().at(-1)).toBe('stopped 100');
    expect(events()).toHaveLength(4);
    expect(JSON.stringify(now().calls)).not.toContain('mine');
  });

  it('that never loads still ends with one stopped, when it fails or another film replaces it', async () => {
    await start();
    pluginLoadFailed();
    await settle();
    expect(events()).toEqual(['stopped 0']);
    await start({ key: '2' });
    await start({ key: '3' });
    await settle();
    expect(callsOf(now(), 'fpPlayback').map((e) => `${e.type} ${e.key}`)).toEqual(['stopped 1', 'stopped 2']);
    playing(latest(), 5, 100);
    await settle();
    expect(events().at(-1)).toBe('started 5');
    expect(events().filter((e) => e.startsWith('stopped'))).toHaveLength(2);
  });

  it('opened twice in a row under one key is two openings, each with its own session and its own end', async () => {
    await manager.ensure(ID);
    noteGesture(ID);
    const film = { key: '1', source: 's', url: FILM, title: 'A film' };
    const first = (await playerOf(now()).open(film)) as { session: number };
    // Opened over before mpv had loaded the first.
    const second = (await playerOf(now()).open(film)) as { session: number };
    expect(second.session).toBeGreaterThan(first.session);
    playing(latest(), 5, 100);
    await settle();
    expect(callsOf(now(), 'fpPlayback').map((e) => [e.type, e.key, e.session])).toEqual([['stopped', '1', first.session], ['started', '1', second.session]]);
  });

  it('keeps its plugin running while it plays', async () => {
    await start();
    playing(latest(), 12, 10_000);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(isolator.alive).toHaveLength(1);
  });

  it('is not reported to a plugin that did not ask to know', async () => {
    disk = [record({ manifest: manifest({ permissions: [{ name: 'net' }, { name: 'player.open' }] }) })];
    await refreshPlugins();
    await start();
    playing(latest(), 12, 100);
    await settle();
    expect(events()).toEqual([]);
  });

  it('may be followed by the next within half a minute of its end', async () => {
    await start();
    playing(latest(), 12, 100);
    await vi.advanceTimersByTimeAsync(90_000);
    const { open } = playerOf(now());
    await expect(open({ key: '2', url: FILM })).rejects.toThrow('press');
    player.eofReached = true;
    pluginPropertyChanged('eof-reached');
    player.eofReached = false;
    await vi.advanceTimersByTimeAsync(20_000);
    await open({ key: '2', url: FILM });
    await expect(open({ key: '3', url: FILM })).rejects.toThrow('press');
  });

  it('is not replaced by another plugin’s next one, once the viewer turned to it', async () => {
    const OTHER = 'org.example.other';
    disk.push(record({ manifest: manifest({ id: OTHER }) }));
    await refreshPlugins();
    await start();
    const first = now();
    playing(latest(), 12, 100);
    player.eofReached = true;
    pluginPropertyChanged('eof-reached');
    player.eofReached = false;
    await vi.advanceTimersByTimeAsync(5000);
    await manager.ensure(OTHER);
    noteGesture(OTHER);
    await playerOf(isolator.alive[1]).open({ key: 'b', url: FILM });
    playing(latest(), 1, 100);
    await expect(playerOf(first).open({ key: '2', url: FILM })).rejects.toThrow('press');
    // A press in the first one is the viewer's again.
    await vi.advanceTimersByTimeAsync(10);
    noteGesture(ID);
    await playerOf(first).open({ key: '2', url: FILM });
  });

  it('that ends while another plugin’s is on its way is not followed over it', async () => {
    const OTHER = 'org.example.other';
    disk.push(record({ manifest: manifest({ id: OTHER }) }));
    await refreshPlugins();
    await start();
    const first = now();
    playing(latest(), 12, 100);
    await manager.ensure(OTHER);
    await vi.advanceTimersByTimeAsync(10);
    noteGesture(OTHER);
    const proxy = host.filmProxy;
    host.filmProxy = () => new Promise((resolve) => setTimeout(() => resolve('http://127.0.0.1:9'), 50));
    const second = playerOf(isolator.alive[1]).open({ key: 'b', url: FILM });
    player.eofReached = true;
    pluginPropertyChanged('eof-reached');
    player.eofReached = false;
    await expect(playerOf(first).open({ key: '2', url: FILM })).rejects.toThrow('press');
    await vi.advanceTimersByTimeAsync(50);
    host.filmProxy = proxy;
    await second;
  });

  it('left a moment before the player closes is still waited for', async () => {
    let saved: () => void = () => {};
    isolator.plugin = () => guest({ fpPlayback: (e: { type: string }) => (e.type === 'stopped' ? new Promise<void>((resolve) => (saved = resolve)) : undefined) });
    await start();
    playing(latest(), 12, 100);
    player.filename = null;
    pluginPropertyChanged('filename', null);
    let quit = false;
    void beforeQuit().then(() => (quit = true));
    await vi.advanceTimersByTimeAsync(500);
    expect(quit).toBe(false);
    saved();
    await settle();
    expect(quit).toBe(true);
  });

  it('is waited for when the player closes, and not for long', async () => {
    isolator.plugin = () => guest({ fpPlayback: (e: { type: string }) => (e.type === 'stopped' ? new Promise(() => {}) : undefined) });
    await start();
    playing(latest(), 12, 100);
    let quit = false;
    void beforeQuit();
    // A second press of the close button waits for the same.
    void beforeQuit().then(() => (quit = true));
    await vi.advanceTimersByTimeAsync(1400);
    expect(quit).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(quit).toBe(true);
    expect(events().at(-1)).toBe('stopped 12');
  });

  it('still on its way when the player closes is not loaded during the wait', async () => {
    isolator.plugin = () => guest({ fpPlayback: (e: { type: string }) => (e.type === 'stopped' ? new Promise(() => {}) : undefined) });
    await start();
    playing(latest(), 12, 100);
    const proxy = host.filmProxy;
    host.filmProxy = () => new Promise((resolve) => setTimeout(() => resolve('http://127.0.0.1:9'), 50));
    try {
      noteGesture(ID);
      const second = expect(playerOf(now()).open({ key: '2', source: 's', group: 'g', url: FILM, title: 'B' })).rejects.toThrow('something else');
      void beforeQuit();
      await vi.advanceTimersByTimeAsync(1600);
      await second;
    } finally {
      host.filmProxy = proxy;
    }
  });

  it('that never begins is said to the viewer and to the plugin, and one that moves is not', async () => {
    await start();
    playing(latest(), 0, 0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events().at(-1)).toBe('failed 0');
    expect(said.at(-1)?.[0]).toContain('Shelf');
    said.length = 0;
    noteGesture(ID);
    await playerOf(now()).open({ key: '2', source: 's', group: 'g', url: FILM, title: 'B' });
    playing(latest(), 0, 100);
    for (const at of [0.5, 1.5]) {
      player.timePos = at;
      pluginPropertyChanged('time-pos');
    }
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events()).not.toContain('failed 1.5');
    expect(said).toEqual([]);
  });

  it('that never loads (a playlist with nothing in it) is said too, while it is still being opened', async () => {
    await start();
    // As the bridge's load hook has it for a network address, until a load or its failure settles it.
    opening.busy = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events().at(-1)).toBe('failed 0');
    expect(said.at(-1)?.[0]).toContain('Shelf');
    opening.busy = false;
  });

  it('that failed to load is not said twice', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events().at(-1)).toBe('failed 0');
    expect(said).toEqual([]);
  });

  it('says to its plugin which track the viewer picked', async () => {
    await start();
    playing(latest(), 12, 100);
    pluginTrackPicked({ kind: 'subtitle', place: 2, lang: 'en', title: 'English', external: false }, 'no');
    await settle();
    expect(callsOf(now(), 'fpPlayback').at(-1)).toMatchObject({ type: 'track', track: { kind: 'subtitle', place: 2, lang: 'en' } });
  });

  it('left while the player stays is waited for as any call, and a late goodbye costs the plugin nothing', async () => {
    let calls = 0;
    let goodbye: () => void = () => {};
    isolator.plugin = () => guest({ fpPlayback: (e: { type: string }) => (e.type === 'stopped' ? (calls++, new Promise<void>((done) => (goodbye = done))) : undefined) });
    await start();
    playing(latest(), 12, 100);
    const first = now();
    const release = vi.spyOn(manager, 'release');
    playing('/films/mine.mkv', 5, 50);
    await vi.advanceTimersByTimeAsync(1600);
    // Not cut at the closing time: the plugin still has its goodbye, and the film's hold with it.
    expect(calls).toBe(1);
    expect(release).not.toHaveBeenCalledWith(ID, 'film');
    goodbye();
    await vi.advanceTimersByTimeAsync(0);
    expect(release).toHaveBeenCalledWith(ID, 'film');
    release.mockRestore();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(first.dead).toBe(false);
  });

  it('is waited for no longer by a plugin that is starting again', async () => {
    await start();
    playing(latest(), 12, 100);
    isolator.plugin = () => guest({ fpStart: () => new Promise(() => {}) as never });
    void manager.restart(ID).catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    let quit = false;
    void beforeQuit().then(() => (quit = true));
    await vi.advanceTimersByTimeAsync(1600);
    expect(quit).toBe(true);
  });

  it('is not told to another plugin under the id of the removed one', async () => {
    await start();
    playing(latest(), 12, 100);
    await settle();
    noteGone(ID);
    await setPluginEnabled(pluginById(ID) as PluginRecord, false);
    await setPluginEnabled(pluginById(ID) as PluginRecord, true);
    await manager.ensure(ID);
    player.timePos = 50;
    pluginPropertyChanged('time-pos');
    await settle();
    expect(callsOf(now(), 'fpPlayback')).toEqual([]);
  });

  it('does not come late over something else that is still opening, for a press or after an end', async () => {
    await manager.ensure(ID);
    noteGesture(ID);
    beginOpen();
    await expect(playerOf(now()).open({ key: '1', url: FILM })).rejects.toThrow('press');
    await start();
    playing(latest(), 12, 100);
    forgetGestures();
    player.eofReached = true;
    pluginPropertyChanged('eof-reached');
    player.eofReached = false;
    beginOpen();
    await expect(playerOf(now()).open({ key: '2', url: FILM })).rejects.toThrow('press');
  });

  it('is asked for again from its card, with the place the player has', async () => {
    isolator.plugin = () => {
      const p = guest();
      p.fpOpen = (async ({ key, source, resume }: { key: string; source: string; resume: { position: number } }) => {
        expect([key, source, resume.position]).toEqual(['1', 's', 500]);
        await playerOf(now()).open({ key, source, url: `${FILM}&fresh=1` });
      }) as never;
      return p;
    };
    await start();
    persistPosition(latest(), 500, 3600);
    await manager.stopAll();
    forgetGestures();
    await openPluginRef(`plugin://${ID}/s/1`);
    expect(opened).toEqual([FILM, `${FILM}&fresh=1`]);
    expect(pluginSourceOf(latest())?.start).toMatchObject({ pos: 497, resumed: true });
  });

  it('opens from its card the film the plugin answers with, and says so when there is none', async () => {
    let answer: unknown = { key: 'another', url: `${FILM}&fresh=1`, title: 'A film' };
    isolator.plugin = () => guest({ fpOpen: (() => answer) as never });
    await start();
    await manager.stopAll();
    forgetGestures();
    await openPluginRef(`plugin://${ID}/s/1`);
    expect(opened).toEqual([FILM, `${FILM}&fresh=1`]);
    expect(pluginSourceOf(latest())).toMatchObject({ key: '1', source: 's', title: 'A film' });
    said.length = 0;
    answer = undefined;
    await openPluginRef(`plugin://${ID}/s/1`);
    expect(opened).toHaveLength(2);
    expect(said).toHaveLength(1);
    expect(pluginLog(ID)).toContain('opened nothing');
  });

  it('gives way to what the viewer opened while its plugin was asked', async () => {
    let answer: (film: unknown) => void = () => {};
    isolator.plugin = () => guest({ fpOpen: () => new Promise((resolve) => (answer = resolve)) });
    const card = openPluginRef(`plugin://${ID}/s/1`);
    await settle();
    const mine = beginOpen();
    opening.busy = true;
    answer({ url: FILM });
    await card;
    expect(opened).toEqual([]);
    expect(mine.stale).toBe(false);
    // The busy state is the other open's, and it did not fail.
    expect(opening.busy).toBe(true);
    expect(said).toEqual([]);
    opening.busy = false;
  });

  it('is opened for a room only when it is marked for that, by whichever way its plugin opens it', async () => {
    let film: Record<string, unknown> = { url: FILM };
    let itself = false;
    isolator.plugin = () => {
      const p = guest();
      p.fpOpen = (async ({ key, source, room }: { key: string; source: string; room?: true }) => {
        expect(room).toBe(true);
        if (!itself) return film;
        await playerOf(now()).open({ key, source, ...film });
      }) as never;
      return p;
    };
    await start();
    opened.length = 0;
    for (itself of [false, true]) {
      film = { url: FILM };
      expect(await openPluginRef(`plugin://${ID}/s/1`, undefined, true, true)).toBe('failed');
      expect(opened).toEqual([]);
      expect(opening.busy).toBe(false);
      film = { url: FILM, shareable: true };
      expect(await openPluginRef(`plugin://${ID}/s/1`, undefined, true, true)).toBe('opened');
      expect(opened.splice(0)).toEqual([FILM]);
      opening.busy = false;
    }
  });

  it('asked for a room that went on meanwhile does not reach mpv, and leaves nothing waiting', async () => {
    let answer: (film: unknown) => void = () => {};
    isolator.plugin = () => guest({ fpOpen: () => new Promise((resolve) => (answer = resolve)) });
    let left = false;
    const claim = beginOpen();
    const run = { of: claim, get stale() { return claim.stale || left; } };
    const asking = openPluginRef(`plugin://${ID}/s/1`, run, true, true);
    await settle();
    expect(opening.busy).toBe(true);
    left = true;
    answer({ url: FILM, shareable: true });
    expect(await asking).toBe('overtaken');
    expect(opened).toEqual([]);
    expect(opening.busy).toBe(false);
  });

  it('gives way to what the viewer opened while its own address was made ready', async () => {
    await manager.ensure(ID);
    noteGesture(ID);
    host.filmProxy = () => new Promise((resolve) => setTimeout(() => resolve('http://127.0.0.1:9'), 50));
    const film = playerOf(now()).open({ key: '1', url: FILM });
    film.catch(() => {});
    await settle();
    beginOpen();
    await vi.advanceTimersByTimeAsync(60);
    host.filmProxy = async () => 'http://fp:ticket@127.0.0.1:9';
    await expect(film).rejects.toThrow('something else');
    expect(opened).toEqual([]);
  });

  it('is its own film however many are at one address', async () => {
    await start();
    playing(latest(), 12, 100);
    const first = latest();
    await start({ key: '2' });
    expect(refOf(first)).toBe(`plugin://${ID}/s/1`);
    expect(refOf(latest())).toBe(`plugin://${ID}/s/2`);
    persistPosition(first, 50, 100);
    expect(ownRecordOf(`plugin://${ID}/s/1`)?.pos).toBe(50);
    expect(ownRecordOf(`plugin://${ID}/s/2`)).toBeNull();
  });

  it('is told of a jump to its beginning, and of no place once mpv has none', async () => {
    await start();
    playing(latest(), 80, 100);
    player.timePos = 0;
    pluginPropertyChanged('time-pos', 0);
    await settle();
    expect(events()).toEqual(['started 80', 'progress 0']);
    player.timePos = 40;
    pluginPropertyChanged('time-pos', 40);
    player.timePos = 0;
    pluginPropertyChanged('time-pos', null);
    player.filename = null;
    pluginPropertyChanged('filename', null);
    await settle();
    expect(events().at(-1)).toBe('stopped 40');
  });

  it('says which plugin to switch on when its card is pressed and it is off', async () => {
    disk = [record({ on: false })];
    await refreshPlugins();
    await openPluginRef(`plugin://${ID}/s/1`);
    expect(isolator.made).toHaveLength(0);
    expect(String(said[0][0])).toContain('Shelf');
  });
});

it('opens the player’s catalog from its page alone, and hears nothing of what is found', async () => {
  catalog.enabled = true;
  await manager.ensure(ID);
  noteGesture(ID);
  await expect(playerOf(now()).catalogOpen('A film')).rejects.toThrow('page');
  openPluginSection(ID, 'home');
  await settle();
  expect(await playerOf(now()).catalogOpen({ title: 'A film', year: 1950 })).toBe(true);
  expect(raised).toMatchObject([{ title: 'A film', year: 1950 }]);
  expect(still()).toBe(true);
  // Closed and opened again while the title is looked up: it was not asked for from there.
  closePluginSection();
  openPluginSection(ID, 'home');
  expect(still()).toBe(false);
  // Nor does what is chosen there close this one.
  chosen();
  expect(pluginSection.open).not.toBeNull();
});


it('keeps its own words over a change of the language', async () => {
  const before = host.source;
  host.source = async (id) => ({ code: 'code', hash: find(id).hash, locales: { en: { hi: 'Hello' }, ru: { hi: 'Привет' } } });
  const { setLocale } = await import('$lib/i18n.svelte');
  Object.assign(document, { documentElement: { setAttribute() {} } });
  try {
    isolator.plugin = () => guest({ fpLocale: () => undefined });
    await manager.ensure(ID);
    setLocale('ru');
    await settle();
    // One change, one word of it, however many times the suite started the plugins.
    const heard = now().calls.filter(([n]) => n === 'fpLocale');
    expect(heard).toHaveLength(1);
    expect(heard[0][1]).toEqual(['ru', { hi: 'Привет' }]);
  } finally {
    host.source = before;
    setLocale('en');
  }
});

it('draws pictures from the host’s own address, never from theirs', async () => {
  await openPluginSection(ID, 'home');
  await settle();
  const at = views[0].options.pictureAt('https://media.example.org/a b.jpg?t=1');
  expect(at).toBe(`http://127.0.0.1:9/p/${ID}/https%3A%2F%2Fmedia.example.org%2Fa%20b.jpg%3Ft%3D1`);
});

it('runs a developer’s folder as it is now, its own server over plain http with it', async () => {
  const hosts = ['http://localhost:8080'];
  disk = [record({ dev: true, manifest: manifest({ hosts }) })];
  await refreshPlugins();
  expect(pluginById(ID)?.problem).toBeUndefined();
  await manager.ensure(ID);
  expect(now().options.net?.fetch).toEqual(['http://localhost:8080/*']);
  await manager.stopAll();
  Object.assign(find(ID), { hash: 'h9', manifest: manifest({ hosts, version: '1.0.1' }) });
  await manager.ensure(ID);
  expect(pluginById(ID)).toMatchObject({ hash: 'h9', manifest: { version: '1.0.1' } });
  disk = [record({ manifest: manifest({ hosts }) })];
  await refreshPlugins();
  expect(pluginById(ID)?.problem).toContain('not a host name');
});

describe('another stream of the film that plays', () => {
  const OTHER = 'https://media.example.org/films/1-dub.mkv';
  const variants = [{ id: 'a', label: 'Original', lang: 'en' }, { id: 'b', label: 'Dub' }, { id: 'c', label: 'Subtitled' }];
  const film = (over: Record<string, unknown> = {}) => ({ key: '1', source: 's', group: 'g', url: FILM, title: 'A film', variants, variant: 'a', ...over });
  const told = () => callsOf(now(), 'fpPlayback').map(({ type, session, position, replacedBy, replaces }) => ({ type, session, position, ...(replacedBy ? { replacedBy } : {}), ...(replaces ? { replaces } : {}) }));
  const answers: ((film: unknown) => void)[] = [];
  const asked = () => callsOf(now(), 'fpOpen').map((r) => r.variant);

  /** The film playing at 500 of 3600, its plugin answering each variant when the test says so. */
  async function watching(over: Record<string, unknown> = {}) {
    answers.length = 0;
    isolator.plugin = () => guest({ fpOpen: () => new Promise((resolve) => answers.push(resolve)) });
    await manager.ensure(ID);
    noteGesture(ID);
    const { session } = (await playerOf(now()).open(film(over))) as { session: number };
    playing(latest(), 500, 3600);
    await settle();
    return session;
  }
  const playerTurns = async (at: number) => {
    playing(latest(), at, 3600);
    await settle();
  };

  afterEach(() => {
    wire.phase = 'off';
    playlist.entries = [];
    player.paused = false;
    player.eofReached = false;
  });

  it('goes on at the place of the moment it is handed over, whatever the plugin names, and is one film', async () => {
    const first = await watching();
    expect(offeredVariants().map((v) => v.label)).toEqual(['Original', 'Dub', 'Subtitled']);
    expect(filmVariants.now).toBe('a');
    void chooseVariant('b');
    await settle();
    expect(asked()).toEqual(['b']);
    expect(callsOf(now(), 'fpOpen')[0]).toEqual({ key: '1', source: 's', resume: null, variant: 'b' });
    // It plays on while the plugin asks its server.
    expect(opened).toHaveLength(1);
    player.timePos = 503;
    pluginPropertyChanged('time-pos');
    answers[0](film({ key: 'another', url: OTHER, startAt: 10, resume: { position: 20 }, variants: undefined, variant: undefined }));
    await settle();
    expect(opened).toEqual([FILM.split('#')[0], OTHER]);
    expect(taken).toEqual([false, true]);
    expect(pluginSourceOf(latest())).toMatchObject({ key: '1', source: 's', start: { pos: 503, resumed: false }, variant: 'b', replaces: first });
    await playerTurns(503);
    expect(filmVariants.now).toBe('b');
    expect(offeredVariants()).toHaveLength(3);
    expect(told().slice(-2)).toEqual([
      { type: 'stopped', session: first, position: 503, replacedBy: first + 1 },
      { type: 'started', session: first + 1, position: 503, replaces: first },
    ]);
    expect(refOf(latest())).toBe('plugin://org.example.shelf/s/1');
  });

  it('is the newest choice: an earlier answer, or one after the viewer went on, opens nothing', async () => {
    await watching();
    void chooseVariant('b');
    await settle();
    void chooseVariant('c');
    await settle();
    answers[1](film({ url: OTHER, variant: 'c' }));
    await settle();
    answers[0](film({ url: 'https://media.example.org/late.mkv', variant: 'b' }));
    await settle();
    expect(opened.slice(1)).toEqual([OTHER]);
    await playerTurns(500);
    void chooseVariant('a');
    await settle();
    beginOpen();
    said.length = 0;
    answers[2](film());
    await settle();
    expect(opened).toHaveLength(2);
    expect(said).toEqual([]);
  });

  it('is called off by choosing the one that plays', async () => {
    await watching();
    void chooseVariant('b');
    await settle();
    void chooseVariant('a');
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    expect(opened).toHaveLength(1);
  });

  it('gives way to what was chosen while it was handed over, the one before it too', async () => {
    for (const wanted of ['a', 'c']) {
      await watching();
      let ready = () => {};
      preparing = new Promise((resolve) => (ready = resolve));
      void chooseVariant('b');
      await settle();
      answers[0](film({ url: OTHER, variant: 'b' }));
      await settle();
      void chooseVariant(wanted);
      await settle();
      expect(asked().at(-1)).toBe('b');
      preparing = undefined;
      ready();
      await settle();
      expect(asked().at(-1)).toBe(wanted);
      answers[1](film({ variant: wanted }));
      await settle();
      expect(pluginSourceOf(latest())).toMatchObject({ variant: wanted, start: { pos: 500 } });
      await playerTurns(500);
      expect(filmVariants.now).toBe(wanted);
    }
  });

  it('is not asked of another film that is on its way while the menu still shows this one’s', async () => {
    await watching();
    noteGesture(ID);
    await playerOf(now()).open(film({ key: '2', variant: 'b' }));
    void chooseVariant('a');
    await settle();
    expect(asked()).toEqual([]);
  });

  it('is offered when it is the only one named and does not play', async () => {
    await watching({ variants: [variants[1]], variant: undefined });
    expect(offeredVariants()).toHaveLength(1);
    await watching({ variants: [variants[0]] });
    expect(offeredVariants()).toEqual([]);
  });

  it('that the plugin does not give leaves the film playing, and the viewer is told once', async () => {
    await watching();
    said.length = 0;
    void chooseVariant('b');
    await settle();
    answers[0](undefined);
    await settle();
    expect(opened).toHaveLength(1);
    expect(said.slice(1)).toEqual([[t('plugin.switch_failed', { name: 'Shelf' })]]);
    expect(told().some((e) => e.type === 'stopped')).toBe(false);
    expect(opening.busy).toBe(false);
  });

  it('that mpv cannot open gives way to the one before it, once, at the place it was to go on from', async () => {
    const first = await watching();
    playlist.entries = ['plugin://org.example.shelf/s/0', latest(), 'plugin://org.example.shelf/s/2'].map((path, index) => ({ index, path, title: path, named: true }));
    void chooseVariant('b');
    await settle();
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    // mpv's queue is the new stream alone by then.
    playlist.entries = [{ index: 0, path: latest(), title: 'A film', named: true }];
    player.filePath = latest();
    pluginPropertyChanged('path');
    expect(pluginStreamReturns()).toBe(true);
    expect(replacementFailed()).toBe(true);
    await settle();
    expect(opened).toEqual([FILM, OTHER, FILM]);
    expect(taken).toEqual([false, true, true]);
    expect(pluginSourceOf(latest())).toMatchObject({ variant: 'a', start: { pos: 500, dur: 3600 } });
    // The queue is put back only with a stream that plays.
    expect(commands).not.toContain('loadfile');
    await playerTurns(500);
    expect(commands.filter((c) => c === 'loadfile')).toHaveLength(2);
    expect(pluginStreamReturns()).toBe(false);
    expect(told().slice(-3)).toEqual([
      { type: 'stopped', session: first, position: 500, replacedBy: first + 1 },
      { type: 'stopped', session: first + 1, position: 500, replacedBy: first + 2 },
      { type: 'started', session: first + 2, position: 500, replaces: first + 1 },
    ]);
    // The one gone back to that fails later is a film that failed.
    expect(replacementFailed()).toBe(false);
  });

  it('that mpv cannot open gives the viewer’s own sound back with the stream before', async () => {
    await watching();
    player.tracksOf = latest();
    player.audioTracks = ['en', 'ru'].map((lang, i) => ({ id: i + 1, lang, title: null, codec: 'aac', forced: false, selected: lang === 'ru', secondary: false, label: lang, external: false, path: null, channels: 2 }));
    void chooseVariant('b');
    await settle();
    answers[0](film({ url: OTHER, variant: 'b', audio: { lang: 'fr' } }));
    await settle();
    expect(pluginSourceOf(latest())?.carried?.audio).toBeUndefined();
    player.filePath = latest();
    pluginPropertyChanged('path');
    expect(replacementFailed()).toBe(true);
    await settle();
    expect(pluginSourceOf(latest())?.carried?.audio).toMatchObject({ lang: 'ru' });
    player.audioTracks = [];
  });

  describe('with its subtitles', () => {
    const subs: FilmVariant[] = [
      { id: 'a', label: 'Dub' },
      { id: 'raw', label: 'No subtitles', kind: 'subtitle', off: true },
      { id: 'tv', label: 'TV release', kind: 'subtitle', lang: 'en' },
      { id: 'bd', label: 'Disc release', kind: 'subtitle' },
    ];
    const track = (id: number, over: Partial<Track> = {}): Track => ({ id, lang: 'en', title: null, codec: 'subrip', forced: false, selected: false, secondary: false, label: `track ${id}`, external: false, path: null, channels: null, ...over });
    /** What is ticked in the subtitle menu. */
    const ticked = () => {
      const { chosen } = subtitles();
      return chosen === 'off' ? 'off' : 'variant' in chosen ? chosen.variant.id : chosen.track.id;
    };
    const words = () => said.map(([text]) => text);

    beforeEach(() => {
      player.subTracks = [];
      said.length = 0;
    });
    afterEach(() => {
      player.subTracks = [];
    });

    it('is listed in the subtitle menu alone, as a dub is in the audio one', async () => {
      await watching({ variants: subs });
      expect(offeredVariants()).toEqual([]);
      expect(subtitles().rows.map((v) => v.id)).toEqual(['tv', 'bd']);
      expect(ticked()).toBe('off');
      await watching({ variants: subs, variant: 'tv' });
      expect(offeredVariants().map((v) => v.id)).toEqual(['a']);
      expect(ticked()).toBe('tv');
      wire.phase = 'joined';
      expect(subtitles().rows).toEqual([]);
      expect(ticked()).toBe('off');
    });

    it('opens with what its plugin names, or its first ones, over the viewer’s own choice, and with their sound', async () => {
      for (const [named, plays] of [[undefined, 1], [{ lang: 'fr' }, { lang: 'fr' }], [false, false]] as const) {
        await watching({ variants: subs });
        player.tracksOf = latest();
        player.audioTracks = [track(1, { selected: true, lang: 'ja' })];
        player.subTracks = [track(1)];
        pickSubtitleVariant(subs[2]);
        await settle();
        expect(asked().at(-1)).toBe('tv');
        answers[0](film({ url: OTHER, variants: undefined, variant: undefined, audio: { lang: 'en' }, subtitle: named }));
        await settle();
        const source = pluginSourceOf(latest());
        expect(source).toMatchObject({ variant: 'tv', subtitle: plays, carried: { audio: { lang: 'ja' } } });
        expect(source?.carried).not.toHaveProperty('sub');
        player.audioTracks = [];
      }
    });

    it('goes to the clean stream for Off from subtitles in the picture, and opens it with none', async () => {
      await watching({ variants: subs, variant: 'tv' });
      pickSubtitle(null);
      await settle();
      expect(asked()).toEqual(['raw']);
      answers[0](film({ url: OTHER, variants: undefined, variant: undefined, subtitle: { lang: 'en' } }));
      await settle();
      expect(pluginSourceOf(latest())).toMatchObject({ variant: 'raw', subtitle: false, carried: { sub: 'no' } });
      await playerTurns(500);
      expect(ticked()).toBe('off');
      // The clean one plays: Off is the track alone.
      player.subTracks = [track(1, { selected: true })];
      pickSubtitle(null);
      await settle();
      expect(asked()).toEqual(['raw']);
    });

    it('stays for Off with a track of its own, or with no clean stream to go to', async () => {
      await watching({ variants: subs, variant: 'tv' });
      player.subTracks = [track(1, { selected: true })];
      expect(ticked()).toBe('tv');
      pickSubtitle(null);
      await settle();
      expect(asked()).toEqual([]);
      await watching({ variants: subs.slice(2), variant: 'tv' });
      player.subTracks = [];
      said.length = 0;
      pickSubtitle(null);
      await settle();
      expect(asked()).toEqual([]);
      expect(words()).toEqual([t('osd.subs_in_picture')]);
    });

    it('is chosen again by its own track, once that was turned off', async () => {
      await watching({ variants: subs, variant: 'tv' });
      player.subTracks = [track(1)];
      expect(ticked()).toBe('off');
      commands.length = 0;
      pickSubtitleVariant(subs[2]);
      await settle();
      expect(asked()).toEqual([]);
      expect(commands).toContain('set');
      expect(words()).toContain('track 1');
    });

    it('is not waited for once a track or Off was chosen, and a dub on its way is', async () => {
      await watching({ variants: [...subs, { id: 'b', label: 'Other dub' }], variant: 'raw' });
      player.subTracks = [track(1)];
      pickSubtitleVariant(subs[2]);
      await settle();
      pickSubtitle(player.subTracks[0]);
      answers[0](film({ url: OTHER, variant: 'tv' }));
      await settle();
      expect(opened).toHaveLength(1);
      void chooseVariant('b');
      await settle();
      pickSubtitle(player.subTracks[0]);
      answers[1](film({ url: OTHER, variant: 'b' }));
      await settle();
      expect(opened).toHaveLength(2);
    });

    /** `variant` chosen and stopped on its way into mpv; what lets it go on. */
    async function onItsWay(variant: FilmVariant) {
      let ready = () => {};
      preparing = new Promise((resolve) => (ready = resolve));
      pickSubtitleVariant(variant);
      await settle();
      answers.at(-1)!(film({ url: OTHER, variants: subs, variant: variant.id }));
      await settle();
      return async () => {
        preparing = undefined;
        ready();
        await settle();
      };
    }

    it('is not asked for after a hand-over once a track was chosen, and a dub is', async () => {
      for (const [next, wanted] of [['bd', ['tv']], ['a', ['tv', 'a']]] as const) {
        await watching({ variants: subs, variant: 'raw' });
        player.subTracks = [track(1)];
        const go = await onItsWay(subs[2]);
        void chooseVariant(next);
        pickSubtitle(player.subTracks[0]);
        await go();
        expect(asked().slice(-wanted.length)).toEqual(wanted);
        expect(asked().at(-1)).toBe(wanted.at(-1));
      }
    });

    it('takes what was chosen while it was on its way: a track, or Off, its picture’s subtitles included', async () => {
      await watching({ variants: subs, variant: 'raw' });
      player.subTracks = [track(1)];
      pickSubtitleVariant(subs[2]);
      await settle();
      answers[0](film({ url: OTHER, variants: subs, variant: 'tv' }));
      await settle();
      pickSubtitle(player.subTracks[0]);
      expect(pluginSourceOf(latest())?.picked?.sub).toMatchObject({ lang: 'en' });
      pickSubtitle(null);
      expect(pluginSourceOf(latest())?.picked?.sub).toBe('no');
      // Nothing more is asked for until its tracks are known.
      await settle();
      expect(asked()).toEqual(['tv']);
      await playerTurns(500);
      settleOff();
      expect(asked()).toEqual(['tv']);
      player.subTracks = [];
      player.tracksOf = latest();
      settleOff();
      await settle();
      expect(asked()).toEqual(['tv', 'raw']);
      settleOff();
      expect(filmVariants.offKept).toBe(false);
    });

    it('keeps an Off older than the next choice from calling that off, and carries it out when nothing comes of it', async () => {
      for (const comes of [true, false]) {
        await watching({ variants: subs, variant: 'raw' });
        pickSubtitleVariant(subs[2]);
        await settle();
        answers[0](film({ url: OTHER, variants: subs, variant: 'tv' }));
        await settle();
        pickSubtitle(null);
        pickSubtitleVariant(subs[3]);
        await settle();
        expect(asked().slice(-2)).toEqual(['tv', 'bd']);
        // The first one loads meanwhile, with its subtitles in the picture.
        await playerTurns(500);
        player.tracksOf = latest();
        settleOff();
        await settle();
        expect(asked().at(-1)).toBe('bd');
        answers[1](comes ? film({ url: OTHER, variants: subs, variant: 'bd' }) : {});
        await settle();
        if (comes) {
          expect(pluginSourceOf(latest())).toMatchObject({ variant: 'bd' });
          await playerTurns(500);
          player.tracksOf = latest();
          settleOff();
          await settle();
          expect(asked().at(-1)).toBe('bd');
          expect(ticked()).toBe('bd');
        } else expect(asked().at(-1)).toBe('raw');
      }
    });

    it('asks for no clean stream for Off when the one on its way has a track, nor when it is chosen again', async () => {
      for (const again of [false, true]) {
        // From subtitles in the picture too: they go with their stream.
        await watching({ variants: subs, variant: 'bd' });
        pickSubtitleVariant(subs[2]);
        await settle();
        answers[0](film({ url: OTHER, variants: subs, variant: 'tv' }));
        await settle();
        pickSubtitle(null);
        if (again) pickSubtitleVariant(subs[2]);
        await settle();
        expect(asked().at(-1)).toBe('tv');
        expect(pluginSourceOf(latest())?.picked?.sub).toBe(again ? undefined : 'no');
        const requests = asked().length;
        await playerTurns(500);
        player.subTracks = again ? [] : [track(1)];
        player.tracksOf = latest();
        settleOff();
        await settle();
        expect(asked()).toHaveLength(requests);
        player.subTracks = [];
      }
    });

    it('that mpv cannot open leaves the Off chosen meanwhile to the stream before', async () => {
      await watching({ variants: subs, variant: 'bd' });
      pickSubtitleVariant(subs[2]);
      await settle();
      answers[0](film({ url: OTHER, variants: subs, variant: 'tv' }));
      await settle();
      pickSubtitle(null);
      player.filePath = latest();
      pluginPropertyChanged('path');
      expect(replacementFailed()).toBe(true);
      await settle();
      expect(pluginSourceOf(latest())).toMatchObject({ variant: 'bd', picked: { sub: 'no' } });
      await playerTurns(500);
      player.tracksOf = latest();
      settleOff();
      await settle();
      expect(asked()).toEqual(['tv', 'raw']);
    });

    it('chosen again in the place of one still on its way, shows its subtitles over the Off chosen in between', async () => {
      await watching({ variants: subs, variant: 'tv' });
      player.tracksOf = latest();
      player.subTracks = [track(1, { selected: true })];
      pickSubtitleVariant(subs[3]);
      await settle();
      answers[0](film({ url: OTHER, variants: subs, variant: 'bd' }));
      await settle();
      pickSubtitle(null);
      pickSubtitleVariant(subs[2]);
      await settle();
      answers[1](film({ variants: subs, variant: 'tv' }));
      await settle();
      const source = pluginSourceOf(latest());
      expect(source).toMatchObject({ variant: 'tv', subtitle: 1 });
      expect(source?.carried?.sub).toBeUndefined();
      expect(source?.picked?.sub).toBeUndefined();
    });

    it('that mpv cannot open leaves an Off older than it, and not carried out yet, to the stream before', async () => {
      await watching({ variants: subs, variant: 'a' });
      pickSubtitleVariant(subs[2]);
      await settle();
      answers[0](film({ url: OTHER, variants: subs, variant: 'tv' }));
      await settle();
      pickSubtitle(null);
      pickSubtitleVariant(subs[3]);
      await settle();
      // The first loads meanwhile, with its subtitles in the picture.
      await playerTurns(500);
      player.tracksOf = latest();
      settleOff();
      answers[1](film({ url: OTHER, variants: subs, variant: 'bd' }));
      await settle();
      expect(pluginSourceOf(latest())?.picked).toBeUndefined();
      player.filePath = latest();
      pluginPropertyChanged('path');
      expect(replacementFailed()).toBe(true);
      await settle();
      expect(pluginSourceOf(latest())).toMatchObject({ variant: 'tv', picked: { sub: 'no' } });
      await playerTurns(500);
      player.tracksOf = latest();
      settleOff();
      await settle();
      expect(asked()).toEqual(['tv', 'bd', 'raw']);
    });

    it('is not taken to be there by another track of its language, while the file its film named is on its way', async () => {
      await watching({ variants: subs, variant: 'tv', subtitle: { lang: 'en', title: 'Signs' }, subtitles: [{ url: 'https://media.example.org/subs/1.srt', title: 'Signs', lang: 'en' }] });
      for (const there of [false, true]) {
        const list = [track(1), ...(there ? [track(2, { title: 'Signs' })] : [])];
        player.subTracks = list;
        restoreTrackChoice();
        pickSubtitle(null);
        await settle();
        said.length = 0;
        player.subTracks = list;
        pickSubtitleVariant(subs[2]);
        await settle();
        expect(words()).toEqual([there ? 'track 2' : 'TV release']);
      }
    });

    it('stands for the track its number names among its own, whatever file of the viewer’s has that id', async () => {
      const url = 'https://media.example.org/subs/';
      await watching({ variants: subs, variant: 'tv', subtitle: 3, subtitles: [{ url: `${url}1.srt` }, { url: `${url}2.srt` }] });
      const files = filmVariants.files;
      expect(files).toHaveLength(2);
      const outside = (id: number, path: string) => track(id, { external: true, path });
      player.subTracks = [track(1), outside(2, files[0]), outside(3, '/films/mine.srt'), outside(4, files[1])];
      expect(subtitles().track?.id).toBe(4);
    });

    it('is chosen again before its named file is there: that is waited for, and the first track is not taken for it', async () => {
      await watching({ variants: subs, variant: 'tv', subtitle: 2, subtitles: [{ url: 'https://media.example.org/subs/1.srt' }] });
      player.subTracks = [track(1)];
      restoreTrackChoice();
      pickSubtitle(null);
      await settle();
      said.length = 0;
      pickSubtitleVariant(subs[2]);
      await settle();
      expect(words()).toEqual(['TV release']);
      // Nothing is on its way any more: what there is of the stream is what it has.
      await vi.advanceTimersByTimeAsync(16_000);
      // Read again meanwhile, from an mpv that has no tracks here.
      player.subTracks = [track(1)];
      pickSubtitleVariant(subs[2]);
      await settle();
      expect(words().at(-1)).toBe('track 1');
    });

    it('is not waited for once the viewer attached a subtitle file, and is after one of sound', async () => {
      for (const [kind, opens] of [['sub', 1], ['audio', 2]] as const) {
        await watching({ variants: subs, variant: 'raw' });
        opened.length = 1;
        pickSubtitleVariant(subs[2]);
        await settle();
        viewerAttaches(kind);
        answers[0](film({ url: OTHER, variants: subs, variant: 'tv' }));
        await settle();
        expect(opened).toHaveLength(opens);
      }
    });

    it('is not gone back to by the key in another opening of the film', async () => {
      await watching({ variants: subs, variant: 'tv' });
      toggleSubtitles();
      await settle();
      answers[0](film({ url: OTHER, variants: subs, variant: 'raw' }));
      await settle();
      await playerTurns(500);
      expect(filmVariants.left).toBe('tv');
      await watching({ variants: subs, variant: 'raw' });
      const requests = asked().length;
      toggleSubtitles();
      await settle();
      expect(asked()).toHaveLength(requests);
      expect(words().at(-1)).toBe(t('osd.subs_in_menu'));
    });

    it('is chosen in the menu before the menu is closed, which takes its kind away', () => {
      const [source] = Object.values(import.meta.glob('../components/TrackMenu.svelte', { query: '?raw', import: 'default', eager: true })) as string[];
      const body = source.slice(source.indexOf('function pickVariant'));
      expect(body.indexOf('pickSubtitleVariant(')).toBeGreaterThan(0);
      expect(body.indexOf('pickSubtitleVariant(')).toBeLessThan(body.indexOf('close()'));
    });

    it('leaves the keys to the tracks, but for on and off over the picture', async () => {
      await watching({ variants: subs, variant: 'tv' });
      cycleSubtitles(1);
      expect(words()).toEqual([t('osd.subs_in_picture')]);
      toggleSubtitles();
      await settle();
      expect(asked()).toEqual(['raw']);
      answers[0](film({ url: OTHER, variants: subs, variant: 'raw' }));
      await settle();
      await playerTurns(500);
      said.length = 0;
      cycleSubtitles(1);
      expect(words()).toEqual([t('osd.subs_in_menu')]);
      toggleSubtitles();
      await settle();
      expect(asked()).toEqual(['raw', 'tv']);
    });
  });

  it('that never loads gives way too', async () => {
    await watching();
    void chooseVariant('b');
    await settle();
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    player.filePath = latest();
    pluginPropertyChanged('path');
    await vi.advanceTimersByTimeAsync(31_000);
    expect(opened).toEqual([FILM, OTHER, FILM]);
    expect(told().some((e) => e.type === 'failed')).toBe(false);
  });

  it('is not said to have failed while the film is paused', async () => {
    await watching();
    player.paused = true;
    pluginPropertyChanged('pause');
    void chooseVariant('b');
    await settle();
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    await playerTurns(500);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(told().some((e) => e.type === 'failed')).toBe(false);
    expect(opened).toHaveLength(2);
  });

  it('is not offered in a room, nor carried out once one is joined', async () => {
    await watching();
    void chooseVariant('b');
    await settle();
    wire.phase = 'joined';
    expect(offeredVariants()).toEqual([]);
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    expect(opened).toHaveLength(1);
  });

  it('opens nothing for a plugin switched off meanwhile', async () => {
    await watching();
    void chooseVariant('b');
    await settle();
    await setPluginEnabled(pluginById(ID) as PluginRecord, false);
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    expect(opened).toHaveLength(1);
  });

  describe('asked for at the end of the film', () => {
    /** As the bridge has it: the mirror, the plugin's film, the end. */
    const ends = () => {
      player.eofReached = true;
      pluginPropertyChanged('eof-reached');
      onReachedEnd();
    };
    const near = async (over: Record<string, unknown> = {}) => {
      await watching(over);
      playlist.autoAdvance = true;
      playlist.entries = [latest(), 'plugin://org.example.shelf/s/2'].map((path, index) => ({ index, path, title: path, named: true }));
      player.playlistPos = 0;
      player.playlistCount = 2;
    };
    beforeEach(() => {
      player.eofReached = false;
      resetEnd();
    });
    afterEach(() => resetEnd());

    it('holds the next film back, and lets it go on when nothing comes of it', async () => {
      const outcomes: [string, () => unknown][] = [
        ['refused', () => answers[0]({ refused: { reason: 'unavailable' } })],
        ['no film', () => answers[0]({})],
        ['called off', () => chooseVariant('a')],
        ['no answer', () => vi.advanceTimersByTimeAsync(30_500)],
        ['a room', () => ((wire.phase = 'joined'), answers[0](film({ url: OTHER, variant: 'b' })))],
      ];
      for (const [name, outcome] of outcomes) {
        for (const before of [true, false]) {
          player.eofReached = false;
          resetEnd();
          await near();
          if (!before) {
            ends();
            expect(endOfFile.advancing).toBe(true);
          }
          void chooseVariant('b');
          await settle();
          if (before) ends();
          expect([name, before, endOfFile.advancing]).toEqual([name, before, false]);
          await outcome();
          await settle();
          expect([name, before, endOfFile.advancing]).toEqual([name, before, true]);
          wire.phase = 'off';
        }
      }
    });

    it('starts nothing after the viewer put the end away, or opened something else', async () => {
      await near();
      void chooseVariant('b');
      await settle();
      ends();
      dismissEnd();
      answers[0]({});
      await settle();
      expect(endOfFile.advancing).toBe(false);
      player.eofReached = false;
      resetEnd();
      await near();
      void chooseVariant('b');
      await settle();
      ends();
      beginOpen();
      answers[0]({});
      await settle();
      expect(endOfFile.advancing).toBe(false);
    });

    it('holds it until the stream has loaded', async () => {
      await near();
      void chooseVariant('b');
      await settle();
      ends();
      answers[0](film({ url: OTHER, variant: 'b' }));
      await settle();
      expect(switchPending()).toBe(true);
      expect(endOfFile.advancing).toBe(false);
      player.eofReached = false;
      resetEnd();
      await playerTurns(3599);
      expect(switchPending()).toBe(false);
      // The season is around the new stream by then.
      playlist.entries = [latest(), 'plugin://org.example.shelf/s/2'].map((path, index) => ({ index, path, title: path, named: true }));
      ends();
      expect(endOfFile.advancing).toBe(true);
    });

    /** mpv at the end of a file: it pauses by itself, and the two reports come in either order. */
    const mpvEnds = (pauseFirst: boolean) => {
      const pauses = () => {
        if (player.paused) return;
        player.paused = true;
        pluginPropertyChanged('pause');
      };
      if (pauseFirst) pauses();
      ends();
      pauses();
    };
    /** The stream loads where it was carried to, and plays its last second if nothing holds it. */
    const loadsAndPlays = async () => {
      player.eofReached = false;
      pluginPropertyChanged('eof-reached');
      resetEnd();
      await playerTurns(3599);
      playlist.entries = [latest(), 'plugin://org.example.shelf/s/2'].map((path, index) => ({ index, path, title: path, named: true }));
      await vi.advanceTimersByTimeAsync(1000);
      if (!player.paused) mpvEnds(true);
    };

    it('plays the last second of the stream that comes and goes on from its end: mpv paused at the first one, not the viewer', async () => {
      for (const pauseFirst of [true, false]) {
        for (const loads of [true, false]) {
          await near();
          void chooseVariant('b');
          await settle();
          mpvEnds(pauseFirst);
          await vi.advanceTimersByTimeAsync(2000);
          answers[0](film({ url: OTHER, variant: 'b' }));
          await settle();
          if (!loads) {
            player.filePath = latest();
            pluginPropertyChanged('path');
            expect(replacementFailed()).toBe(true);
            await settle();
          }
          expect(player.paused).toBe(false);
          await loadsAndPlays();
          expect(pluginSourceOf(latest())?.variant).toBe(loads ? 'b' : 'a');
          expect(endOfFile.advancing).toBe(true);
          player.eofReached = false;
          player.paused = false;
          resetEnd();
        }
      }
    });

    it('stays paused where the viewer paused before they went to the end', async () => {
      // mpv says nothing of an end that a paused film is taken to: the mirror has it by its sweep alone.
      for (const said of [false, true]) {
        await near();
        player.paused = true;
        pluginPropertyChanged('pause');
        await vi.advanceTimersByTimeAsync(1000);
        if (said) mpvEnds(true);
        else player.eofReached = true;
        void chooseVariant('b');
        await settle();
        answers[0](film({ url: OTHER, variant: 'b' }));
        await settle();
        expect(player.paused).toBe(true);
        await loadsAndPlays();
        expect(endOfFile.advancing).toBe(false);
        player.paused = false;
      }
    });

    it('offers the next film again when the wait outlasted the offer on the credits', async () => {
      await near();
      playlist.skipCredits = 5;
      player.filename = '1.mkv';
      player.duration = 3600;
      player.chapters = [{ index: 0, time: 0, title: 'Part A' }, { index: 1, time: 3500, title: 'Credits' }] as typeof player.chapters;
      player.chaptersOf = player.filePath;
      resetSkipGuard();
      const plays = async (from: number, to: number) => {
        for (let at = from; at <= to; at++) {
          await vi.advanceTimersByTimeAsync(1000);
          player.timePos = at;
          noteLocalPosition();
        }
      };
      await plays(3490, 3496);
      void chooseVariant('b');
      await settle();
      await plays(3497, 3525);
      expect(endOfFile.hint).toBeNull();
      // Asked for 30 s ago by now.
      await plays(3526, 3529);
      expect(endOfFile.hint?.entry).toBeTruthy();
      expect(endOfFile.auto).not.toBeNull();
      await plays(3530, 3535);
      expect(callsOf(now(), 'fpOpen').at(-1)).toMatchObject({ key: '2' });
      player.chapters = [];
      player.chaptersOf = null;
    });

    it('holds the credits that lead to the next film, and lets them go on after', async () => {
      for (const wait of [0, 5]) {
        player.eofReached = false;
        resetEnd();
        await near();
        playlist.skipCredits = wait;
        player.filename = '1.mkv';
        player.duration = 3600;
        player.chapters = [{ index: 0, time: 0, title: 'Part A' }, { index: 1, time: 3500, title: 'Credits' }] as typeof player.chapters;
        player.chaptersOf = player.filePath;
        resetSkipGuard();
        void chooseVariant('b');
        await settle();
        const requests = asked().length;
        const plays = async (from: number, to: number) => {
          for (let at = from; at <= to; at++) {
            await vi.advanceTimersByTimeAsync(1000);
            player.timePos = at;
            noteLocalPosition();
          }
        };
        await plays(3495, 3510);
        expect(endOfFile.hint?.entry).toBeTruthy();
        expect(endOfFile.auto).toBeNull();
        expect(asked()).toHaveLength(requests);
        answers[0]({});
        await settle();
        await plays(3511, 3517);
        // The next film is asked of its plugin.
        expect(callsOf(now(), 'fpOpen').at(-1)).toMatchObject({ key: '2' });
        player.chapters = [];
        player.chaptersOf = null;
      }
    });
  });

  it('is not followed as an end: the place a second before the end, and no turn of the next film', async () => {
    await watching();
    player.timePos = 3600;
    player.eofReached = true;
    pluginPropertyChanged('time-pos');
    pluginPropertyChanged('eof-reached');
    void chooseVariant('b');
    await settle();
    answers[0](film({ url: OTHER, variant: 'b' }));
    await settle();
    expect(pluginSourceOf(latest())?.start.pos).toBe(3599);
  });

  describe('that the plugin puts in its place', () => {
    const replace = (session: number, over: Record<string, unknown> = {}) => playerOf(now()).replace(session, film({ url: OTHER, ...over })) as Promise<{ session: number }>;

    it('answers with the new session, after a press', async () => {
      const first = await watching();
      noteGesture(ID);
      const { session } = await replace(first);
      expect(session).toBeGreaterThan(first);
      expect(pluginSourceOf(latest())).toMatchObject({ session, start: { pos: 500 }, variant: 'a' });
    });

    it('is its own active film alone, under the same key and source', async () => {
      const first = await watching();
      noteGesture(ID);
      await expect(replace(first + 1)).rejects.toThrow('not playing');
      await expect(replace(first, { key: '2' })).rejects.toThrow('keep its key');
      await expect(replace(first, { source: 'other' })).rejects.toThrow('keep its key');
      await expect(replace(first, { url: 'https://elsewhere.example.org/x.mkv' })).rejects.toThrow('may reach');
      expect(opened).toHaveLength(1);
      playing('/films/mine.mkv', 5, 50);
      await expect(replace(first)).rejects.toThrow('not playing');
    });

    it('does not come, after a failure, over what the viewer opened since', async () => {
      const first = await watching();
      forgetGestures();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(told().at(-1)?.type).toBe('failed');
      const theirs = beginOpen();
      await expect(replace(first)).rejects.toThrow('press');
      expect(theirs.stale).toBe(false);
    });

    it('needs a press, or a stream that failed: and that once', async () => {
      const first = await watching();
      forgetGestures();
      await expect(replace(first)).rejects.toThrow('press');
      await vi.advanceTimersByTimeAsync(31_000);
      expect(told().at(-1)?.type).toBe('failed');
      const { session } = await replace(first);
      await playerTurns(500);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(told().at(-1)).toMatchObject({ type: 'failed', session });
      await expect(replace(session)).rejects.toThrow('press');
      expect(opened).toHaveLength(2);
    });
  });
});

describe('a film its plugin refuses', () => {
  const REF = 'plugin://org.example.shelf/s/1';
  const answers = (...given: unknown[]) => {
    isolator.plugin = () => guest({ fpOpen: () => given.length > 1 ? given.shift() : given[0] });
  };
  afterEach(() => {
    dropPluginNotice();
    closePluginSection();
    playlist.entries = [];
  });

  it('is said once with its way out, and tried again by the button as the viewer’s press', async () => {
    answers({ refused: 'network', action: 'retry' }, { url: FILM, title: 'A film' });
    expect(await openPluginRef(REF, undefined, false)).toBe('failed');
    expect(opened).toEqual([]);
    expect(pluginNotice.now).toMatchObject({ plugin: ID, words: 'plugin.refused_network', action: { kind: 'retry' } });
    pluginNotice.now?.retry();
    expect(pluginNotice.now).toBeNull();
    await settle();
    expect(opened).toEqual([FILM]);
  });

  it('stays while either the pointer or the keyboard is on it', async () => {
    answers({ refused: 'network', action: 'retry' });
    await openPluginRef(REF);
    keepPluginNotice('pointer', true);
    keepPluginNotice('focus', true);
    keepPluginNotice('pointer', false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pluginNotice.now).not.toBeNull();
    keepPluginNotice('focus', false);
    await vi.advanceTimersByTimeAsync(13_000);
    expect(pluginNotice.now).toBeNull();
  });

  it('is a line alone without an action, and the general one for a reason nobody knows', async () => {
    answers({ refused: 'no-access' }, { refused: 'send money', action: 'retry' });
    await openPluginRef(REF);
    expect(pluginNotice.now).toBeNull();
    await openPluginRef(REF);
    expect(pluginNotice.now?.words).toBe('plugin.card_failed');
    expect(pluginLog(ID)).toContain('send money');
  });

  it('opens its section at the route it names', async () => {
    openPluginSection(ID, 'home', 'sign-in');
    await settle();
    expect(now().calls.find(([name]) => name === 'fpMount')?.[1][1]).toEqual({ kind: 'section', id: 'home', route: 'sign-in' });
  });

  it('leaves the stream that plays when it was asked for another, and is not asked again for another film', async () => {
    isolator.plugin = () => guest({ fpOpen: () => ({ refused: 'no-variant', action: 'retry' }) });
    await manager.ensure(ID);
    noteGesture(ID);
    const variants = [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }];
    await playerOf(now()).open({ key: '1', source: 's', url: FILM, title: 'A film', variants, variant: 'a' });
    playing(latest(), 500, 3600);
    await chooseVariant('b');
    expect(opened).toHaveLength(1);
    expect(filmVariants.now).toBe('a');
    const retry = pluginNotice.now?.retry;
    expect(pluginNotice.now?.words).toBe('plugin.refused_no_variant');
    playing('/films/mine.mkv', 1, 10);
    expect(pluginNotice.now).toBeNull();
    retry?.();
    await settle();
    expect(callsOf(now(), 'fpOpen')).toHaveLength(1);
  });

  it('is not said when the player only prepares the next one', async () => {
    answers({ refused: 'sign-in', action: 'settings' });
    await manager.ensure(ID);
    expect(await filmToRead(REF)).toBeNull();
    expect(pluginNotice.now).toBeNull();
  });
});
