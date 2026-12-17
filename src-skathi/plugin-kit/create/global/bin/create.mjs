#!/usr/bin/env bun
// `bun create @frameplayer/plugin <folder>` (and `bun create frameplayer-plugin <folder>`): the kit's own
// `fp-plugin create`, which this package depends on at its own version.
import { create } from '@frameplayer/plugin/create';

process.exit(await create(process.argv.slice(2)));
