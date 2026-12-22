// `@frameplayer/plugin/test`, as an author uses it: the archive of `plugins/`, pressed through.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { start as archive } from './plugins/public-archive/server.mjs';
import { PERMISSIONS } from '../lib/manifest.mjs';
import { startPlugin } from '../lib/testing.mjs';
import { folder, page as pageSide, start } from './run.mjs';

const dir = fileURLToPath(new URL('./plugins/public-archive', import.meta.url));
const ARCHIVE = 'http://localhost:47812';
const server = await archive(0);
after(() => server.close().closeAllConnections());

const requests = [];
/** The archive's answers, from its server on a port of its own. */
const net = (url, init) => {
  const { pathname, search } = new URL(url);
  requests.push(`${init?.method ?? 'GET'} ${pathname}${search}`);
  return fetch(`http://127.0.0.1:${server.address().port}${pathname}${search}`, init);
};

test('a section is drawn, searched, opened and played', async () => {
  const run = await startPlugin({ dir, fetch: net });
  try {
    assert.deepEqual(run.started, { sections: true, settings: false, search: false, open: true, playback: false });
    const s = await run.mount();
    await run.until(() => s.all('card').length === 60);
    assert.equal(s.find('tabs').props.value, 'all');

    // The next page, at the grid's end.
    await s.fire('grid', 'end');
    await run.until(() => s.all('card').length === 120);

    await s.choose('select', 'Drama', run.strings.genre);
    await run.until(() => s.all('card').length > 0 && requests.at(-1).includes('genre=Drama'));
    assert.throws(() => s.find('button', 'Nowhere'), /no <fp-button> for "Nowhere" is drawn/);
    await assert.rejects(s.choose('select', 'Western'), /has no choice "Western"/);

    const first = s.find('card');
    await s.press(first);
    assert.equal(s.find('detail').props.title, first.props.title);
    await s.press('button', run.strings.play);
    assert.equal(run.opened.length, 1);
    assert.equal(run.opened[0].title, first.props.title);
    assert.match(run.opened[0].url, /^http:\/\/localhost:47812\/stream\//);

    await s.action('detail', 'keep');
    await run.until(() => run.toasts.length === 1);
    assert.match(run.toasts[0], /is in your list/);

    await s.fire('detail', 'back');
    await s.choose('tabs', 'list');
    await run.until(() => s.query('grid', run.strings.my_list));
    assert.equal(s.find('grid', run.strings.my_list).kids.length, 1);
    assert.deepEqual(run.errors, []);
  } finally {
    await run.stop();
  }
});

test('the history asks open, and the language follows the player', async () => {
  const run = await startPlugin({ dir, fetch: net, locale: 'ru' });
  try {
    const film = await run.open({ key: 'f3' });
    assert.equal(film.url, `${ARCHIVE}/stream/f3.mp4`);
    const s = await run.mount('archive');
    const russian = s.find('tabs').props.choices[0].label;
    await run.setLocale('en');
    await run.until(() => s.find('tabs').props.choices[0].label === 'All films');
    assert.notEqual(russian, 'All films');
  } finally {
    await run.stop();
  }
});

test('what the plugin may not reach or do is refused as in the player', async () => {
  const run = await startPlugin({ dir, fetch: net, withhold: ['player.open'] });
  try {
    await assert.rejects(run.fetch('https://elsewhere.example.com/'), /refuses https:\/\/elsewhere\.example\.com/);
    const s = await run.mount();
    await run.until(() => s.query('card'));
    await s.press('card');
    await s.press('button', run.strings.play);
    await run.until(() => run.errors.length === 1);
    assert.match(run.errors[0].message, /Not permitted: "player\.open"/);
    assert.deepEqual(run.opened, []);
  } finally {
    await run.stop();
  }
});

test('app.allowed refuses to answer while the module is read, before the plugin has started', async () => {
  const run = await startPlugin({
    dir: folder({
      'src/Section.svelte': `<script module>import { app } from '@frameplayer/plugin';
        let early; try { early = String(app.allowed('storage')); } catch (error) { early = error.message; }</script>
        <fp-text>{early}</fp-text>`,
    }, { permissions: [{ name: 'storage' }] }),
  });
  try {
    assert.match((await run.mount()).find('text').text, /not known before the plugin starts/);
  } finally {
    await run.stop();
  }
});

test('app.allowed says which of its permissions the plugin has', async () => {
  const dir = folder({
    'src/Section.svelte': `<script>import { app } from '@frameplayer/plugin';
      const names = ['storage', 'playback', 'toast', 'net', 'nonsense'];</script>
      <fp-text>{names.filter((name) => app.allowed(name)).join(' ')}</fp-text>`,
  }, { permissions: [{ name: 'storage' }, { name: 'playback', optional: true }, { name: 'toast', optional: true }] });
  for (const [withhold, has] of [[[], 'storage playback toast'], [['playback'], 'storage toast']]) {
    const run = await startPlugin({ dir, withhold });
    try {
      // `net` is not declared, and the last is no permission at all.
      assert.equal((await run.mount()).find('text').text, has);
    } finally {
      await run.stop();
    }
  }
});

test('a card’s id and a list’s page reach the player, and a player before them draws the rest', async () => {
  const p = await start(folder({
    'src/Section.svelte': `<script>let page = $state('1');</script>
      <fp-grid label="All" {page} onend={() => (page = '2')}><fp-card id="f1" title="One" /></fp-grid>`,
  }));
  const s = p.mount();
  assert.equal(s.find('fp-card').props.id, 'f1');
  s.fire(s.find('fp-grid'), 'end');
  assert.equal(s.find('fp-grid').props.page, '2');

  // The same stream, read with a schema that has neither: dropped and counted, the surface stands.
  const { SCHEMA, UiTree, readBatch } = pageSide;
  const { id, ...card } = SCHEMA['fp-card'].props;
  const { page, ...grid } = SCHEMA['fp-grid'].props;
  SCHEMA['fp-card'].props = card;
  SCHEMA['fp-grid'].props = grid;
  try {
    const old = new UiTree(() => true);
    s.batches.forEach((batch, i) => (readBatch(batch, i + 1, old), old.commit()));
    assert.deepEqual([...old.dropped], [['prop fp-grid.page', 2], ['prop fp-card.id', 1]]);
    assert.deepEqual(old.root.kids[0].kids[0].props, { title: 'One' });
  } finally {
    SCHEMA['fp-card'].props = { id, ...card };
    SCHEMA['fp-grid'].props = { ...grid, page };
  }
});

test('an action of a title’s page is pressed by its id, and a player before facts and actions draws the rest', async () => {
  const dir = folder({
    'src/Section.svelte': `<script>let liked = $state(false); let busy = $state(false);</script>
      <fp-detail title="One" facts={['1963', { text: '7.7', icon: 'star' }]} progress={0.4} onaction={(e) => { if (e.id === 'like') liked = !liked; else busy = true; }}
        actions={[{ id: 'like', icon: 'heart', label: 'Favorite', on: liked }, { id: 'wait', icon: 'plus', label: 'Wait', busy }, { id: 'bare', label: 'Bare' }]} />`,
  });
  const run = await startPlugin({ dir });
  try {
    const page = await run.mount();
    await page.action('detail', 'like');
    assert.equal(page.find('detail').props.actions[0].on, true);
    await page.action('detail', 'wait');
    await assert.rejects(page.action('detail', 'wait'), /busy/);
    await assert.rejects(page.action('detail', 'other'), /no action "other": "like", "wait"/);
    // Without a drawing the player leaves it out, so there is nothing to press.
    await assert.rejects(page.action('detail', 'bare'), /no action "bare": "like", "wait"/);
  } finally {
    await run.stop();
  }

  const p = await start(dir);
  const s = p.mount();
  const { SCHEMA, UiTree, readBatch } = pageSide;
  const now = SCHEMA['fp-detail'];
  const { actions, progress, ...props } = now.props;
  SCHEMA['fp-detail'] = { ...now, props, events: { back: now.events.back } };
  const tags = pageSide.tagSpec?.('fp-detail');
  const was = tags && { props: tags.props, events: tags.events };
  if (tags) Object.assign(tags, { props, events: { back: now.events.back } });
  try {
    const old = new UiTree(() => true);
    s.batches.forEach((batch, i) => (readBatch(batch, i + 1, old), old.commit()));
    assert.deepEqual([...old.dropped.keys()].sort(), ['event fp-detail.action', 'prop fp-detail.actions', 'prop fp-detail.progress']);
    assert.equal(old.root.kids[0].props.title, 'One');
  } finally {
    SCHEMA['fp-detail'] = now;
    if (tags) Object.assign(tags, was);
  }
});

test('an http page is opened only of a server the viewer allowed the plugin, as in the player', async () => {
  const source = {
    'src/Section.svelte': `<script>import { app } from '@frameplayer/plugin'; let said = $state('');
      const open = (url) => app.openExternal(url).then(() => (said = 'opened'), () => (said = 'refused'));</script>
      <fp-button onpress={() => open('http://192.168.1.20:8096/web/#/code')}>Own</fp-button>
      <fp-button onpress={() => open('http://192.168.1.20:8097/')}>Other</fp-button>
      <fp-button onpress={() => open('http://media.home/')}>Port 80</fp-button>
      <fp-button onpress={() => open('http://me:pw@192.168.1.20:8096/')}>Named</fp-button>
      <fp-button onpress={() => open('https://me@example.org/')}>Named https</fp-button>
      <fp-text>{said}</fp-text>`,
  };
  const permissions = [{ name: 'net' }, { name: 'browser' }];
  const origins = ['http://192.168.1.20:8096', 'http://media.home:80'];
  const dir = folder(source, { userHosts: true, permissions });
  const run = await startPlugin({ dir, origins });
  try {
    const page = await run.mount();
    await page.press('button', 'Own');
    await run.until(() => page.find('text').text === 'opened');
    for (const other of ['Other', 'Named', 'Named https']) {
      await page.press('button', other);
      await run.until(() => page.find('text').text === 'refused');
      await page.press('button', 'Port 80');
      await run.until(() => page.find('text').text === 'opened');
    }
    assert.deepEqual(run.external, ['http://192.168.1.20:8096/web/#/code', ...Array(3).fill('http://media.home/')]);
  } finally {
    await run.stop();
  }

  // Without `net` no address is the plugin's own.
  const cut = await startPlugin({ dir, origins, withhold: ['net'] });
  try {
    const page = await cut.mount();
    await page.press('button', 'Own');
    await cut.until(() => page.find('text').text === 'refused');
    assert.deepEqual(cut.external, []);
  } finally {
    await cut.stop();
  }
});

test('an item of a card’s menu is chosen by its id, a page in the browser may follow it, and a player before menus draws the rest', async () => {
  const dir = folder({
    'src/Section.svelte': `<script>import { app } from '@frameplayer/plugin'; let chosen = $state('');</script>
      <fp-grid label="All">
        <fp-card id="f1" title="One" onmenu={(e) => { chosen = e.id; if (e.id === 'site') app.openExternal('https://example.org/film/1'); }}
          menu={[{ id: 'site', label: 'Open on the site', icon: 'external' }, { id: 'site', label: 'Again' }, { id: 'list', label: 'Add to a list' }, { id: '', label: 'Nameless' }, { id: 'blank', label: ' '.repeat(80) + 'Past what is read' }]} />
        <fp-card id="f2" title="Two" menu={[{ id: 'site', label: 'Open on the site' }]} />
        <fp-card id="f3" title="Three" disabled onmenu={() => {}} menu={[{ id: 'site', label: 'Open on the site' }]} />
      </fp-grid>
      <fp-text>{chosen}</fp-text>`,
  }, { permissions: [{ name: 'browser' }] });
  const run = await startPlugin({ dir });
  try {
    const page = await run.mount();
    await page.menu('card', 'list', 'One');
    assert.equal(page.find('text').text, 'list');
    await page.menu('card', 'site', 'One');
    assert.deepEqual(run.external, ['https://example.org/film/1']);
    await assert.rejects(page.menu('card', 'other', 'One'), /no menu item "other": "site", "list"/);
    await assert.rejects(page.menu('card', 'blank', 'One'), /no menu item "blank"/);
    await assert.rejects(page.menu('card', 'site', 'Two'), /no `onmenu`/);
    await assert.rejects(page.menu('card', 'site', 'Three'), /disabled/);
    await assert.rejects(page.menu('grid', 'site'), /only a card has one/);
  } finally {
    await run.stop();
  }

  // The same stream, read with a schema that has no menus: dropped and counted, the card stands.
  const p = await start(dir);
  const s = p.mount();
  const { SCHEMA, UiTree, readBatch } = pageSide;
  const now = SCHEMA['fp-card'];
  const { menu: _menu, ...props } = now.props;
  const { menu: _chosen, ...events } = now.events;
  SCHEMA['fp-card'] = { ...now, props, events };
  const tags = pageSide.tagSpec?.('fp-card');
  const was = tags && { props: tags.props, events: tags.events };
  if (tags) Object.assign(tags, { props, events });
  try {
    const old = new UiTree(() => true);
    s.batches.forEach((batch, i) => (readBatch(batch, i + 1, old), old.commit()));
    assert.deepEqual([...old.dropped.keys()].sort(), ['event fp-card.menu', 'prop fp-card.menu']);
    assert.deepEqual(old.root.kids[0].kids.map((card) => card.props.title), ['One', 'Two', 'Three']);
  } finally {
    SCHEMA['fp-card'] = now;
    if (tags) Object.assign(tags, was);
  }
});

test('the permissions of the types are those of the manifest', () => {
  const types = readFileSync(new URL('../types/index.d.ts', import.meta.url), 'utf8');
  const named = [.../export type Permission =([^;]+);/.exec(types)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(named.sort(), Object.keys(PERMISSIONS).sort());
});
