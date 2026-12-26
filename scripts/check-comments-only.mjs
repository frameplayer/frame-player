#!/usr/bin/env node
// Proves that between a commit and the working tree only comments changed.
//
//   node scripts/check-comments-only.mjs <base> [paths]
//   node scripts/check-comments-only.mjs "$(git merge-base origin/main HEAD)" src-skathi/app
//
// Prints the files whose code differs, or that it cannot compare, and exits 1. Run by hand on a
// pull request that shortens comments; it needs `bun install` at the root, and in the project whose
// Svelte components are compared. Markdown has no comments to compare and is only counted.
//
// TypeScript and JavaScript are compared as syntax trees, Svelte as what its compiler makes of the
// component plus its scripts and styles, YAML as the data it parses to (a `run:` as its shell), and
// the rest as text without comments, strings kept byte for byte and layout ignored. What cannot be
// read for certain counts as different, never as the same.
//
// A directive, a `SAFETY:` comment and a license header are code: see DIRECTIVE, SAFETY, LICENSE.

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = resolve(import.meta.dirname, '..');
const require = createRequire(join(HERE, 'package.json'));

const DIRECTIVE =
  /^[\s/*#<!-]*(svelte-ignore|eslint|prettier-ignore|biome-ignore|@ts-|@vite-ignore|webpackIgnore|[@#]__PURE__|@vitest-environment|(v8|c8|istanbul) ignore|<reference|# sourceMappingURL|shellcheck |yaml-language-server|nolint|export \w+\s*$|\+build|Requires )/;
const GO = /^\/\/(go:|line )/;
const SAFETY = /SAFETY:|# Safety\b/;
const LICENSE = /copyright|SPDX-|@license|licen[sc]ed under|permission is hereby granted/i;

const squeeze = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * What of a run of comments is code. `run` is one block comment, or the lines of consecutive line
 * comments: a license holds the whole of it, a `SAFETY:` the rest of it, a directive its own line.
 */
function kept(run, lang) {
  if (LICENSE.test(run)) return [squeeze(run)];
  const lines = run.split('\n');
  const out = [];
  for (const [i, line] of lines.entries()) {
    if (SAFETY.test(line)) return [...out, squeeze(lines.slice(i).join('\n'))];
    if (DIRECTIVE.test(line) || (lang === 'go' && GO.test(line)) || (lang === 'glsl' && /^\/\/!/.test(line)))
      out.push(squeeze(line));
  }
  return out;
}

// ---- TypeScript and JavaScript -------------------------------------------------------------------

let ts;
/** The syntax tree with every token's text, and the comments that are code where they stand. */
function tree(src, js = false) {
  ts ??= require('typescript');
  const kind = js ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile('a.ts', src, ts.ScriptTarget.Latest, true, kind);
  if (file.parseDiagnostics.length) throw new Error('does not parse');
  const out = [/^#!.*/.exec(src)?.[0] ?? ''];
  const seen = new Set();
  const comments = (pos) => {
    const found = [...(ts.getLeadingCommentRanges(src, pos) ?? []), ...(ts.getTrailingCommentRanges(src, pos) ?? [])]
      .filter((c) => !seen.has(c.pos))
      .sort((a, b) => a.pos - b.pos);
    let run = '';
    let end = -1;
    for (const c of found) {
      seen.add(c.pos);
      const line = c.kind === ts.SyntaxKind.SingleLineCommentTrivia;
      const text = src.slice(c.pos, c.end);
      if (line && end >= 0 && /^\r?\n[ \t]*$/.test(src.slice(end, c.pos))) run += `\n${text}`;
      else {
        out.push(...kept(run));
        run = text;
      }
      end = line ? c.end : -1;
    }
    out.push(...kept(run));
  };
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(file);
    const token = children.every((c) => ts.isJSDoc(c));
    if (token) {
      comments(node.getFullStart());
      out.push(`${node.kind} ${src.slice(node.getStart(file), node.end)}`);
    } else {
      out.push(`(${node.kind}`);
      children.forEach(visit);
      out.push(')');
    }
  };
  visit(file);
  return out.join('\n');
}

// ---- text without comments ------------------------------------------------------------------------

const C = { line: '//', block: ['/*', '*/'], quotes: `"'` };
const LANGS = {
  rust: { line: '//', block: ['/*', '*/'], nested: true, quotes: '"', multiline: true },
  go: { ...C, raw: '`' },
  css: { block: ['/*', '*/'], quotes: `"'` },
  glsl: { line: '//', block: ['/*', '*/'], quotes: '"' },
  c: C,
  lua: { line: '--', quotes: `"'` },
  toml: { line: '#', quotes: '"' },
  sh: { line: '#' },
  ps1: { line: '#', block: ['<#', '#>'] },
};

/** The end of a quoted string whose quote is at `i`. */
function quoted(src, i, { escape = '\\', multiline = false } = {}) {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === escape) j++;
    else if (src[j] === src[i]) return j + 1;
    else if (src[j] === '\n' && !multiline) break;
  }
  throw new Error(`a string that does not end, at ${src.slice(i, i + 30)}`);
}

const after = (src, text, from) => {
  const at = src.indexOf(text, from);
  if (at < 0) throw new Error(`no ${JSON.stringify(text)} to end what is open`);
  return at + text.length;
};

/** The end of a shell's or PowerShell's double-quoted string, or of a `$(` … `)` or `${` … `}`. */
function nested(src, i, close, ps) {
  for (let j = i; j < src.length; ) {
    const c = src[j];
    if (c === (ps ? '`' : '\\')) j += 2;
    else if (c === close) {
      if (ps && close === '"' && src[j + 1] === '"') j += 2;
      else return j + 1;
    } else if (c === '$' && src[j + 1] === '(') j = nested(src, j + 2, ')', ps);
    else if (c === '$' && src[j + 1] === '{') j = nested(src, j + 2, '}', ps);
    else if (close === ')' && c === '(') j = nested(src, j + 1, ')', ps);
    else if (close !== '"' && c === '"') j = nested(src, j + 1, '"', ps);
    else if (close === ')' && c === "'") j = after(src, "'", j + 1);
    // A comment in a `$(…)`: its quotes and brackets count for nothing.
    else if (close === ')' && c === '#' && /[\s;(]/.test(src[j - 1])) j = src.indexOf('\n', j) < 0 ? src.length : src.indexOf('\n', j);
    else j++;
  }
  throw new Error(`no ${close} to end what is open`);
}

/** The end of the string, or of whatever else no comment can begin in, that starts at `i`; or `i`. */
function opaque(src, i, lang) {
  const o = LANGS[lang];
  const c = src[i];
  const rest = src.slice(i, i + 80);
  let m;
  if (lang === 'rust') {
    if ((m = /^(?:b|c)?r(#*)"/.exec(rest)) && !/\w/.test(src[i - 1] ?? '')) return after(src, `"${m[1]}`, i + m[0].length);
    if (c === "'") return i + (/^'(?:\\(?:x..|u\{[^}]*\}|.)|[^\\'])'/u.exec(rest)?.[0].length ?? 1);
  }
  if (lang === 'lua' && (m = /^\[(=*)\[/.exec(rest))) return after(src, `]${m[1]}]`, i);
  if (lang === 'toml') {
    if (rest.startsWith('"""') || rest.startsWith("'''")) return after(src, rest.slice(0, 3), i + 3);
    if (c === "'") return quoted(src, i, { escape: null });
  }
  if (lang === 'css' && (m = /^url\(\s*[^"'\s][^)]*\)/i.exec(src.slice(i, i + 5000)))) return i + m[0].length;
  if (lang === 'ps1') {
    if (/^@["'][ \t]*\r?\n/.test(rest)) return after(src, `\n${src[i + 1]}@`, i);
    if (c === '`') return i + 2;
    if (c === "'") return quoted(src, i, { escape: null, multiline: true });
    if (c === '"') return nested(src, i + 1, '"', true);
  }
  if (lang === 'sh') {
    if (c === '\\') return i + 2;
    if (rest.startsWith("$'")) return quoted(src, i + 1, { multiline: true });
    if (c === "'") return quoted(src, i, { escape: null, multiline: true });
    if (c === '"') return nested(src, i + 1, '"', false);
    if (rest.startsWith('${')) return nested(src, i + 2, '}', false);
    if (rest.startsWith('$((')) return after(src, '))', i);
    if (rest.startsWith('<<<')) return i + 3;
    // A here-document: the rest of its line and its body, as written.
    if ((m = /^<<(-?)[ \t]*(\\?|["']?)([A-Za-z_]\w*)\2?/.exec(rest))) {
      const body = src.indexOf('\n', i);
      const end = new RegExp(`^${m[1] ? '\\t*' : ''}${m[3]}$`, 'm').exec(body < 0 ? '' : src.slice(body + 1));
      if (!end) throw new Error(`a here-document that does not end: ${m[0]}`);
      return body + 1 + end.index + end[0].length;
    }
  }
  if (o.raw?.includes(c)) return quoted(src, i, { escape: null, multiline: true });
  // An apostrophe in a preprocessor line or a digit separator is not looked for: it throws.
  if (o.quotes?.includes(c)) return quoted(src, i, { multiline: o.multiline });
  return i;
}

/** `src` with its comments out, layout ignored and strings kept byte for byte. */
export function residue(src, lang) {
  const o = LANGS[lang];
  const parts = [];
  let code = '';
  const flush = () => {
    // Blank lines, trailing spaces and the width of a gap; an indent only where it is not code.
    const lines = code.split('\n').map((l) => l.replace(/\s+/g, ' '));
    parts.push(lines.join('\n'));
    code = '';
  };
  let run = '';
  const endRun = () => {
    for (const k of kept(run, lang)) {
      flush();
      parts.push(`\u0001${k}\u0001`);
    }
    run = '';
  };
  for (let i = 0; i < src.length; ) {
    const starts = (mark) => mark && src.startsWith(mark, i);
    const word = o.line === '#' && lang !== 'toml' && i > 0 && !(lang === 'ps1' ? /[\s;(){}|&,]/ : /[\s;()|&]/).test(src[i - 1]);
    if (i === 0 && src.startsWith('#!')) {
      const end = src.indexOf('\n');
      code += src.slice(0, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (starts(o.block?.[0]) && !(lang === 'ps1' && word)) {
      endRun();
      const [open, close] = o.block;
      let depth = 1;
      let j = i + open.length;
      while (depth) {
        if (j >= src.length) throw new Error('a comment that does not end');
        if (o.nested && src.startsWith(open, j)) [depth, j] = [depth + 1, j + open.length];
        else if (src.startsWith(close, j)) [depth, j] = [depth - 1, j + close.length];
        else j++;
      }
      run = src.slice(i, j);
      endRun();
      if (src.slice(i, j).includes('\n')) code += '\n';
      i = j;
      continue;
    }
    if (starts(o.line) && !word) {
      if (lang === 'lua') {
        const long = /^--\[(=*)\[/.exec(src.slice(i, i + 40));
        if (long) {
          endRun();
          const j = after(src, `]${long[1]}]`, i);
          run = src.slice(i, j);
          endRun();
          i = j;
          continue;
        }
      }
      const nl = src.indexOf('\n', i);
      const end = nl < 0 ? src.length : nl;
      run += `${run && '\n'}${src.slice(i, end)}`;
      i = end;
      // The next line belongs to the run when it is a comment of its own.
      const next = /^\n[ \t]*/.exec(src.slice(i, i + 400));
      if (next && src.startsWith(o.line, i + next[0].length)) i += next[0].length;
      else endRun();
      continue;
    }
    const end = opaque(src, i, lang);
    if (end > i) {
      flush();
      parts.push(`\u0002${src.slice(i, end)}\u0002`.replace(/\n/g, '\u0003'));
      i = end;
    } else code += src[i++];
  }
  endRun();
  flush();
  return parts
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

// ---- Svelte, Astro, YAML ---------------------------------------------------------------------------

const BLOCK = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g;
const blocks = (src) =>
  [...src.replace(/<!--[\s\S]*?-->/g, '').matchAll(BLOCK)].map((m) => {
    try {
      return m[0].slice(0, m[0].indexOf('>') + 1) + (m[1] === 'script' ? tree(m[2]) : residue(m[2], 'css'));
    } catch {
      return m[0]; // Not a program (JSON, or an attribute holding a `>`): as it is.
    }
  });

/** The directives of a component's markup, in their order. */
const markupDirectives = (src) =>
  [...src.replace(BLOCK, '').matchAll(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|\/\/.*/g)].flatMap((m) => kept(m[0]));

const compilers = new Map();
/** The Svelte of the project the component belongs to, else the root's. */
function compiler(root, file) {
  const project = file.startsWith('src-skathi/app/') ? 'src-skathi/app' : '.';
  if (!compilers.has(project)) {
    const at = createRequire(join(root, project, 'package.json'));
    compilers.set(project, at('svelte/compiler'));
  }
  return compilers.get(project);
}

function svelte(src, file, root) {
  const { compile } = compiler(root, file);
  // Runs of space are one: a comment taken out of the markup leaves two.
  const made = compile(src, { filename: file, css: 'external', cssHash: () => 'svelte-x', dev: false, generate: 'client' });
  return [
    tree(made.js.code, true).replace(/\s+/g, ' '),
    residue(made.css?.code ?? '', 'css'),
    made.warnings.map((w) => w.code).join(' '),
    ...blocks(src),
    ...markupDirectives(src),
  ].join('\n====\n');
}

function astro(src) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(src);
  const markup = src
    .slice(front?.[0].length ?? 0)
    .replace(BLOCK, (all, tag) => all.slice(0, all.indexOf('>') + 1) + `</${tag}>`)
    .replace(/<!--[\s\S]*?-->|\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ');
  return [front ? tree(front[1]) : '', ...blocks(src.slice(front?.[0].length ?? 0)), squeeze(markup)].join('\n====\n');
}

/** A script whose shell is not known: without its comments by both rules, or as it is. */
function either(text) {
  try {
    return [residue(text, 'sh'), residue(text, 'ps1')];
  } catch {
    return text;
  }
}

/** What a runner runs a step without a `shell:` by: `either` where a matrix names the runner. */
const systemShell = (runsOn) => (/\$\{\{/.test(runsOn) ? 'either' : /windows/i.test(runsOn) ? 'pwsh' : 'bash');

function yaml(src) {
  const data = require('js-yaml').load(src, { schema: require('js-yaml').CORE_SCHEMA });
  const walk = (v, shell) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, shell));
    if (v === null || typeof v !== 'object') return v;
    const own = v.shell ?? v.defaults?.run?.shell ?? (v['runs-on'] ? systemShell(JSON.stringify(v['runs-on'])) : shell);
    return Object.entries(v).map(([k, x]) => [k, k === 'run' && typeof x === 'string' ? script(x, own) : walk(x, own)]);
  };
  const script = (text, shell) =>
    /^(pwsh|powershell)/.test(shell)
      ? residue(text, 'ps1')
      : /^(bash|sh)\b/.test(shell)
        ? residue(text, 'sh')
        : shell === 'either'
          ? either(text)
          : text;
  // The directives are the ones outside the scalars, which the data has already.
  const own = src.split('\n').filter((l) => /^\s*#/.test(l) && DIRECTIVE.test(l));
  return JSON.stringify([walk(data, 'bash'), own.map(squeeze)]);
}

// ---- the comparison --------------------------------------------------------------------------------

const BY_EXTENSION = {
  '.rs': 'rust', '.go': 'go', '.css': 'css', '.sh': 'sh', '.ps1': 'ps1', '.psm1': 'ps1', '.lua': 'lua', '.toml': 'toml',
  '.glsl': 'glsl', '.hook': 'glsl', '.vert': 'glsl', '.frag': 'glsl', '.comp': 'glsl',
  '.c': 'c', '.h': 'c', '.m': 'c', '.mm': 'c', '.cpp': 'c', '.hpp': 'c', '.metal': 'c', '.hlsl': 'c', '.slang': 'c', '.jsonc': 'c',
};

/** A file's code in a form two versions can be compared by, or null for a kind not known here. */
export function codeOf(file, src, root = HERE) {
  src = src.replace(/\r\n/g, '\n');
  const ext = extname(file);
  if (/^\.[cm]?ts$/.test(ext)) return tree(src);
  if (/^\.[cm]?js$/.test(ext)) return tree(src, true);
  if (ext === '.svelte') return svelte(src, file, root);
  if (ext === '.astro') return astro(src);
  if (/^\.ya?ml$/.test(ext)) return yaml(src);
  const lang = BY_EXTENSION[ext] ?? (/^#!.*\b(ba|z)?sh\b/.test(src) ? 'sh' : null);
  return lang ? residue(src, lang) : null;
}

function main() {
  const [base, ...paths] = process.argv.slice(2);
  if (!base) {
    console.error('usage: node scripts/check-comments-only.mjs <base> [paths]');
    process.exit(2);
  }
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1e9 });
  const root = git('rev-parse', '--show-toplevel').trim();
  const commit = git('rev-parse', '--verify', `${base}^{commit}`).trim();
  const list = (s) => s.split('\0').filter(Boolean);
  // `:100644 100755 <sha> <sha> M`, then the path.
  const raw = list(git('diff', '--raw', '-z', '--no-renames', commit, '--', ...paths));
  const changed = [];
  for (let i = 0; i < raw.length; i += 2) {
    const [from, to, , , status] = raw[i].slice(1).split(' ');
    changed.push({ file: raw[i + 1], why: status !== 'M' ? { A: 'added', D: 'deleted' }[status] ?? 'changed its kind' : from !== to ? 'changed its mode' : null });
  }
  const untracked = list(git('ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ...paths));
  for (const file of untracked) changed.push({ file, why: 'added' });

  const differ = [];
  let same = 0;
  let prose = 0;
  for (const { file, why } of changed) {
    if (/\.mdx?$/.test(file)) {
      prose++;
      continue;
    }
    let reason = why;
    if (!reason) {
      try {
        if (!lstatSync(join(root, file)).isFile()) throw new Error('not a file');
        const [a, b] = [git('-C', root, 'show', `${commit}:${file}`), readFileSync(join(root, file), 'utf8')].map((s) =>
          codeOf(file, s, root),
        );
        if (a === null) reason = 'a kind of file this cannot compare';
        else if (a !== b) reason = `code differs${where(a, b)}`;
      } catch (e) {
        reason = `cannot be compared: ${squeeze(String(e.message)).slice(0, 160)}`;
      }
    }
    if (reason) differ.push(`${file}: ${reason}`);
    else same++;
  }
  if (differ.length) console.log(differ.join('\n') + '\n');
  console.log(
    `${same} file(s) changed in comments only, ${differ.length} otherwise${prose ? `; ${prose} Markdown file(s) not compared` : ''}.`,
  );
  process.exit(differ.length ? 1 : 0);
}

/** The first line that differs, for finding it. */
function where(a, b) {
  const [x, y] = [a.split('\n'), b.split('\n')];
  const at = x.findIndex((l, i) => l !== y[i]);
  const show = (l) => JSON.stringify((l ?? '').slice(0, 80));
  return x.length < 2 || at < 0 ? '' : `, first at ${show(x[at])} → ${show(y[at])}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
