#!/usr/bin/env node
import { hubMain } from '../src/vibe-ab-hub.mjs'
import { abPublish } from '../src/vibe-ab.mjs'
try { await hubMain(process.argv.slice(2), { publish: (root, slug) => abPublish({ targetRoot: root, slug, pending: false }) }) }
catch (error) { process.stderr.write(`${error.stack ?? error.message}\n`); process.exit(1) }
