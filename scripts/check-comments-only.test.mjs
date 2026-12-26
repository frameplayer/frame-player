// node --test scripts/check-comments-only.test.mjs — one pair of texts per kind of file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeOf } from './check-comments-only.mjs';

const same = (file, a, b) => assert.equal(codeOf(file, a), codeOf(file, b), file);
const differ = (file, a, b) => assert.notEqual(codeOf(file, a), codeOf(file, b), `${file}: ${a} / ${b}`);

test('a comment reworded, moved to its own line or taken out is no difference', () => {
  same('a.ts', '// long\n// story\nlet a = 1; // one\n', 'let a = 1;\n');
  same('a.ts', '/** Doc. */\nexport function f(/* x */ a: number) {}', 'export function f(a: number) {}');
  same('a.mjs', '#!/usr/bin/env node\n// x\nrun();', '#!/usr/bin/env node\nrun();');
  same('a.rs', '/// Doc.\nfn f<\'a>(x: &\'a str) { /* a /* b */ c */ g(r#"//"#) }', 'fn f<\'a>(x: &\'a str) { g(r#"//"#) }');
  same('a.go', '// f does.\nfunc f() { g(`//`) } // x', 'func f() { g(`//`) }');
  same('a.css', '/* x */\n.a { color: red; /* y */ }', '.a { color: red; }');
  same('a.sh', '# x\necho "$(a "b # c")" ${v#x} # y\n', 'echo "$(a "b # c")" ${v#x}\n');
  same('a.ps1', '<# x\n #>\n$a = "#b" # y\n', '$a = "#b"\n');
  same('a.lua', '--[[ x\n]] f("--") -- y\n', 'f("--")\n');
  same('a.glsl', '// x\n//!HOOK LUMA\nfloat a; /* y */\n', '//!HOOK LUMA\nfloat a;\n');
  same('a.toml', '# x\na = "#" # y\n', 'a = "#"\n');
  same('a.yml', '# x\nrun: |\n  # y\n  echo "#"\n', 'run: |\n  echo "#"\n');
});

test('a change beside the comments is found, in a string or a type too', () => {
  differ('a.ts', 'let a = 1; // x', 'let a = 2; // x');
  differ('a.ts', 'let a: string;', 'let a: number;');
  differ('a.ts', "f('// a')", "f('// b')");
  differ('a.ts', 'f(`a  b`)', 'f(`a b`)');
  differ('a.ts', 'function f() { return a }', 'function f() { return\na }');
  differ('a.rs', 'f("a // b")', 'f("a // c")');
  differ('a.rs', 'f("a  b")', 'f("a b")');
  differ('a.go', 'f(`/* a */`)', 'f(`/* b */`)');
  differ('a.css', '.a .b {}', '.a.b {}');
  differ('a.sh', 'cat <<EOF\n# a\nEOF\n', 'cat <<EOF\n# b\nEOF\n');
  differ('a.sh', 'echo "$(a "b # c")"', 'echo "$(a "b # d")"');
  differ('a.sh', 'echo a#b', 'echo a#c');
  differ('a.ps1', '$a = "a""#b"', '$a = "a""#c"');
  differ('a.ps1', "$a = @'\n# a\n'@\n", "$a = @'\n# b\n'@\n");
  differ('a.yml', 'run: |\n  echo "a # b"\n', 'run: |\n  echo "a # c"\n');
  differ('a.yml', 'text: |\n  # a\n', 'text: |\n  # b\n');
});

test('a directive, a SAFETY comment and a license are code', () => {
  differ('a.ts', '// @ts-expect-error x\nf()', 'f()');
  differ('a.ts', '/// <reference types="a" />\nf()', 'f()');
  differ('a.ts', 'f(); // eslint-disable-line a', 'f();');
  differ('a.go', '//go:embed a.txt\nvar a string', 'var a string');
  differ('a.rs', '// Why.\n// SAFETY: one\n// and two\nunsafe { f() }', '// Why.\n// SAFETY: one\nunsafe { f() }');
  same('a.rs', '// Why.\n// SAFETY: one\nunsafe { f() }', '// SAFETY: one\nunsafe { f() }');
  differ('a.css', '/* Copyright A */ .a {}', '.a {}');
  differ('a.glsl', '//!BIND A\n', '//!BIND B\n');
  differ('a.sh', '# shellcheck disable=SC1\na\n', 'a\n');
});

test('a Svelte component is compared by its markup, script, style and directives', () => {
  const page = (o = {}) =>
    `<script lang="ts">\n${o.note ?? ''}let a: ${o.type ?? 'number'} = $state(1);\n</script>\n${o.mark ?? ''}<p class="x">{a} ${o.text ?? 'b'}</p>\n` +
    `<style>\n.x { ${o.css ?? ''} color: red }\n</style>`;
  same('a.svelte', page(), page({ note: '// x\n', mark: '<!-- y -->\n', css: '/* z */' }));
  differ('a.svelte', page(), page({ text: 'c' }));
  differ('a.svelte', page(), page({ type: 'unknown' }));
  differ('a.svelte', page(), page({ css: 'top: 0;' }));
  differ('a.svelte', page(), page({ mark: '<!-- svelte-ignore a11y_x -->\n' }));
});

test('what cannot be read is refused, and an unknown kind has no answer', () => {
  assert.throws(() => codeOf('a.rs', 'f("a'));
  assert.throws(() => codeOf('a.ts', 'let ='));
  assert.equal(codeOf('a.json', '{}'), null);
});
