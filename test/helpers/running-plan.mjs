import { startWork } from '../../src/work-groups.mjs'
import { stopWorkRun, workRun, workRunStatus } from '../../src/work-runner.mjs'
import { fakeAgy } from './agy-fixture.mjs'
import { checkFile, seed } from './work-fixture.mjs'

// Makes `root` a project whose plan `name` runs on a silent agy worker: `/stop <name>` proposes to stop it, and the
// approval stops it. `temporary`: a folder outside the project. Returns the plan and the environment that finds the worker.
export async function runningPlan(t, root, temporary, name = 'sample') {
  await seed(root, temporary)
  const { env } = await fakeAgy(temporary, 'setTimeout(() => process.exit(1), 60000)')
  const group = { targetRoot: root, work: name }
  await startWork({ targetRoot: root, name, tasks: 'T001', review: 'all', verify: [checkFile('shared.txt')] })
  await workRun({ ...group, env, detach: true, workers: [{ provider: 'agy' }], maxDispatches: 5 })
  // A test stops its run: this is for one that failed before.
  t.after(() => workRunStatus(group).then(status => status.running && stopWorkRun(group)).catch(() => {}))
  return { group, env, running: async () => (await workRunStatus(group)).running }
}
