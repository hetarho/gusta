import { spawn } from 'node:child_process'
import { startWork } from '../../src/work-groups.mjs'
import { detachWork, workRunStatus } from '../../src/work-runner.mjs'
import { fakeAgy } from './agy-fixture.mjs'
import { checkFile, seed } from './work-fixture.mjs'

// Makes `root` a project whose plan `name` runs on a silent agy worker: `/stop <name>` proposes to stop it, and the
// approval stops it. `temporary`: a folder outside the project. Returns the plan and the environment that finds the worker.
// `ended()` ends the run when it still runs and resolves when the process of the run is gone. A stopped run still records
// its end under `root` after the answer to the approval, so whoever removes `root` awaits `ended()` first (ARCH-34).
export async function runningPlan(t, root, temporary, name = 'sample') {
  await seed(root, temporary)
  const { env } = await fakeAgy(temporary, 'setTimeout(() => process.exit(1), 60000)')
  const group = { targetRoot: root, work: name }
  await startWork({ targetRoot: root, name, tasks: 'T001', review: 'all', verify: [checkFile('shared.txt')] })
  let host, gone
  const ended = async () => {
    if (!host) return
    // The signal `/stop` sends: the run stops its worker and records its end. One that already has it takes it again.
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM')
    host.ref()
    await gone
  }
  // For a caller that removes `root` in a later hook, and for a test that failed before it stopped its run.
  t.after(ended)
  await detachWork({ ...group, env, workers: [{ provider: 'agy' }], maxDispatches: 5 }, { spawn(...args) {
    host = spawn(...args)
    gone = new Promise(resolve => { host.once('exit', resolve); host.once('error', resolve) })
    return host
  } })
  return { group, env, ended, running: async () => (await workRunStatus(group)).running }
}
