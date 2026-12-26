#!/usr/bin/env node
// Holds the documents to one another and to the tree.
//
//   node scripts/check-docs.mjs [root]
//
// - A relative link, and its #anchor, in a tracked Markdown file resolves.
// - A cited number exists: "KNOWN-ISSUES 12", "ROADMAP 21", "V2-7", in any tracked text file.
// - A heading or a bold lead-in quoted right after a document's name (`x.md, "Title"`) is in it.
// - Every `paths:` glob of .claude/rules matches a tracked file: a dead one never loads its rules.
// - CLAUDE.md and .claude/rules stay under a size: they are sent with the requests they cover.
//
// Only tracked files count, so a file that exists on one machine does not hide a broken link.
// The three READMEs' shared structure is readme-check.mjs's.

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..'));

/** Bytes. Lower an entry when its file gets shorter, and drop it under DEFAULT_CEILING. */
const DEFAULT_CEILING = 15_000;
const CEILINGS = {
  'CLAUDE.md': 34_093,
  '.claude/rules/build-and-release.md': 17_307,
  '.claude/rules/casting.md': 23_755,
  '.claude/rules/mpv-playback.md': 27_203,
  '.claude/rules/sources-and-privacy.md': 20_033,
  // Loaded with every file of version 2, or every component: kept well under the default.
  '.claude/rules/ui-surfaces.md': 5_000,
  '.claude/rules/v2-host.md': 5_000,
  '.claude/rules/v2-style.md': 6_500,
  '.claude/rules/v2-plugins.md': 39_309,
  '.claude/rules/window.md': 19_858,
};

/** Quotes known to lead nowhere, by the file they are in. Remove an entry with its correction. */
const PENDING = {
  'src-skathi/README.md': ['The corners are concentric'],
  'docs/ROADMAP-v2.md': ['The cutover', 'A second launch…'],
  'src-skathi/src/cast/convert.rs': ['Converting for the television'],
};

const KNOWN = 'src-skathi/KNOWN-ISSUES.md';
const ROADMAP = 'docs/ROADMAP.md';
const ROADMAP_V2 = 'docs/ROADMAP-v2.md';

/** Generated, or written elsewhere and kept as it came. */
const NOT_OURS = /(^|\/)THIRD-PARTY-NOTICES\.md$|^vendor\/[^/]+\//;
const BINARY = /\.(avif|webp|jpe?g|png|gif|ico|icns|tiff?|woff2?|ttf|mp4|bin|sig|torrent|lock)$/;
/** This check's own examples of broken references. */
const SELF = /^scripts\/check-docs(\.test)?\.mjs$/;

const problems = [];
const fail = (file, text, at, msg) =>
  problems.push(`${file}${at == null ? '' : `:${text.slice(0, at).split('\n').length}`}: ${msg}`);

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 })
  .split('\0')
  .filter(Boolean);
const files = new Set(tracked);
const folders = new Set(['.']);
for (const f of tracked) for (let d = dirname(f); d !== '.'; d = dirname(d)) folders.add(d);

const texts = new Map();
/** A tracked file's text, or '' for one that is gone from the working tree or is not text. */
function read(file) {
  if (!texts.has(file)) {
    let text = '';
    try {
      if (statSync(join(ROOT, file)).size < 3e6) text = readFileSync(join(ROOT, file), 'utf8');
    } catch {}
    texts.set(file, text.includes('\0') ? '' : text);
  }
  return texts.get(file);
}

const blank = (s) => s.replace(/[^\n]/g, ' ');

/** Markdown with its code blanked out, every offset kept. */
function prose(text) {
  return text
    .replace(/^([ \t>]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\2[`~]*[ \t]*$|(?![\s\S]))/gm, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(?<!`)(`+)(?!`)((?:(?!\n\s*\n)[\s\S])*?[^`])\1(?!`)/g, blank);
}

/** GitHub's heading anchor: lower-cased, punctuation dropped, spaces to hyphens. */
const slug = (heading) =>
  heading
    .replace(/<[^>]+>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/ /g, '-');

function headings(file) {
  const text = read(file);
  const visible = prose(text).split('\n');
  return text.split('\n').flatMap((line, i) => {
    if (!visible[i].trim()) return [];
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line) ?? /<h[1-6][^>]*>(.*?)<\/h[1-6]>/.exec(line);
    return m ? [m[1]] : [];
  });
}

const anchorsOf = new Map();
function anchors(file) {
  if (!anchorsOf.has(file)) {
    const seen = new Map();
    const out = new Set();
    for (const h of headings(file)) {
      const base = slug(h);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      out.add(n ? `${base}-${n}` : base);
    }
    for (const m of prose(read(file)).matchAll(/\b(?:id|name)="([^"]+)"/g)) out.add(m[1].toLowerCase());
    anchorsOf.set(file, out);
  }
  return anchorsOf.get(file);
}

// ---- links ---------------------------------------------------------------------------------------

const markdown = tracked.filter((f) => f.endsWith('.md') && !NOT_OURS.test(f));
let links = 0;
for (const file of markdown) {
  const text = read(file);
  const body = prose(text);
  const found = [
    ...body.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g),
    ...body.matchAll(/^ {0,3}\[[^\]^][^\]]*\]:\s+<?([^\s>]+)>?/gm),
    ...body.matchAll(/\b(?:href|src)="([^"]+)"/g),
  ];
  for (const m of found) {
    // An address, or a path from the root of a site.
    if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(m[1])) continue;
    links++;
    // Out of the repository and into GitHub's own pages, as GitHub resolves it.
    if (/^(\.\.\/)+(issues|pulls|releases|discussions)\b/.test(m[1])) continue;
    const [path, hash] = m[1].split('#').map(decodeURIComponent);
    const target = path ? posix.normalize(posix.join(dirname(file), path)).replace(/\/$/, '') : file;
    if (!files.has(target) && !folders.has(target)) fail(file, text, m.index, `links to a missing file: ${m[1]}`);
    else if (hash && target.endsWith('.md') && !anchors(target).has(hash.toLowerCase()))
      fail(file, text, m.index, `links to #${hash}, which no heading of ${target} produces`);
  }
}

// ---- cited numbers and quoted headings -------------------------------------------------------------

const span = (a, b) => Array.from({ length: Math.max(b - a, 0) + 1 }, (_, i) => a + i);
const numbers = (file, ...patterns) =>
  new Set(patterns.flatMap((p) => [...read(file).matchAll(p)].map((m) => Number(m[1]))));
const defined = {
  // One heading may hold several: "## 10–13. …".
  [KNOWN]: new Set(
    [...read(KNOWN).matchAll(/^## (\d+)(?:[–-](\d+))?\./gm)].flatMap(([, a, b]) => span(+a, +(b ?? a))),
  ),
  [ROADMAP]: numbers(ROADMAP, /^\| (\d+) \|/gm, /^### (\d+)\./gm),
  [ROADMAP_V2]: numbers(ROADMAP_V2, /^### V2-(\d+)\./gm),
};

/** What can stand between two words of prose: a line break with the next line's comment marker. */
const S = String.raw`(?:[ \t]*\r?\n[ \t]*(?:\/\/[\/!]?|#+|\*|--|>)?[ \t]*|[ \t]+)`;
const NAME = String.raw`(?:\.md)?\x60?(?:\]\([^)\s]*\))?`;
const NUMBERED = new RegExp(
  String.raw`\b(KNOWN-ISSUES|ROADMAP)${NAME},?${S}(?:entr(?:y|ies)${S})?(\d{1,3}(?!\d)(?:(?:,|–|-|${S}and)${S}?\d{1,3}(?![\d.]|${S}?%))*)`,
  'g',
);
const QUOTED = new RegExp(
  String.raw`([\w./-]+\.md|\bKNOWN-ISSUES|\bROADMAP(?:-v2)?)\x60?(?:\]\([^)\s]*\))?(?:${S}V2-\d+)?(?:,${S}|${S}\()\\?"([^"\\]{3,120}?)\\?"`,
  'g',
);

/** Words alone, so that a wrapped or marked-up heading is still the one that was quoted. */
const words = (s) =>
  s
    .replace(/\n[ \t]*(?:\/\/[/!]?|#+|\*|--|>)?/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();

const titlesOf = new Map();
function titles(file) {
  if (!titlesOf.has(file)) {
    const bold = [...read(file).matchAll(/\*\*((?:(?!\n\s*\n)[\s\S])+?)\*\*/g)].map((m) => m[1]);
    titlesOf.set(file, [...headings(file), ...bold].map(words));
  }
  return titlesOf.get(file);
}

/** The tracked files a cited name may mean: beside the citing file, or any whose path ends in it. */
function named(from, name) {
  if (name === 'KNOWN-ISSUES') return [KNOWN];
  if (name === 'ROADMAP') return [ROADMAP];
  if (name === 'ROADMAP-v2') return [ROADMAP_V2];
  const beside = posix.normalize(posix.join(dirname(from), name));
  if (files.has(beside)) return [beside];
  if (files.has(name)) return [name];
  const tail = name.replace(/^(\.\.?\/)+/, '');
  return markdown.filter((f) => f === tail || f.endsWith(`/${tail}`));
}

let cited = 0;
for (const file of tracked) {
  if (BINARY.test(file) || NOT_OURS.test(file) || SELF.test(file)) continue;
  const text = read(file);
  if (/KNOWN-ISSUES|ROADMAP/.test(text)) {
    for (const m of text.matchAll(NUMBERED)) {
      const doc = m[1] === 'ROADMAP' ? ROADMAP : KNOWN;
      const list = [...m[2].matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?/g)].flatMap(([, a, b]) =>
        b && +b < +a ? [+a, +b] : span(+a, +(b ?? a)),
      );
      for (const n of list) {
        cited++;
        if (!defined[doc].has(n)) fail(file, text, m.index, `cites ${m[1]} ${n}, which ${doc} does not have`);
      }
    }
  }
  if (text.includes('V2-')) {
    for (const m of text.matchAll(/(?<![\w-])V2-(\d{1,3})(?!\d)/g)) {
      cited++;
      if (!defined[ROADMAP_V2].has(+m[1])) fail(file, text, m.index, `cites ${m[0]}, which ${ROADMAP_V2} does not have`);
    }
  }
  if (/\.md|KNOWN-ISSUES|ROADMAP/.test(text)) {
    for (const m of text.matchAll(QUOTED)) {
      const docs = named(file, m[1]);
      // A file no folder here has: a document of another project, or a path a script makes.
      if (!docs.length || docs.every((d) => NOT_OURS.test(d))) continue;
      if (PENDING[file]?.includes(m[2])) continue;
      cited++;
      const want = words(m[2]);
      if (!docs.some((d) => titles(d).some((t) => t.includes(want))))
        fail(file, text, m.index, `quotes “${m[2].replace(/\s+/g, ' ')}”, which is no heading of ${docs.join(' or ')}`);
    }
  }
}

// ---- the rule files: globs and sizes ---------------------------------------------------------------

function globToRegExp(glob) {
  const body = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (c) => {
    if (c === '**/') return '(?:.*/)?';
    if (c === '**') return '.*';
    if (c === '*') return '[^/]*';
    if (c === '?') return '[^/]';
    return `\\${c}`;
  });
  return new RegExp(`^${body}$`);
}

/** `{a,b}/c` as `a/c` and `b/c`, so that a dead name does not hide behind a live one. */
function expand(glob) {
  const m = /^(.*?)\{([^{}]*)\}(.*)$/.exec(glob);
  return m ? m[2].split(',').flatMap((x) => expand(m[1] + x + m[3])) : [glob];
}

const rules = tracked.filter((f) => /^\.claude\/rules\/.*\.md$/.test(f));
let globs = 0;
for (const file of rules) {
  const text = read(file);
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  for (const m of front.matchAll(/^\s*-\s*["']?(.*?)["']?\s*$/gm)) {
    for (const glob of expand(m[1])) {
      globs++;
      const re = globToRegExp(glob);
      if (!tracked.some((f) => re.test(f))) fail(file, null, null, `the path "${glob}" matches no file`);
    }
  }
}
for (const file of ['CLAUDE.md', ...rules]) {
  if (!files.has(file)) continue;
  const size = Buffer.byteLength(read(file));
  const ceiling = CEILINGS[file] ?? DEFAULT_CEILING;
  if (size > ceiling)
    fail(file, null, null, `${size} bytes, over its ceiling of ${ceiling}: shorten it, or split it by what it covers`);
}

if (problems.length) {
  console.log(`${problems.join('\n')}\n\n${problems.length} problem(s).`);
  process.exit(1);
}
console.log(
  `docs: ${links} links, ${cited} cited numbers and headings and ${globs} rule paths resolve; ${rules.length + 1} sizes under their ceilings.`,
);
