/**
 * The boot script, run as the player ships it: what it leaves a plugin, and that it refuses to
 * run one when it cannot strip the worker.
 */
import { describe, expect, it } from 'vitest';

import { readMessage, type FromPlugin } from './protocol';
import { SANDBOX_BOOT } from './sandbox';
import { settle, testSandbox } from './test-sandbox';

/** Starts the sandbox and collects what it posts. */
function boot(extra: Record<string, unknown> = {}, stuck: Record<string, unknown> = {}) {
  const sandbox = testSandbox(extra, stuck);
  const posted: FromPlugin[] = [];
  const port = sandbox.starter(
    (data) => {
      const message = readMessage(data);
      if (message) posted.push(message);
    },
    (error) => {
      throw new Error(error);
    },
  );
  const init = (code: string, texts: Record<string, Record<string, string>> = {}) =>
    port.send(JSON.stringify({ t: 'init', api: 1, id: 'org.example.test', appName: 'Frame Player 2', appVersion: '2.0.0', locale: 'ru', texts, code }));
  return { sandbox, posted, port, init };
}

describe('the boot script', () => {
  it('is one self-contained script with no place for a plugin’s text', () => {
    expect(SANDBOX_BOOT).toMatch(/^\/\/ What runs first/);
    expect(SANDBOX_BOOT).not.toMatch(/\bimport\s|\brequire\(/);
    // The plugin's code arrives in a message and is evaluated; it is never spliced into this text.
    expect(SANDBOX_BOOT).not.toMatch(/__PLUGIN|%CODE%|\$\{code\}/);
  });

  it('removes what reaches outside the worker before it says it is ready for code', async () => {
    const { sandbox, posted } = boot();
    await settle();
    expect(posted).toEqual([{ t: 'boot' }]);
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'BroadcastChannel', 'indexedDB', 'navigator', 'self', '__sk_std', '__SK_NETWORK__', 'importScripts', 'postMessage', 'close', 'addEventListener']) {
      expect(sandbox.peek(`typeof ${name}`), name).toBe('undefined');
    }
    // Not through the global object either, by any of its names.
    expect(sandbox.peek(`typeof Function('return this')().fetch`)).toBe('undefined');
    expect(sandbox.peek(`typeof globalThis.fetch`)).toBe('undefined');
    expect(sandbox.peek(`(0, eval)('typeof fetch')`)).toBe('undefined');
    // The language and the few harmless helpers stay.
    for (const name of ['Object', 'Promise', 'JSON', 'Map', 'URL', 'TextEncoder', 'setTimeout']) {
      expect(sandbox.peek(`typeof ${name}`), name).not.toBe('undefined');
    }
  });

  it('removes a global it has never heard of: what stays is a list, not what goes', async () => {
    const { sandbox } = boot({ somethingNewInTheEngine: () => 'out', __sk_future: { net: {} } });
    await settle();
    expect(sandbox.peek('typeof somethingNewInTheEngine')).toBe('undefined');
    expect(sandbox.peek('typeof __sk_future')).toBe('undefined');
  });

  it('runs nothing when a global cannot be removed', async () => {
    const { sandbox, posted, init } = boot({}, { rawSocket: () => 'out' });
    await settle();
    expect(posted).toEqual([{ t: 'failed', stage: 'sandbox', error: 'rawSocket' }]);
    expect(sandbox.closed()).toBe(true);
    init('globalThis.ran = true; fp.register({})');
    await settle();
    expect(sandbox.peek('typeof ran')).toBe('undefined');
    expect(sandbox.peek('typeof fp')).toBe('undefined');
  });

  it('keeps the worker’s own address, which reaches nothing', async () => {
    const { posted } = boot({}, { location: { href: 'blob:x' } });
    await settle();
    expect(posted).toEqual([{ t: 'boot' }]);
  });
});

describe('a plugin in the sandbox', () => {
  it('registers, and answers a request with its own words in the interface’s language', async () => {
    const { posted, port, init } = boot();
    await settle();
    init(`fp.register({ view: (ctx) => ({ kind: 'message', title: fp.t('hello', { name: ctx.route }), text: fp.locale + ' ' + fp.api + ' ' + fp.app.name }) })`, {
      en: { hello: 'Hello, {name}', only_en: 'English' },
      ru: { hello: 'Privet, {name}' },
    });
    await settle();
    expect(posted.at(-1)).toEqual({ t: 'ready', handles: ['view'] });
    port.send(JSON.stringify({ t: 'request', n: 1, method: 'view', args: { route: 'home' } }));
    await settle();
    expect(posted.at(-1)).toEqual({ t: 'reply', n: 1, ok: true, value: { kind: 'message', title: 'Privet, home', text: 'ru 1 Frame Player 2' }, error: '' });
  });

  it('falls back to English, then to the key, and follows a change of language', async () => {
    const { posted, port, init } = boot();
    await settle();
    init(`fp.register({ view: () => [fp.t('only_en'), fp.t('missing'), fp.locale].join('|') })`, { en: { only_en: 'English' }, ru: {} });
    await settle();
    port.send(JSON.stringify({ t: 'request', n: 1, method: 'view', args: {} }));
    await settle();
    expect(posted.at(-1)).toMatchObject({ value: 'English|missing|ru' });
    port.send(JSON.stringify({ t: 'event', name: 'locale', data: 'zh' }));
    port.send(JSON.stringify({ t: 'request', n: 2, method: 'view', args: {} }));
    await settle();
    expect(posted.at(-1)).toMatchObject({ value: 'English|missing|zh' });
  });

  it('sees nothing of the worker but `fp` and the language', async () => {
    const { posted, port, init } = boot();
    await settle();
    init(`fp.register({ view: () => [typeof fetch, typeof postMessage, typeof self, typeof __sk_std, typeof importScripts, typeof XMLHttpRequest, typeof fp, Object.isFrozen(fp), Object.isFrozen(fp.net)].join(' ') })`);
    await settle();
    port.send(JSON.stringify({ t: 'request', n: 1, method: 'view', args: {} }));
    await settle();
    expect(posted.at(-1)).toMatchObject({ ok: true, value: 'undefined undefined undefined undefined undefined undefined object true true' });
  });

  it('calls the player and gets the answer, or the failure’s words', async () => {
    const { posted, port, init } = boot();
    await settle();
    init(`fp.register({
      async view() {
        const a = await fp.net.fetch('https://api.example.com/x', { method: 'POST', body: '{}' });
        let failed = '';
        try { await fp.secrets.get('token'); } catch (e) { failed = e.message; }
        return { status: a.status, ok: a.ok, n: a.json().n, failed };
      },
    })`);
    await settle();
    port.send(JSON.stringify({ t: 'request', n: 7, method: 'view', args: {} }));
    await settle();
    const fetchCall = posted.at(-1);
    expect(fetchCall).toEqual({ t: 'call', n: 1, method: 'net.fetch', args: { method: 'POST', body: '{}', url: 'https://api.example.com/x' } });
    port.send(JSON.stringify({ t: 'result', n: 1, ok: true, value: { status: 200, url: 'https://api.example.com/x', headers: {}, body: '{"n":5}' } }));
    await settle();
    expect(posted.at(-1)).toEqual({ t: 'call', n: 2, method: 'secrets.get', args: { key: 'token' } });
    port.send(JSON.stringify({ t: 'result', n: 2, ok: false, error: 'the plugin is off' }));
    await settle();
    expect(posted.at(-1)).toEqual({ t: 'reply', n: 7, ok: true, value: { status: 200, ok: true, n: 5, failed: 'the plugin is off' }, error: '' });
  });

  it('says so when its code fails, does not register, or its start fails', async () => {
    for (const [code, stage, error] of [
      ['throw new Error("boom")', 'load', 'boom'],
      ['let x = ;', 'load', ''],
      ['1 + 1', 'load', 'the plugin did not call fp.register'],
      ['fp.register({ start() { throw new Error("no server") } })', 'start', 'no server'],
      ['fp.register({}); fp.register({})', 'load', 'fp.register was called twice'],
    ] as const) {
      const { posted, init } = boot();
      await settle();
      init(code);
      await settle();
      const last = posted.at(-1);
      expect(last, code).toMatchObject({ t: 'failed', stage });
      if (error) expect(last, code).toMatchObject({ error });
    }
  });

  it('waits for the plugin’s start before it is ready', async () => {
    const { posted, init } = boot();
    await settle();
    init(`fp.register({ start: () => new Promise((r) => setTimeout(r, 20)), view: () => 1 })`);
    await settle();
    expect(posted.some((m) => m.t === 'ready')).toBe(false);
    await new Promise((r) => setTimeout(r, 40));
    expect(posted.at(-1)).toEqual({ t: 'ready', handles: ['start', 'view'] });
  });

  it('answers a request for a handler it lacks, and one that throws, as a failure', async () => {
    const { posted, port, init } = boot();
    await settle();
    init(`fp.register({ action() { throw new Error('nope') } })`);
    await settle();
    port.send(JSON.stringify({ t: 'request', n: 1, method: 'search', args: {} }));
    port.send(JSON.stringify({ t: 'request', n: 2, method: 'action', args: {} }));
    // Not a handler of the plugin API: a property of the object it registered is not callable by name.
    port.send(JSON.stringify({ t: 'request', n: 3, method: 'constructor', args: {} }));
    await settle();
    expect(posted.slice(-3)).toEqual([
      { t: 'reply', n: 1, ok: false, value: null, error: 'the plugin has no search' },
      { t: 'reply', n: 2, ok: false, value: null, error: 'nope' },
      { t: 'reply', n: 3, ok: false, value: null, error: 'the plugin has no constructor' },
    ]);
  });

  it('logs through the player, never through the engine’s console', async () => {
    const { posted, init } = boot();
    await settle();
    init(`console.warn('careful', { a: 1 }); fp.log('x'.repeat(5000)); fp.register({})`);
    await settle();
    const logs = posted.filter((m) => m.t === 'log');
    expect(logs[0]).toEqual({ t: 'log', level: 'warn', text: 'careful {"a":1}' });
    expect(logs[1].t === 'log' && logs[1].text.length).toBeLessThanOrEqual(4000);
  });
});
