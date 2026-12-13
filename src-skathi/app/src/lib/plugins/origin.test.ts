import { describe, expect, it } from 'vitest';

import VECTORS from '../../../../src/plugins/access-vectors.txt?raw';

import { mayReach, originOf, reach, type Access } from './origin';

describe('an address in the spelling a grant is kept in', () => {
  it('is scheme, host and port, the port always written', () => {
    expect(originOf('HTTPS://Media.Example.com/')).toBe('https://media.example.com:443');
    expect(originOf(' http://192.168.1.20:8096/web/index.html ')).toBe('http://192.168.1.20:8096');
    expect(originOf('http://[fd00::1]:8096')).toBe('http://[fd00::1]:8096');
  });

  it('is nothing for what a grant cannot be', () => {
    for (const bad of ['media.example.com', 'ftp://example.com', 'https://user:pw@example.com', 'https://', 'file:///etc/passwd', '']) {
      expect(originOf(bad), bad).toBeNull();
    }
  });
});

/**
 * The cases the host's own check is held to (`src-skathi/src/plugins/net.rs`). The page asks the
 * same question for a picture it draws and a stream it hands to mpv, so the two must agree.
 */
describe('what a plugin may reach, by the shared cases', () => {
  const lines = VECTORS.split('\n').map((l) => l.trim());
  const words = (prefix: string) => (lines.find((l) => l.startsWith(prefix)) ?? '').slice(prefix.length).split(/\s+/).filter(Boolean);
  const access: Access = { hosts: words('hosts '), origins: words('origins ') };
  const cases = lines
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(' '))
    .filter(([want]) => want === 'declared' || want === 'granted' || want === 'refused');

  it('reads enough of them to mean something', () => {
    // A file that moved or lost its shape would otherwise pass in silence.
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(access.hosts.length).toBeGreaterThan(0);
    expect(access.origins.length).toBeGreaterThan(0);
  });

  it.each(cases)('%s %s', (want, address) => {
    expect(reach(access, address)).toBe(want === 'refused' ? null : want);
    expect(mayReach(access, address)).toBe(want !== 'refused');
  });
});
