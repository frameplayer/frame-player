// The file types of `../file-types.json` as the keys of a macOS Info.plist: CFBundleDocumentTypes
// (one entry per group, its rank and its content types), UTImportedTypeDeclarations (the
// identifiers the system has none of) and UTExportedTypeDeclarations (the player's own: a plugin package). bundle-macos.sh writes what this prints into the bundle's
// Info.plist, between the dictionary's other keys; the default-app commands (src/macos/default_app.rs)
// and the Windows registration (src/file_types.rs) read the same file, so the three cannot drift.
//
//   node src-skathi/scripts/file-types.mjs plist
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const types = JSON.parse(readFileSync(join(here, '..', 'file-types.json'), 'utf8'));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const array = (indent, items) =>
  items.length
    ? `<array>\n${items.map((i) => `${indent}  <string>${esc(i)}</string>`).join('\n')}\n${indent}</array>`
    : '<array/>';

// The list is checked before anything is written: a bundle that claims a type nobody declares
// gets a dyn.* type for that extension, which no default can be set for by name.
const problems = [];
const claimed = new Set(types.groups.flatMap((g) => g.contentTypes));
const extensions = new Map();
for (const g of types.groups) {
  if (!['Owner', 'Default', 'Alternate'].includes(g.rank)) problems.push(`${g.name}: rank ${g.rank}`);
  for (const e of g.extensions) {
    if (e !== e.toLowerCase() || e.startsWith('.')) problems.push(`${g.name}: extension ${e}`);
    if (extensions.has(e)) problems.push(`.${e} is in ${extensions.get(e)} and ${g.name}`);
    extensions.set(e, g.name);
  }
}
const exported = types.exported ?? [];
for (const t of [...types.imported, ...exported]) {
  if (!claimed.has(t.identifier)) problems.push(`${t.identifier} is declared and claimed by no group`);
  for (const e of t.extensions) if (!extensions.has(e)) problems.push(`${t.identifier}: .${e} is in no group`);
}
for (const t of exported) {
  if (!t.identifier.startsWith('app.frameplayer2.')) problems.push(`${t.identifier}: an exported type is the player's own, under app.frameplayer2.`);
}
if (problems.length) {
  console.error(`file-types.json:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

function plist() {
  const docs = types.groups.map(
    (g) => `    <dict>
      <key>CFBundleTypeName</key><string>${esc(g.description)}</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>LSHandlerRank</key><string>${esc(g.rank)}</string>
      <key>LSItemContentTypes</key>
      ${array('      ', g.contentTypes)}
    </dict>`,
  );
  const declaration = (t) => `    <dict>
      <key>UTTypeIdentifier</key><string>${esc(t.identifier)}</string>
      <key>UTTypeDescription</key><string>${esc(t.description)}</string>
      <key>UTTypeConformsTo</key>
      ${array('      ', t.conformsTo)}
      <key>UTTypeTagSpecification</key>
      <dict>
        <key>public.filename-extension</key>
        ${array('        ', t.extensions)}${
          t.mimeTypes.length
            ? `\n        <key>public.mime-type</key>\n        ${array('        ', t.mimeTypes)}`
            : ''
        }
      </dict>
    </dict>`;
  return `  <key>CFBundleDocumentTypes</key>
  <array>
${docs.join('\n')}
  </array>
  <key>UTImportedTypeDeclarations</key>
  <array>
${types.imported.map(declaration).join('\n')}
  </array>
  <key>UTExportedTypeDeclarations</key>
  <array>
${exported.map(declaration).join('\n')}
  </array>`;
}

const what = process.argv[2];
if (what === 'plist') {
  process.stdout.write(`${plist()}\n`);
} else if (what !== 'check') {
  console.error('usage: file-types.mjs plist|check');
  process.exit(2);
}
