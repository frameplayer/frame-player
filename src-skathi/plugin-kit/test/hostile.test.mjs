// The hostile plugin is run in the player by hand (hostile/README.md). Here: that it still is one.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { page } from './run.mjs';
import { pack } from './hostile/pack.mjs';

const source = readFileSync(new URL('hostile/main.js', import.meta.url), 'utf8')
  .replace("import * as player from 'host:player';", 'const player = { log: async () => {} };')
  .replace("import * as native from 'native:pluginapi';", 'const native = { storeGet: async () => null };');

test('the hostile plugin loads, packs, and its batches are stopped by the player’s reader for what they are', async () => {
  assert.ok(pack().length > 1000);
  const sent = [];
  globalThis.postMessage = (message) => sent.push(message);
  // A file, not a data: URL, which Bun does not take a module of this size from.
  const dir = mkdtempSync(join(tmpdir(), 'fp-hostile-'));
  writeFileSync(join(dir, 'main.mjs'), source);
  const plugin = await import(pathToFileURL(join(dir, 'main.mjs')).href).finally(() => rmSync(dir, { recursive: true, force: true }));
  await plugin.fpStart();
  const faults = {
    'ops-bytes': /version|order/, 'ops-not-a-buffer': /batch/, 'ops-version': /version/, 'ops-order': /order/, 'ops-twice': /order/, 'ops-id-used-twice': /tree/, 'ops-into-itself': /tree/,
    'ops-root-removed': /tree/, 'ops-string-past-the-end': /malformed/, 'ops-string-claims-all': /string/, 'ops-names': /malformed/, 'ops-too-long': /batch/, 'ops-too-deep': /depth/, 'ops-too-many': /nodes/,
    'ops-proto': null, 'ops-most-nodes': null, 'ops-most-shelf': null, 'ops-long-strings': null,
  };
  for (const [name, fault] of Object.entries(faults)) {
    assert.ok(plugin.attacks.includes(name), name);
    sent.length = 0;
    await plugin.fpMount(1, { kind: 'search', query: name });
    const tree = new page.UiTree(() => true, () => true);
    const read = () => {
      let seq = 0;
      for (const { b } of sent) page.readBatch(b, ++seq, tree);
    };
    if (fault) assert.throws(read, (e) => fault.test(e.fault), name);
    else read();
    // Cards are drawn in a grid alone, and the page is to have them to draw.
    tree.commit();
    if (name === 'ops-proto') {
      const stack = tree.root.kids[0];
      assert.equal(stack.tag, 'fp-stack');
      assert.deepEqual(Object.keys(stack.props), []);
      for (const prop of ['__proto__', 'constructor', 'onclick', 'style', 'innerHTML']) assert.ok(tree.dropped.has(`prop fp-stack.${prop}`), prop);
      for (const tag of ['script', 'img', '__proto__', 'fp-field']) assert.ok(tree.dropped.has(`tag ${tag}`), tag);
    }
    if (name === 'ops-most-nodes') assert.deepEqual([tree.dropped.size, tree.root.kids[0].kids.length], [0, 4 * 2490]);
  }
  sent.length = 0;
  globalThis.postMessage = (message) => {
    if (sent.push(message) === 3) throw new Error('enough');
  };
  await assert.rejects(plugin.fpMount(1, { kind: 'search', query: 'ops-churn' }), /enough/);
  const churned = new page.UiTree(() => true, () => true);
  sent.forEach(({ b }, i) => page.readBatch(b, i + 1, churned));
  churned.commit();
  assert.deepEqual([churned.dropped.size, churned.root.kids[0].kids.length], [0, 400]);
  assert.equal({}.x, undefined, 'a prop called __proto__ is a prop');
});
