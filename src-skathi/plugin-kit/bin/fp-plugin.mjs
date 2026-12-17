#!/usr/bin/env bun
// Bun first: the kit is made for it and tested on it, and says so in one line rather than failing later on
// something it does not have.
if (!process.versions.bun) {
  console.error('fp-plugin runs on Bun (https://bun.sh): `bunx fp-plugin …`, or `bun run <script>` in the plugin\'s folder');
  process.exit(2);
}
try {
  await import('@jridgewell/remapping');
} catch {
  console.error('the kit has no node_modules of its own: run `bun install` in the kit\'s folder once');
  process.exit(2);
}
await import('../lib/cli.mjs');
