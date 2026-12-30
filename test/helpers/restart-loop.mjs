import { vibeLoop } from './unit-policy.mjs'
import { readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { quiet } from './review-loop.mjs'

export const TAG = 'cut01'
export const loopFile = (root) => path.join(root, `.git/gusta/v1/loops/${TAG}/loop.json`)
export const record = async (root) => JSON.parse(await readFile(loopFile(root), 'utf8'))
// Runs until its first unit has done `work`, then puts back the record and the lock of that moment.
export async function vanish(root, options, work, deps = {}) {
  const lock = path.join(root, '.git/gusta-vibe-loop.lock'), jobs = []
  let left, held
  await vibeLoop({ targetRoot: root, tag: TAG, maxUnits: 6, ...options }, { ...quiet, ...deps, execute: async (_options, job, directory) => {
    jobs.push(job)
    left = await record(root); held = await readFile(lock, 'utf8')
    await work(job, directory, left)
    await writeFile(path.join(directory, 'STOP'), 'stop\n')
    return { exitCode: 1, stopped: 'stop-file', result: null }
  } })
  await rm(path.join(path.dirname(loopFile(root)), 'STOP'))
  await writeFile(lock, held)
  await writeFile(loopFile(root), JSON.stringify({ ...left, supervisor: null }))
  return { left, job: jobs[0] }
}
export const resume = (root, options, execute, deps = {}) => vibeLoop({ targetRoot: root, tag: TAG, maxUnits: 6, ...options }, { ...quiet, bootedAt: () => Date.now() + 60000, ...deps, execute: async (_options, job, directory) => execute(job, directory) })
