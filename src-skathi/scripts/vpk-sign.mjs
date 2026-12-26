#!/usr/bin/env node
// The sign command `vpk pack` runs for each file it would sign (pack-windows.sh), on Windows:
//   capture DIR FILE              copy FILE into DIR, for the signing service
//   apply UNSIGNED SIGNED FILE    replace FILE with SIGNED's copy, when FILE is UNSIGNED's byte for byte
// Files go by name, as the service signs them. The installer (`*-Setup.exe`) is left alone: release-v2.yml signs it
// after the pack. Each name handled is appended to $VPK_SIGN_LOG, for the workflow to compare the two packs.
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const fail = (message) => {
  console.error(`vpk-sign: ${message}`);
  process.exit(1);
};
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const [mode, ...args] = process.argv.slice(2);
const file = args.at(-1);
if (!file || !((mode === 'capture' && args.length === 2) || (mode === 'apply' && args.length === 3))) {
  fail('usage: capture DIR FILE | apply UNSIGNED SIGNED FILE');
}
const name = basename(file);
if (/-Setup\.exe$/i.test(name)) process.exit(0);
// The signing service's rule for a name.
if (!/^[A-Za-z0-9 ._+@()-]+$/.test(name)) fail(`${name}: the signing service takes letters, digits, spaces and . _ - + @ ( )`);

if (mode === 'capture') {
  const copy = join(args[0], name);
  if (existsSync(copy) && sha256(copy) !== sha256(file)) fail(`two different files named ${name}`);
  copyFileSync(file, copy);
} else {
  const [unsigned, signed] = args;
  const sent = join(unsigned, name);
  const back = join(signed, name);
  if (!existsSync(sent) || !existsSync(back)) fail(`${name} was not signed: the trial pack did not ask for it`);
  if (sha256(file) !== sha256(sent)) fail(`${name} is not the file that was signed: the two packs differ`);
  copyFileSync(back, file);
}
if (process.env.VPK_SIGN_LOG) appendFileSync(process.env.VPK_SIGN_LOG, `${name}\n`);
