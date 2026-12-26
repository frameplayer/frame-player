// The test plugins (`plugins/`) against their own servers.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from './plugins/shared/mock.mjs';
import { start as archive } from './plugins/public-archive/server.mjs';
import { start as media } from './plugins/media-server/server.mjs';
import { start } from './run.mjs';

const testPlugin = (name) => fileURLToPath(new URL(`./plugins/${name}`, import.meta.url));
const net = globalThis.fetch;
const servers = [];
after(() => {
  globalThis.fetch = net;
  for (const server of servers) server.close().closeAllConnections();
});
/** The server, on a port of its own, at the address the plugin knows. `meet(path)` may hold a request or refuse it. */
async function serving(make, origin, meet = () => {}) {
  const server = await make(0);
  servers.push(server);
  globalThis.fetch = async (url, init) => {
    const { pathname, search } = new URL(url);
    assert.equal(new URL(url).origin, origin);
    await meet(pathname + search, init);
    return net(`http://127.0.0.1:${server.address().port}${pathname}${search}`, init);
  };
}
async function until(what) {
  for (let i = 0; i < 400; i++) {
    if (what()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.fail(`never: ${what}`);
}
const held = () => {
  let go;
  let fail;
  const wait = new Promise((resolve, reject) => ([go, fail] = [resolve, reject]));
  return { wait, go, fail };
};

const ARCHIVE = 'http://localhost:47812';
const inArchive = (meet) => serving(archive, ARCHIVE, meet).then(() => start(testPlugin('public-archive')));
const pick = (s, tag, value) => {
  s.find(tag).owned.edit(value);
  s.deliver();
};
const grid = (s) => s.find('fp-grid');
const count = (s) => grid(s)?.kids.filter((k) => k.tag === 'fp-card').length;

test('the archive: a new search is a new grid, the next page is not', async () => {
  const s = (await inArchive()).mount(1, { kind: 'section', id: 'archive' });
  await until(() => count(s) === 60);
  const first = grid(s).id;
  s.fire(grid(s), 'end');
  await until(() => count(s) === 120);
  assert.equal(grid(s).id, first);
  pick(s, 'fp-select', 'Drama');
  await until(() => count(s) === 60);
  assert.notEqual(grid(s).id, first);
});

test('the archive: a search that fails after a newer one has answered says nothing', async () => {
  const old = held();
  const s = (await inArchive((path) => (path.includes('q=old') ? old.wait : undefined))).mount(1, { kind: 'section', id: 'archive' });
  await until(() => count(s) === 60);
  let asked = false;
  const meet = globalThis.fetch;
  globalThis.fetch = (url, init) => ((asked ||= url.includes('q=old')), meet(url, init));
  pick(s, 'fp-input', 'old');
  await until(() => asked);
  pick(s, 'fp-input', 'river');
  await until(() => count(s) > 0 && grid(s).kids.every((k) => /river/i.test(k.props.title)));
  old.fail(new Error('late'));
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(s.find('fp-message'), null);
});

test('the archive: a list that did not come is not an empty one, and is asked for again', async () => {
  let down = true;
  const s = (await inArchive((path) => {
    if (path === '/list' && down) throw new Error('down');
  })).mount(1, { kind: 'section', id: 'archive' });
  pick(s, 'fp-tabs', 'list');
  await until(() => s.find('fp-message')?.props.kind === 'error');
  down = false;
  s.fire(s.find('fp-button'), 'press');
  await until(() => s.find('fp-message')?.props.title === 'list_empty');
});

test('the archive: a film of the history is opened by its key', async () => {
  const { plugin } = await inArchive();
  const film = await plugin.fpOpen({ key: 'f3', resume: null });
  assert.equal(film.key, 'f3');
  assert.equal(film.url, `${ARCHIVE}/stream/f3.mp4`);
  // The others of a room may ask their own copy of the plugin for it.
  assert.equal(film.shareable, true);
  assert.ok(film.title);
});

const HOME = 'http://192.168.1.10:47811';
/** The media server's plugin with its stores in `kept`, and `requestOrigin` as given. */
async function atHome({ kept = {}, secrets = {}, origins = [HOME], requestOrigin = async () => true, meet } = {}) {
  await serving(media, HOME, meet);
  const native = {
    storeAll: async () => ({ ...kept }),
    storeSet: async (_, key, value) => void (kept[key] = value),
    storeRemove: async (_, key) => void delete kept[key],
    secretGet: async (key) => secrets[key] ?? null,
    secretSet: async (key, value) => void (secrets[key] = value),
    secretRemove: async (key) => void delete secrets[key],
  };
  return { ...(await start(testPlugin('media-server'), { native, init: { origins }, host: { requestOrigin } })), kept, secrets };
}
async function signedIn(options) {
  const p = await atHome({ kept: { address: JSON.stringify(HOME) }, ...options });
  const s = p.mount(1, { kind: 'section', id: 'library' });
  s.fire(s.find('fp-form'), 'submit', { values: { name: 'guest', password: 'guest' } });
  await until(() => s.find('fp-shelf', (n) => n.kids.length > 0));
  return p;
}

test('the media server: a film is its server’s, and an episode goes on from its own place', async () => {
  const { plugin } = await signedIn();
  const film = await plugin.fpOpen({ key: 's2-1-2', source: 'attic', resume: null });
  assert.deepEqual([film.source, film.group, film.resume.position], ['attic', 's2', 600]);
  assert.match(film.title, /: the series, 2$/);
  // Its season by keys, for the player's queue, and never an address.
  assert.deepEqual(film.episodes.map((e) => e.key), Array.from({ length: 10 }, (_, i) => `s2-1-${i + 1}`));
  assert.ok(!JSON.stringify(film.episodes).includes('http'));
  assert.equal((await plugin.fpOpen({ key: 'f3', source: 'attic', resume: null })).episodes, undefined);
  assert.equal(await plugin.fpOpen({ key: 's2-1-2', source: 'another', resume: null }), undefined);
});

test('the media server: a film’s versions are of the audio or the subtitle menu, and the one asked for says what its subtitles are', async () => {
  const { plugin } = await signedIn();
  const version = (variant) => plugin.fpOpen({ key: 'f3', source: 'attic', resume: null, ...(variant ? { variant } : {}) });
  const clean = await version();
  assert.deepEqual(clean.variants.map((v) => [v.id, v.kind, v.off]), [['clean', undefined, true], ['dub', undefined, undefined], ['tv', 'subtitle', undefined], ['disc', 'subtitle', undefined]]);
  assert.deepEqual([clean.variant, clean.subtitle, clean.subtitles], ['clean', undefined, undefined]);
  const [tv, disc] = [await version('tv'), await version('disc')];
  assert.deepEqual([tv.variant, tv.subtitle, tv.subtitles], ['tv', false, undefined]);
  assert.deepEqual([disc.variant, disc.subtitle, disc.subtitles.length], ['disc', 1, 1]);
  assert.match(await (await fetch(disc.subtitles[0].url, { headers: disc.headers })).text(), /^1\n00:00:00,000 --> 00:00:04,000\n/);
});

test('the media server hears where a film was left, and of nobody else’s film', async () => {
  const told = [];
  const { plugin } = await signedIn({ meet: (path, init) => void (path === '/api/progress' && told.push(JSON.parse(init.body))) });
  const event = { type: 'stopped', key: 'f3', source: 'attic', position: 1700 };
  await plugin.fpPlayback(event);
  await plugin.fpPlayback({ ...event, source: 'another' });
  await plugin.fpPlayback({ ...event, position: 0 });
  assert.deepEqual(told, [{ id: 'f3', position: 1700 }]);
});

test('the media server: the page left behind a film shows where it was left', async () => {
  const asked = [];
  const p = await signedIn({ meet: (path) => void asked.push(path) });
  const s = p.mount(2, { kind: 'section', id: 'library' });
  await until(() => s.find('fp-card'));
  s.fire(s.find('fp-card'), 'press');
  await until(() => s.find('fp-detail'));
  asked.length = 0;
  await p.plugin.fpPlayback({ type: 'stopped', key: 'f3', source: 'attic', position: 1700 });
  await until(() => asked.includes('/api/home'));
  assert.ok(s.find('fp-detail'), 'where they were stays');
});

test('the media server: an address that cannot be is said at the field and not kept', async () => {
  const p = await atHome({ requestOrigin: async () => Promise.reject(new Error('media.local was not found')) });
  const s = p.mount(1, { kind: 'section', id: 'library' });
  for (const address of ['http://[bad', 'http://media.local']) {
    s.fire(s.find('fp-form'), 'submit', { values: { address } });
    await until(() => s.find('fp-input').props.error === 'signin.address_wrong');
    assert.deepEqual(p.kept, {});
  }
});

test('the media server: the token of one server is not shown to another', async () => {
  const sent = [];
  const p = await atHome({ kept: { address: '"http://192.168.1.20:47811"' }, secrets: { token: 'old' }, meet: (path, init) => void sent.push(init.headers.authorization) });
  const s = p.mount(1, { kind: 'section', id: 'library' });
  s.fire(s.find('fp-form'), 'submit', { values: { address: HOME } });
  await until(() => s.find('fp-input')?.props.name === 'name');
  assert.ok(!sent.includes('Bearer old'));
  assert.deepEqual(p.secrets, {});
});

test('the media server: a login that answers after they went to another server is dropped', async () => {
  const login = held();
  const OTHER = 'http://192.168.1.30:47811';
  const sent = [];
  const p = await atHome({ kept: { address: JSON.stringify(HOME) }, origins: [HOME, OTHER] });
  const meet = globalThis.fetch;
  let asked = false;
  globalThis.fetch = async (url, init) => {
    sent.push([new URL(url).origin, init.headers.authorization]);
    if (url.endsWith('/api/login')) ((asked = true), await login.wait);
    return meet(url, init);
  };
  const s = p.mount(1, { kind: 'section', id: 'library' });
  s.fire(s.find('fp-form'), 'submit', { values: { name: 'guest', password: 'guest' } });
  await until(() => asked);
  s.fire(s.find('fp-button', (b) => b.props.kind === 'quiet'), 'press');
  await until(() => s.find('fp-input')?.props.name === 'address');
  s.fire(s.find('fp-form'), 'submit', { values: { address: OTHER } });
  await until(() => p.kept.address === JSON.stringify(OTHER) && s.find('fp-input')?.props.name === 'name');
  login.go();
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(s.find('fp-input')?.props.name, 'name');
  assert.deepEqual(p.secrets, {});
  assert.deepEqual(sent.filter(([origin]) => origin === OTHER), []);
});

test('the media server: an address granted after they asked for another one is not used', async () => {
  const OTHER = 'http://192.168.1.30:47811';
  const first = held();
  const p = await atHome({ origins: [HOME, OTHER], requestOrigin: (origin) => (origin === HOME ? first.wait : Promise.resolve(true)) });
  const s = p.mount(1, { kind: 'section', id: 'library' });
  s.fire(s.find('fp-form'), 'submit', { values: { address: HOME } });
  await until(() => p.kept.address === JSON.stringify(HOME));
  s.fire(s.find('fp-form'), 'submit', { values: { address: OTHER } });
  await until(() => s.find('fp-input')?.props.name === 'name');
  first.go(true);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(p.kept.address, JSON.stringify(OTHER));
  const sent = [];
  globalThis.fetch = async (url) => (sent.push(new URL(url).origin), new Response(null, { status: 401 }));
  s.fire(s.find('fp-form'), 'submit', { values: { name: 'guest', password: 'guest' } });
  await until(() => sent.length > 0);
  assert.deepEqual(sent, [OTHER]);
});

test('the media server: an address at the usual port is still allowed at the next start', async () => {
  const kept = { address: '"https://media.example"' };
  for (const [origins, field] of [[['https://media.example:443'], 'name'], [['https://media.example:8443'], 'address']]) {
    const p = await atHome({ kept: { ...kept }, origins });
    assert.equal(p.mount(1, { kind: 'section', id: 'library' }).find('fp-input').props.name, field);
  }
});

test('the media server: a title left open is not shown under the next sign-in', async () => {
  const p = await signedIn();
  const s = p.mount(2, { kind: 'section', id: 'library' });
  await until(() => s.find('fp-card'));
  s.fire(s.find('fp-card'), 'press');
  await until(() => s.find('fp-detail'));
  const settings = p.mount(3, { kind: 'settings' });
  settings.fire(settings.find('fp-button'), 'press');
  await until(() => s.find('fp-form'));
  s.fire(s.find('fp-form'), 'submit', { values: { name: 'guest', password: 'guest' } });
  await until(() => s.find('fp-shelf', (n) => n.kids.length > 0));
  assert.equal(s.find('fp-detail'), null);
});

test('the media server: a film asked for before they left for another server is not answered', async () => {
  const item = held();
  const p = await signedIn({ meet: (path) => (path === '/api/items/f3' ? item.wait : undefined) });
  const opening = p.plugin.fpOpen({ key: 'f3', source: 'attic', resume: null });
  const settings = p.mount(3, { kind: 'settings' });
  settings.fire(settings.find('fp-button'), 'press');
  await until(() => settings.find('fp-form'));
  settings.fire(settings.find('fp-button', (b) => b.props.kind === 'quiet'), 'press');
  await until(() => settings.find('fp-input')?.props.name === 'address');
  settings.fire(settings.find('fp-form'), 'submit', { values: { address: 'http://192.168.1.30:47811' } });
  await until(() => settings.find('fp-input')?.props.name === 'name');
  item.go();
  assert.equal(await opening, undefined);
});

test('the archive: a list that was asked for before a film was kept does not undo it', async () => {
  const old = held();
  let lists = 0;
  await serving(archive, ARCHIVE);
  const p = await start(testPlugin('public-archive'), { host: { toast: async () => true } });
  const meet = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    // As the isolate's cookies do.
    const answer = await meet(url, { ...init, headers: { cookie: 'visitor=one' } });
    if (new URL(url).pathname === '/list' && !lists++) await old.wait;
    return answer;
  };
  const s = p.mount(1, { kind: 'section', id: 'archive' });
  await until(() => count(s) === 60);
  s.fire(s.find('fp-card'), 'press');
  await until(() => s.find('fp-detail'));
  const keep = () => s.find('fp-detail').props.actions[0];
  s.fire(s.find('fp-detail'), 'action', { id: keep().id });
  await until(() => keep().on);
  old.go();
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(keep().on, true);
});

test('the archive: a film is kept and let go from its card’s menu', async () => {
  await serving(archive, ARCHIVE);
  const p = await start(testPlugin('public-archive'), { host: { toast: async () => true } });
  const meet = globalThis.fetch;
  globalThis.fetch = (url, init) => meet(url, { ...init, headers: { cookie: 'visitor=three' } });
  const s = p.mount(1, { kind: 'section', id: 'archive' });
  await until(() => count(s) === 60);
  const item = () => grid(s).kids[1].props.menu[0];
  assert.equal(item().label, 'keep');
  s.fire(grid(s).kids[1], 'menu', { id: item().id });
  await until(() => item().label === 'let');
  // Another film's is taken while the first one's list is still on its way.
  s.fire(grid(s).kids[2], 'menu', { id: 'keep' });
  await until(() => grid(s).kids[2].props.menu[0].label === 'let');
  assert.equal(item().label, 'let');
  // Its own alone, and the film's page was not opened by it.
  assert.equal(grid(s).kids[0].props.menu[0].label, 'keep');
  assert.equal(s.find('fp-detail'), null);
  // And again at once: its list may still be on its way.
  s.fire(grid(s).kids[1], 'menu', { id: item().id });
  await until(() => item().label === 'keep');
});

test('a range that ends before it begins is refused, and the server goes on', async () => {
  const server = await serve(0, () => ({ file: fileURLToPath(import.meta.url) }));
  servers.push(server);
  const ask = (range) => net(`http://127.0.0.1:${server.address().port}/`, { headers: { range } });
  assert.equal((await ask('bytes=2-1')).status, 416);
  const right = await ask('bytes=2-3');
  assert.deepEqual([right.status, (await right.text()).length], [206, 2]);
});

test('a request the mock server fails on is answered, and the server goes on', async () => {
  const server = await serve(0, ({ path }) => (path === '/gone' ? { file: '/nonexistent/film.mp4' } : { json: { ok: true } }));
  servers.push(server);
  const at = `http://127.0.0.1:${server.address().port}`;
  const silent = console.error;
  console.error = () => {};
  try {
    assert.equal((await net(`${at}/gone`)).status, 500);
  } finally {
    console.error = silent;
  }
  assert.deepEqual(await (await net(`${at}/next`)).json(), { ok: true });
});

test('the archive: a film that was kept shows it, though the list did not come after', async () => {
  let lists = 0;
  await serving(archive, ARCHIVE);
  const p = await start(testPlugin('public-archive'), { host: { toast: async () => true } });
  const meet = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (new URL(url).pathname === '/list' && lists++) return new Response('', { status: 503 });
    return meet(url, { ...init, headers: { cookie: 'visitor=two' } });
  };
  const s = p.mount(1, { kind: 'section', id: 'archive' });
  await until(() => count(s) === 60);
  s.fire(s.find('fp-card'), 'press');
  await until(() => s.find('fp-detail'));
  const keep = () => s.find('fp-detail').props.actions[0];
  s.fire(s.find('fp-detail'), 'action', { id: keep().id });
  await until(() => lists === 2 && !keep().busy);
  assert.equal(keep().on, true);
});
