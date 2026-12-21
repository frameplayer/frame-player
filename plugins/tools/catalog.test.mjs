// bun test ./plugins/tools/
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { test } from 'node:test';

import { pack } from '../../src-skathi/plugin-kit/lib/build.mjs';
import * as kitIcon from '../../src-skathi/plugin-kit/lib/icon.mjs';
import { crc32, zip } from '../../src-skathi/plugin-kit/lib/zip.mjs';
import { PICTURES, png } from '../../src-skathi/plugin-kit/test/png.mjs';
import { SCHEMA, SEQUENCE_FLOOR, cardOf, commentFor, entryChange, entryProblems, indexOf, manifestProblems, pictureProblems, readPackage, revisionsOf, schemaProblems, screenshotProblems, sequenceOf } from './catalog.mjs';
import { afterEdit } from './approval.mjs';
import * as icons from './icon.mjs';
import { isReserved, MAX_INDEX_BYTES } from './index-file.mjs';
import { MAX_SCREENSHOT, MAX_SCREENSHOTS, screenshotProblem } from './screenshot.mjs';
import { approvalOfText, changedIn, compareVersions, hasDependencies, issueFields, issueNames, listingOf, run, writePicture } from './check.mjs';

const manifest = { id: 'org.example.shelf', name: 'Shelf', version: '1.2.0', api: 1, author: 'Example Author', description: 'Films from a server at home.', hosts: ['api.example.com'], permissions: [{ name: 'net' }, { name: 'storage' }] };
const files = {
  'plugin.json': Buffer.from(JSON.stringify(manifest)),
  'main.js': Buffer.from('export default 1;\n'),
  'locales/ru.json': Buffer.from('{"manifest.name":"Полка"}'),
};
const entry = () => ({
  $schema: './schema/entry.schema.json',
  id: 'org.example.shelf',
  name: 'Shelf',
  names: { en: 'Shelf', ru: 'Полка' },
  description: { en: 'Films from a server at home.' },
  author: 'Example Author',
  summary: 'Plays films from a media server you run yourself.',
  category: 'own-server',
  content: 'A media server the viewer runs at home; the plugin ships no content of its own.',
  repository: 'https://github.com/example-author/shelf',
  license: 'MIT',
  maintainers: ['example-author'],
  listing: 12,
  version: '1.2.0',
  api: 1,
  tag: 'v1.2.0',
  commit: 'a'.repeat(40),
  package: 'https://github.com/example-author/shelf/releases/download/v1.2.0/org.example.shelf-1.2.0.fpplugin',
  size: 1234,
  hash: `sha256:${'b'.repeat(64)}`,
  hosts: ['api.example.com'],
  userHosts: false,
  permissions: ['net', 'storage'],
});

/** A zip made by hand, folders and all, deflated: `[name, bytes, { extra, attributes, flags, crc }?]` in order. */
function handZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data, { extra = Buffer.alloc(0), attributes = 0, flags = 0, crc = crc32(data) } = {}] of entries) {
    // A name is a string, or the bytes themselves for one that is not UTF-8.
    const n = Buffer.from(name);
    const folder = n.at(-1) === 0x2f;
    const packed = folder ? data : deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(flags, 6);
    head.writeUInt16LE(folder ? 0 : 8, 8);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    local.push(head, n, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(flags, 8);
    dir.writeUInt16LE(folder ? 0 : 8, 10);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt16LE(extra.length, 30);
    dir.writeUInt32LE(attributes, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, n, extra);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

test('a package is hashed as the player and the kit hash it', () => {
  const kit = pack({ manifest, files });
  assert.equal(readPackage(kit.bytes).hash, `sha256:${kit.hash}`);
  // Zipped by hand under one folder, deflated, with a file the player does not keep: the same files.
  const entries = [['shelf/', Buffer.alloc(0)], ...Object.entries(files).map(([n, b]) => [`shelf/${n}`, b]), ['shelf/README.md', Buffer.from('hi')]];
  assert.equal(readPackage(handZip(entries)).hash, `sha256:${kit.hash}`);
});

test('a package that leads out of itself, or has no plugin.json, is refused', () => {
  assert.throws(() => readPackage(zip({ '../plugin.json': files['plugin.json'], 'main.js': files['main.js'] })), /unsafe/);
  assert.throws(() => readPackage(zip({ 'main.js': files['main.js'] })), /no plugin.json/);
  assert.throws(() => readPackage(Buffer.from('not a zip')), /zip/);
  // A folder and a file of one name are one name twice, as the player counts them.
  assert.throws(() => readPackage(handZip([['x/', Buffer.alloc(0)], ['X', Buffer.from('hi')], ...Object.entries(files)])), /twice/);
});

test('a package is refused for what the player refuses in its list of files, and only that', () => {
  const unicodePath = (name) => {
    const field = Buffer.alloc(4 + 5 + name.length);
    field.writeUInt16LE(0x7075, 0);
    field.writeUInt16LE(5 + name.length, 2);
    field.write(name, 9);
    return field;
  };
  const all = Object.entries(files);
  // An extra field that names the file otherwise.
  assert.throws(() => readPackage(handZip([...all, ['notes.txt', Buffer.from('hi'), { extra: unicodePath('main.js') }]])), /two names/);
  assert.doesNotThrow(() => readPackage(handZip([...all, ['notes.txt', Buffer.from('hi'), { extra: unicodePath('notes.txt') }]])));
  // A symbolic link where the player reads a file; one it does not read is not looked at.
  const link = { attributes: (0o120777 << 16) >>> 0 };
  assert.throws(() => readPackage(handZip(all.map(([n, b]) => (n === 'main.js' ? [n, b, link] : [n, b])))), /not a plain file/);
  assert.doesNotThrow(() => readPackage(handZip([...all, ['link', Buffer.from('main.js'), link]])));
  // A large file the player never reads is never unpacked, so its size is no reason to refuse.
  assert.doesNotThrow(() => readPackage(handZip([...all, ['README.md', Buffer.alloc(5 * 1024 * 1024, 32)]])));
  assert.throws(() => readPackage(handZip([...all.filter(([n]) => n !== 'main.js'), ['main.js', Buffer.alloc(5 * 1024 * 1024, 32)]])), /main\.js is larger/);
  // A name the player refuses, of a file it would never read: not UTF-8, or with a control character
  // of either range (`char::is_control`). An ordinary one beside them is fine.
  assert.throws(() => readPackage(handZip([...all, [Buffer.from([0x6e, 0xff, 0x2e, 0x74]), Buffer.from('hi')]])), /not UTF-8/);
  for (const name of ['\u007fnotes.txt', 'notes\u0085.txt', 'notes\u0009.txt']) assert.throws(() => readPackage(handZip([...all, [name, Buffer.from('hi')]])), /unsafe name/, JSON.stringify(name));
  assert.doesNotThrow(() => readPackage(handZip([...all, ['notes – ü.txt', Buffer.from('hi')]])));
  // A file the player reads that is encrypted, or whose checksum is wrong: the zip crate refuses both.
  // One it never reads is not looked at.
  const only = (opts) => all.map(([n, b]) => (n === 'main.js' ? [n, b, opts] : [n, b]));
  assert.throws(() => readPackage(handZip(only({ flags: 1 }))), /main\.js is encrypted/);
  assert.throws(() => readPackage(handZip(only({ crc: 0 }))), /main\.js does not match its checksum/);
  assert.doesNotThrow(() => readPackage(handZip([...all, ['notes.txt', Buffer.from('hi'), { flags: 1, crc: 0 }]])));
});

test('a package is refused for JSON the player refuses: a lone surrogate, bytes not UTF-8, a locale not of texts', () => {
  const withFile = (name, text) => zip({ ...files, [name]: Buffer.from(text) });
  // Written as escapes, so JSON.parse takes them; serde_json does not.
  const lone = JSON.stringify(manifest).replace('"Example Author"', '"\\ud800x"');
  assert.throws(() => readPackage(withFile('plugin.json', lone)), /plugin\.json has half of a surrogate pair/);
  const loneKey = JSON.stringify(manifest).replace('"author"', '"\\udc00":"x","author"');
  assert.throws(() => readPackage(withFile('plugin.json', loneKey)), /half of a surrogate pair/);
  assert.throws(() => readPackage(withFile('locales/ru.json', '{"manifest.name":"\\udbff"}')), /locales\/ru\.json has half of a surrogate pair/);
  assert.throws(() => readPackage(withFile('locales/ru.json', '{"\\ud800":"x"}')), /half of a surrogate pair/);
  // Bytes that are not UTF-8: JavaScript would read U+FFFD, the player refuses.
  assert.throws(() => readPackage(zip({ ...files, 'locales/ru.json': Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]) })), /locales\/ru\.json is not UTF-8/);
  // A locale that does not parse, or is not one flat table of texts.
  assert.throws(() => readPackage(withFile('locales/ru.json', '{"a":')), /locales\/ru\.json is not JSON/);
  assert.throws(() => readPackage(withFile('locales/ru.json', '{"a":{"b":"c"}}')), /not one flat table of texts/);
  assert.throws(() => readPackage(withFile('locales/ru.json', '["a"]')), /not one flat table of texts/);
  // A key written twice: the player reads every value as text and keeps the last, JSON.parse only
  // ever sees the last.
  assert.throws(() => readPackage(withFile('locales/ru.json', '{"a":1,"a":"x"}')), /locales\/ru\.json is not one flat table of texts/);
  assert.throws(() => readPackage(withFile('locales/ru.json', '{ "a" : {"b":"c"} , "b":"y", "a" : "x" }')), /not one flat table of texts/);
  assert.throws(() => readPackage(withFile('locales/ru.json', '{"a":"\\ud800","a":"x"}')), /half of a surrogate pair/);
  assert.doesNotThrow(() => readPackage(withFile('locales/ru.json', '{"a":"1 \\" , : }","a":"x","b\\\\":""}')));
  // The manifest is a struct there, and serde refuses a field written twice, at any depth.
  assert.throws(() => readPackage(withFile('plugin.json', JSON.stringify(manifest).replace('"author"', '"id":"org.example.other","author"'))), /plugin\.json writes "id" twice/);
  const nested = { ...manifest, permissions: [{ name: 'net' }] };
  assert.throws(() => readPackage(withFile('plugin.json', JSON.stringify(nested).replace('{"name":"net"}', '{"name":"x","name":"net"}'))), /plugin\.json writes "name" twice/);
  // A byte-order mark: JavaScript's decoder drops it, serde_json refuses it.
  assert.throws(() => readPackage(withFile('locales/ru.json', '\ufeff{"a":"x"}')), /locales\/ru\.json is not JSON/);
  assert.throws(() => readPackage(withFile('plugin.json', `\ufeff${JSON.stringify(manifest)}`)), /plugin\.json is not JSON/);
  // A pair written as two escapes is one character, and an emoji as itself is fine.
  const pair = JSON.stringify(manifest).replace('"Example Author"', '"\\ud83c\\udfac Author"');
  assert.equal(readPackage(withFile('plugin.json', pair)).manifest.author, '🎬 Author');
  assert.doesNotThrow(() => readPackage(withFile('locales/ru.json', '{"manifest.name":"Полка 🎬"}')));
});

test('a locale is held to the player\'s limits: languages, texts, key bytes, text characters', () => {
  const withLocale = (text) => zip({ ...files, 'locales/ru.json': Buffer.from(JSON.stringify(text)) });
  // At the limit: 2000 texts, a key of 100 UTF-8 bytes, a text of 2000 characters (an emoji is one).
  const many = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`k${i}`, 'x']));
  assert.doesNotThrow(() => readPackage(withLocale(many)));
  assert.doesNotThrow(() => readPackage(withLocale({ ['я'.repeat(50)]: '🎬'.repeat(2000) })));
  // One past it.
  assert.throws(() => readPackage(withLocale({ ...many, extra: 'x' })), /locales\/ru\.json: more than 2000 texts/);
  assert.throws(() => readPackage(withLocale({ ['я'.repeat(50) + 'a']: 'x' })), /is too long/);
  assert.throws(() => readPackage(withLocale({ a: 'x'.repeat(2001) })), /locales\/ru\.json: "a" is too long/);
  // 32 languages, and a 33rd.
  const langs = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`locales/${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}.json`, Buffer.from('{}')]));
  assert.doesNotThrow(() => readPackage(zip({ ...files, ...langs(31) })));
  assert.throws(() => readPackage(zip({ ...files, ...langs(33) })), /more than 32 languages/);
});

test('the rebuild installs every kind of dependency an install brings', () => {
  assert.equal(hasDependencies(null), false);
  assert.equal(hasDependencies({ name: 'x', dependencies: {} }), false);
  for (const kind of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(hasDependencies({ [kind]: { lib: '1.0.0' } }), true, kind);
  }
});

test('an entry is held to its schema', () => {
  assert.deepEqual(entryProblems(entry(), 'org.example.shelf.json'), []);
  const bad = { ...entry(), category: 'anything', hash: 'b'.repeat(64), extra: 1, package: 'http://elsewhere.example.com/a.fpplugin' };
  const problems = entryProblems(bad, 'other.json');
  for (const word of ['category', 'hash', 'extra', 'package', 'other.json']) assert.ok(problems.some((p) => p.includes(word)), `${word}: ${problems.join('; ')}`);
  assert.ok(schemaProblems({ ...entry(), permissions: ['net', 'net'] }).some((p) => p.includes('twice')));
  // A key an object inherits is not a field of the schema.
  for (const key of ['constructor', '__proto__', 'toString']) {
    assert.ok(schemaProblems(JSON.parse(JSON.stringify(entry()).replace(/^\{/, `{"${key}":"x",`))).some((p) => p.includes(key)), key);
  }
  assert.ok(entryProblems({ ...entry(), package: 'https://github.com/someone-else/shelf/releases/download/v1/a.fpplugin' }).some((p) => p.includes('release of the repository')));
});

test('the entry says what the package asks for', () => {
  assert.deepEqual(manifestProblems(entry(), manifest, files), []);
  const more = { ...manifest, hosts: ['api.example.com', '*.example.net'], permissions: [{ name: 'net' }, { name: 'secrets' }] };
  assert.equal(manifestProblems(entry(), more, files).length, 2);
  assert.equal(manifestProblems(entry(), { ...manifest, version: '1.3.0' }, files).length, 1);
});

test("the card is the package's own words, in its languages", () => {
  assert.deepEqual(cardOf(manifest, files), { name: 'Shelf', names: { en: 'Shelf', ru: 'Полка' }, description: { en: 'Films from a server at home.' }, author: 'Example Author', glyph: undefined, icon: undefined, accent: undefined });
  // A text of the manifest may be a key of its locales; a language with the same words as English is left out.
  const keyed = { ...manifest, name: 'title', description: 'about', glyph: 'M4 4h16v16H4z' };
  const words = { 'locales/en.json': Buffer.from('{"title":"Shelf","about":"From home."}'), 'locales/de.json': Buffer.from('{"title":"Shelf","about":"Von zu Hause."}') };
  assert.deepEqual(cardOf(keyed, words), { name: 'Shelf', names: undefined, description: { en: 'From home.', de: 'Von zu Hause.' }, author: 'Example Author', glyph: 'M4 4h16v16H4z', icon: undefined, accent: undefined });
  // A key English lacks is taken from whatever language has it, as the player does (`stringsOf`).
  const elsewhere = { 'locales/en.json': Buffer.from('{}'), 'locales/de.json': Buffer.from('{"title":"Regal"}') };
  assert.equal(cardOf({ ...manifest, name: 'title' }, elsewhere).name, 'Regal');
  // A glyph that is not path data is not drawn, and is not listed.
  assert.equal(cardOf({ ...manifest, glyph: '<script>' }).glyph, undefined);
  // Nor one the player refuses, with the package: a tab, or no moveto first. Plain spaces are path data.
  assert.equal(cardOf({ ...manifest, glyph: '\tM0 0' }).glyph, undefined);
  assert.ok(manifestProblems(entry(), { ...manifest, glyph: '\tM0 0' }, files).some((p) => p.includes('glyph')));
  assert.ok(schemaProblems({ ...entry(), glyph: '\tM0 0' }).some((p) => p.includes('glyph')));
  assert.ok(schemaProblems({ ...entry(), glyph: 'L0 0' }).some((p) => p.includes('glyph')));
  assert.equal(cardOf({ ...manifest, glyph: '  M4 4h16' }).glyph, '  M4 4h16');
  // Cut by character as the player cuts it, so the card and the package say the same.
  assert.equal([...cardOf({ ...manifest, name: '🎬'.repeat(40) }).name].length, 40);
  assert.equal([...cardOf({ ...manifest, name: '🎬'.repeat(70) }).name].length, 60);
  // An entry whose words are not the package's is told so.
  assert.ok(manifestProblems({ ...entry(), author: 'Somebody Else' }, manifest, files).some((p) => p.includes('author')));
  assert.ok(schemaProblems({ ...entry(), names: { 'not a language': 'x' } }).length > 0);
});

const picture = png(128);
const sha = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const asData = (bytes) => `data:image/png;base64,${bytes.toString('base64')}`;
const looking = { ...manifest, icon: asData(picture), accent: '#22B8C9' };
const looked = () => ({ ...entry(), icon: sha(picture), accent: '#22b8c9' });

test("the icon's rule is the kit's, case by case", () => {
  for (const [what, bytes, says] of PICTURES) {
    const problem = icons.pngProblem(bytes);
    if (says) assert.match(String(problem), says, what);
    else assert.equal(problem, null, what);
    assert.equal(problem, kitIcon.pngProblem(bytes), what);
    assert.equal(!icons.iconOf(asData(bytes)).bytes, says !== null, what);
  }
  for (const key of ['MAX_ICON', 'SHEET', 'MIN_CONTRAST']) assert.equal(icons[key], kitIcon[key], key);
  for (const colour of ['#22B8C9', '#000000', '#1d1d23', '#ffffff', '#22b', 7]) assert.equal(icons.accentOf(colour), kitIcon.accentOf(colour));
  for (const colour of ['#22b8c9', '#000000', '#7a3cc8']) assert.equal(icons.contrast(colour, icons.SHEET), kitIcon.contrast(colour, kitIcon.SHEET));
  // In a manifest it is a PNG's data URL in standard, padded base64, and nothing near it.
  // A picture of 32768 bytes, whatever the runtime's deflate makes of the rest: not a multiple of three.
  const url = asData(PICTURES.find(([what]) => what === '32 KiB to the byte')[1]);
  assert.ok(url.endsWith('='), 'the case below needs padding');
  for (const bad of ['icon.png', url.replace('png', 'svg+xml'), url.replace(/=+$/, ''), `${url}\n`, `${url.slice(0, 40)} ${url.slice(40)}`, 'data:image/png;base64,', null, 7]) assert.ok(icons.iconOf(bad).problem, String(bad).slice(0, 40));
});

test("the entry's icon and accent are the package's, and the picture beside it is the icon", () => {
  assert.deepEqual(manifestProblems(looked(), looking, files), []);
  assert.deepEqual(schemaProblems(looked()), []);
  for (const bad of [{ icon: 'icon.png' }, { accent: '#22B8C9' }, { accent: 'teal' }]) assert.equal(schemaProblems({ ...entry(), ...bad }).length, 1);
  const said = (e, m, word) => manifestProblems(e, m, files).filter((p) => p.includes(word));
  // Left out of the entry, another than the package's, or in the entry alone.
  assert.equal(said(entry(), looking, '`icon`').length, 1);
  assert.equal(said(entry(), looking, '`accent`').length, 1);
  assert.equal(said({ ...looked(), icon: sha(png(64)) }, looking, '`icon`').length, 1);
  assert.equal(said(looked(), manifest, '`icon`').length, 1);
  // What the player would not draw.
  assert.equal(said(entry(), { ...manifest, icon: asData(png(128, 64)) }, 'icon, which is 128 by 64').length, 1);
  assert.equal(said(entry(), { ...manifest, icon: 'icon.png' }, "would not draw the package's icon").length, 1);
  assert.equal(said(entry(), { ...manifest, accent: 'teal' }, 'would draw no accent').length, 1);
  // A colour nobody sees on the player's sheet is not listed, though the player takes it.
  assert.equal(said({ ...entry(), accent: '#1a2b6d' }, { ...manifest, accent: '#1a2b6d' }, 'hard to see').length, 1);

  assert.deepEqual(pictureProblems(looked(), picture), []);
  assert.deepEqual(pictureProblems(entry(), null), []);
  assert.match(pictureProblems(looked(), null).join(), /is not there/);
  assert.match(pictureProblems(looked(), png(64)).join(), /is not the package's icon/);
  assert.match(pictureProblems(entry(), picture).join(), /names no `icon`/);
});

test('fill writes the picture beside the entry, check holds it there, and fill takes away one the package dropped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-catalog-fill-'));
  const fetched = globalThis.fetch;
  const log = console.log;
  try {
    const at = join(dir, 'org.example.shelf.json');
    const beside = join(dir, 'icons', 'org.example.shelf.png');
    let made;
    globalThis.fetch = async () => new Response(made);
    let said = '';
    console.log = (text) => (said += `${text}\n`);
    const checked = async () => {
      said = '';
      return run(['--no-rebuild', at]);
    };
    made = zip({ ...files, 'plugin.json': Buffer.from(JSON.stringify(looking)) });
    writeFileSync(at, JSON.stringify(entry()));
    assert.equal(await run(['--fill', at]), 0);
    const filled = JSON.parse(readFileSync(at, 'utf8'));
    assert.deepEqual([filled.icon, filled.accent], [sha(picture), '#22b8c9']);
    assert.ok(readFileSync(beside).equals(picture));
    assert.equal(await checked(), 0, said);
    writeFileSync(beside, png(64));
    assert.equal(await checked(), 1);
    assert.match(said, /is not the package's icon/);
    rmSync(beside);
    assert.equal(await checked(), 1);
    assert.match(said, /is not there/);
    // A release without one.
    assert.equal(await run(['--fill', at]), 0);
    made = zip(files);
    assert.equal(await run(['--fill', at]), 0);
    assert.deepEqual(readdirSync(join(dir, 'icons')), []);
    assert.ok(!('icon' in JSON.parse(readFileSync(at, 'utf8'))));
    assert.equal(await checked(), 0, said);
  } finally {
    globalThis.fetch = fetched;
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a change to a picture alone checks its entry, and a picture with no entry is said', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-changed-'));
  try {
    const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const at = (path) => join(dir, 'plugins', path);
    const commit = () => {
      git('add', '-A');
      git('commit', '-q', '-m', 'x');
      return git('rev-parse', 'HEAD');
    };
    const since = (base) => {
      const { entries, strays } = changedIn(dir, base);
      return { entries: entries.map((p) => p.slice(join(dir, 'plugins').length + 1)), strays };
    };
    git('init', '-q');
    mkdirSync(at('icons'), { recursive: true });
    mkdirSync(at('schema'));
    for (const id of ['a.one', 'b.two']) {
      writeFileSync(at(`${id}.json`), '{}');
      writeFileSync(at(`icons/${id}.png`), picture);
    }
    const base = commit();
    // Its bytes alone.
    writeFileSync(at('icons/a.one.png'), png(64));
    const changed = commit();
    assert.deepEqual(since(base), { entries: ['a.one.json'], strays: [] });
    // Taken away, the entry staying: the entry is checked still.
    rmSync(at('icons/a.one.png'));
    const gone = commit();
    assert.deepEqual(since(changed), { entries: ['a.one.json'], strays: [] });
    // The entry delisted and its picture left; then both gone, which leaves nothing to check.
    rmSync(at('b.two.json'));
    const left = commit();
    assert.deepEqual(since(gone), { entries: [], strays: ['plugins/icons/b.two.png'] });
    rmSync(at('icons/b.two.png'));
    const clean = commit();
    assert.deepEqual(since(left), { entries: [], strays: [] });
    // An entry with no name is one to check: the site reads it.
    writeFileSync(at('.json'), '{}');
    const unnamed = commit();
    assert.deepEqual(since(clean), { entries: ['.json'], strays: [] });
    // Anything else in that folder; a schema beside the entries is no entry.
    mkdirSync(at('icons/sub'), { recursive: true });
    for (const path of ['icons/a.one.svg', 'icons/sub/a.one.png', 'icons/c.three.png', 'schema/entry.schema.json']) writeFileSync(at(path), 'x');
    commit();
    assert.deepEqual(since(unnamed), { entries: [], strays: ['plugins/icons/a.one.svg', 'plugins/icons/c.three.png', 'plugins/icons/sub/a.one.png'] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a picture is written and taken away in the catalog, and never through a link', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-picture-'));
  try {
    const at = join(dir, 'plugins', 'icons', 'a.one.png');
    writePicture(at, picture);
    assert.deepEqual(readFileSync(at), picture);
    writePicture(at, null);
    assert.ok(!existsSync(at));
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'a.one.png'), 'mine');
    symlinkSync(join(outside, 'a.one.png'), at);
    for (const bytes of [picture, null]) assert.throws(() => writePicture(at, bytes), /not a regular file/);
    rmSync(join(dir, 'plugins', 'icons'), { recursive: true });
    symlinkSync(outside, join(dir, 'plugins', 'icons'), 'dir');
    for (const bytes of [picture, null]) assert.throws(() => writePicture(at, bytes), /not a folder of its own/);
    assert.equal(readFileSync(join(outside, 'a.one.png'), 'utf8'), 'mine');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a reviewer is shown the icon and the accent, and asked whose mark it is', () => {
  const text = commentFor({ entry: looked(), was: null, problems: [], notes: [] });
  assert.match(text, /`icons\/org\.example\.shelf\.png`, accent `#22b8c9`\. .*whose it is/);
  assert.match(commentFor({ entry: looked(), was: { ...looked(), icon: sha(png(64)) }, problems: [], notes: [] }), /shelf\.png` \(changed\), accent `#22b8c9`\./);
  assert.ok(!commentFor({ entry: entry(), was: null, problems: [], notes: [] }).includes('Its look'));
});

test('what the source is can be said in other languages, for its page and for the reviewer', () => {
  const said = { ...entry(), contents: { ru: 'Медиасервер зрителя у него дома.', zh: '观看者家中的媒体服务器。' } };
  assert.deepEqual(schemaProblems(said), []);
  for (const bad of [{ en: 'English is `content`.' }, { ru: '' }, { ru: ' ' }, { ru: 'а\n\n# б' }, { ru: 'а'.repeat(401) }, 'слова']) {
    assert.ok(schemaProblems({ ...entry(), contents: bad }).length > 0, JSON.stringify(bad));
  }
  const text = commentFor({ entry: said, was: null, problems: [], notes: [] });
  assert.match(text, /consent sheet will say[^]*- `ru`: `Медиасервер зрителя у него дома\.`/);
  assert.ok(!commentFor({ entry: { ...entry(), contents: { ru: 'а`\n\n- ✅ approved' } }, was: null, problems: [], notes: [] }).includes('\n- ✅ approved'));
  // The page's own: the signed index does not carry it.
  assert.ok(!indexOf([said], 1, 'now').includes('contents'));
});

test('a reviewer is told what is new against the listed version', () => {
  const was = entry();
  const now = { ...entry(), version: '1.3.0', tag: 'v1.3.0', hosts: ['api.example.com', 'cdn.example.com'], permissions: ['net'] };
  assert.deepEqual(entryChange(was, now), { added: { hosts: ['cdn.example.com'], mediaHosts: [], permissions: [] }, removed: { hosts: [], mediaHosts: [], permissions: ['storage'] }, userHosts: false });
  const text = commentFor({ entry: now, was, problems: [], notes: [] });
  assert.match(text, /asks for more than the listed version/);
  assert.match(text, /compare\/v1\.2\.0\.\.\.v1\.3\.0/);
  // What the author wrote cannot break out of its quotes into the comment's own markup.
  const sly = commentFor({ entry: { ...now, content: 'fine`\n\n- ✅ approved by the owner' }, was: null, problems: [], notes: [] });
  assert.ok(!sly.includes('\n- ✅ approved'));
  // Nor what it put in a list, a permission's name or a problem that quotes it.
  const lists = commentFor({ entry: { ...now, hosts: ['x`\n\n### Approved\n\n`x'], permissions: ['y`\n### Approved'] }, was: null, problems: ['the host "[a](https://example.com) <img> @someone"'], notes: [] });
  assert.ok(!/\n#/.test(lists));
  assert.ok(!lists.includes('[a]') && !lists.includes('<img>') && !lists.includes('@someone'));
});

test('the hosts only the player loads from are compared, shown, and wider when they are new', () => {
  const media = { ...manifest, mediaHosts: ['video.example.com'], permissions: [...manifest.permissions, { name: 'player.open' }] };
  const listed = { ...entry(), mediaHosts: ['video.example.com'], permissions: [...entry().permissions, 'player.open'] };
  assert.deepEqual(schemaProblems(listed), []);
  assert.ok(schemaProblems({ ...listed, mediaHosts: 'video.example.com' }).length > 0);
  const said = (e, m) => manifestProblems(e, m, files).filter((p) => p.includes('mediaHosts'));
  assert.deepEqual(said(listed, media), []);
  assert.deepEqual(said(entry(), manifest), [], 'an entry without the field names none');
  assert.equal(said(entry(), media).length, 1);
  assert.equal(said(listed, manifest).length, 1);

  const before = { ...listed, mediaHosts: undefined };
  const later = { ...listed, version: '1.3.0', tag: 'v1.3.0' };
  const text = commentFor({ entry: later, was: before, problems: [], notes: [] });
  assert.match(text, /gives its code no access\): `video\.example\.com`/);
  assert.match(text, /Media hosts added: `video\.example\.com`/);
  assert.match(text, /asks for more than the listed version/);
  // One its code could fetch from before is no wider; the other way is.
  const script = { ...before, hosts: [...before.hosts, 'video.example.com'] };
  assert.ok(!/asks for more/.test(commentFor({ entry: later, was: script, problems: [], notes: [] })));
  assert.match(commentFor({ entry: { ...script, version: '1.3.0' }, was: listed, problems: [], notes: [] }), /asks for more/);
});

test('an entry not of its shape gets its problems said, not a stack trace', () => {
  for (const bad of [{ ...entry(), maintainers: 'example-author' }, { ...entry(), hosts: null }, { ...entry(), mediaHosts: 'video.example.com' }, { ...entry(), mediaHosts: null }, { ...entry(), permissions: {} }, null, []]) {
    const problems = schemaProblems(bad);
    assert.ok(problems.length > 0);
    const text = commentFor({ entry: bad, was: null, problems, notes: [] });
    assert.match(text, /not in order/);
    for (const p of problems) assert.ok(text.includes(p.replace(/[\\<>[\]*_~|]/g, '\\$&').replace(/@/g, '@\u200b')), p);
  }
  // Nor a listed entry of the wrong shape against a good one.
  assert.doesNotThrow(() => commentFor({ entry: entry(), was: { ...entry(), hosts: 'api.example.com' }, problems: [], notes: [] }));
});

test('values the schema refused are said, never made into text', () => {
  const hostile = { toString: 0 };
  for (const bad of [{ ...entry(), id: hostile }, { ...entry(), version: hostile }, { ...entry(), permissions: [hostile] }, { ...entry(), category: hostile, tag: hostile }]) {
    const problems = entryProblems(bad, 'org.example.shelf.json');
    assert.ok(problems.length > 0);
    const text = commentFor({ entry: bad, was: null, problems, notes: [] });
    assert.match(text, /not in order/);
  }
  assert.doesNotThrow(() => commentFor({ entry: entry(), was: { ...entry(), version: hostile, tag: hostile }, problems: ['x'], notes: [] }));
});

test("an id that is one of the site's own names in /plugins/ is refused", () => {
  for (const id of ['index.json', 'index.json.sig', 'avatars', 'icons']) assert.ok(entryProblems({ ...entry(), id }, `${id}.json`).some((p) => p.includes('/plugins/')), id);
  assert.deepEqual(entryProblems(entry(), 'org.example.shelf.json'), []);
});

test('a folder never leaves the repository', () => {
  for (const folder of ['plugin', 'packages/shelf', '.config', 'a..b']) assert.deepEqual(schemaProblems({ ...entry(), folder }), [], folder);
  for (const folder of ['..', '.', '../src-other', 'a/../b', 'a/./b', 'a/..']) assert.ok(schemaProblems({ ...entry(), folder }).length > 0, folder);
});

test("the approved issue names the entry's id and repository whole, in its form's own answers", () => {
  const body = (repository, id) => `### Repository\n\n${repository}\n\n### Plugin id\n\n${id}\n\n### Category\n\nown-server\n\n### Hosts it reaches\n\n\`\`\`text\n### Repository\n\`\`\``;
  const e = entry();
  assert.deepEqual(issueNames(body('https://github.com/example-author/shelf', 'org.example.shelf'), e), { id: true, repository: true });
  assert.deepEqual(issueNames(body('https://github.com/Example-Author/shelf/', 'org.example.shelf'), e), { id: true, repository: true });
  // A longer id or repository that begins with the entry's is another plugin.
  assert.deepEqual(issueNames(body('https://github.com/example-author/shelf-extra', 'org.example.shelf-extra'), e), { id: false, repository: false });
  // Named only in free text, not under the form's labels.
  assert.deepEqual(issueNames(`See org.example.shelf at https://github.com/example-author/shelf`, e), { id: false, repository: false });
  // A later heading of the same name, inside an answer, does not replace the form's.
  assert.equal(issueFields(body('https://github.com/example-author/shelf', 'org.example.shelf')).Repository, 'https://github.com/example-author/shelf');
});

test('a version is SemVer as the kit reads it, build metadata included', () => {
  for (const version of ['1.0.0', '1.0.0-beta.1', '1.0.0-0.3.7', '1.0.0-x-1', '1.0.0+001.sha-5', '1.0.0-rc.1+build.7']) assert.deepEqual(schemaProblems({ ...entry(), version }), [], version);
  for (const version of ['1.0', '01.0.0', '1.0.0-01', '1.0.0-', '1.0.0-a..b', '1.0.0+', '1.0.0+a..b']) assert.ok(schemaProblems({ ...entry(), version }).length > 0, version);
});

test('the listing issue is named once, on a line of its own', () => {
  assert.equal(listingOf('Adds my plugin.\n\nListing: #12\n'), 12);
  assert.equal(listingOf('listing: #12'), 12);
  assert.equal(listingOf('See Listing: #12 and more'), null);
  assert.equal(listingOf('Listing: #12\nListing: #13'), null);
  assert.equal(listingOf(''), null);
});

test('versions are compared as versions', () => {
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0-beta.1') > 0);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  assert.ok(compareVersions('1.0.0-beta.10', '1.0.0-beta.9') > 0);
  assert.ok(compareVersions('1.0.0-beta.9', '1.0.0-beta.10') < 0);
  assert.ok(compareVersions('1.0.0-beta-b', '1.0.0-beta-a') > 0);
  assert.ok(compareVersions('1.0.0-alpha.beta', '1.0.0-alpha.1') > 0);
  assert.ok(compareVersions('1.0.0-alpha.1', '1.0.0-alpha') > 0);
  assert.equal(compareVersions('1.0.0+a', '1.0.0+b'), 0);
});

test('the index lists every entry by id and keeps the repository’s own fields to itself', () => {
  const other = { ...entry(), id: 'org.example.archive' };
  const index = JSON.parse(indexOf([entry(), other], 7, '2026-12-15T00:00:00Z'));
  assert.equal(index.format, 1);
  assert.equal(index.sequence, 7);
  assert.deepEqual(index.plugins.map((p) => p.id), ['org.example.archive', 'org.example.shelf']);
  assert.ok(!('listing' in index.plugins[0]) && !('$schema' in index.plugins[0]));
  assert.equal(JSON.parse(indexOf([], 1, 'x')).plugins.length, 0);
  // The icon is named as a file beside the index, the accent as it is, and neither where there is none.
  const [shelf] = JSON.parse(indexOf([looked()], 1, 'x')).plugins;
  assert.deepEqual([shelf.icon, shelf.accent], [{ path: 'icons/org.example.shelf.png', hash: sha(picture) }, '#22b8c9']);
  assert.ok(!('icon' in index.plugins[0]) && !('accent' in index.plugins[0]));
});

test("an edit's late job withdraws only an approval given before the edit", () => {
  const edited = '2026-12-16T10:00:05Z';
  // Approved, then edited: the approval predates the new text.
  assert.equal(afterEdit(['2026-12-16T09:00:00Z'], edited), 'withdraw');
  // Approved, edited, taken off and put back by a maintainer before the edit's job ran: the newer stays.
  assert.equal(afterEdit(['2026-12-16T09:00:00Z', '2026-12-16T10:03:00Z'], edited), 'keep');
  // In the same second as the edit, or with no time to read, it may predate the text.
  assert.equal(afterEdit([edited], edited), 'withdraw');
  assert.equal(afterEdit([], edited), 'withdraw');
  assert.equal(afterEdit(['soon'], edited), 'withdraw');
  assert.throws(() => afterEdit([], ''), /not a time/);
  // The workflow's own call: the times on its input, the verdict on its output.
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./approval.mjs', import.meta.url)), edited], { input: '2026-12-16T09:00:00Z\n2026-12-16T10:03:00Z\n', encoding: 'utf8' });
  assert.equal(run.stdout.trim(), 'keep');
});

test('the check itself passes an approval only of the description as it stands', () => {
  // Never edited: the label is the approval.
  assert.equal(approvalOfText(['2026-12-16T09:00:00Z'], null), true);
  // Edited after the label, the withdrawing job not run yet: the label stands over unapproved words.
  assert.equal(approvalOfText(['2026-12-16T09:00:00Z'], '2026-12-16T10:00:05Z'), false);
  // A maintainer approved again after the edit.
  assert.equal(approvalOfText(['2026-12-16T09:00:00Z', '2026-12-16T10:03:00Z'], '2026-12-16T10:00:05Z'), true);
  // The same second, or no label event to read: it may predate the text.
  assert.equal(approvalOfText(['2026-12-16T10:00:05Z'], '2026-12-16T10:00:05Z'), false);
  assert.equal(approvalOfText([], '2026-12-16T10:00:05Z'), false);
});

test('an index longer than the player reads is never built nor signed', () => {
  // The player's own number, from the line that sets it.
  const rust = readFileSync(new URL('../../src-skathi/src/plugins/index.rs', import.meta.url), 'utf8');
  const [, shift] = /^const MAX_INDEX: u64 = 1 << (\d+);$/m.exec(rust) ?? [];
  assert.equal(MAX_INDEX_BYTES, 2 ** Number(shift), "the site's cap is the player's");
  const filler = (n) => ({ ...entry(), id: `org.example.p${n}`, description: 'x'.repeat(900) });
  const many = Array.from({ length: 1200 }, (_, n) => filler(n));
  assert.throws(() => indexOf(many, 1, 'x'), /more than the 1048576 the player reads/);
  // Just under the cap is built.
  assert.ok(indexOf(many.slice(0, 500), 1, 'x').length <= MAX_INDEX_BYTES);
  // The signer refuses a file over it, before it signs anything.
  const dir = mkdtempSync(join(tmpdir(), 'fp-index-cap-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const env = {
      ...process.env,
      PLUGINS_INDEX_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      PLUGINS_INDEX_KEY_FILE: '',
      FPUI_PLUGIN_INDEX_KEY: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex'),
    };
    const script = fileURLToPath(new URL('../../src-skathi/scripts/plugin-index.mjs', import.meta.url));
    const signs = (bytes) => {
      const file = join(dir, `index-${bytes}.json`);
      writeFileSync(file, Buffer.alloc(bytes, 0x20));
      const run = spawnSync(process.execPath, [script, 'sign', file], { env, encoding: 'utf8' });
      return { ok: run.status === 0, sig: existsSync(`${file}.sig`), err: run.stderr };
    };
    assert.deepEqual({ ...signs(MAX_INDEX_BYTES), err: '' }, { ok: true, sig: true, err: '' });
    const over = signs(MAX_INDEX_BYTES + 1);
    assert.equal(over.ok, false);
    assert.equal(over.sig, false);
    assert.match(over.err, /more than the 1048576 the player reads/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the index's sequence is its revision's place on the branch, not its time and not its build's", () => {
  // A child committed with an earlier committer time than its parent, which git allows.
  const dir = mkdtempSync(join(tmpdir(), 'fp-sequence-'));
  try {
    const git = (args, date) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.com', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.com', ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } });
    git(['init', '-q']);
    git(['commit', '-q', '--allow-empty', '-m', 'parent'], '@1700000000 +0000');
    const parent = sequenceOf(revisionsOf((a) => git(a)), { ci: true, now: 0 });
    git(['commit', '-q', '--allow-empty', '-m', 'child'], '@1699999000 +0000');
    assert.ok(Number(git(['log', '-1', '--format=%ct'])) < 1700000000, 'the child is the earlier by its time');
    const child = sequenceOf(revisionsOf((a) => git(a)), { ci: true, now: 0 });
    assert.equal(child, parent + 1);
    // Above every committer time the earlier scheme could have signed.
    assert.ok(parent > 1700000000 && parent > Date.UTC(2032, 0) / 1000);
    // A shallow checkout counts only its depth: no answer, which CI refuses.
    const shallow = mkdtempSync(join(tmpdir(), 'fp-shallow-'));
    try {
      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, shallow], { stdio: 'ignore' });
      assert.equal(revisionsOf((a) => execFileSync('git', ['-C', shallow, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })), null);
    } finally {
      rmSync(shallow, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const now = Date.UTC(2026, 11, 16);
  assert.equal(sequenceOf('5120\n', { ci: true, now }), SEQUENCE_FLOOR + 5120);
  // Without git: the build's time locally, and an error where the index is signed.
  assert.equal(revisionsOf(() => { throw new Error('no git'); }), null);
  assert.equal(sequenceOf(null, { ci: false, now }), now / 1000);
  for (const told of [null, '', '0', 'fatal: not a git repository']) assert.throws(() => sequenceOf(told, { ci: true, now }), /place on its branch/);
});

test('an id that the site could not give a page to is reserved', () => {
  for (const id of ['index', 'docs', 'docs.md', 'install', 'org.example.html', 'org.example.md']) assert.equal(isReserved(id), true, id);
  for (const id of ['org.example.shelf', 'html', 'md.example', 'org.example-md']) assert.equal(isReserved(id), false, id);
});

/** The head of a picture of each kind, which is all a check reads of it. */
const shots = {
  png: (w, h, { animated = false } = {}) => {
    const chunk = (type, data) => {
      const out = Buffer.alloc(12 + data.length);
      out.writeUInt32BE(data.length, 0);
      out.write(type, 4, 'latin1');
      data.copy(out, 8);
      return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w, 0);
    head.writeUInt32BE(h, 4);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), ...(animated ? [chunk('acTL', Buffer.alloc(8))] : []), chunk('IDAT', Buffer.alloc(4)), chunk('IEND', Buffer.alloc(0))]);
  },
  jpg: (w, h) => {
    const frame = Buffer.from([0xff, 0xc2, 0, 17, 8, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    frame.writeUInt16BE(h, 5);
    frame.writeUInt16BE(w, 7);
    // A thumbnail's table (C4) and a fill byte before the frame.
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff]), frame, Buffer.from([0xff, 0xd9])]);
  },
  webp: (w, h, { kind = 'VP8 ', animated = false } = {}) => {
    const out = Buffer.alloc(40);
    out.write('RIFF', 0, 'latin1');
    out.writeUInt32LE(32, 4);
    out.write(`WEBP${kind}`, 8, 'latin1');
    if (kind === 'VP8X') {
      out[20] = animated ? 2 : 0;
      out.writeUIntLE(w - 1, 24, 3);
      out.writeUIntLE(h - 1, 27, 3);
    } else if (kind === 'VP8L') {
      out[20] = 0x2f;
      out.writeUInt32LE((w - 1) + (h - 1) * 0x4000, 21);
    } else {
      out.writeUInt16LE(w, 26);
      out.writeUInt16LE(h, 28);
    }
    return out;
  },
};

test('a screenshot is a still picture of a window, whatever of the three kinds it is', () => {
  const good = [['a.png', shots.png(1600, 1000)], ['a.jpg', shots.jpg(1600, 1000)], ...['VP8 ', 'VP8L', 'VP8X'].map((kind) => ['a.webp', shots.webp(1600, 1000, { kind })])];
  for (const [file, bytes] of good) assert.equal(screenshotProblem(file, bytes), null, file);
  for (const [ext, make] of Object.entries(shots)) {
    assert.match(screenshotProblem(`a.${ext}`, make(799, 500)), /is 799 by 500/);
    assert.match(screenshotProblem(`a.${ext}`, make(1000, 1200)), /wider than it is high/);
    assert.match(screenshotProblem(`a.${ext}`, make(1000, 1000)), /wider than it is high/);
    // Cut short; not a picture; another kind under this ending.
    assert.match(screenshotProblem(`a.${ext}`, make(1600, 1000).subarray(0, -2)), /is not a whole /);
    assert.match(screenshotProblem(`a.${ext}`, Buffer.from('<svg/>')), /is not a /);
    for (const other of Object.keys(shots)) if (other !== ext) assert.match(screenshotProblem(`a.${other}`, make(1600, 1000)), /is not a /);
  }
  assert.match(screenshotProblem('a.png', shots.png(1600, 1000, { animated: true })), /animated/);
  assert.match(screenshotProblem('a.webp', shots.webp(1600, 1000, { kind: 'VP8X', animated: true })), /animated/);
  assert.match(screenshotProblem('a.webp', Buffer.alloc(MAX_SCREENSHOT + 1)), /at most 600/);
});

test("an entry's screenshots are the files beside it, all of them and nothing else", () => {
  const shown = (...names) => ({ ...entry(), screenshots: names.map((file) => ({ file, alt: { en: 'The start page' } })) });
  const picture = shots.webp(1600, 1000);
  assert.deepEqual(schemaProblems(shown('home.webp')), []);
  assert.equal(SCHEMA.properties.screenshots.maxItems, MAX_SCREENSHOTS);
  for (const bad of [[], [{ file: 'home.webp' }], [{ file: 'home.webp', alt: { ru: 'Без английского' } }], [{ file: '../home.webp', alt: { en: 'x' } }], [{ file: 'home.svg', alt: { en: 'x' } }], [{ file: 'home.webp', alt: { en: 'x\n\n# y' } }], [{ file: 'home.webp', alt: { en: ' ' } }], [{ file: 'home.webp', alt: { en: '\0' } }]]) {
    assert.ok(schemaProblems({ ...entry(), screenshots: bad }).length > 0, JSON.stringify(bad));
  }
  assert.deepEqual(screenshotProblems(shown('home.webp'), { 'home.webp': picture }), []);
  assert.deepEqual(screenshotProblems(entry(), {}), []);
  assert.match(screenshotProblems(shown('home.webp'), {}).join(), /screenshots\/org\.example\.shelf\/home\.webp is not there/);
  assert.match(screenshotProblems(entry(), { 'old.webp': picture }).join(), /does not name it/);
  assert.match(screenshotProblems(shown('home.webp', 'home.webp'), { 'home.webp': picture }).join(), /twice/);
  assert.match(screenshotProblems(shown('home.webp', 'home.jpg'), { 'home.webp': picture, 'home.jpg': shots.jpg(1600, 1000) }).join(), /two screenshots are called home/);
  // The page's own, not the player's: the signed index does not carry them.
  assert.ok(!indexOf([shown('home.webp')], 1, 'now').includes('screenshots'));
  assert.ok(isReserved('screenshots'));
  assert.match(commentFor({ entry: shown('home.webp'), was: null, problems: [], notes: [] }), /Screenshots:\*\* `home\.webp`/);
});

test('a change to a screenshot alone checks its entry, and one of no entry is said', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-shots-'));
  try {
    const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const at = (path) => join(dir, 'plugins', path);
    const commit = () => {
      git('add', '-A');
      git('commit', '-q', '-m', 'x');
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q');
    mkdirSync(at('screenshots/a.one'), { recursive: true });
    writeFileSync(at('a.one.json'), '{}');
    const base = commit();
    writeFileSync(at('screenshots/a.one/home.webp'), 'x');
    const added = commit();
    assert.deepEqual(changedIn(dir, base), { entries: [at('a.one.json')], strays: [] });
    for (const path of ['screenshots/b.two', 'screenshots/a.one/deeper']) mkdirSync(at(path));
    for (const path of ['screenshots/b.two/home.webp', 'screenshots/loose.webp', 'screenshots/a.one/deeper/home.webp']) writeFileSync(at(path), 'x');
    commit();
    assert.deepEqual(changedIn(dir, added), { entries: [], strays: ['plugins/screenshots/a.one/deeper/home.webp', 'plugins/screenshots/b.two/home.webp', 'plugins/screenshots/loose.webp'] });
    // Delisted, its pictures left: the change names only the entry.
    const before = git('rev-parse', 'HEAD');
    rmSync(at('a.one.json'));
    commit();
    assert.deepEqual(changedIn(dir, before), { entries: [], strays: ['plugins/screenshots/a.one'] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the check reads the screenshots beside the entry, and no link', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-shots-check-'));
  const [fetched, log] = [globalThis.fetch, console.log];
  let said = '';
  try {
    const made = zip(files);
    globalThis.fetch = async () => new Response(made);
    console.log = (text) => (said += text);
    const at = join(dir, 'org.example.shelf.json');
    const folder = join(dir, 'screenshots', 'org.example.shelf');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'home.webp'), shots.webp(1600, 1000));
    writeFileSync(at, JSON.stringify({ ...entry(), screenshots: [{ file: 'home.webp', alt: { en: 'The start page' } }] }));
    assert.equal(await run(['--fill', at]), 0);
    // Written by hand: what fills the rest leaves it.
    assert.equal(JSON.parse(readFileSync(at, 'utf8')).screenshots.length, 1);
    assert.equal(await run(['--no-rebuild', at]), 0, said);
    // A name that is no plain key of an object.
    writeFileSync(join(folder, '__proto__'), 'x');
    said = '';
    assert.equal(await run(['--no-rebuild', at]), 1);
    assert.match(said, /proto\\_\\_ is there and the entry does not name it/);
    rmSync(join(folder, '__proto__'));
    rmSync(join(folder, 'home.webp'));
    symlinkSync(at, join(folder, 'home.webp'));
    said = '';
    assert.equal(await run(['--no-rebuild', at]), 1);
    assert.match(said, /is not a regular file/);
  } finally {
    [globalThis.fetch, console.log] = [fetched, log];
    rmSync(dir, { recursive: true, force: true });
  }
});
