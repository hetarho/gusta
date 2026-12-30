import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'
import { vibeLoop } from '../../src/vibe-loop.mjs'
import { openSessionWorkspace, vibeIntegration } from '../../src/integration-run.mjs'
import { openIntegration } from '../../src/integration-gate.mjs'
import { vibeSession } from '../../src/vibe-session.mjs'
import { fixture, git, archiveTask } from './vibe-fixture.mjs'

// A project whose full check is one named check per file: it passes once the file says good.
const files = (...names) => names.map((name) => `${name}.txt`)
export async function closing(t, names, settings = {}) {
  const { root, temporary } = await fixture(t, 1), counter = path.join(temporary, 'runs')
  const command = (name) => `node -e "const fs=require('node:fs');fs.appendFileSync('${counter}','${name}');if(fs.readFileSync('${name}.txt','utf8')!=='good')process.exit(1)"`
  await writeFile(path.join(root, 'checks.json'), JSON.stringify({ schemaVersion: 1, checks: names.map((name) => ({ id: name, tier: 'batch', inputs: files(name), command: command(name) })) }))
  for (const file of files(...names)) await writeFile(path.join(root, file), 'good')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - plan: `checks.json`\n\n## chg\n- r1 261101 initial\n')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'configure checks'); await git(root, 'branch', 'delivery')
  const units = [], work = {}, options = { targetRoot: root, tag: 'fix01', provider: 'codex', maxUnits: 9, integrationWait: false, tasks: ['T001'], ...settings }
  const deps = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, execute: async (opt, job) => {
    const id = job.brief.taskId
    units.push(id); await archiveTask(job.workspace, id)
    await work[id]?.(job.workspace)
    await writeFile(path.join(job.workspace, `${id}.log`), id)
    await git(job.workspace, 'add', '-A'); await git(job.workspace, 'commit', '-qm', `finish ${id}`)
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
  } }
  const edit = (values) => async (cwd) => { for (const [name, value] of Object.entries(values)) await writeFile(path.join(cwd, `${name}.txt`), value) }
  const rerun = (run) => vibeLoop({ ...options, tasks: run.gate.pendingRepairTasks, maxUnits: run.continuation.remainingUnits, deadline: run.deadline }, deps)
  return { root, units, work, edit, options, deps, rerun, runs: () => readFile(counter, 'utf8'), shows: (ref) => git(root, 'show', ref).catch(() => null), record: async () => (await (await openIntegration(await vibeSession({ targetRoot: root }))).read()).state }
}
export const peer = async (root, tag, edit) => {
  const session = await openSessionWorkspace({ targetRoot: root, kind: 'start', tag })
  await edit(session.root); await git(session.root, 'add', '-A'); await git(session.root, 'commit', '-qm', `work of ${tag}`)
  const merged = await vibeIntegration({ targetRoot: session.root, tag, step: 'merge' })
  assert.equal(merged.ok, true, JSON.stringify(merged))
  return session.root
}
