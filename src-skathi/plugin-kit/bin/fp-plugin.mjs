#!/usr/bin/env node
// The version first: the command's own modules use what Node 22 has, and an older one fails on them with a
// message about a module rather than about itself.
const [major] = process.versions.node.split('.').map(Number);
if (major < 22) {
  console.error(`fp-plugin needs Node 22 or later; this is ${process.versions.node}`);
  process.exit(2);
}
try {
  await import('@jridgewell/remapping');
} catch {
  console.error('the kit has no node_modules of its own: run `bun install` (or `npm install`) in the kit\'s folder once');
  process.exit(2);
}
await import('../lib/cli.mjs');
