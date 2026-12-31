import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { executeVibeUnit } from '../src/vibe-loop.mjs'

const passed = async () => ({ ok: true, checks: [] })
const opts = (root, extra = {}) => ({ targetRoot: root, tag: 'turn01', provider: 'claude', maxUnits: 6, review: 'all', ...extra })
async function completeTask(root, id) {
  await archiveTask(root, id)
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'src', `${id}.js`), `// ${id}\n`)
  await git(root, 'add', 'spec', 'src')
  await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
async function turnFolder(t) {
  const folder = await mkdtemp(path.join(tmpdir(), 'gusta-turn-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}
async function entries(folder) {
  const names = (await readdir(folder).catch(() => [])).filter((name) => /^loop-[a-f0-9-]{36}\.json$/.test(name))
  return Promise.all(names.map(async (name) => {
    const { pid, space, born, ...entry } = JSON.parse(await readFile(path.join(folder, name), 'utf8'))
    assert.equal(pid, process.pid)
    return entry
  }))
}
// The loop with a host that records what the turn folder holds while each session and the gate run.
async function run(t, root, folder, { before = async () => {}, extra = {} } = {}) {
  const seen = []
  const look = async (at) => { for (const entry of folder ? await entries(folder) : []) seen.push([at, entry]) }
  const result = await vibeLoop(opts(root, { ...extra, ...(folder ? { env: { GUSTA_CHAT_PROGRESS: folder } } : {}) }), { preflight: passed, push: async () => ({ ok: true, pushed: null }),
    check: async () => { await look('gate'); return { ok: true } },
    execute: async (options, job) => {
      await before(job)
      if (job.role === 'reviewer') {
        await look(`review ${job.taskId}`)
        return { exitCode: 0, result: { verdict: job.taskId === 'T001' ? 'changes_requested' : 'approved', summary: 'reviewed', findings: job.taskId === 'T001' ? [{ priority: 'P1', where: 'src/T001.js:1', message: 'Drops the key.' }] : [] } }
      }
      await look(`unit ${job.brief.taskId}`)
      return completeTask(root, job.brief.taskId)
    } })
  return { result, seen }
}

test('a loop with a turn folder writes its running task, phase and counts at each change of phase, with no session of its own', async (t) => {
  const { root } = await fixture(t, 2)
  const folder = await turnFolder(t)
  const { result, seen } = await run(t, root, folder)
  assert.equal(result.ok, true, result.error)
  // One file for the run. The fix task that T001's review adds raises the total.
  assert.deepEqual(seen, [
    ['unit T001', { task: 'T001', phase: 'implementation', completed: 0, total: 2 }],
    ['review T001', { task: 'T001', phase: 'review', completed: 0, total: 2 }],
    ['unit T003', { task: 'T003', phase: 'implementation', completed: 1, total: 3 }],
    ['review T003', { task: 'T003', phase: 'review', completed: 1, total: 3 }],
    ['unit T002', { task: 'T002', phase: 'implementation', completed: 2, total: 3 }],
    ['review T002', { task: 'T002', phase: 'review', completed: 2, total: 3 }],
    ['gate', { task: 'T002', phase: 'verification', completed: 3, total: 3 }],
  ])
  // The run takes its file with it, the integrated IDs stay, and only units and reviews were sessions.
  assert.deepEqual((await readdir(folder)).filter((name) => !name.startsWith('integrated-')), [])
  assert.equal(result.units, 3)
})

test('without a turn folder, with one that cannot be written and after the turn ended, the loop works as before', async (t) => {
  const plain = await fixture(t, 2)
  const expected = await run(t, plain.root, null)
  assert.equal(expected.result.ok, true, expected.result.error)
  const outcome = ({ result }) => [result.ok, result.reason, result.units]

  const closed = await fixture(t, 2), locked = await turnFolder(t)
  await chmod(locked, 0o500)
  const refused = await run(t, closed.root, locked).finally(() => chmod(locked, 0o700))
  assert.deepEqual(outcome(refused), outcome(expected))
  assert.deepEqual(refused.seen, [])

  // The turn ends while the second task runs: its folder is gone.
  const ended = await fixture(t, 2), folder = await turnFolder(t)
  const gone = await run(t, ended.root, folder, { before: async (job) => { if (job.brief?.taskId === 'T002') await rm(folder, { recursive: true, force: true }) } })
  assert.deepEqual(outcome(gone), outcome(expected))
  assert.deepEqual(gone.seen.map(([at]) => at), ['unit T001', 'review T001', 'unit T003', 'review T003'])
})

test('a unit session gets its task beside the turn folder, so its checks name the task', async (t) => {
  const { root, temporary, initial } = await fixture(t)
  const folder = await turnFolder(t)
  const file = path.join(temporary, 'session.cjs'), adapter = path.join(temporary, 'adapter.json'), directory = path.join(temporary, 'logs')
  await mkdir(directory)
  // The session's check reporter, as `vibe check` uses it inside a unit.
  const reporter = JSON.stringify(new URL('../src/chat-progress.mjs', import.meta.url).href)
  await writeFile(file, `process.stdin.resume().on('end',async()=>{const {checkProgress}=await import(${reporter});const p=checkProgress({GUSTA_CHAT_PROGRESS:process.env.GUSTA_CHAT_PROGRESS,GUSTA_TIER:'task'});const fs=require('node:fs'),d=process.env.GUSTA_CHAT_PROGRESS;const name=fs.readdirSync(d).find(n=>n.startsWith('check-'));fs.writeFileSync(${JSON.stringify(path.join(temporary, 'seen.json'))},fs.readFileSync(d+'/'+name));p.close();console.log(JSON.stringify({kind:'none',id:'',outcome:'no_work',pushed:false,next:''}))});`)
  await writeFile(adapter, JSON.stringify({ command: process.execPath, args: [file] }))
  const job = { workspace: root, role: 'unit', diffBase: initial, brief: { taskId: 'T001' } }
  const receipt = await executeVibeUnit({ adapter, tag: 'turn01', env: { GUSTA_CHAT_PROGRESS: folder } }, job, directory, { stopFile: path.join(directory, 'STOP'), deadline: Date.now() + 30000, timeoutMs: 30000 })
  assert.equal(receipt.exitCode, 0, receipt.error)
  assert.equal(JSON.parse(await readFile(path.join(temporary, 'seen.json'), 'utf8')).task, 'T001')
})

const record = async (file) => JSON.parse(await readFile(file, 'utf8'))

test('the record of a loop has the conversation that started or resumed it, and none without one', async (t) => {
  const { root } = await fixture(t)
  const started = '11111111-1111-4111-8111-111111111111', resumed = '22222222-2222-4222-8222-222222222222'
  const go = async (conversation) => {
    const result = await vibeLoop(opts(root, { review: undefined, maxUnits: 1, env: { GUSTA_WEB_CONVERSATION: conversation } }), { preflight: passed,
      push: async () => ({ ok: true, pushed: null }), check: async () => ({ ok: true }), execute: async (options, job) => completeTask(root, job.brief.taskId) })
    assert.equal(result.ok, true, result.error)
    return record(result.manifest)
  }
  assert.equal((await go(started)).conversation, started)
  assert.equal((await go(resumed)).conversation, resumed)
  assert.equal('conversation' in await go(''), false)
})

test('the record of a loop names its task and phase while a unit, a review, an integration and a verification run, without a turn folder', async (t) => {
  const { root } = await fixture(t, 2)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'settings')
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'session-work')
  const seen = []
  let manifest
  const look = async (at) => {
    const { step } = await record(manifest)
    assert.equal(new Date(step.at).toISOString(), step.at)
    seen.push([at, step.task, step.phase])
  }
  const result = await vibeLoop(opts(root), { preflight: passed, push: async () => ({ ok: true, pushed: null }), check: async () => ({ ok: true }),
    merge: async () => { await look('merge'); return { ok: true, merged: (await git(root, 'rev-parse', 'HEAD')).trim() } },
    integration: async () => { await look('closing'); return { ok: true, verified: true, landed: null, pushed: null } },
    execute: async (options, job, directory) => {
      manifest = path.join(directory, 'loop.json')
      if (job.role === 'reviewer') {
        await look('review')
        return { exitCode: 0, result: { verdict: 'approved', summary: 'reviewed', findings: [] } }
      }
      await look('unit')
      return completeTask(root, job.brief.taskId)
    } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(seen, [
    ['unit', 'T001', 'implementation'], ['review', 'T001', 'review'], ['merge', 'T001', 'integration'],
    ['unit', 'T002', 'implementation'], ['review', 'T002', 'review'], ['merge', 'T002', 'integration'],
    ['closing', 'T002', 'verification'],
  ])
})
