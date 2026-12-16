// The guide's own plugin, as README.md prints it: it is built, and the player reads its manifest.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from '../lib/build.mjs';
import { folder } from './run.mjs';

// A checkout on Windows has CRLF.
const guide = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const block = (language) => guide.split(`\`\`\`${language}\n`)[1].split('```')[0];

test('the plugin of the guide builds as it is printed', async () => {
  const manifest = JSON.parse(block('json'));
  const { files } = await build(folder({ 'src/sections/films.svelte': block('svelte'), 'locales/en.json': '{"films":"Films"}' }, manifest));
  assert.ok(files['main.js'].length > 0);
  assert.deepEqual(JSON.parse(files['plugin.json'].toString()).hosts, manifest.hosts);
});

test('every tag the guide names is one the player draws', () => {
  const reference = readFileSync(new URL('../REFERENCE.md', import.meta.url), 'utf8');
  for (const [tag] of guide.matchAll(/fp-[a-z]+(?=[ >\/])(?<=<fp-[a-z]+)/g)) assert.ok(reference.includes(tag), tag);
});
