// `@frameplayer/plugin/test`, as an author uses it: the archive example, pressed through.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { start as archive } from '../examples/public-archive/server.mjs';
import { startPlugin } from '../lib/testing.mjs';

const dir = fileURLToPath(new URL('../examples/public-archive', import.meta.url));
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

    await s.press('button', { icon: 'plus' });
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
