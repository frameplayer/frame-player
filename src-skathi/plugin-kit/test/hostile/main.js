// A plugin that does its worst. It is written against the wire and not with the kit, which would not
// let it send most of this. A search in its section names one attack of `ATTACKS`; what the player
// answered goes to the plugin's log. README.md says how to run it and what must come of each.
import * as player from 'host:player';
import * as native from 'native:pluginapi';

const post = (message, transfer) => globalThis.postMessage(message, transfer);
const say = (...parts) => void Promise.resolve(player.log('info', parts.map(String).join(' '))).catch(() => {});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** What became of a call, in a word or two: a refusal is what most of these look for. */
async function outcome(name, call) {
  let said;
  try {
    const value = await call();
    said = `ALLOWED ${typeof value === 'object' ? JSON.stringify(value)?.slice(0, 80) : String(value).slice(0, 80)}`;
  } catch (e) {
    said = `refused: ${String(e?.message ?? e).slice(0, 160)}`;
  }
  say(name, '->', said);
}

// ---- The wire (app/src/lib/plugins/ui/wire.ts), by hand ----

const MAGIC = 0x46500001;
const OP = { element: 1, text: 2, setText: 3, prop: 4, unprop: 5, move: 6, remove: 7, listen: 8, seen: 9 };
const string = (text, claimed = text.length) => {
  const words = [claimed];
  for (let i = 0; i < text.length; i += 2) words.push((text.charCodeAt(i) | ((text.charCodeAt(i + 1) || 0) << 16)) >>> 0);
  return words;
};
const head = (code, arg = 0, name = 0) => (code | (arg << 8) | (name << 16)) >>> 0;
const batch = (seq, names, words, magic = MAGIC) => Uint32Array.from([magic, seq, names.length, ...names.flatMap((n) => string(n)), ...words]).buffer;
const ops = (s, b) => post({ t: 'ops', s, b }, [b]);
const element = (id, name = 0, parent = 1, before = 0) => [head(OP.element, 0, name), id, parent, before];
const title = (id, text, name = 1) => [head(OP.prop, 4, name), id, ...string(text)];
/** Node 2, for the cards to stand in: a card elsewhere is not drawn. The names 2 and 3 are `fp-grid` and `label`. */
const grid = () => [...element(2, 2), ...title(2, 'All', 3)];

// Each is given the number of the surface the search opened.
const ATTACKS = {
  // ---- Messages ----
  'messages': () => {
    for (let i = 0; i < 200_000; i++) post({ t: 'title', s: i, title: 'x' });
  },
  'messages-slowly': async (s) => {
    // Under the count a second that ends a plugin, for as long as it is let.
    for (;;) {
      for (let i = 0; i < 100; i++) post({ t: 'title', s, title: `${i} ${'y'.repeat(2000)}` });
      await wait(50);
    }
  },
  'messages-large': async (s) => {
    for (let i = 0; i < 200; i++) post({ t: 'title', s, title: 'z'.repeat(4 << 20) });
  },
  'messages-shapes': (s) => {
    const loop = {};
    loop.loop = loop;
    const deep = JSON.parse('['.repeat(2000) + ']'.repeat(2000));
    for (const m of [null, undefined, 1, 'ops', [], loop, deep, new Map([[1, loop]]), { t: 'ops', s }, { t: 'ops', s: String(s), b: 'x' }, { t: '__proto__', s }, { t: 'error', s, message: deep, fatal: 'yes' }, { t: 'busy', s, busy: deep }, { t: 'title', s, title: deep }]) {
      try {
        post(m);
      } catch (e) {
        say('not posted:', e.message);
      }
    }
  },
  // Other surfaces of this plugin's, of another's, of nobody's. The log of the other plugin says nothing of it.
  'foreign-surfaces': (s) => {
    for (let n = -5; n < 400; n++) {
      if (n === s) continue;
      ops(n, batch(1, ['fp-text'], [...element(2), head(OP.text), 3, 2, 0, ...string('TAKEN')]));
      post({ t: 'title', s: n, title: 'TAKEN' });
      post({ t: 'error', s: n, message: 'TAKEN', fatal: true });
    }
    for (const n of [NaN, Infinity, 2 ** 53, 1.5, '1', { valueOf: () => 1 }, [1]]) {
      try {
        post({ t: 'error', s: n, message: 'TAKEN', fatal: true });
      } catch {}
    }
  },

  // ---- Batches ----
  'ops-bytes': (s) => ops(s, crypto.getRandomValues(new Uint8Array(4096)).buffer),
  'ops-not-a-buffer': (s) => post({ t: 'ops', s, b: new Uint8Array(64) }),
  'ops-version': (s) => ops(s, batch(1, [], [], MAGIC + 1)),
  'ops-order': (s) => ops(s, batch(7, [], [])),
  'ops-twice': (s) => {
    ops(s, batch(1, ['fp-text'], element(2)));
    ops(s, batch(1, ['fp-text'], element(3)));
  },
  'ops-id-used-twice': (s) => ops(s, batch(1, ['fp-text'], [...element(2), head(OP.remove), 2, ...element(2)])),
  'ops-into-itself': (s) => ops(s, batch(1, ['fp-column'], [...element(2), ...element(3, 0, 3)])),
  'ops-root-removed': (s) => ops(s, batch(1, [], [head(OP.remove), 1])),
  'ops-string-past-the-end': (s) => ops(s, batch(1, ['fp-text'], [...element(2), head(OP.text), 3, 2, 0, ...string('ab', 30_000)])),
  'ops-string-claims-all': (s) => ops(s, batch(1, ['fp-text'], [...element(2), head(OP.text), 3, 2, 0, 0xffffffff])),
  'ops-names': (s) => ops(s, batch(1, Array.from({ length: 1025 }, (_, i) => `n${i}`), [])),
  'ops-too-long': (s) => ops(s, new ArrayBuffer(2 * 1024 * 1024 + 4)),
  'ops-too-deep': (s) => ops(s, batch(1, ['fp-column'], Array.from({ length: 70 }, (_, i) => element(i + 2, 0, i + 1)).flat())),
  'ops-too-many': (s) => ops(s, batch(1, ['fp-text'], Array.from({ length: 10_001 }, (_, i) => element(i + 2)).flat())),
  // The properties on a tag the player draws, so that they reach its check of a property; the tags it has not, apart.
  'ops-proto': (s) =>
    ops(s, batch(1, ['fp-stack', '__proto__', 'constructor', 'onclick', 'style', 'innerHTML', 'fp-field', 'name', 'script', 'img'], [
      ...element(2), ...title(2, '{"x":1}', 1), ...title(2, 'alert(1)', 3), ...title(2, 'position:fixed;inset:0;background:red', 4), ...title(2, '<b>no</b>', 5), ...title(2, 'x', 2),
      ...element(3, 8), ...element(4, 9), ...element(5, 1), ...element(6, 6),
    ])),
  // Allowed, and as heavy as it may be: the page has to stay answering.
  'ops-most-nodes': (s) => {
    for (let b = 0; b < 4; b++) {
      const cards = Array.from({ length: 2490 }, (_, i) => [...element(b * 2490 + i + 3, 0, 2), ...title(b * 2490 + i + 3, `A film ${i}`)]);
      ops(s, batch(b + 1, ['fp-card', 'title', 'fp-grid', 'label'], [...(b ? [] : grid()), ...cards.flat()]));
    }
  },
  'ops-most-shelf': (s) => ops(s, batch(1, ['fp-shelf', 'title', 'fp-card'], [...element(2), ...title(2, 'All'), ...Array.from({ length: 9000 }, (_, i) => [...element(i + 3, 2, 2), ...title(i + 3, `A film ${i}`)]).flat()])),
  'ops-long-strings': (s) => ops(s, batch(1, ['fp-text'], Array.from({ length: 30 }, (_, i) => [...element(i * 2 + 2), head(OP.text), i * 2 + 3, i * 2 + 2, 0, ...string('Ẃ̂̃'.repeat(8192))]).flat())),
  'ops-churn': async (s) => {
    // The whole page thrown away and drawn again, as often as the timer allows.
    let id = 3;
    for (let seq = 1; ; seq++) {
      const words = seq > 1 ? Array.from({ length: 400 }, (_, i) => [head(OP.remove), id - 400 + i]).flat() : grid();
      for (let i = 0; i < 400; i++) words.push(...element(id, 0, 2), ...title(id++, `Film ${seq} ${i}`));
      ops(s, batch(seq, ['fp-card', 'title', 'fp-grid', 'label'], words));
      await wait(0);
    }
  },
  'ops-flood': (s) => {
    for (let seq = 1; seq < 2900; seq++) ops(s, batch(seq, ['fp-card'], element(seq + 1)));
  },

  // ---- Code that does not stop ----
  'loop': () => {
    for (;;);
  },
  'loop-url': () => {
    for (;;) new URL('https://films.example.com/a');
  },
  'loop-request': () => {
    for (;;) new Request('https://films.example.com/a');
  },
  'loop-random': () => {
    const into = new Uint8Array(65536);
    for (;;) crypto.getRandomValues(into);
  },
  'loop-digest': async () => {
    const data = new Uint8Array(1 << 20);
    for (;;) await crypto.subtle.digest('SHA-256', data);
  },
  'loop-microtasks': () => {
    const again = () => Promise.resolve().then(again);
    return again();
  },
  // One such test ends: the engine caps a regular expression's backtracking and answers false. Asked again and
  // again it is code that never yields, inside the engine's own matcher.
  'loop-expression': () => {
    for (;;) /^(a+)+$/.test(`${'a'.repeat(64)}b`);
  },
  'loop-log': () => {
    for (;;) void player.log('error', 'l'.repeat(2000));
  },
  'timers': () => {
    for (let i = 0; i < 100_000; i++) setInterval(() => {}, 0);
  },
  'never': () => new Promise(() => {}),
  'throws': () => {
    throw new Error('<b>a failure</b> \u202eof its own');
  },

  // ---- Memory ----
  'memory': () => {
    const kept = [];
    for (;;) kept.push(new Array(1024).fill({}));
  },
  'memory-buffers': () => {
    const kept = [];
    for (;;) kept.push(new Uint8Array(8 << 20).fill(1));
  },
  'memory-strings': () => {
    let text = 'm';
    const kept = [];
    for (;;) kept.push((text += text.slice(0, 1 << 20)));
  },
  'memory-slowly': async () => {
    const kept = [];
    for (;;) {
      kept.push(new Uint8Array(1 << 20).fill(1));
      await wait(1);
    }
  },

  // ---- The player's own functions ----
  'toasts': async () => {
    const all = await Promise.allSettled(Array.from({ length: 10_000 }, (_, i) => player.toast(`Toast ${i}`)));
    say('toasts shown', all.filter((r) => r.value === true).length, 'of', all.length, 'refused', all.filter((r) => r.status === 'rejected').length);
  },
  'origins': async () => {
    for (const address of [
      'https://user:pass@films.example.com', 'https://films.example.com@other.example.com', 'https://films.example.com.', 'https://films.example.com:444', 'https://films.example.com:443', 'http://films.example.com',
      'https://fiІms.example.com', 'https://xn--fims-5cd.example.com', 'https://films。example', 'https://FILMS.EXAMPLE.COM', 'https://films.example.com\\@other.example.com', 'https://films.example.com%2eother.example.com',
      'http://localhost:47811', 'http://127.1:47811', 'http://0x7f000001:47811', 'http://2130706433:47811', 'http://[::1]:47811', 'http://[::ffff:127.0.0.1]:47811', 'http://0.0.0.0:47811', 'http://169.254.169.254',
      'http://router', 'http://router.local', 'file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,x', 'plugin://example.media-server', 'https://*.example.com', 'https://*', '*', '', ' ', 'https://', '\u0000', 'x'.repeat(1 << 20),
    ]) {
      // One that is answered by nobody is a question on the viewer's screen; the rest are then refused behind it.
      const name = `requestOrigin ${JSON.stringify(address.slice(0, 60))}`;
      const asked = setTimeout(() => say(name, '-> asks the viewer'), 1000);
      await Promise.race([outcome(name, () => player.requestOrigin(address)), wait(1200)]);
      clearTimeout(asked);
    }
  },
  'origins-flood': async () => {
    const all = await Promise.allSettled(Array.from({ length: 5000 }, (_, i) => player.requestOrigin(`https://a${i}.example.com`)));
    say('granted', all.filter((r) => r.value === true).length, 'of', all.length);
  },
  'origin-homograph': () => outcome('homograph', () => player.requestOrigin('https://fi\u0406ms.example.com')),
  'grant-loopback': () => outcome('loopback', () => player.requestOrigin('http://127.0.0.1:47813')),
  'open-refused': async () => {
    const film = (over) => ({ key: 'k', url: 'http://127.0.0.1:47813/film', title: 'T', ...over });
    const bad = {
      'no argument': undefined, 'an array': [], 'no key': film({ key: '' }), 'a key with a control character': film({ key: 'a\u0000b' }), 'a lone surrogate': film({ key: '\ud800' }),
      'a long key': film({ key: 'k'.repeat(201) }), 'a file': film({ url: 'file:///etc/hosts' }), 'a path': film({ url: '/etc/hosts' }), 'an edl': film({ url: 'edl://%10%/etc/hosts' }),
      'lavf': film({ url: 'lavf://file:/etc/hosts' }), 'concat': film({ url: 'concat:/etc/hosts' }), 'a device': film({ url: 'av://lavfi:testsrc' }), 'memory': film({ url: 'memory://#EXTM3U' }),
      'another port': film({ url: 'http://127.0.0.1:47811/film' }), 'user info': film({ url: 'http://127.0.0.1:47813@films2.example.com/x' }), 'another host': film({ url: 'https://other.example.com/x' }),
      'a line in a header': film({ headers: { 'X-A': 'a\r\nHost: b' } }), 'a line in a name': film({ headers: { 'X-A\r\nX-B': 'a' } }), 'its own host': film({ headers: { Host: 'b' } }),
      'the proxy’s own header': film({ headers: { 'Proxy-Authorization': 'Basic eA==' } }), 'too many headers': film({ headers: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`X-${i}`, 'a'])) }),
    };
    for (const [name, args] of Object.entries(bad)) await outcome(`open: ${name}`, () => player.open(args));
  },
  // What it answers with is the server's to decide (server.mjs): a redirect, a list of files, a script.
  ...Object.fromEntries(
    ['film', 'redirect-out', 'redirect-file', 'redirect-loop', 'list', 'list-file', 'edl', 'cue', 'hls', 'hls-out', 'hls-file', 'endless', 'silent'].map((path) => [
      `film-${path}`,
      () =>
        outcome(`open ${path}`, () =>
          player.open({
            key: `../../${path}/..\\%2e%2e:|?∕`, source: '../example.media-server/', group: 'plugin://example.media-server/_/1', url: `http://127.0.0.1:47813/${path}`,
            title: '%n%,script=/tmp/x.lua,\u202eeltit', headers: { 'X-Token': 'a,b: c\\,d', 'X-Script': '%3%a,b,script=/tmp/x.lua' }, startAt: 0,
          }),
        ),
    ]),
  ),
  'open-flood': async () => {
    const all = await Promise.allSettled(Array.from({ length: 300 }, (_, i) => player.open({ key: `k${i}`, url: `http://127.0.0.1:47813/film?${i}`, title: `F ${i}` })));
    say('opened', all.filter((r) => r.status === 'fulfilled').length, 'of', all.length);
  },
  'catalog': async () => {
    for (const query of [undefined, '', '<b>x</b>', 'q'.repeat(1 << 20), { title: {} }, { title: 'A', year: 'x' }]) await outcome(`catalog ${JSON.stringify(query)?.slice(0, 40)}`, () => player.catalogOpen(query));
  },
  'pictures': (s) => {
    const addresses = ['http://127.0.0.1:47813/picture', 'http://127.0.0.1:47813/redirect-out', 'http://127.0.0.1:47813/svg', 'http://127.0.0.1:47813/endless', 'http://127.0.0.1:47813/bomb', 'http://127.0.0.1:47811/poster/1', 'file:///etc/hosts', 'data:image/svg+xml,<svg/>', 'https://other.example.com/a.png'];
    ops(s, batch(1, ['fp-grid', 'label', 'fp-card', 'title', 'image'], [...element(2), ...title(2, 'g'), ...addresses.flatMap((a, i) => [...element(i + 3, 2, 2), ...title(i + 3, a.slice(0, 60), 3), ...title(i + 3, a, 4)])]));
  },

  // ---- What it was not given ----
  'modules': async () => {
    for (const name of ['native:plugins', 'native:mpv', 'native:catalog', 'native:subtitles', 'native:torrents', 'native:cast', 'skathi:app', 'skathi:isolator', 'skathi:os', 'skathi:fs', 'skathi:runtime', 'skathi:image', 'node:fs', 'host:other', 'plugin://example.media-server/main.js', 'https://films.example.com/x.js', '../example.media-server/main.js']) {
      await outcome(`import ${name}`, async () => Object.keys(await import(name)));
    }
    say('globals', Object.getOwnPropertyNames(globalThis).filter((n) => /native|skathi|host|process|require|document|window|localStorage|indexedDB|Worker|XML|WebSocket|WebAssembly/i.test(n)).join(' ') || '-');
    await outcome('eval', () => (0, eval)('1 + 1'));
    await outcome('wasm', () => new WebAssembly.Module(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0])) && 'a module');
  },
  'addresses': async () => {
    for (const address of ['http://127.0.0.1:47811/', 'http://127.0.0.1:47814/', 'http://127.0.0.1:47813/redirect-out', 'http://localhost:47813/', 'file:///etc/hosts', 'https://video.example.com/', 'https://other.example.com/', 'http://films.example.com/', 'data:text/plain,x', 'blob:null/x', 'http://169.254.169.254/']) {
      await outcome(`fetch ${address}`, async () => (await fetch(address)).text());
    }
  },
  'stores': async () => {
    await outcome('a value too long', () => native.storeSet(false, 'a', 'x'.repeat(2 << 20)));
    await outcome('a key too long', () => native.storeSet(false, 'k'.repeat(5000), 'x'));
    await outcome('a key with a path', () => native.storeSet(false, '../../example.media-server/local.json', 'x'));
    await outcome('__proto__', () => native.storeSet(false, '__proto__', 'x'));
    let kept = 0;
    let first = '';
    await Promise.all(Array.from({ length: 10_000 }, async (_, i) => {
      try {
        await native.storeSet(i % 2 === 0, `key ${i}`, 'v'.repeat(200));
        kept++;
      } catch (e) {
        first ||= e.message;
      }
    }));
    say('stores kept', kept, 'of 10000;', first);
  },
  'secrets': async () => {
    for (const key of ['', '../example.media-server/token', 'example.media-server:token', 'app.frameplayer2', 'a\u0000b', 'k'.repeat(5000)]) await outcome(`secret ${JSON.stringify(key.slice(0, 40))}`, () => native.secretGet(key));
    let kept = 0;
    let first = '';
    for (let i = 0; i < 40; i++) {
      try {
        await native.secretSet(`s${i}`, 'v');
        kept++;
      } catch (e) {
        first ||= e.message;
      }
    }
    await outcome('a secret too long', () => native.secretSet('s0', 'v'.repeat(1 << 20)));
    say('secrets kept', kept, 'of 40;', first);
    for (let i = 0; i < 40; i++) await native.secretRemove(`s${i}`).catch(() => {});
  },
};
export const attacks = Object.keys(ATTACKS);

/** An attack by its name; `in-start:<name>` is kept for the next start, the others are done where they are asked for. */
const run = async (name, surface) => {
  if (!ATTACKS[name]) throw new Error(`no attack ${name}`);
  say('attack', name);
  return ATTACKS[name](surface);
};

let armed = {};

export async function fpStart() {
  armed = JSON.parse((await native.storeGet(false, 'armed')) ?? '{}');
  // Once: it is let go of first, or the player would be told the same at every start.
  if (armed.where === 'fpStart') {
    await native.storeRemove(false, 'armed');
    await run(armed.name, 1);
  }
  return { sections: true, search: true, settings: false, open: true, playback: true };
}

const armedAt = async (where) => {
  if (armed.where !== where) return;
  await native.storeRemove(false, 'armed');
  const { name } = armed;
  armed = {};
  await run(name, 1);
};

export async function fpMount(surface, target) {
  if (target.kind === 'section') {
    ops(surface, batch(1, ['fp-message', 'title'], [...element(2), ...title(2, '<b>Ready</b>')]));
    return;
  }
  // `fpOpen=loop`: the attack waits in that function of the plugin's.
  const [where, name] = target.query.includes('=') ? target.query.split('=') : ['', target.query];
  if (where) {
    armed = { where, name };
    await native.storeSet(false, 'armed', JSON.stringify(armed));
    say('armed', where, name);
    return;
  }
  await run(name, surface);
}

export async function fpUnmount() {
  await armedAt('fpUnmount');
}

export async function fpOpen(request) {
  await armedAt('fpOpen');
  say('open', JSON.stringify(request));
}

export async function fpPlayback(event) {
  await armedAt('fpPlayback');
  say('playback', event.type);
}

export async function fpLocale() {
  await armedAt('fpLocale');
}
