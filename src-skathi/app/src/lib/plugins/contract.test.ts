/**
 * Version 1 of the plugin API, held by a plugin written against it.
 *
 * `FIXTURE` is a plugin as an author would write one. It runs in the real boot script
 * (`test-sandbox.ts`) under a real `Session`, and uses every part of the API a version 1 plugin may
 * rely on. A change to the player that breaks one of these expectations breaks plugins people have
 * installed: it needs a new API version (`api.ts`), not an edit of this file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Session, START_TIMEOUT_MS, type SessionEnd, type SessionHooks } from './session';
import { settle, testSandbox } from './test-sandbox';

const FIXTURE = `
let events = [];
fp.register({
  async start() {
    this.token = await fp.secrets.get('token');
  },
  async view(ctx) {
    if (ctx.route === 'home') {
      const answer = await fp.net.fetch('https://api.example.com/items', { headers: { Authorization: 'Bearer ' + this.token } });
      const items = answer.json();
      await fp.storage.set('seen', items.length);
      return { kind: 'shelves', title: fp.t('home'), shelves: [{ title: fp.t('latest'), shape: 'poster', items: items.map((i) => ({ title: i.name, route: 'item/' + i.id })) }] };
    }
    return { kind: 'message', title: ctx.route, text: String(await fp.storage.get('seen')) };
  },
  async action(ctx) {
    if (ctx.id === 'play') {
      const opened = await fp.player.open({ key: ctx.data, url: 'https://api.example.com/stream/' + ctx.data, title: 'A film', startAt: 12 });
      return { toast: 'session ' + opened.session };
    }
    if (ctx.id === 'grant') return { toast: String(await fp.net.requestOrigin(ctx.values.server)) };
    if (ctx.id === 'may') return { toast: String(await fp.net.allowed(ctx.values.server)) };
    if (ctx.id === 'look') return { toast: String(await fp.catalog.open({ title: 'A film', originalTitle: 'Un film', year: 1999, kind: 'movie' })) };
    return { navigate: 'item/' + ctx.data };
  },
  search(ctx) {
    return { kind: 'grid', title: ctx.query, items: [] };
  },
  async open(ctx) {
    await fp.player.open({ key: ctx.key, url: 'https://api.example.com/stream/' + ctx.key, title: 'A film' });
  },
  settings() {
    return { kind: 'form', fields: [{ id: 'server', type: 'address', label: fp.t('server') }], buttons: [] };
  },
  playback(event) {
    events.push(event.type + '@' + event.position);
    if (event.type === 'stopped') fp.log(events.join(' '));
  },
  localeChanged() {
    fp.log('now ' + fp.locale);
  },
});
`;

function run(code = FIXTURE, extra: Partial<SessionHooks> = {}) {
  const sandbox = testSandbox();
  const calls: [string, unknown][] = [];
  const logs: string[] = [];
  const ends: SessionEnd[] = [];
  const store: Record<string, unknown> = {};
  const session = new Session(
    sandbox.starter,
    { id: 'org.example.fixture', api: 1, appName: 'Frame Player 2', appVersion: '2.0.0', locale: 'en', texts: { en: { home: 'Home', latest: 'Latest', server: 'Server' } }, code },
    {
      call: async (method, args) => {
        calls.push([method, args]);
        const a = (args ?? {}) as Record<string, unknown>;
        switch (method) {
          case 'secrets.get':
            return 'abc';
          case 'net.fetch':
            return { status: 200, url: a.url, headers: {}, body: '[{"id":1,"name":"One"},{"id":2,"name":"Two"}]' };
          case 'storage.set':
            store[String(a.key)] = a.value;
            return null;
          case 'storage.get':
            return store[String(a.key)] ?? null;
          case 'player.open':
            return { session: 4 };
          case 'net.requestOrigin':
            return true;
          case 'net.allowed':
            return a.url === 'http://192.168.1.20:8096';
          case 'catalog.open':
            return true;
          default:
            throw new Error(`${method} is not in this version of the player`);
        }
      },
      log: (_level, text) => logs.push(text),
      ended: (reason) => ends.push(reason),
      ...extra,
    },
  );
  return { session, sandbox, calls, logs, ends };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a version 1 plugin', () => {
  it('starts, and says which handlers it has', async () => {
    const { session, calls } = run();
    await session.ready;
    expect(calls).toEqual([['secrets.get', { key: 'token' }]]);
    for (const handler of ['view', 'action', 'search', 'settings', 'open', 'playback', 'localeChanged', 'start']) expect(session.has(handler), handler).toBe(true);
    expect(session.has('uninstall')).toBe(false);
  });

  it('answers a view from the network and its own store', async () => {
    const { session, calls } = run();
    expect(await session.request('view', { route: 'home', section: 'library' })).toEqual({
      kind: 'shelves',
      title: 'Home',
      shelves: [{ title: 'Latest', shape: 'poster', items: [{ title: 'One', route: 'item/1' }, { title: 'Two', route: 'item/2' }] }],
    });
    expect(calls[1]).toEqual(['net.fetch', { headers: { Authorization: 'Bearer abc' }, url: 'https://api.example.com/items' }]);
    expect(calls[2]).toEqual(['storage.set', { key: 'seen', value: 2 }]);
    expect(await session.request('view', { route: 'item/1' })).toEqual({ kind: 'message', title: 'item/1', text: '2' });
  });

  it('answers an action: opens a film, asks for an address, goes somewhere', async () => {
    const { session, calls } = run();
    expect(await session.request('action', { id: 'play', data: 'f1', values: {} })).toEqual({ toast: 'session 4' });
    expect(calls.at(-1)).toEqual(['player.open', { key: 'f1', url: 'https://api.example.com/stream/f1', title: 'A film', startAt: 12 }]);
    expect(await session.request('action', { id: 'grant', data: null, values: { server: 'http://192.168.1.20:8096' } })).toEqual({ toast: 'true' });
    expect(calls.at(-1)).toEqual(['net.requestOrigin', { url: 'http://192.168.1.20:8096' }]);
    // …and asks whether an address is still its to reach: the viewer may have taken it back.
    expect(await session.request('action', { id: 'may', data: null, values: { server: 'http://192.168.1.20:8096' } })).toEqual({ toast: 'true' });
    expect(await session.request('action', { id: 'may', data: null, values: { server: 'http://192.168.1.21:8096' } })).toEqual({ toast: 'false' });
    expect(await session.request('action', { id: 'open', data: 9, values: {} })).toEqual({ navigate: 'item/9' });
  });

  it('sends the viewer to the player’s own catalog, at a title it names', async () => {
    const { session, calls } = run();
    expect(await session.request('action', { id: 'look', data: null, values: {} })).toEqual({ toast: 'true' });
    expect(calls.at(-1)).toEqual(['catalog.open', { title: 'A film', originalTitle: 'Un film', year: 1999, kind: 'movie' }]);
  });

  it('plays one of its films again when the viewer opens its card on the start screen', async () => {
    const { session, calls } = run();
    expect(await session.request('open', { key: 'f1' })).toBeNull();
    expect(calls.at(-1)).toEqual(['player.open', { key: 'f1', url: 'https://api.example.com/stream/f1', title: 'A film' }]);
  });

  it('answers a search and its settings', async () => {
    const { session } = run();
    expect(await session.request('search', { section: 'library', query: 'alien' })).toEqual({ kind: 'grid', title: 'alien', items: [] });
    expect(await session.request('settings', {})).toEqual({ kind: 'form', fields: [{ id: 'server', type: 'address', label: 'Server' }], buttons: [] });
  });

  it('is told what its film does, and of a change of language', async () => {
    const { session, logs } = run();
    await session.ready;
    session.event('playback', { type: 'started', position: 12 });
    session.event('playback', { type: 'progress', position: 22 });
    session.event('playback', { type: 'stopped', position: 30 });
    session.event('locale', 'ru');
    await settle();
    expect(logs).toEqual(['started@12 progress@22 stopped@30', 'now ru']);
  });

  it('is refused a call this player does not have, in words, and goes on', async () => {
    const { session } = run(`fp.register({ async view() { try { await fp.ui.toast('hi'); return 'done'; } catch (e) { return e.message; } } })`);
    expect(await session.request('view', {})).toBe('ui.toast is not in this version of the player');
  });
});

describe('a session', () => {
  it('fails its requests when the plugin has no such handler, or the handler fails', async () => {
    const { session } = run(`fp.register({ view() { throw new Error('offline') } })`);
    await expect(session.request('view', {})).rejects.toBe('offline');
    await expect(session.request('search', {})).rejects.toBe('the plugin has no search');
  });

  it('ends, and says why, when the plugin’s code does not load', async () => {
    const { session, ends, sandbox } = run('this is not javascript');
    await expect(session.ready).rejects.toBeTruthy();
    expect(ends).toHaveLength(1);
    expect(ends[0].stage).toBe('load');
    expect(session.ended).toBe(true);
    expect(sandbox.closed()).toBe(true);
    await expect(session.request('view', {})).rejects.toBeTruthy();
  });

  it('stops a plugin that does not answer after a few tries', async () => {
    const { session, ends, sandbox } = run(`fp.register({ view: () => new Promise(() => {}) })`);
    await session.ready;
    for (let i = 0; i < 3; i++) await expect(session.request('view', {}, 5)).rejects.toBe('the plugin did not answer');
    expect(ends).toEqual([{ stage: 'silent', error: 'the plugin stopped answering' }]);
    expect(sandbox.closed()).toBe(true);
  });

  it('gives up on a plugin that never starts', async () => {
    vi.useFakeTimers();
    const { session, ends } = run(`fp.register({ start: () => new Promise(() => {}) })`);
    const failed = expect(session.ready).rejects.toBe('the plugin did not start');
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS + 10);
    await failed;
    expect(ends).toEqual([{ stage: 'silent', error: 'the plugin did not start' }]);
  });

  it('stopped by the player, fails what waited on it and says nothing of a failure', async () => {
    const { session, ends, sandbox } = run(`fp.register({ view: () => new Promise(() => {}) })`);
    await session.ready;
    const waiting = session.request('view', {});
    const failed = expect(waiting).rejects.toBe('the plugin stopped');
    await settle();
    session.stop();
    await failed;
    expect(ends).toEqual([]);
    expect(sandbox.closed()).toBe(true);
    session.event('playback', { type: 'progress' });
  });

  it('answers no more than so many calls at once', async () => {
    const { session, calls } = run(
      `fp.register({ async view() { const all = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => fp.storage.get('k' + i))); return all.filter((r) => r.status === 'rejected').length; } })`,
      { call: (method, args) => new Promise((resolve) => setTimeout(() => resolve(null), 10)).then(() => void [method, args]) },
    );
    expect(await session.request('view', {})).toBe(8);
    expect(calls).toEqual([]);
  });
});

describe('the last word about a film', () => {
  it('is waited for until the plugin has passed it on, and no longer than asked', async () => {
    const { session, logs } = run(`fp.register({
      async playback(event) {
        if (event.type === 'stopped') { await new Promise((r) => setTimeout(r, 15)); fp.log('reported ' + event.position); }
        if (event.type === 'never') await new Promise(() => {});
        if (event.type === 'throws') throw new Error('server away');
      },
    })`);
    await session.ready;
    await session.told('playback', { type: 'stopped', position: 30 }, 1000);
    expect(logs).toEqual(['reported 30']);
    const before = Date.now();
    await session.told('playback', { type: 'never' }, 30);
    expect(Date.now() - before).toBeLessThan(500);
    await session.told('playback', { type: 'throws' }, 1000);
    expect(logs.at(-1)).toBe('playback: server away');
    // A plugin without the handler, and one that is gone, are not waited for.
    await session.told('unknown', {}, 1000);
    session.stop();
    await session.told('playback', { type: 'stopped' }, 1000);
  });
});
