import { describe, expect, it } from 'vitest';

import { readManifest } from './manifest';
import { consentChange, consentLines, covered, offline, sheetLines, switchLines } from './permissions';

const manifest = (over: Record<string, unknown> = {}) =>
  readManifest({ id: 'org.example.shelf', name: 'Shelf', version: '1.0.0', api: 1, hosts: [], permissions: [], ...over });
const perms = (...names: string[]) => names.map((name) => ({ name }));
const ids = (lines: { id: string; tier: string }[]) => lines.map((l) => `${l.tier} ${l.id}`);

describe('what the viewer is asked to agree to', () => {
  it('puts what costs most first', () => {
    const m = manifest({
      hosts: ['api.example.org', '*.example.net'],
      userHosts: true,
      permissions: perms('toast', 'storage', 'net', 'player.open', 'secrets', 'playback'),
      sections: [{ id: 'home', title: 'Home' }],
    });
    expect(ids(consentLines(m))).toEqual([
      'high hosts_wide',
      'sensitive user_hosts',
      'sensitive secrets',
      'sensitive playback',
      'ordinary hosts',
      'ordinary open',
      'info storage',
      'info sections',
      'info toast',
    ]);
    expect(consentLines(m).find((l) => l.id === 'hosts_wide')?.hosts).toEqual(['*.example.net']);
  });

  it('calls a long list of servers what a wildcard is', () => {
    const hosts = Array.from({ length: 13 }, (_, i) => `h${i}.example.org`);
    expect(ids(consentLines(manifest({ hosts })))).toEqual(['high hosts']);
  });

  it('names hosts whatever the permissions say: pictures and films come from them too', () => {
    expect(ids(consentLines(manifest({ hosts: ['api.example.org'] })))).toEqual(['ordinary hosts']);
    expect(offline(manifest({ hosts: ['api.example.org'] }))).toBe(false);
    expect(offline(manifest())).toBe(true);
  });

  it('says what the player loads from as a line of its own, a wildcard costed as for hosts', () => {
    const m = manifest({ hosts: ['api.example.org'], mediaHosts: ['cdn.example.org', '*.example.net'], permissions: perms('net', 'player.open') });
    expect(ids(consentLines(m))).toEqual(['high media_wide', 'ordinary hosts', 'ordinary media', 'ordinary open']);
    expect(consentLines(m).filter((l) => l.id.startsWith('media')).map((l) => [l.group, l.hosts, l.reason])).toEqual([['network', ['*.example.net'], null], ['network', ['cdn.example.org'], null]]);
    const many = Array.from({ length: 13 }, (_, i) => `h${i}.example.org`);
    expect(ids(consentLines(manifest({ mediaHosts: many, permissions: perms('player.open') })))[0]).toBe('high media');
    expect(offline(manifest({ mediaHosts: ['cdn.example.org'], permissions: perms('player.open') }))).toBe(false);
  });

  it('carries the author’s reason as a key', () => {
    const m = manifest({ hosts: ['api.example.org'], permissions: [{ name: 'net', reason: 'perm.net' }] });
    expect(consentLines(m)[0].reason).toBe('perm.net');
  });
});

describe('what an update changes', () => {
  const was = manifest({ hosts: ['api.example.org', 'img.example.org'], permissions: perms('net', 'toast', 'secrets') });

  it('is nothing for the same list', () => {
    const { added, removed, same } = consentChange(was, was);
    expect([added, removed]).toEqual([[], []]);
    expect(ids(same)).toEqual(ids(consentLines(was)));
  });

  it('names the new hosts alone, the permissions gained, and what is gone', () => {
    const now = manifest({ hosts: ['api.example.org', 'new.example.org'], permissions: perms('net', 'toast', 'playback') });
    const { added, removed, same } = consentChange(was, now);
    expect(added.map((l) => [l.id, l.hosts])).toEqual([['playback', []], ['hosts', ['new.example.org']]]);
    expect(removed.map((l) => [l.id, l.hosts])).toEqual([['secrets', []], ['hosts', ['img.example.org']]]);
    expect(same.map((l) => [l.id, l.hosts])).toEqual([['hosts', ['api.example.org']], ['toast', []]]);
  });

  it('says a name that became a wildcard is wider, and a wildcard that became one of its names is not', () => {
    const wide = manifest({ hosts: ['*.example.org'], permissions: perms('net') });
    const narrow = manifest({ hosts: ['api.example.org'], permissions: perms('net') });
    expect(consentChange(narrow, wide).added.map((l) => [l.id, l.hosts])).toEqual([['hosts_wide', ['*.example.org']]]);
    expect(consentChange(narrow, wide).removed).toEqual([]);
    expect(consentChange(wide, narrow).added).toEqual([]);
    expect(consentChange(wide, narrow).same.map((l) => [l.id, l.hosts])).toEqual([['hosts', ['api.example.org']]]);
    expect(consentChange(wide, narrow).removed.map((l) => l.hosts)).toEqual([['*.example.org']]);
  });

  it('asks for a permission the viewer withheld once the plugin cannot do without it', () => {
    const optional = manifest({ hosts: ['api.example.org'], permissions: [{ name: 'net', optional: true }, { name: 'playback', optional: true }] });
    const needs = manifest({ hosts: ['api.example.org'], permissions: perms('net', 'playback') });
    expect(ids(consentChange(optional, needs, ['net', 'playback']).added)).toEqual(['sensitive playback', 'ordinary hosts']);
    expect(consentChange(optional, needs).added).toEqual([]);
    // Still the viewer's to withhold: nothing to agree to.
    expect(consentChange(optional, optional, ['net', 'playback']).added).toEqual([]);
  });

  it('asks about a media host that is new, and about one the plugin’s code is to fetch from, and not the other way', () => {
    const open = (over: Record<string, unknown>) => manifest({ permissions: perms('net', 'player.open'), ...over });
    const lines = (list: { id: string; hosts: string[] }[]) => list.filter((l) => l.hosts.length).map((l) => [l.id, l.hosts]);
    const media = open({ hosts: ['api.example.org'], mediaHosts: ['cdn.example.org'] });
    expect(lines(consentChange(open({ hosts: ['api.example.org'] }), media).added)).toEqual([['media', ['cdn.example.org']]]);
    expect(lines(consentChange(media, open({ hosts: ['api.example.org'], mediaHosts: ['cdn.example.org', '*.example.net'] })).added)).toEqual([['media_wide', ['*.example.net']]]);

    const script = open({ hosts: ['api.example.org', 'cdn.example.org'] });
    expect(lines(consentChange(media, script).added)).toEqual([['hosts', ['cdn.example.org']]]);
    expect(lines(consentChange(media, script).removed)).toEqual([]);
    expect(lines(consentChange(script, media).added)).toEqual([]);
    expect(lines(consentChange(script, media).removed)).toEqual([['hosts', ['cdn.example.org']]]);
    expect(lines(consentChange(media, open({ hosts: ['api.example.org'] })).removed)).toEqual([['media', ['cdn.example.org']]]);

    // With `net` withheld nothing of `hosts` was agreed to: the player's right to load from one is new.
    const optional = [{ name: 'net', optional: true }, { name: 'player.open' }];
    const before = manifest({ hosts: ['cdn.example.org'], permissions: optional });
    const after = manifest({ mediaHosts: ['cdn.example.org'], permissions: optional });
    expect(lines(consentChange(before, after, ['net']).added)).toEqual([['media', ['cdn.example.org']]]);
    expect(lines(consentChange(before, after).added)).toEqual([]);
  });

  it('knows what a wildcard covers', () => {
    expect(covered(['*.example.org'], 'a.b.example.org')).toBe(true);
    expect(covered(['*.example.org'], '*.b.example.org')).toBe(true);
    expect(covered(['*.example.org'], 'example.org')).toBe(false);
    expect(covered(['*.example.org'], 'evilexample.org')).toBe(false);
    expect(covered(['*.example.org'], 'a.example.org:8443')).toBe(false);
    expect(covered(['a.example.org'], '*.a.example.org')).toBe(false);
  });
});

describe('the sheet: lines, and one sentence for what costs nothing', () => {
  const m = manifest({
    hosts: ['api.example.org'],
    permissions: [{ name: 'net' }, { name: 'storage' }, { name: 'toast', optional: true }, { name: 'image' }],
    sections: [{ id: 'home', title: 'Home' }],
  });
  const lines = consentLines(m);

  it('says what costs nothing in the sentence and nothing of it as a line', () => {
    const { listed, quiet } = sheetLines(lines, new Map());
    expect(ids(listed)).toEqual(['ordinary hosts']);
    expect(ids(quiet)).toEqual(['info storage', 'info sections', 'info toast', 'info image']);
  });

  it('keeps an optional permission a line with its switch, however little it costs', () => {
    const { listed, quiet } = sheetLines(lines, switchLines(m, lines));
    expect(ids(listed)).toEqual(['ordinary hosts', 'info toast']);
    expect(quiet.map((l) => l.id)).not.toContain('toast');
  });
});
