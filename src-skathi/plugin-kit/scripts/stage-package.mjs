// Before `bun pm pack`: what the published kit carries that lives elsewhere in the player's repository.
//
//   bun scripts/stage-package.mjs [--commit <sha>]
//
// `catalog/`: the catalog's tool (`plugins/tools/`, which `fp-plugin catalog` runs), the entry's schema, and
// `kit.json`, the version and the commit this kit is published from: `fp-plugin catalog fill` writes that commit
// into an entry as its `kit`, and the catalog's check rebuilds the plugin with the kit at that commit. And the
// kit's LICENSE beside each of the `create/` packages. Neither is tracked.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const kit = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = join(kit, '..', '..');
const { values } = parseArgs({ options: { commit: { type: 'string' } } });
const commit = values.commit ?? execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a commit: ${commit}`);

const out = join(kit, 'catalog');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'tools'), { recursive: true });
mkdirSync(join(out, 'schema'));
// Only what `check.mjs` imports: the site's half and the tests stay in the repository.
for (const file of ['check.mjs', 'catalog.mjs', 'approval.mjs', 'icon.mjs', 'index-file.mjs', 'screenshot.mjs']) cpSync(join(repo, 'plugins', 'tools', file), join(out, 'tools', file));
cpSync(join(repo, 'plugins', 'schema', 'entry.schema.json'), join(out, 'schema', 'entry.schema.json'));
const { version } = JSON.parse(readFileSync(join(kit, 'package.json'), 'utf8'));
writeFileSync(join(out, 'kit.json'), `${JSON.stringify({ version, commit }, null, 2)}\n`);
for (const kind of ['scoped', 'global']) cpSync(join(kit, 'LICENSE'), join(kit, 'create', kind, 'LICENSE'));
console.log(`catalog/: the catalog's tool, and kit ${version} at ${commit.slice(0, 12)}`);
