// `open` of a plugin: the film it answers with goes to the player, which plays it; one it played itself is not answered.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folder, start } from './run.mjs';

const films = [{ key: '1', url: 'https://films.example/1', title: 'One' }];
const plugin = (open) => folder(
  { 'src/plugin.ts': `import { definePlugin, player } from '@frameplayer/plugin';\nimport Main from './Main.svelte';\nexport default definePlugin({ sections: Main, open: ${open} });`, 'src/Main.svelte': '<fp-text>hi</fp-text>' },
  { permissions: [{ name: 'player.open' }] },
);

test('the film that open answers with is the player’s to play', async () => {
  const played = [];
  const { plugin: p } = await start(plugin(`async ({ key }) => ({ key, url: 'https://films.example/' + key, title: 'One' })`), { host: { open: async (film) => void played.push(film) } });
  assert.deepEqual(await p.fpOpen({ key: '1', resume: null }), films[0]);
  assert.deepEqual(played, []);
});

test('one that plays it itself and answers nothing is not asked twice', async () => {
  const played = [];
  const { plugin: p } = await start(plugin(`async ({ key }) => { await player.open({ key, url: 'https://films.example/' + key, title: 'One' }); }`), { host: { open: async (film) => void played.push(film) } });
  assert.equal(await p.fpOpen({ key: '1', resume: null }), undefined);
  assert.deepEqual(played, films);
});

test('player.open answers with the session its events carry', async () => {
  const { plugin: p } = await start(plugin(`async ({ key }) => { const { session } = await player.open({ key, url: 'https://films.example/' + key, title: 'One' }); if (session !== 7) throw new Error('not the session'); }`), { host: { open: async () => ({ session: 7 }) } });
  assert.equal(await p.fpOpen({ key: '1', resume: null }), undefined);
});

test('player.replace hands over the session and the film, and an older player is named as the reason', async () => {
  const replacing = plugin(`async ({ key }) => { await player.replace(4, { key, url: 'https://films.example/' + key, title: 'One' }); }`);
  const asked = [];
  const { plugin: p } = await start(replacing, { host: { open: async () => ({ session: 4 }), replace: async (session, film) => (asked.push([session, film]), { session: 5 }) } });
  await p.fpOpen({ key: '1', variant: 'dub', resume: null });
  assert.deepEqual(asked, [[4, films[0]]]);
  const { plugin: old } = await start(replacing, { host: { open: async () => ({ session: 4 }) } });
  await assert.rejects(old.fpOpen({ key: '1', resume: null }), /version of the player/);
});

test('a season longer than the player takes is sent as the part around the film, and whole to one that takes it', async () => {
  const episodes = Array.from({ length: 1180 }, (_, i) => ({ key: String(i + 1), title: `Episode ${i + 1}` }));
  const season = (body) => plugin(`async ({ key }) => { const film = { key, url: 'https://films.example/' + key, title: key, episodes: ${JSON.stringify(episodes)} }; ${body} }`);
  const keys = (film) => [film.episodes.length, film.episodes[0].key, film.episodes.at(-1).key];

  const { plugin: old } = await start(season('return film;'));
  assert.deepEqual(keys(await old.fpOpen({ key: '671', resume: null })), [300, '521', '820']);
  assert.deepEqual(keys(await old.fpOpen({ key: '1', resume: null })), [300, '1', '300']);
  assert.deepEqual(keys(await old.fpOpen({ key: '1180', resume: null })), [300, '881', '1180']);

  const { plugin: p } = await start(season('return film;'), { init: { episodes: 5000 } });
  assert.equal((await p.fpOpen({ key: '671', resume: null })).episodes.length, 1180);

  const played = [];
  const host = { open: async (film) => (played.push(film), { session: 1 }), replace: async (_, film) => (played.push(film), { session: 2 }) };
  const { plugin: own } = await start(season('await player.open(film); await player.replace(1, film);'), { host });
  await own.fpOpen({ key: '671', resume: null });
  assert.deepEqual(played.map(keys), [[300, '521', '820'], [300, '521', '820']]);
});
