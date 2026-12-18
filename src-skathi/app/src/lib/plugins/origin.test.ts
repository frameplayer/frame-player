import { describe, expect, it } from 'vitest';

import VECTORS from '../../../../src/plugins/access-vectors.txt?raw';

import { originOf, playerLoads, scriptFetches, type Access } from './origin';

describe('an address in the spelling a grant is kept in', () => {
  it('is scheme, host and port, the port always written', () => {
    expect(originOf('HTTPS://Media.Example.com/')).toBe('https://media.example.com:443');
    expect(originOf(' http://192.168.1.20:8420/web/index.html ')).toBe('http://192.168.1.20:8420');
    expect(originOf('http://[fd00::1]:8420')).toBe('http://[fd00::1]:8420');
  });

  it('is nothing for what a grant cannot be', () => {
    for (const bad of ['media.example.com', 'ftp://example.com', 'https://user:pw@example.com', 'https://', 'file:///etc/passwd', '']) {
      expect(originOf(bad), bad).toBeNull();
    }
  });
});

/** The player's question for a picture and a film, the script's for its own requests; `grants.test.ts` holds the isolate's patterns to the same cases. */
describe('what a plugin may reach, by the shared cases', () => {
  const lines = VECTORS.split('\n').map((l) => l.trim());
  const words = (prefix: string) => (lines.find((l) => l.startsWith(prefix)) ?? '').slice(prefix.length).split(/\s+/).filter(Boolean);
  const access: Access = { hosts: words('hosts '), media: words('mediaHosts '), origins: words('origins ') };
  const cases = lines
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(' '))
    .filter(([want]) => want === 'declared' || want === 'granted' || want === 'media' || want === 'refused');

  it('reads enough of them to mean something', () => {
    // A file that moved or lost its shape would otherwise pass in silence.
    expect(cases.length).toBeGreaterThanOrEqual(45);
    expect(access.hosts.length).toBeGreaterThan(0);
    expect(access.media?.length).toBeGreaterThan(0);
    expect(access.origins.length).toBeGreaterThan(0);
    expect(cases.some(([want]) => want === 'media')).toBe(true);
  });

  it.each(cases)('%s %s', (want, address) => {
    expect(playerLoads(access, address)).toBe(want === 'refused' ? null : want);
    expect(scriptFetches(access, address)).toBe(want === 'refused' || want === 'media' ? null : want);
  });
});

it('takes a developer’s own server as it is written, scheme and port', () => {
  const access: Access = { hosts: ['http://localhost:8080', 'http://api.example.org'], origins: [] };
  for (const yes of ['http://localhost:8080/a.png', 'http://api.example.org/x']) expect(scriptFetches(access, yes), yes).toBe('declared');
  for (const no of ['https://localhost:8080/', 'http://localhost/', 'http://localhost:8081/', 'https://api.example.org/']) expect(playerLoads(access, no), no).toBeNull();
});
