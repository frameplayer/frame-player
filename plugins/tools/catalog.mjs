// The catalog's checks that need no network: an entry against its schema, a package read the way the
// player reads it (src-skathi/src/plugins/package.rs) and hashed the way it hashes it, the difference
// between two versions of an entry, and the index the site publishes. `check.mjs` runs them with the
// network for a pull request; the site and its tests import the pure parts.
//
// No dependencies: the published kit carries it as it is (`fp-plugin catalog`), and CI installs nothing
// to run untrusted packages through.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import { MIN_CONTRAST, SHEET, accentOf, contrast, iconOf } from './icon.mjs';
import { isReserved } from './index-file.mjs';
import { screenshotProblem } from './screenshot.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const SCHEMA = JSON.parse(readFileSync(join(here, '..', 'schema', 'entry.schema.json'), 'utf8'));

/** The package limits of `package.rs`, which the kit's `lib/build.mjs` repeats. */
export const MAX_PACKAGE = 16 * 1024 * 1024;
const MAX_ENTRIES = 512;
const MAX_MANIFEST = 64 * 1024;
const MAX_SCRIPT = 4 * 1024 * 1024;
const MAX_LOCALE = 256 * 1024;
// `package.rs`: at most this many languages, texts in one, UTF-8 bytes in a key, characters in a text.
const MAX_LOCALES = 32;
const MAX_LOCALE_KEYS = 2000;
const MAX_LOCALE_KEY_BYTES = 100;
const MAX_LOCALE_TEXT = 2000;

// ---- The schema ----

/**
 * What is wrong with `value` against `schema`, as lines: the part of JSON Schema the entry's schema
 * uses (type, required, properties, additionalProperties, propertyNames, maxProperties, enum, pattern,
 * lengths, bounds, items), and
 * nothing else, so that the schema cannot quietly say more than is checked.
 */
export function schemaProblems(value, schema = SCHEMA, at = 'entry') {
  const out = [];
  const known = new Set(['$schema', '$id', 'title', 'description', 'type', 'required', 'properties', 'additionalProperties', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'items', 'minItems', 'maxItems', 'maxProperties', 'propertyNames']);
  for (const key of Object.keys(schema)) if (!known.has(key)) throw new Error(`the schema uses ${key}, which this checker does not know`);
  const type = schema.type;
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value;
  if (type && !(type === kind || (type === 'number' && kind === 'integer'))) return [`${at} is ${kind}, not ${type}`];
  if (schema.enum && !schema.enum.includes(value)) out.push(`${at} is ${JSON.stringify(value)}, not one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(`${at} (${JSON.stringify(value)}) is not of the form ${schema.pattern}`);
    if (schema.minLength !== undefined && [...value].length < schema.minLength) out.push(`${at} is shorter than ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) out.push(`${at} is longer than ${schema.maxLength} characters`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${at} is under ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${at} is over ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${at} has fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${at} has more than ${schema.maxItems} items`);
    if (new Set(value.map((v) => JSON.stringify(v))).size !== value.length) out.push(`${at} has an item twice`);
    if (schema.items) value.forEach((v, i) => out.push(...schemaProblems(v, schema.items, `${at}[${i}]`)));
  }
  if (kind === 'object') {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) out.push(`${at} has no ${key}`);
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) out.push(`${at} has more than ${schema.maxProperties} keys`);
    for (const [key, v] of Object.entries(value)) {
      if (schema.propertyNames) out.push(...schemaProblems(key, schema.propertyNames, `${at} key ${JSON.stringify(key)}`));
      const sub = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      if (sub) out.push(...schemaProblems(v, sub, `${at}.${key}`));
      else if (schema.additionalProperties === false) out.push(`${at} has ${key}, which an entry does not have`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') out.push(...schemaProblems(v, schema.additionalProperties, `${at}.${key}`));
    }
  }
  return out;
}

/** An entry read from its file: the schema, and the file's name is its id. */
export function entryProblems(entry, fileName) {
  const out = schemaProblems(entry);
  // An id the schema refused is said by the schema: a value that is not a string is never made into one.
  const id = typeof entry?.id === 'string' ? entry.id : null;
  if (id !== null && fileName !== undefined && fileName !== `${id}.json`) out.push(`the file of ${id} is ${id}.json, not ${fileName}`);
  if (id !== null && isReserved(id)) out.push(`the id ${id} is a name the site publishes in /plugins/ itself`);
  if (typeof entry?.package === 'string' && typeof entry?.repository === 'string' && !entry.package.startsWith(`${entry.repository}/releases/download/`)) {
    out.push('the package is not an asset of a release of the repository');
  }
  return out;
}

// ---- A package, as the player reads it ----

const u16 = (b, at) => b.readUInt16LE(at);
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const u32 = (b, at) => b.readUInt32LE(at);
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * The files of a zip by name, stored or deflated, as the player's reader takes them: each a
 * `read(limit)` that unpacks it, so a file the player never reads is never unpacked (`package.rs`
 * reads `plugin.json`, `main.js` and the locales, each with its own limit).
 */
export function unzip(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length > MAX_PACKAGE) throw new Error('the package is larger than 16 MiB');
  let end = -1;
  for (let at = buf.length - 22; at >= Math.max(0, buf.length - 22 - 65535); at--) {
    if (u32(buf, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('not a plugin package: no zip directory');
  const count = u16(buf, end + 10);
  if (count > MAX_ENTRIES) throw new Error(`the package has more than ${MAX_ENTRIES} files`);
  let at = u32(buf, end + 16);
  const files = new Map();
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    if (u32(buf, at) !== 0x02014b50) throw new Error("the package's list of files is broken");
    const flags = u16(buf, at + 8);
    const method = u16(buf, at + 10);
    const crc = u32(buf, at + 16);
    const packed = u32(buf, at + 20);
    const size = u32(buf, at + 24);
    const nameLen = u16(buf, at + 28);
    const extra = u16(buf, at + 30);
    const comment = u16(buf, at + 32);
    const attributes = u32(buf, at + 38);
    const local = u32(buf, at + 42);
    const raw = buf.subarray(at + 46, at + 46 + nameLen);
    // Refused, not mended: the player's reader refuses every name that is not UTF-8 (`package.rs`).
    let name;
    try {
      name = UTF8.decode(raw);
    } catch {
      throw new Error('a file name in the package is not UTF-8');
    }
    // The name the reader goes by when an extra field gives another (`package.rs` `other_name`).
    const other = otherName(buf.subarray(at + 46 + nameLen, at + 46 + nameLen + extra));
    if (other && !other.equals(raw)) throw new Error(`the package has a file with two names: ${JSON.stringify(name)}`);
    at += 46 + nameLen + extra + comment;
    const path = name.endsWith('/') ? name.slice(0, -1) : name;
    if (!path || /[\\:]/.test(name) || /[\x00-\x1f\x7f-\x9f]/.test(name) || path.split('/').some((p) => p === '' || p === '.' || p === '..')) {
      throw new Error(`the package has a file with an unsafe name: ${JSON.stringify(name)}`);
    }
    // Every name, a folder's too, the way the player counts them (`package.rs` `check_names`).
    if (seen.has(path.toLowerCase())) throw new Error(`the package has the file ${path} twice`);
    seen.add(path.toLowerCase());
    if (name.endsWith('/')) continue;
    if (u32(buf, local) !== 0x04034b50) throw new Error("the package's list of files is broken");
    const start = local + 30 + u16(buf, local + 26) + u16(buf, local + 28);
    const data = buf.subarray(start, start + packed);
    files.set(path, (limit) => {
      // The zip crate's `is_file`: a Unix mode in the high half that says symbolic link.
      if (((attributes >>> 16) & 0o120000) === 0o120000) throw new Error(`${path} is not a plain file`);
      // The zip crate asks for a password the player never gives (`package.rs` `by_name`).
      if (flags & 1) throw new Error(`${path} is encrypted`);
      if (method !== 0 && method !== 8) throw new Error(`${path} is packed in a way the player does not read`);
      let content;
      try {
        content = method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: limit + 1 });
      } catch (e) {
        if (e?.code === 'ERR_BUFFER_TOO_LARGE') throw new Error(`${path} is larger than ${limit / 1024} KiB`);
        throw e;
      }
      if (content.length > limit) throw new Error(`${path} is larger than ${limit / 1024} KiB`);
      if (content.length !== size) throw new Error(`${path} is not the size the package says`);
      // Checked by the zip crate at the file's end, so a wrong one fails the installation ("Invalid checksum").
      if (crc32(content) !== crc) throw new Error(`${path} does not match its checksum`);
      return content;
    });
  }
  return files;
}

/** Info-ZIP's Unicode Path extra field (0x7075): a version, a checksum, then the name. */
function otherName(extra) {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = u16(extra, at);
    const len = u16(extra, at + 2);
    if (at + 4 + len > extra.length) return null;
    if (id === 0x7075) return extra.subarray(at + 4 + 5, at + 4 + len);
    at += 4 + len;
  }
  return null;
}

/** `locales/<lang>.json` → `<lang>`, for a language name the player takes (`manifest.rs` `valid_language`). */
function localeOf(path) {
  const m = /^locales\/([a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\.json$/.exec(path);
  return m ? m[1] : null;
}

/**
 * The files of a package the player keeps (`plugin.json`, `main.js`, `locales/<lang>.json`), at the
 * archive's root or all under one folder, and the player's hash of them: SHA-256 over every file's
 * name, a zero byte, its length as 8 bytes little-endian and its bytes, in name order (`Package::hash`).
 */
export function readPackage(bytes) {
  const all = unzip(bytes);
  let root = '';
  if (!all.has('plugin.json')) {
    const under = [...new Set([...all.keys()].map((n) => /^([^/]+)\/plugin\.json$/.exec(n)?.[1]).filter(Boolean))];
    if (under.length !== 1) throw new Error('no plugin.json in the package');
    root = `${under[0]}/`;
  }
  const files = {};
  const take = (path, limit) => {
    const bytes = all.get(root + path)?.(limit);
    if (bytes) files[path] = bytes;
    return bytes;
  };
  const manifestBytes = take('plugin.json', MAX_MANIFEST);
  if (!manifestBytes) throw new Error('no plugin.json in the package');
  if (!take('main.js', MAX_SCRIPT)) throw new Error('no main.js in the package');
  const locales = [...all.keys()].filter((name) => name.startsWith(root) && localeOf(name.slice(root.length)));
  if (locales.length > MAX_LOCALES) throw new Error(`more than ${MAX_LOCALES} languages`);
  for (const name of locales) {
    const path = name.slice(root.length);
    const bytes = take(path, MAX_LOCALE);
    // `package.rs` `parse_texts`: a locale the player cannot read refuses the whole package.
    const words = playerJson(bytes, path);
    if (!words || typeof words !== 'object' || Array.isArray(words) || Object.values(words).some((v) => typeof v !== 'string')) {
      throw new Error(`${path} is not one flat table of texts`);
    }
    // Its limits as well, which a `--no-rebuild` run would otherwise leave to the player: a key in
    // UTF-8 bytes (`str::len`), a text in characters (`chars().count()`, a code point each).
    if (Object.keys(words).length > MAX_LOCALE_KEYS) throw new Error(`${path}: more than ${MAX_LOCALE_KEYS} texts`);
    const long = Object.entries(words).find(([k, v]) => Buffer.byteLength(k, 'utf8') > MAX_LOCALE_KEY_BYTES || [...v].length > MAX_LOCALE_TEXT);
    if (long) throw new Error(`${path}: "${long[0]}" is too long`);
  }
  const manifest = playerJson(manifestBytes, 'plugin.json');
  return { manifest, files, hash: `sha256:${contentHash(files)}` };
}

/**
 * JSON as serde_json reads it into a `String`: UTF-8 bytes, and no escape that leaves half of a
 * surrogate pair (`"\ud800"`). JavaScript takes both — invalid bytes become U+FFFD and a lone half
 * stays a lone half that `cardOf` then drops — so without this the catalog would list a package the
 * player refuses to install. A pair (an emoji written as two escapes) is one character and fine. Every
 * key and value is held to it, including fields the player ignores: stricter there, never looser.
 */
function playerJson(bytes, path) {
  let text;
  try {
    text = UTF8.decode(bytes);
  } catch {
    throw new Error(`${path} is not UTF-8 text`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new Error(`${path} is not JSON: ${e.message}`);
  }
  const lone = (v) => {
    if (typeof v === 'string') return !v.isWellFormed();
    if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => !k.isWellFormed() || lone(x));
    return false;
  };
  if (lone(value)) throw new Error(`${path} has half of a surrogate pair, which the player refuses`);
  sameAsThePlayer(text, path);
  return value;
}

/**
 * JSON with every key kept as it is written, a key written twice included: `{ entries: [[key, node]] }`
 * for an object, `{ items }` for an array, the value itself otherwise. `JSON.parse` keeps the last of
 * two and never shows the first, where serde_json still reads both (below). Only for text that has
 * already parsed, so the grammar is not checked again.
 */
function written(text) {
  let at = 0;
  const space = () => {
    while (' \t\n\r'.includes(text[at]) && at < text.length) at++;
  };
  const node = () => {
    space();
    const c = text[at];
    if (c === '{' || c === '[') {
      at++;
      const out = c === '{' ? { entries: [] } : { items: [] };
      for (;;) {
        space();
        if (text[at] === '}' || text[at] === ']') {
          at++;
          return out;
        }
        if (text[at] === ',') {
          at++;
          continue;
        }
        if (out.items) {
          out.items.push(node());
          continue;
        }
        const key = node();
        space();
        at++; // ':'
        out.entries.push([key, node()]);
      }
    }
    const start = at;
    if (c === '"') {
      at++;
      while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
      at++;
    } else {
      while (at < text.length && !',]} \t\n\r'.includes(text[at])) at++;
    }
    return JSON.parse(text.slice(start, at));
  };
  return node();
}

/**
 * A key written twice, which `JSON.parse` resolves silently and the player does not. A locale is a
 * `BTreeMap<String, String>` there (`parse_texts`): every value is read into a `String`, then the
 * last one is kept, so `{"a":1,"a":"x"}` is refused and `{"a":"y","a":"x"}` reads as `"x"` — each
 * written value is held here to what the kept ones are, and the kept table stays the last-wins one
 * `JSON.parse` made. The manifest is a derived struct (`manifest.rs`), and serde refuses a field
 * written twice: refused here for any key at any depth, a field the player ignores included —
 * stricter there, never looser.
 */
function sameAsThePlayer(text, path) {
  const tree = written(text);
  if (path !== 'plugin.json') {
    for (const [, value] of tree.entries ?? []) {
      if (typeof value !== 'string') throw new Error(`${path} is not one flat table of texts`);
      if (!value.isWellFormed()) throw new Error(`${path} has half of a surrogate pair, which the player refuses`);
    }
    return;
  }
  // The first key written twice, at any depth, or undefined.
  const twice = (v) => {
    const inner = (v?.items ?? v?.entries?.map(([, x]) => x) ?? []).map(twice).find((k) => k !== undefined);
    const keys = v?.entries?.map(([k]) => k) ?? [];
    return keys.find((k, i) => keys.indexOf(k) !== i) ?? inner;
  };
  const key = twice(tree);
  if (key !== undefined) throw new Error(`plugin.json writes "${key}" twice, which the player refuses`);
}

export function contentHash(files) {
  const hash = createHash('sha256');
  for (const name of Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(files[name].length));
    hash.update(name).update(Buffer.from([0])).update(length).update(files[name]);
  }
  return hash.digest('hex');
}

/** Where the entry and the package's own manifest disagree. */
export function manifestProblems(entry, manifest, files = {}) {
  const out = [];
  const permissions = (manifest.permissions ?? []).map((p) => (typeof p === 'string' ? p : p?.name));
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (manifest.id !== entry.id) out.push(`the package is ${manifest.id}, the entry ${entry.id}`);
  if (manifest.version !== entry.version) out.push(`the package is version ${manifest.version}, the entry ${entry.version}`);
  if ((manifest.api ?? 1) !== entry.api) out.push(`the package is for API ${manifest.api}, the entry says ${entry.api}`);
  if (!same(manifest.hosts ?? [], entry.hosts)) out.push(`the package's hosts are ${JSON.stringify(manifest.hosts ?? [])}, the entry's ${JSON.stringify(entry.hosts)}`);
  if (!same(manifest.mediaHosts ?? [], entry.mediaHosts ?? [])) out.push(`the package's mediaHosts are ${JSON.stringify(manifest.mediaHosts ?? [])}, the entry's ${JSON.stringify(entry.mediaHosts ?? [])}`);
  if (!!manifest.userHosts !== entry.userHosts) out.push(`the package's userHosts is ${!!manifest.userHosts}, the entry's ${entry.userHosts}`);
  if (!same(permissions, entry.permissions)) out.push(`the package asks for ${JSON.stringify(permissions)}, the entry lists ${JSON.stringify(entry.permissions)}`);
  if (typeof manifest.glyph === 'string' && manifest.glyph !== '' && !validGlyph(manifest.glyph)) out.push('the player refuses the package: its glyph is not path data from a moveto with plain spaces, up to 2048 characters');
  // The player reads a bad one as none; here its author hears of it.
  const said = (key) => manifest[key] !== undefined && manifest[key] !== '';
  if (said('icon') && !iconOf(manifest.icon).bytes) out.push(`the player would not draw the package's icon, which ${iconOf(manifest.icon).problem}`);
  const accent = accentOf(manifest.accent);
  if (said('accent') && !accent) out.push('the player would draw no accent: the package has one that is not `#` and six hex digits');
  // The player takes such a package: a person may install what they like, and the catalog lists what can be seen.
  if (accent && contrast(accent, SHEET) < MIN_CONTRAST) out.push(`the accent ${accent} is hard to see on the player's sheet: its contrast with ${SHEET} is ${Math.floor(contrast(accent, SHEET) * 100) / 100}, under ${MIN_CONTRAST}`);
  // The card the player shows before anything is downloaded is these fields: they are the package's own.
  const card = cardOf(manifest, files);
  // A map by language is the same whatever order its languages are written in.
  const canon = (v) => JSON.stringify(v && typeof v === 'object' ? Object.keys(v).sort().map((k) => [k, v[k]]) : v);
  for (const key of CARD) {
    if (canon(card[key]) !== canon(entry[key])) {
      out.push(`\`${key}\` is not the package's: it is ${card[key] === undefined ? 'absent there' : JSON.stringify(card[key])} (\`check.mjs --fill\` writes it)`);
    }
  }
  return out;
}

/** The fields of an entry taken from its package's words, which the first question of a link shows. */
export const CARD = ['name', 'names', 'description', 'author', 'glyph', 'icon', 'accent'];

const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** The picture beside the entry, `plugins/icons/<id>.png` (`bytes`, or null when there is none), against the entry. */
export function pictureProblems(entry, bytes) {
  const name = `icons/${entry.id}.png`;
  if (entry.icon === undefined) return bytes ? [`${name} is there and the entry names no \`icon\`: \`check.mjs --fill\` takes it out`] : [];
  if (!bytes) return [`the entry has an \`icon\` and ${name} is not there (\`check.mjs --fill\` writes it)`];
  return sha256(bytes) === entry.icon ? [] : [`${name} is not the package's icon: it hashes to ${sha256(bytes)}, the entry says ${entry.icon} (\`check.mjs --fill\` writes it)`];
}

/**
 * The screenshots beside the entry, `plugins/screenshots/<id>/`, against the entry: `files` by name. Each is
 * named there once and is a picture the site can show; what the entry does not name is nobody's.
 */
export function screenshotProblems(entry, files) {
  const named = (entry.screenshots ?? []).map((s) => s.file);
  const at = (file) => `screenshots/${entry.id}/${file}`;
  const out = [];
  for (const file of new Set(named)) {
    if (named.indexOf(file) !== named.lastIndexOf(file)) out.push(`the entry names ${at(file)} twice`);
    const problem = files[file] ? screenshotProblem(file, files[file]) : 'is not there';
    if (problem) out.push(`${at(file)} ${problem}`);
  }
  // The site serves each under its name without the ending.
  const stems = [...new Set(named)].map((f) => f.slice(0, f.lastIndexOf('.')));
  for (const stem of new Set(stems.filter((s, i) => stems.indexOf(s) !== i))) out.push(`two screenshots are called ${stem}`);
  for (const file of Object.keys(files).sort()) if (!named.includes(file)) out.push(`${at(file)} is there and the entry does not name it`);
  return out;
}

/** A manifest's glyph as the player takes it: path data from a moveto, plain spaces only, up to 2048 characters (`manifest.rs` `valid_glyph`). */
const GLYPH = /^ *[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE., +-]*$/;
const validGlyph = (d) => typeof d === 'string' && d.length <= 2048 && GLYPH.test(d);
/** `film.ts` `cleanLine`, character for character: what the player shows of one line, cut by code point. */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;
const line = (v, max) => {
  if (typeof v !== 'string') return '';
  const text = v.slice(0, max * 4).replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, max).join('').replace(/\p{Cs}/gu, '');
};

/**
 * What a package says of itself in each of its languages, as the player reads it (`words.ts`): a text of
 * the manifest is a key of the package's locales or the words themselves, `manifest.name` and
 * `manifest.description` in a locale win, and English stands for a language that lacks one. `names`
 * and `description` are by language, a language listed only where its words differ from English.
 */
export function cardOf(manifest, files = {}) {
  const locales = {};
  for (const [path, bytes] of Object.entries(files)) {
    const lang = localeOf(path);
    if (!lang) continue;
    try {
      const words = JSON.parse(Buffer.from(bytes).toString('utf8'));
      if (words && typeof words === 'object' && !Array.isArray(words)) locales[lang] = words;
    } catch {
      // `readPackage` refuses a locale that does not parse, as the player does; here it has no words.
    }
  }
  const own = (o, k) => (o && typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k) && typeof o[k] === 'string' ? o[k] : undefined);
  // `words.ts`: `manifest.name` is looked up in the language and English only; a key the manifest
  // names is looked up there, then in whatever language has it (`stringsOf`).
  const merged = (order) => {
    const out = {};
    for (const l of order) {
      if (!Object.hasOwn(locales, l)) continue;
      // Defined, not assigned: a key called `__proto__` is a key like another.
      for (const [k, v] of Object.entries(locales[l])) Object.defineProperty(out, k, { value: v, enumerable: true, configurable: true, writable: true });
    }
    return out;
  };
  const others = Object.keys(locales).sort().reverse();
  const word = (lang, key, text, max) => {
    const known = merged(['en', lang]);
    const strings = merged([...others.filter((l) => l !== 'en' && l !== lang), 'en', lang]);
    return line(own(known, key) ?? own(strings, text) ?? text ?? '', max);
  };
  const byLanguage = (key, text, max) => {
    const en = word('en', key, text, max);
    const out = en ? { en } : {};
    for (const lang of Object.keys(locales).sort()) {
      const w = word(lang, key, text, max);
      if (lang !== 'en' && w && w !== en) out[lang] = w;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const names = byLanguage('manifest.name', manifest.name, 60);
  const description = byLanguage('manifest.description', manifest.description, 300);
  const author = line(manifest.author, 80) || undefined;
  const glyph = validGlyph(manifest.glyph) ? manifest.glyph : undefined;
  const { bytes: icon } = iconOf(manifest.icon);
  return {
    name: names?.en || manifest.id,
    names: names && Object.keys(names).length > 1 ? names : undefined,
    description,
    author,
    glyph,
    // The entry says the picture's hash; the picture itself is a file beside it (`pictureProblems`).
    icon: icon && sha256(icon),
    accent: accentOf(manifest.accent) ?? undefined,
  };
}

// ---- What a reviewer reads ----

/** The consent sheet's lines in English, for a pull request's comment (`permissions.ts` says them in the player). */
export const PERMISSION_WORDS = {
  net: 'Connects to the servers listed under hosts',
  storage: 'Keeps its own settings on this computer',
  'storage.synced': 'Marks some settings as shared between the viewer’s devices (for now they stay on this computer)',
  secrets: 'Keeps a password or a sign-in token in the system’s keychain',
  'player.open': 'Starts playback when the viewer presses its buttons',
  playback: 'Knows which of its own films the viewer watches and how far',
  'catalog.open': 'Opens titles in the player’s catalog when the viewer presses its buttons',
  toast: 'Shows short notices',
  image: 'Works on pictures it has loaded',
  browser: 'Opens web pages in the viewer’s browser when the viewer presses its buttons',
};

/** A value as text without asking it to say itself: `{"toString":0}` is shown as JSON, not called. */
const shown = (v) => (typeof v === 'string' ? v : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v));
/** Contributor text as a code span on one line: nothing in it is the comment's own markup. */
const code = (s) => `\`${shown(s).replace(/[`\r\n]/g, ' ')}\``;
const list = (items) => (items.length ? items.map(code).join(', ') : 'none');
/**
 * One of the check's own sentences, which quote contributor text: one line, and no link, image, HTML,
 * emphasis or mention can come of what they quote. Its own code spans are kept.
 */
const sentence = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/[\\<>[\]*_~|]/g, '\\$&').replace(/@/g, '@\u200b');

/** What changes for viewers between the listed entry (`was`, or null for a new one) and the proposed one. */
export function entryChange(was, now) {
  const media = (e) => e?.mediaHosts ?? [];
  if (!was) return { added: { hosts: now.hosts, mediaHosts: media(now), permissions: now.permissions }, removed: { hosts: [], mediaHosts: [], permissions: [] }, userHosts: now.userHosts };
  const minus = (a, b) => a.filter((x) => !b.includes(x));
  return {
    added: { hosts: minus(now.hosts, was.hosts), mediaHosts: minus(media(now), media(was)), permissions: minus(now.permissions, was.permissions) },
    removed: { hosts: minus(was.hosts, now.hosts), mediaHosts: minus(media(was), media(now)), permissions: minus(was.permissions, now.permissions) },
    userHosts: now.userHosts && !was.userHosts,
  };
}

/** An object whose lists the comment's details read are lists. */
const shaped = (e) => !!e && typeof e === 'object' && !Array.isArray(e) && ['maintainers', 'hosts', 'permissions'].every((k) => Array.isArray(e[k])) && (e.mediaHosts === undefined || Array.isArray(e.mediaHosts));

/** The pull request's comment for one entry, in Markdown. `text` is GitHub's: everything from the entry is code-quoted. */
export function commentFor({ entry, was, problems, notes }) {
  const lines = [`### ${code(entry?.id ?? '?')} ${code(entry?.version ?? '?')} — ${problems.length ? '❌ not in order' : '✅ in order'}`, ''];
  for (const p of problems) lines.push(`- ❌ ${sentence(p)}`);
  for (const n of notes) lines.push(`- ${sentence(n)}`);
  // An entry not of the shape the details read (`maintainers` a string, no object at all) has only its
  // problems said: the schema's own say what is wrong with it, where a stack trace would say nothing.
  if (!shaped(entry) || (was && !shaped(was))) return lines.join('\n');
  lines.push('', `**Category:** ${code(entry.category)}  **Licence:** ${code(entry.license)}  **Maintainers:** ${list(entry.maintainers)}`);
  lines.push('', `**What the source is, as the author says:** ${code(entry.content)}`);
  if (entry.icon !== undefined || entry.accent !== undefined) {
    const changed = (key) => (was && was[key] !== entry[key] ? ' (changed)' : '');
    const look = [];
    if (entry.icon !== undefined) look.push(`\`icons/${shown(entry.id).replace(/[`\r\n]/g, ' ')}.png\`${changed('icon')}`);
    if (entry.accent !== undefined) look.push(`accent ${code(entry.accent)}${changed('accent')}`);
    lines.push('', `**Its look:** ${look.join(', ')}. If it shows a service's logo or name, the pull request says whose it is and what allows it (plugins/README.md, "Whose logo it is").`);
  }
  if (Array.isArray(entry.screenshots)) {
    lines.push('', `**Screenshots:** ${list(entry.screenshots.map((s) => s?.file))}. The pull request shows the pictures: they are of this plugin, and what they show is the viewer's to watch (plugins/README.md, "Screenshots").`);
  }
  lines.push('', '**What the consent sheet will say:**', '');
  for (const p of entry.permissions) lines.push(`- ${typeof p === 'string' && Object.hasOwn(PERMISSION_WORDS, p) ? PERMISSION_WORDS[p] : 'Unknown'} (${code(p)})`);
  if (entry.userHosts) lines.push('- Connects to an address the viewer gives it, their home network included (each asked about separately)');
  lines.push(`- Hosts: ${list(entry.hosts)}`);
  if (entry.mediaHosts?.length) lines.push(`- Plays video and shows pictures from (for the player; gives its code no access): ${list(entry.mediaHosts)}`);
  const change = entryChange(was, entry);
  if (was) {
    lines.push('', `**Against the listed ${code(was.version)}:**`, '');
    lines.push(`- Hosts added: ${list(change.added.hosts)}; removed: ${list(change.removed.hosts)}`);
    if (change.added.mediaHosts.length || change.removed.mediaHosts.length) lines.push(`- Media hosts added: ${list(change.added.mediaHosts)}; removed: ${list(change.removed.mediaHosts)}`);
    lines.push(`- Permissions added: ${list(change.added.permissions)}; removed: ${list(change.removed.permissions)}`);
    if (change.userHosts) lines.push('- ⚠️ Now asks for addresses the viewer gives');
    // A host its code could fetch from before is no wider as one the player alone loads from.
    if (change.added.hosts.length || change.added.mediaHosts.some((h) => !was.hosts.includes(h)) || change.added.permissions.length || change.userHosts) lines.push('- ⚠️ It asks for more than the listed version: read the whole difference.');
    if (was.repository === entry.repository && typeof was.tag === 'string' && typeof entry.tag === 'string') lines.push(`- The source between the two: ${entry.repository}/compare/${encodeURIComponent(was.tag)}...${encodeURIComponent(entry.tag)}`);
  }
  if (entry.contents && typeof entry.contents === 'object') {
    // Last: a long comment is cut at its end, and what the plugin may do matters more.
    lines.push('', '**What the source is, in other languages (for its page):**', '');
    for (const [lang, words] of Object.entries(entry.contents)) lines.push(`- ${code(lang)}: ${code(words)}`);
  }
  return lines.join('\n');
}

// ---- The index ----

export { SEQUENCE_FLOOR, indexOf, revisionsOf, sequenceOf } from './index-file.mjs';
