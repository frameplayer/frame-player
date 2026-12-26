// node --test scripts/check-docs.test.mjs — the checker against a throwaway repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.join(import.meta.dirname, 'check-docs.mjs');
const BASE = {
  'src-skathi/KNOWN-ISSUES.md': '# Known\n\n## 1. One\n\n## 3–5. Three\n',
  'docs/ROADMAP.md': '| 2 | Two |\n\n### 7. Seven\n',
  'docs/ROADMAP-v2.md': '### V2-1. First\n\n**Keep the verdict.** Yes.\n',
  'docs/a.md': '# A `b` c\n\n```\n[x](nowhere.md)\n```\n[own](#a-b-c) [folder](../docs) [issue](../../../issues/new)\n',
};

function check(files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'check-docs-'));
  try {
    for (const [name, text] of Object.entries({ ...BASE, ...files })) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    const r = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passes = (files) => {
  const { code, out } = check(files);
  assert.equal(code, 0, out);
};
const fails = (files, what) => {
  const { code, out } = check(files);
  assert.equal(code, 1, out);
  assert.match(out, what);
};

test('links resolve to tracked files and to their headings', () => {
  passes({ 'README.md': '[a](docs/a.md#a-b-c "t") [w](https://x.y/z.md)\n' });
  fails({ 'README.md': 'x\n[a](docs/b.md)\n' }, /README\.md:2: links to a missing file: docs\/b\.md/);
  fails({ 'README.md': '[a](docs/a.md#b)\n' }, /links to #b/);
  fails({ 'README.md': '[a][r]\n\n[r]: docs/b.md\n' }, /docs\/b\.md/);
});

test('cited numbers exist, in lists, ranges and across a line break', () => {
  passes({ 'a.rs': '// KNOWN-ISSUES 1, 3 and 5; KNOWN-ISSUES 3–5, ROADMAP 2, ROADMAP.md, 7, V2-1\n' });
  fails({ 'a.rs': '// see KNOWN-ISSUES\n// 2.\n' }, /a\.rs:1: cites KNOWN-ISSUES 2/);
  fails({ 'a.rs': '// KNOWN-ISSUES 1, 9\n' }, /cites KNOWN-ISSUES 9/);
  fails({ 'a.rs': '// [`KNOWN-ISSUES.md`](x/KNOWN-ISSUES.md) 9\n' }, /cites KNOWN-ISSUES 9/);
  fails({ 'a.rs': '// (ROADMAP 3)\n' }, /cites ROADMAP 3/);
  fails({ 'a.rs': '// (ROADMAP-v2 V2-2)\n' }, /cites V2-2/);
});

test('a heading quoted after a document is in it', () => {
  passes({ 'a.ts': '// docs/a.md, "A b c"; ROADMAP-v2 V2-1, "Keep the\n// verdict"; other.md, "Anything"\n' });
  fails({ 'a.ts': '\n// docs/a.md ("Gone")\n' }, /a\.ts:2: quotes “Gone”/);
});

test('every rule path matches a file, and the rule files stay small', () => {
  const rule = (glob, size = 0) => ({ '.claude/rules/x.md': `---\npaths:\n  - "${glob}"\n---\n${'x'.repeat(size)}\n` });
  passes(rule('docs/**'));
  passes(rule('**/{a,ROADMAP}.md'));
  fails(rule('**/{a,gone}.md'), /the path "\*\*\/gone\.md" matches no file/);
  fails(rule('src/**'), /the path "src\/\*\*" matches no file/);
  fails(rule('docs/*.md', 15_000), /over its ceiling of 15000/);
});
