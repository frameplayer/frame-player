// A plugin's coloured icon and its accent, as the player takes them (`src/plugins/`). The catalog's tools
// have a copy of the rule (`plugins/tools/icon.mjs`, which says why); one list of cases holds the two to
// each other (`test/png.mjs`).
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The most bytes of PNG: in base64 it fits the 64 KiB of plugin.json with room for everything else. */
export const MAX_ICON = 32 * 1024;
const MIN_SIDE = 64;
const MAX_SIDE = 512;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA = 'data:image/png;base64,';

/** What is wrong with a picture as an icon, said after its name ("is …", "has …"), or null. */
export function pngProblem(bytes) {
  if (bytes.length > MAX_ICON) return `is ${Math.ceil(bytes.length / 1024)} KiB, and an icon is at most ${MAX_ICON / 1024}`;
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) return 'is not a PNG';
  let drawn = false;
  for (let at = 8, first = true; ; first = false) {
    if (at + 12 > bytes.length) return 'is cut short';
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const next = at + 12 + length;
    if (next > bytes.length) return 'is cut short';
    if (first) {
      if (type !== 'IHDR' || length !== 13) return 'is not a PNG';
      const width = bytes.readUInt32BE(at + 8);
      const height = bytes.readUInt32BE(at + 12);
      if (width !== height) return `is ${width} by ${height}, and an icon is square`;
      if (width < MIN_SIDE || width > MAX_SIDE) return `is ${width} by ${height}, and an icon is ${MIN_SIDE} to ${MAX_SIDE} pixels a side`;
    }
    if (type === 'acTL') return 'is animated, and an icon is a still picture';
    if (type === 'IDAT' && length > 0) drawn = true;
    if (type === 'IEND') {
      if (length > 0 || next !== bytes.length) return 'has something after its end';
      return drawn ? null : 'has no picture in it';
    }
    at = next;
  }
}

/** The parts of the path an author writes as `icon`, or null for one that is not inside the plugin's folder. */
export function iconPath(value) {
  if (typeof value !== 'string' || /[\\:\0]/.test(value)) return null;
  const parts = value.split('/');
  return parts.every((part) => part !== '' && part !== '.' && part !== '..') ? parts : null;
}

/** The author's picture as the package carries it: `{ data }`, or `{ problem }` as a line for them. */
export function readIcon(dir, value) {
  let at = dir;
  let stat;
  for (const part of iconPath(value)) {
    // Something under a file is not there, and asked about it some systems answer with an error.
    stat = stat && !stat.isDirectory() ? undefined : lstatSync((at = join(at, part)), { throwIfNoEntry: false });
    if (!stat) return { problem: `the icon ${value} is not there` };
    // What a link leads to may be outside the folder, and is not in the repository.
    if (stat.isSymbolicLink()) return { problem: `the icon ${value} is behind a link: it is a file of the plugin's own folder` };
  }
  if (!stat.isFile()) return { problem: `the icon ${value} is not a file` };
  let bytes;
  try {
    bytes = readFileSync(at);
  } catch (error) {
    return { problem: `the icon ${value} cannot be read: ${error.message}` };
  }
  const problem = pngProblem(bytes);
  return problem ? { problem: `the icon ${value} ${problem}` } : { data: `${DATA}${bytes.toString('base64')}` };
}

/** The accent in lower case, or null for a value that is not `#` and six hex digits. */
export const accentOf = (value) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null);

/** The player's sheet, which a plugin's tile stands on, and how far an accent has to stand from it. */
export const SHEET = '#1d1d23';
export const MIN_CONTRAST = 3;

/** WCAG's contrast of two `#rrggbb`, 1 to 21. */
export function contrast(a, b) {
  const light = (colour) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
