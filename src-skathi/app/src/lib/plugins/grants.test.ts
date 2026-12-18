import { describe, expect, it } from 'vitest';

import VECTORS from '../../../../src/plugins/access-vectors.txt?raw';

import { accessOf, choiceLists, grantsOf, hostPattern, originPattern, pinsOf, PURE_MODULES, sheetChoice } from './grants';
import { consentLines, sameFile, switchLines } from './permissions';
import { readHost, readManifest, ManifestError } from './manifest';
import { playerLoads, scriptFetches } from './origin';
import { PERMISSIONS, type PluginRecord } from './types';

const manifest = (over: Record<string, unknown> = {}) =>
  readManifest({ id: 'org.example.shelf', name: 'Shelf', version: '1.0.0', api: 1, hosts: [], permissions: [], ...over });

const record = (over: Record<string, unknown> = {}, rest: Partial<PluginRecord> = {}): PluginRecord => ({
  manifest: manifest(over),
  locales: {},
  hash: 'h',
  approved: true,
  on: true,
  level: 'vm',
  origins: [],
  ...rest,
});

const perms = (...names: string[]) => names.map((name) => ({ name }));

describe('the options an isolate is created with', () => {
  it('are the least there is for a plugin that asks for nothing', () => {
    expect(grantsOf(record())).toEqual({
      level: 'vm',
      name: 'org.example.shelf#h',
      partition: 'org.example.shelf',
      modules: [...PURE_MODULES],
      limits: { memory: 64 * 1024 * 1024, taskTime: 2000 },
      wasm: false,
      player: ['log'],
    });
  });

  it('name the isolate after the files it runs, so a replaced copy is refused by the host', () => {
    expect(grantsOf(record()).name).toBe('org.example.shelf#h');
    expect(grantsOf(record({}, { hash: 'h2' })).name).toBe('org.example.shelf#h2');
    expect(grantsOf(record({}, { hash: 'h2' })).partition).toBe('org.example.shelf');
  });

  it('hold each permission and nothing beside it', () => {
    const of = (name: string) => grantsOf(record({ permissions: perms(name) }));
    expect(of('player.open').player).toEqual(['open', 'replace', 'capabilities', 'log']);
    expect(of('toast').player).toEqual(['toast', 'log']);
    expect(of('catalog.open').player).toEqual(['catalogOpen', 'log']);
    expect(of('browser').player).toEqual(['openExternal', 'log']);
    for (const name of ['storage', 'storage.synced', 'secrets']) {
      expect(of(name).modules).toContain('native:pluginapi');
      expect(of(name).player).toEqual(['log']);
    }
    expect(of('image').modules).toEqual([...PURE_MODULES, 'skathi:image']);
    for (const name of ['net', 'playback']) expect(of(name)).toEqual(grantsOf(record()));
  });

  it('say nothing of the hosts the player alone loads from', () => {
    const over = { hosts: ['api.example.org'], mediaHosts: ['cdn.example.org', '*.example.net'], permissions: [{ name: 'net', optional: true }, { name: 'player.open' }] };
    const given = record(over);
    expect(grantsOf(given).net?.fetch).toEqual(['https://api.example.org/*']);
    expect(playerLoads(accessOf(given), 'https://cdn.example.org/1.mp4')).toBe('media');
    expect(scriptFetches(accessOf(given), 'https://cdn.example.org/1.mp4')).toBeNull();
    // `net` withheld: the script has no fetch at all, and the player still loads from what is its own.
    const withheld = record(over, { refused: ['net'] });
    expect(grantsOf(withheld)).not.toHaveProperty('net');
    expect(playerLoads(accessOf(withheld), 'https://a.example.net/1.ts')).toBe('media');
    expect(playerLoads(accessOf(withheld), 'https://api.example.org/')).toBeNull();
    // A plugin with no `net` in its manifest plays all the same.
    const none = record({ mediaHosts: ['cdn.example.org'], permissions: perms('player.open') });
    expect(grantsOf(none)).not.toHaveProperty('net');
    expect(JSON.stringify(grantsOf(none))).not.toContain('cdn.example.org');
    expect(playerLoads(accessOf(none), 'https://cdn.example.org/1.mp4')).toBe('media');
  });

  it('let a granted name lead to the addresses of the viewer’s network it was shown to, and pin what they accepted', () => {
    const name = 'https://media.example.net:8920';
    const fp = 'ab'.repeat(32);
    const r = record(
      { userHosts: true, permissions: perms('net') },
      { origins: [name], addresses: { [name]: ['https://192.168.1.20:8920', 'https://[fd00::20]:8920'] }, pins: { [name]: [fp], 'https://other.example:443': [fp], 'https://192.168.1.20:8920': ['short'] } },
    );
    expect(grantsOf(r).net).toEqual({
      fetch: ['https://media.example.net:8920/*', 'https://192.168.1.20:8920/*', 'https://[fd00\\:\\:20]:8920/*'],
      cookies: 'own',
      cache: true,
      // Of what may be reached, and well formed: the other two are no pins.
      pins: { [name]: [fp] },
    });
    expect(pinsOf({ ...r, origins: ['https://media.example.net:443'], pins: { 'https://media.example.net:443': [fp] } })).toEqual({ 'https://media.example.net': [fp] });
    // A version that no longer asks for the viewer's addresses has none of them, nor their pins.
    const without = record({ permissions: perms('net') }, { origins: [name], addresses: r.addresses, pins: r.pins });
    expect(accessOf(without).origins).toEqual([]);
    expect(grantsOf(without)).not.toHaveProperty('net');
  });

  it('keep the module of the values where the viewer withholds it, for the host to refuse the calls', () => {
    const permissions = [{ name: 'secrets', optional: true }, { name: 'toast', optional: true }];
    const of = grantsOf(record({ permissions }, { refused: ['secrets', 'toast'] }));
    expect(of.modules).toEqual([...PURE_MODULES, 'native:pluginapi']);
    expect(of.player).toEqual(['log']);
  });

  it('never grant a module of the host’s own', () => {
    const all = grantsOf(record({ permissions: perms(...PERMISSIONS), userHosts: true }));
    expect(all.modules.filter((m) => m.startsWith('native:'))).toEqual(['native:pluginapi']);
    for (const module of ['skathi:fs', 'skathi:network', 'skathi:app', 'skathi:isolator', 'native:plugins']) expect(all.modules).not.toContain(module);
  });

  it('reach the declared hosts and the granted addresses, with cookies and a cache of their own', () => {
    const of = grantsOf(
      record(
        { hosts: ['api.example.org', '*.example.net', 'media.example.org:8443'], userHosts: true, permissions: perms('net') },
        { origins: ['http://192.168.1.20:8420', 'https://home.example.com:443', 'http://[fd00::abcd]:8420'] },
      ),
    );
    expect(of.net).toEqual({
      fetch: [
        'https://api.example.org/*',
        'https://*.example.net/*',
        'https://media.example.org:8443/*',
        'http://192.168.1.20:8420/*',
        'https://home.example.com/*',
        'http://[fd00\\:\\:abcd]:8420/*',
      ],
      cookies: 'own',
      cache: true,
    });
    expect(of.player).toEqual(['requestOrigin', 'log']);
  });

  it('have no network at all without the permission, or without an address', () => {
    expect(grantsOf(record({ hosts: ['api.example.org'] })).net).toBeUndefined();
    expect(grantsOf(record({ userHosts: true, permissions: perms('net') })).net).toBeUndefined();
  });

  it('do not keep addresses granted to a version that could ask for them', () => {
    const r = record({ permissions: perms('net') }, { origins: ['http://192.168.1.20:8420'] });
    expect(grantsOf(r).net).toBeUndefined();
    expect(accessOf(r).origins).toEqual([]);
  });

  it('are a process only when the viewer said so', () => {
    // The helper's JIT stays off (Skathi's default): argon-chat/skathi#450, which needed it, is fixed in the pin.
    expect(grantsOf(record({}, { level: 'process' }))).toMatchObject({ level: 'process', limits: { memory: 192 * 1024 * 1024 } });
    expect(grantsOf(record({}, { level: 'process' }))).not.toHaveProperty('jit');
    expect(grantsOf(record({}, { level: 'realm' as never })).level).toBe('vm');
  });
});

describe('a host of a manifest', () => {
  it('is a public name, a wildcard under one, either with a port', () => {
    for (const good of ['api.example.org', '*.example.org', '*.a.b.example.org', 'h.example.org:8443', 'xn--e1afmkfd.example.org', 'a-b.example.org']) expect(readHost(good)).toBe(good);
    expect(readHost('api.example.org:443')).toBe('api.example.org');
    expect(readHost(' Media.Example.ORG:0443 ')).toBe('media.example.org');
    expect(readHost('media.example.org:08443')).toBe('media.example.org:8443');
    for (const good of ['localhost:8443', 'nas', '127.0.0.1', 'http://localhost:8080', 'http://api.example.org']) expect(readHost(good, true)).toBe(good);
    expect(readHost('http://localhost:80', true)).toBe('http://localhost');
    for (const bad of ['http://', 'http://a/b', 'ftp://a', 'http://u@a', 'a b', 'a:0']) expect(() => readHost(bad, true)).toThrow(ManifestError);
    for (const bad of ['http://api.example.org', 'nas.lan', 'a.home', 'a.test']) expect(() => readHost(bad)).toThrow(ManifestError);
  });

  it.each([
    '*', '*.*', '*.org', '*.*.org', 'a.*.org', '*example.org', 'api.example.org/*', 'api.example.org/', 'https://api.example.org', 'http://api.example.org',
    'api.example.org:*', 'api.example.org:', 'api.example.org:0', 'api.example.org:99999', ':sub.example.org', '(.*).example.org', '{a.}?example.org', 'a+.example.org',
    'a\\.example.org', 'user@api.example.org', 'api.example.org?x', 'api.example.org#x', 'пример.example.org', 'api..example.org',
    '.example.org', 'api.example.org.', '-a.example.org', 'a-.example.org', 'a_b.example.org', '192.168.1.20', '192.168.1.20:8420', '1.1.1.1', '0x7f.1', '2130706433', '[::1]', '::1', 'localhost', 'a.localhost', 'localhost:8080',
    'nas.local', 'metadata.internal', 'router.home.arpa', 'example', '', 'a'.repeat(64) + '.example.org', `${'a.'.repeat(130)}org`,
  ])('is not %j', (bad) => {
    expect(() => readHost(bad)).toThrow(ManifestError);
  });

  it('may be this machine over http for a plugin run from its author’s folder, and for no other', () => {
    for (const own of ['http://localhost:47812', 'http://127.0.0.1:8420', 'localhost:8443', 'nas', 'api.example.org']) expect(readHost(own, true)).toBe(own);
    expect(readHost('http://localhost:80', true)).toBe('http://localhost');
    for (const bad of ['http://*:80', 'http://localhost/*', 'http://localhost:0', 'http://u@localhost', 'https://localhost', '*', '(.*)', 'http://[::1]:80']) expect(() => readHost(bad, true), bad).toThrow(ManifestError);
    const hosts = { hosts: ['http://localhost:47812'], permissions: perms('net') };
    expect(() => manifest(hosts)).toThrow(ManifestError);
    const dev: PluginRecord = { ...record(), dev: true, manifest: readManifest({ ...record().manifest, ...hosts }, true) };
    expect(grantsOf(dev).net?.fetch).toEqual(['http://localhost:47812/*']);
    expect(playerLoads(accessOf(dev), 'http://localhost:47812/art/1.jpg')).toBe('declared');
    for (const other of ['https://localhost:47812/', 'http://localhost/', 'http://127.0.0.1:47812/']) expect(playerLoads(accessOf(dev), other)).toBeNull();
  });

  it('is not anything but text', () => {
    for (const bad of [null, undefined, 1, {}, ['api.example.org'], { toString: () => 'api.example.org' }]) expect(() => readHost(bad)).toThrow(ManifestError);
  });
});

describe('a granted address as a pattern', () => {
  it('is the one scheme, host and port, with nothing in it a pattern reads as more', () => {
    expect(originPattern('http://192.168.1.20:80')).toBe('http://192.168.1.20/*');
    expect(originPattern('http://nas:8420')).toBe('http://nas:8420/*');
    expect(originPattern('http://[::1]:8420')).toBe('http://[\\:\\:1]:8420/*');
  });

  it('is nothing for what is not in a grant’s own spelling', () => {
    for (const bad of ['http://192.168.1.20:8420/', 'http://192.168.1.20', 'http://*:8420', 'http://*.example.org:80', 'https://a.example.org:443/*', 'ftp://a:21', 'http://u@a:80', 'http://(.*):80', 'http://{a}:80', '*://a:80', '']) {
      expect(originPattern(bad), bad).toBeNull();
    }
  });
});

/** URLPattern's reading of the shapes written here, for a Node that has none: the real one is asked in the host. */
function matches(pattern: string, address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const m = /^(https?):\/\/(\*\.)?((?:\[[^\]]*\]|[^:/*]+))(?::(\d+))?\/\*$/.exec(pattern);
  if (!m) throw new Error(`unexpected pattern ${pattern}`);
  const host = m[3].replace(/\\:/g, ':');
  return url.protocol === `${m[1]}:` && url.port === (m[4] ?? '') && (m[2] ? url.hostname.endsWith(`.${host}`) : url.hostname === host);
}

describe('the isolate’s patterns and the page’s own check', () => {
  const lines = VECTORS.split('\n').map((l) => l.trim());
  const words = (prefix: string) => (lines.find((l) => l.startsWith(prefix)) ?? '').slice(prefix.length).split(/\s+/).filter(Boolean);
  const grants = grantsOf(record({ hosts: words('hosts '), userHosts: true, permissions: perms('net') }, { origins: words('origins ') }));
  const cases = lines.map((l) => l.split(' ')).filter(([want, address]) => ['declared', 'granted', 'refused'].includes(want) && !/@/.test(address));

  it('are made from every host and address of the cases', () => expect(grants.net?.fetch).toHaveLength(words('hosts ').length + words('origins ').length));

  it.each(cases)('agree: %s %s', (want, address) => {
    expect(grants.net?.fetch.some((p) => matches(p, address))).toBe(want !== 'refused');
  });
});

describe('a hostile manifest', () => {
  it.each([
    ['no manifest', null],
    ['a list', []],
    ['another API', { api: 2 }],
    ['an API as text', { api: '1' }],
    ['an id with a path', { id: '../other' }],
    ['an id with capitals', { id: 'Org.Example' }],
    ['an id that is one letter', { id: 'a' }],
    ['an id past what a partition may be called', { id: `a${'b'.repeat(64)}` }],
    ['an id with a line end', { id: 'org.example.shelf\n' }],
    ['hosts that are not a list', { hosts: 'api.example.org' }],
    ['a list like a list', { hosts: { 0: 'api.example.org', length: 1 } }],
    ['too many hosts', { hosts: Array.from({ length: 65 }, (_, i) => `h${i}.example.org`) }],
    ['a host that is everything', { hosts: ['*'] }],
    ['media hosts that are not a list', { mediaHosts: 'video.example.org', permissions: perms('player.open') }],
    ['too many media hosts', { mediaHosts: Array.from({ length: 17 }, (_, i) => `v${i}.example.org`), permissions: perms('player.open') }],
    ['a media host that is no public name', { mediaHosts: ['nas.local'], permissions: perms('player.open') }],
    ['media hosts with nothing to load for', { mediaHosts: ['video.example.org'], permissions: perms('toast') }],
    ['a permission nobody has', { permissions: perms('fs') }],
    ['a permission spelled another way', { permissions: perms('Net') }],
    ['permissions as names alone', { permissions: ['net'] }],
    ['five sections', { sections: Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, title: 'S' })) }],
    ['two sections of one id', { sections: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }],
  ])('%s is refused', (_, over) => {
    const base = { id: 'org.example.shelf', name: 'Shelf', version: '1', api: 1, hosts: [], permissions: [] };
    expect(() => readManifest(over === null || Array.isArray(over) ? over : { ...base, ...over })).toThrow(ManifestError);
  });

  it('takes media hosts with a film, a section or settings to load for, each once and in one spelling', () => {
    expect(manifest({ mediaHosts: ['Video.Example.org:443', 'video.example.org'], permissions: perms('player.open') }).mediaHosts).toEqual(['video.example.org']);
    expect(manifest({ mediaHosts: ['video.example.org'], sections: [{ id: 'a', title: 'A' }] }).mediaHosts).toHaveLength(1);
    expect(manifest({ mediaHosts: ['video.example.org'], settings: true }).mediaHosts).toHaveLength(1);
    expect(manifest({ mediaHosts: [] })).not.toHaveProperty('mediaHosts');
  });

  it('brings nothing over but the fields the player knows', () => {
    const m = manifest({ level: 'realm', modules: ['native:plugins'], net: { fetch: ['*://*/*'] }, limits: { memory: 1e12 }, partition: 'other', expose: {}, glyph: '<script>', name: 'A‮b\nc', userHosts: 'yes', settings: 1 });
    expect(Object.keys(m).sort()).toEqual(['api', 'hosts', 'id', 'name', 'permissions', 'version']);
    expect(m.name).toBe('A b c');
  });

  it('may name a permission this player does not know, when it says it can do without', () => {
    expect(manifest({ permissions: [{ name: 'subtitles', optional: true }, { name: 'toast' }, { name: 'toast' }] }).permissions).toEqual([{ name: 'toast' }]);
  });
});

it('an update in a file of another version is from the same place', () => {
  const was: [string, string] = ['org.example.shelf-1.0.0.fpplugin', '1.0.0'];
  for (const [name, version] of [['org.example.shelf-1.1.0.fpplugin', '1.1.0'], ['org.example.shelf-2.0.0-beta.1 (2).fpplugin', '2.0.0-beta.1']]) expect(sameFile(was, [name, version]), name).toBe(true);
  for (const name of ['other.example.shelf-1.1.0.fpplugin', 'download.fpplugin']) expect(sameFile(was, [name, '1.1.0']), name).toBe(false);
});

it('a download is from the same place only from the same host, digits and all, and the same path but for its release', () => {
  const release = (owner: string, version: string, host = 'github.com') => `https://${host}/${owner}/shelf/releases/download/v${version}/org.example.shelf-${version}.fpplugin`;
  const was: [string, string] = [release('example-author', '1.0.0'), '1.0.0'];
  expect(sameFile(was, [release('example-author', '1.1.0'), '1.1.0'])).toBe(true);
  // Another owner or host that differs only in its digits is another place.
  expect(sameFile([release('author1', '1.0.0'), '1.0.0'], [release('author2', '1.0.0'), '1.0.0'])).toBe(false);
  expect(sameFile(['https://cdn1.example.com/plugin.fpplugin', '1.0.0'], ['https://cdn2.example.com/plugin.fpplugin', '1.0.0'])).toBe(false);
  expect(sameFile(['https://plugins.example.com:8443/plugin.fpplugin', '1.0.0'], ['https://plugins.example.com/plugin.fpplugin', '1.0.0'])).toBe(false);
  // The query names the file as much as the path does: another one is another place, digits and all,
  // and one that only carries the version is the same.
  const at = (query: string): string => `https://plugins.example.com/plugin.fpplugin${query}`;
  expect(sameFile([at('?publisher=example-a'), '1.0.0'], [at('?publisher=example-b'), '1.0.0'])).toBe(false);
  expect(sameFile([at('?feed=1'), '1.0.0'], [at('?feed=2'), '1.0.0'])).toBe(false);
  expect(sameFile([at('?publisher=example-a'), '1.0.0'], [at(''), '1.0.0'])).toBe(false);
  expect(sameFile([at('?publisher=example-a&v=1.0.0'), '1.0.0'], [at('?publisher=example-a&v=1.1.0'), '1.1.0'])).toBe(true);
  // The version written more than once is taken out every time, and another publisher is still another place.
  expect(sameFile([at('?v=1.0.0&file=plugin-1.0.0.fpplugin'), '1.0.0'], [at('?v=1.1.0&file=plugin-1.1.0.fpplugin'), '1.1.0'])).toBe(true);
  expect(sameFile([at('?v=1.0.0&file=a-1.0.0.fpplugin'), '1.0.0'], [at('?v=1.1.0&file=b-1.1.0.fpplugin'), '1.1.0'])).toBe(false);
  // A file of the same name is not a download of it.
  expect(sameFile(was, ['org.example.shelf-1.1.0.fpplugin', '1.1.0'])).toBe(false);
});

describe('the switches of optional permissions on a consent sheet', () => {
  const asks = [{ name: 'net', optional: true }, { name: 'toast', optional: true }, { name: 'storage' }, { name: 'secrets', optional: true }];

  it('start off for a new plugin, and as the viewer left them for one they have', () => {
    const m = manifest({ hosts: ['api.example.com'], userHosts: true, permissions: asks });
    expect(sheetChoice(m, null)).toEqual({ net: false, toast: false, secrets: false });
    const was = record({ permissions: asks.slice(0, 3) }, { refused: ['net'] });
    // Given stays given; refused stays refused; what was never asked for starts off.
    expect(sheetChoice(m, was)).toEqual({ net: false, toast: true, secrets: false });
  });

  it('go to the host with the approval as what they give and what they withhold', () => {
    expect(choiceLists({ net: true, toast: false, secrets: true })).toEqual({ give: ['net', 'secrets'], refuse: ['toast'] });
    // What the sheet did not show is in neither list: the host keeps it as it was.
    expect(choiceLists({})).toEqual({ give: [], refuse: [] });
  });

  it('stand on the first line of each permission, however many lines it has', () => {
    const m = manifest({ hosts: ['*.example.com', 'api.example.org'], userHosts: true, permissions: asks });
    const lines = consentLines(m);
    expect([...switchLines(m, lines)]).toEqual([
      ['hosts_wide', 'net'],
      ['secrets', 'secrets'],
      ['toast', 'toast'],
    ]);
    expect(switchLines(manifest({ permissions: [{ name: 'storage' }] }), consentLines(manifest({ permissions: [{ name: 'storage' }] }))).size).toBe(0);
  });
});
