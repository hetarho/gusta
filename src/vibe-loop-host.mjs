import { readFile, rm } from 'node:fs/promises'
import { startDailyRead } from './usage-read.mjs'
import { vibeLoop } from './vibe-loop.mjs'

// The detached loop host (`vibe loop --detach` spawns it with a one-time config file). It is the process that
// routes, so it carries the same daily usage read as the attached CLI entry. deps.loop replaces the loop.
export async function runLoopHost(file, deps = {}) {
  const options = JSON.parse(await readFile(file, 'utf8'))
  await rm(file)
  return (deps.loop ?? vibeLoop)(options, { dailyRead: startDailyRead })
}
