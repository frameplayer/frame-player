// The plugin catalog index's signature (src/plugins/index.rs is the side that checks it).
//
//   node src-skathi/scripts/plugin-index.mjs sign   FILE   # writes FILE.sig
//   node src-skathi/scripts/plugin-index.mjs verify FILE   # exit 1 unless FILE.sig verifies
//   node src-skathi/scripts/plugin-index.mjs keygen DIR    # a new key pair (the private key never printed)
//
// The index itself is the site's (site/src/pages/plugins/index.json.ts, from plugins/*.json); the Site
// workflow signs it after the build and before the deploy. The signature is ed25519 over
// "FramePlayer2 plugin index v1\n" + the file's bytes exactly as served, written as 128 hex digits: the
// update feed's kind of signature (feed-sign.mjs) under a prefix of its own and with a key of its own.
// The private key is a PKCS#8 PEM, from the environment (PLUGINS_INDEX_KEY, the secret of the same name
// in CI) or a file (PLUGINS_INDEX_KEY_FILE). `sign` checks what it wrote against the public keys of
// src-skathi/plugin-index-keys.txt, the list the players are built with, so a secret that does not match
// them stops the deploy before an index the players would refuse goes out, as does a file longer than the
// players read (`MAX_INDEX_BYTES`, plugins/tools/index-file.mjs).
import { createPrivateKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tooLong } from '../../plugins/tools/index-file.mjs';
import { parseKeys } from './feed-sign.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DOMAIN = 'FramePlayer2 plugin index v1\n';

export const message = (bytes) => Buffer.concat([Buffer.from(DOMAIN, 'utf8'), bytes]);

export function verifyIndex(bytes, sigText, keys) {
  const hex = sigText.trim();
  if (!/^[0-9a-fA-F]{128}$/.test(hex)) return false;
  return keys.some((k) => verify(null, message(bytes), k, Buffer.from(hex, 'hex')));
}

// FPUI_PLUGIN_INDEX_KEY replaces the list, as it does in the player (index.rs): a local test catalog.
const trusted = () => parseKeys(process.env.FPUI_PLUGIN_INDEX_KEY?.trim() || readFileSync(join(root, 'plugin-index-keys.txt'), 'utf8'));

function privateKey() {
  const pem = process.env.PLUGINS_INDEX_KEY || (process.env.PLUGINS_INDEX_KEY_FILE && readFileSync(process.env.PLUGINS_INDEX_KEY_FILE, 'utf8'));
  if (!pem) throw new Error('no key: set PLUGINS_INDEX_KEY (PEM) or PLUGINS_INDEX_KEY_FILE');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`the key is ${key.asymmetricKeyType}, not ed25519`);
  return key;
}

function main([cmd, path]) {
  switch (cmd) {
    case 'keygen': {
      if (!path) throw new Error('keygen DIR');
      mkdirSync(path, { recursive: true, mode: 0o700 });
      const pem = join(path, 'plugins-index-key.pem');
      if (existsSync(pem)) throw new Error(`${pem} exists; not overwritten`);
      const { privateKey: priv, publicKey: pub } = generateKeyPairSync('ed25519');
      writeFileSync(pem, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      const hex = pub.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
      writeFileSync(join(path, 'plugins-index-key.pub'), `${hex}\n`);
      console.log(`wrote ${pem} (mode 600); its public key, for plugin-index-keys.txt:\n${hex}`);
      return;
    }
    case 'sign': {
      const bytes = readFileSync(path);
      tooLong(bytes.length);
      const sig = sign(null, message(bytes), privateKey()).toString('hex');
      if (!verifyIndex(bytes, sig, trusted())) {
        throw new Error('the signing key is not one of plugin-index-keys.txt: installed players would refuse this index');
      }
      writeFileSync(`${path}.sig`, `${sig}\n`);
      console.log(`signed ${path} (${bytes.length} bytes)`);
      return;
    }
    case 'verify': {
      if (!verifyIndex(readFileSync(path), readFileSync(`${path}.sig`, 'utf8'), trusted())) throw new Error(`${path} does not verify`);
      console.log(`${path} verifies`);
      return;
    }
    default:
      throw new Error('usage: plugin-index.mjs sign|verify FILE, or keygen DIR');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`plugin-index: ${e.message}`);
    process.exit(1);
  }
}
