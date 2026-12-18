// plugin.json and the locale files, checked as the player checks them (`src/plugins/manifest.rs` and
// `package.rs`), with the mistakes an author makes before anybody installs the package on top.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLYPH } from '../generated/schema.js';
import { accentOf, contrast, iconPath, MIN_CONTRAST, SHEET } from './icon.mjs';

export const API = 1;
export const PERMISSIONS = {
  net: 'fetch, from the hosts of the manifest',
  storage: 'storage.get, set, remove, all',
  'storage.synced': 'the same of storage.synced',
  secrets: 'secrets.get, set, remove',
  'player.open': 'player.open, player.capabilities',
  playback: 'the playback export hears what is watched',
  'catalog.open': 'catalog.open',
  toast: 'toast',
  image: 'the module skathi:image',
  browser: 'app.openExternal',
};
const FIELDS = ['$schema', 'id', 'name', 'version', 'author', 'description', 'api', 'glyph', 'icon', 'accent', 'hosts', 'userHosts', 'mediaHosts', 'permissions', 'sections', 'settings'];
const PRIVATE_TLD = new Set(['local', 'lan', 'internal', 'home', 'localhost', 'arpa', 'test', 'invalid', 'example']);
// As `semver::Version::parse`: a numeric pre-release part has no leading zero, and no part is empty.
const PRE = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
// The player's parser takes each of the three numbers up to u64::MAX; compared as text, a Number would round.
const U64_MAX = '18446744073709551615';
const fitsU64 = (digits) => digits.length < U64_MAX.length || (digits.length === U64_MAX.length && digits <= U64_MAX);
const SEMVER = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(-${PRE}(\\.${PRE})*)?(\\+[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?$`);

// Cut, not rounded: 2.996 is not yet 3.
const hundredths = (n) => (Math.floor(n * 100) / 100).toFixed(2);
const isText = (v) => typeof v === 'string';
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function hostProblem(entry, dev) {
  if (!isText(entry)) return 'a host is a text';
  let rest = entry.trim().toLowerCase();
  if (rest.startsWith('http://') && dev) rest = rest.slice(7);
  if (rest.includes('/') || rest.includes('://')) return `host "${entry}": the name alone, without https:// and without a path`;
  if (rest.startsWith('*.')) rest = rest.slice(2);
  const port = /^(.*):(\d+)$/.exec(rest);
  if (port) {
    if (!(+port[2] > 0 && +port[2] < 65536)) return `host "${entry}": no such port`;
    rest = port[1];
  }
  const labels = rest.split('.');
  if (rest.length > 253 || !labels.every((l) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(l))) return `"${entry}" is not a host name`;
  if (dev) return null;
  const last = labels.at(-1);
  if (labels.length < 2 || !/^[a-z]{2,}$/.test(last) || PRIVATE_TLD.has(last)) {
    return `"${entry}" is not a public host name: an address or a machine on the viewer's own network is theirs to give ("userHosts": true, and requestOrigin() in the code)`;
  }
  return null;
}

/** `{ errors, warnings }` of a manifest. `dev`: of a folder its author runs, where any host will do. */
export function checkManifest(m, { dev = false } = {}) {
  const errors = [];
  const warnings = [];
  const bad = (text) => errors.push(text);
  if (!isPlain(m)) return { errors: ['plugin.json is not an object'], warnings };
  const text = (value, what, max, must) => {
    if (value === undefined && !must) return;
    if (!isText(value) || (must && value.trim() === '')) return bad(`${what} is missing`);
    if ([...value].length > max) bad(`${what} is longer than ${max} characters`);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) bad(`${what} has a control character`);
  };
  for (const key of Object.keys(m)) if (!FIELDS.includes(key)) warnings.push(`plugin.json: "${key}" is nothing the player knows`);
  if (!isText(m.id) || !/^[a-z0-9](?:[a-z0-9]|[.-](?=[a-z0-9])){1,62}[a-z0-9]$/.test(m.id) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(m.id)) {
    bad('"id" must be 3 to 64 lower-case letters and digits, with single dots and hyphens between them');
  } else if (/^state\.json(\.|$)/.test(m.id)) bad(`"id": the player keeps "${m.id}" for a file of its own`);
  text(m.name, '"name"', 60, true);
  if (!isText(m.version) || !SEMVER.test(m.version) || !m.version.split(/[-+]/)[0].split('.').every(fitsU64)) bad('"version" must be like 1.2.3');
  if (m.api !== API) bad(`"api" must be ${API}`);
  text(m.author, '"author"', 80, false);
  text(m.description, '"description"', 300, false);
  if (m.glyph !== undefined && !(isText(m.glyph) && m.glyph.length <= GLYPH.max && new RegExp(GLYPH.pattern).test(m.glyph))) {
    bad('"glyph" must be the path data of a line drawing in a 24 by 24 box, beginning with M');
  }
  if (m.icon !== undefined && !iconPath(m.icon)) bad('"icon" must be the path of a PNG inside the plugin\'s folder, like "icon.png"');
  if (m.accent !== undefined) {
    const accent = accentOf(m.accent);
    if (!accent) bad('"accent" must be a colour as # and six hex digits, like "#22b8c9"');
    else if (contrast(accent, SHEET) < MIN_CONTRAST) {
      warnings.push(`"accent" ${accent} is hard to see on the player's dark sheet: its contrast with ${SHEET} is ${hundredths(contrast(accent, SHEET))}, and the catalog asks for ${MIN_CONTRAST}`);
    }
  }
  // `null` is not a missing field to the player, which reads the JSON as it is.
  const hostList = (field, many) => {
    const list = m[field] === undefined ? [] : m[field];
    if (!Array.isArray(list)) {
      bad(`"${field}" must be a list`);
      return [];
    }
    if (list.length > 16) bad(`more than 16 ${many}`);
    for (const host of list) {
      const problem = hostProblem(host, dev);
      if (problem) bad(problem);
    }
    return list;
  };
  const hosts = hostList('hosts', 'hosts');
  const media = hostList('mediaHosts', 'media hosts');
  for (const key of ['userHosts', 'settings']) if (m[key] !== undefined && typeof m[key] !== 'boolean') bad(`"${key}" must be true or false`);

  const asked = new Set();
  if (!Array.isArray(m.permissions)) bad('"permissions" must be a list, an empty one when there are none');
  else {
    for (const ask of m.permissions) {
      const name = ask?.name;
      if (typeof name !== 'string' || !Object.hasOwn(PERMISSIONS, name)) {
        bad(`there is no permission ${JSON.stringify(name ?? ask)}; there are: ${Object.keys(PERMISSIONS).join(', ')}`);
        continue;
      }
      if (asked.has(name)) bad(`the permission "${name}" is listed twice`);
      asked.add(name);
      if (ask.reason != null && !(isText(ask.reason) && /^[A-Za-z0-9._-]{1,100}$/.test(ask.reason))) bad(`the reason of "${name}" must be the key of a text in locales/`);
      if (ask.optional !== undefined && typeof ask.optional !== 'boolean') bad(`"optional" of "${name}" must be true or false`);
      // Its import would not link while the viewer has not allowed it, and the plugin would not start.
      if (name === 'image' && ask.optional === true) bad('"image" cannot be optional: a plugin that imports skathi:image does not start without it');
    }
    if (asked.has('net') !== (hosts.length > 0 || m.userHosts === true)) {
      bad('the permission "net" goes with "hosts" or "userHosts", and they with it');
    }
  }
  // Without one of these the player has nothing of the plugin's to load from them.
  if (media.length && !asked.has('player.open') && !(Array.isArray(m.sections) && m.sections.length) && m.settings !== true) {
    bad('"mediaHosts" goes with the permission "player.open", a section or "settings": true');
  }
  if (m.sections !== undefined) {
    if (!Array.isArray(m.sections)) bad('"sections" must be a list');
    else {
      if (m.sections.length > 4) bad('more than 4 sections');
      const ids = new Set();
      m.sections.forEach((s, i) => {
        if (!isText(s?.id) || !/^[a-z0-9-]{1,32}$/.test(s.id)) bad(`section ${i + 1}: "id" must be 1 to 32 lower-case letters, digits and hyphens`);
        else if (ids.has(s.id)) bad(`section "${s.id}" is listed twice`);
        ids.add(s?.id);
        text(s?.title, `the title of section ${i + 1}`, 40, true);
        if (s?.search !== undefined && typeof s.search !== 'boolean') bad(`"search" of section ${i + 1} must be true or false`);
      });
    }
  }
  return { errors, warnings };
}

/** `{ locales: { en: {…} }, errors, warnings }`. */
export function readLocales(dir) {
  const errors = [];
  const warnings = [];
  const locales = {};
  const folder = join(dir, 'locales');
  if (!existsSync(folder)) return { locales, errors, warnings };
  let files;
  try {
    files = readdirSync(folder).sort();
  } catch (error) {
    errors.push(`locales: ${error.code === 'ENOTDIR' ? 'is a file, where a folder of locale files goes' : error.message}`);
    return { locales, errors, warnings };
  }
  for (const file of files) {
    if (file.startsWith('.')) continue;
    const name = `locales/${file}`;
    const lang = /^([a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\.json$/.exec(file)?.[1];
    // What Windows keeps for its devices, as in a plugin's id.
    if (!lang || /^(con|prn|aux|nul)$/.test(lang)) {
      errors.push(`${name}: a locale file is named by its language, like en.json or pt-BR.json`);
      continue;
    }
    // One file where a disk ignores case.
    const twin = Object.keys(locales).find((l) => l.toLowerCase() === lang.toLowerCase());
    if (twin) {
      errors.push(`${name} and locales/${twin}.json are the same language`);
      continue;
    }
    let texts;
    try {
      texts = JSON.parse(readFileSync(join(folder, file), 'utf8'));
    } catch (error) {
      errors.push(`${name}: ${error.message}`);
      continue;
    }
    if (!isPlain(texts)) {
      errors.push(`${name} must be an object of texts`);
      continue;
    }
    if (Object.keys(texts).length > 2000) errors.push(`${name}: more than 2000 texts`);
    for (const [key, value] of Object.entries(texts)) {
      if (!isText(value)) errors.push(`${name}: "${key}" is not a text (the file is one flat table)`);
      else if (Buffer.byteLength(key, 'utf8') > 100 || [...value].length > 2000) errors.push(`${name}: "${key}" is too long`);
    }
    locales[lang] = texts;
  }
  const langs = Object.keys(locales);
  if (langs.length > 32) errors.push('locales: more than 32 languages');
  if (langs.length && !locales.en) errors.push('locales/en.json is missing: it is what a viewer whose language the plugin lacks reads');
  for (const key of new Set(langs.flatMap((l) => Object.keys(locales[l])))) {
    const missing = langs.filter((l) => !Object.hasOwn(locales[l], key));
    if (missing.length) warnings.push(`the text "${key}" is missing in ${missing.map((l) => `${l}.json`).join(', ')}`);
  }
  return { locales, errors, warnings };
}
