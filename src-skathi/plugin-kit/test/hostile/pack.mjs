// Packs the hostile plugin as it is, past the kit's own checks: `node pack.mjs [file.fpplugin]`.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zip } from '../../lib/zip.mjs';

const here = new URL('.', import.meta.url);
export const pack = () => zip(Object.fromEntries(['plugin.json', 'main.js', 'locales/en.json', 'locales/ru.json'].map((name) => [name, readFileSync(new URL(name, here))])));
if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(process.argv[2] ?? 'hostile.fpplugin', pack());
