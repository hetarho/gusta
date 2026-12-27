#!/usr/bin/env node
import { runLoopHost } from '../src/vibe-loop-host.mjs'
try {
  const result = await runLoopHost(process.argv[2])
  process.stdout.write(`${JSON.stringify(result)}\n`)
  if (!result.ok) process.exitCode = 1
} catch (error) { process.stderr.write(`${error.stack ?? error.message}\n`); process.exitCode = 1 }
