// The guide's own plugin, as docs/getting-started.md prints it: it is built, and the player reads its manifest. And
// every tag a page of the documentation names is one the player draws.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from '../lib/build.mjs';
import { SCHEMA } from '../generated/schema.js';
import { folder } from './run.mjs';

// A checkout on Windows has CRLF.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const guide = read('../docs/getting-started.md');
const pages = readdirSync(new URL('../docs/', import.meta.url)).filter((f) => f.endsWith('.md')).map((f) => read(`../docs/${f}`));
const block = (language) => guide.split(`\`\`\`${language}\n`)[1].split('```')[0];

test('the plugin of the guide builds as it is printed', async () => {
  const manifest = JSON.parse(block('json'));
  // As printed, with nothing of the fixture's own put in: an author copies this file.
  const { files } = await build(folder({ 'plugin.json': block('json'), 'src/sections/films.svelte': block('svelte'), 'locales/en.json': '{"films":"Films"}' }));
  assert.ok(files['main.js'].length > 0);
  assert.deepEqual(JSON.parse(files['plugin.json'].toString()).hosts, manifest.hosts);
});

test('every tag the documentation names is one the player draws', () => {
  const tags = [...[read('../README.md'), read('../AGENTS.md'), ...pages].join('\n').matchAll(/<(fp-[a-z]+(?:-[a-z]+)*)/g)].map(([, tag]) => tag);
  assert.ok(tags.length > 0);
  for (const tag of tags) assert.ok(Object.hasOwn(SCHEMA, tag), tag);
});
