// Records what real components write to the page, for the page's own tests to read again:
//   bun scripts/record.mjs
// Each file in `app/src/lib/plugins/ui/recorded/` is one surface: its batches, and what the page drew after
// the last one. Run it after a change to the renderer or the format, and read the diff of `drawn`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { folder, settle, start } from '../test/run.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = at('../../app/src/lib/plugins/ui/recorded/');
mkdirSync(out, { recursive: true });

const type = (s, node, text) => {
  node.owned.edit(text);
  s.deliver();
};

const SCRIPTS = {
  library(s) {
    s.fire(s.find('fp-grid'), 'end');
    type(s, s.find('fp-input'), '1');
    type(s, s.find('fp-input'), '12');
    s.fire(s.find('fp-shelf', (n) => n.props.title === 'Series'), 'more');
    type(s, s.find('fp-input'), 'zz');
    type(s, s.find('fp-input'), '');
    s.fire(s.find('fp-card', (n) => n.props.title === 'Film 3'), 'press');
    s.fire(s.find('fp-detail'), 'back');
  },
  form(s) {
    const values = (address) => ({ values: { address, password: 'x', quality: 'low', more: false } });
    type(s, s.find('fp-input'), ' films.example ');
    s.fire(s.find('fp-form'), 'submit', values('films.example'));
    s.find('fp-switch').owned.edit(false);
    s.deliver();
    s.find('fp-tabs').owned.edit('two');
    s.deliver();
    s.find('fp-tabs').owned.edit('one');
    s.deliver();
    s.fire(s.find('fp-form'), 'submit', values('https://films.example'));
  },
};

for (const [name, script] of Object.entries(SCRIPTS)) {
  const plugin = await start(folder({ 'src/Section.svelte': readFileSync(at(`../test/streams/${name}.svelte`), 'utf8') }));
  const s = plugin.mount();
  await settle();
  script(s);
  await settle();
  const batches = s.batches.map((b) => Buffer.from(b).toString('base64'));
  writeFileSync(`${out}${name}.json`, `${JSON.stringify({ batches, nodes: s.tree.size, drawn: s.text.trimEnd().split('\n') }, null, 1)}\n`);
  console.log(`${name}: ${batches.length} batches, ${s.batches.reduce((n, b) => n + b.byteLength, 0)} bytes, ${s.tree.size} nodes, dropped ${s.tree.dropped.size}`);
}
// Under Bun, esbuild's service and the plugins' timers keep the process; everything is written.
process.exit(0);
