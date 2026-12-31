import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { agentPrompt } from '../src/agent-adapter.mjs'
import { vibePlanApply } from '../src/spec-apply.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { commit, fixture, git } from './helpers/landing-fixture.mjs'
import { vibeTask } from './helpers/unit-policy.mjs'

test('request instructions fit the previous budget without loading a planning skill', async () => {
  const prompt = await agentPrompt({ role: 'unit', workspace: process.cwd(), tag: 'ab', recovery: { reason: 'request', request: 'Work' } }, 'codex')
  const instructions = prompt.slice(prompt.indexOf('Run one gusta-start'), prompt.indexOf('Assignment JSON:'))
  assert.ok(instructions.length <= 5260 && Buffer.byteLength(instructions) <= 6998)
  assert.doesNotMatch(instructions, /gusta-(?:update-ssot|create-task)|Do not implement/)
  let last = -1
  for (const step of ['Work', 'vibe status --section summary', 'vibe brief', 'vibe plan-apply --commit', 'vibe plan-push', 'vibe task start', 'vibe check --tier task', 'vibe task done']) {
    const index = instructions.indexOf(step)
    assert.ok(index > last, step)
    last = index
  }
})

// Real checkout and task lifecycle, deterministic adapter, no model, remote or integration branch.
async function runRequest(t, { count = 1, handoff, broken = false } = {}) {
  const { root, temporary } = await fixture(t, [])
  const requestFile = path.join(temporary, 'request.txt'), file = path.join(temporary, 'plan.json')
  const tasks = Array.from({ length: count }, (_, i) => ({ key: 'item-' + i, title: 'Item ' + i, decisions: ['ARCH-1'],
    goal: 'Write an item.', acceptance: ['Check the item.'], ...(i ? { dep: ['item-0'] } : {}) }))
  await writeFile(requestFile, 'Write items.')
  await writeFile(file, JSON.stringify({ schemaVersion: 1, tasks }))
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: trunk\n- push: false\n')
  const base = await commit(root, 'settings')
  await git(root, 'switch', '-c', 'implementation')
  const events = [], tag = 'test', check = { command: 'node --test item.test.mjs', ok: false }
  const done = (kind, id) => ({ exitCode: 0, result: { kind, id, outcome: 'completed', next: '', pushed: false } })
  const execute = async (_, job) => {
    if (job.role === 'reviewer') {
      events.push(['review', job.taskId, job.baseCommit, job.commit])
      return { exitCode: 0, result: { verdict: 'approved', summary: 'Ready', findings: [] } }
    }
    let id = job.brief?.taskId
    if (job.recovery?.reason === 'request') {
      events.push('request')
      const plan = await vibePlanApply({ targetRoot: root, tag, file, commit: true })
      if (handoff === 'cut') return { exitCode: 1, stopped: 'unit-timeout', result: null }
      if (handoff === 'todo') return done('planning', plan.tasks.map(task => task.id).join(' '))
      id = plan.tasks[0].id
    } else events.push(['implement', id])
    const options = { targetRoot: root, tag, task: id }
    await vibeTask({ ...options, step: 'start' })
    const taskFile = path.join(root, 'spec/tasks', id + '.item-' + (Number(id.slice(1)) - 1) + '.md')
    const content = (await readFile(taskFile, 'utf8')).replace('- [ ]', '- [v]').replace('outcome: -', 'outcome: item written').replace('verified: -', 'verified: item check')
    await writeFile(taskFile, content)
    await writeFile(path.join(root, id + '.txt'), 'item')
    await vibeTask({ ...options, step: 'done' })
    await commit(root, 'finish ' + id)
    return { ...done('task', id), checks: { last: [check] } }
  }
  const result = await vibeLoop({ tag, requestFile, targetRoot: root, adapter: 'fixture', review: 'all', maxUnits: broken ? 1 : 4, integrationWait: false }, {
    prepareWorkspace: async () => ({ root }), preflight: async () => ({ ok: true, checks: [] }), monitor: async () => null,
    catalog: async () => null, ranking: async () => null, syncLand: async () => ({ ok: true, action: 'none' }),
    execute, compare: async ({ before, runs }) => {
      events.push(['compare', before, runs])
      return { added: broken ? runs : [], older: broken ? [] : runs, notCompared: [] }
    },
    merge: async () => { events.push('merge'); return { ok: true } },
    integration: async () => ({ ok: true, merged: !broken, landed: broken ? null : (await git(root, 'rev-parse', 'HEAD')).stdout.trim() }),
    prune: async () => ({ ok: true }),
  })
  assert.ok(!result.error, result.error)
  return { result: JSON.parse(await readFile(result.manifest, 'utf8')), events, base, check, root }
}

test('one request unit plans and closes, compares its checks, gets reviewed and merges once', async t => {
  const { result, events, base, check } = await runRequest(t)
  assert.equal(result.reason, 'scope-done')
  assert.equal(result.units, 1)
  assert.equal(result.objectiveComplete, true)
  assert.deepEqual(result.finished, ['T001'])
  assert.deepEqual(result.scope, ['T001'])
  assert.deepEqual(events, ['request', ['compare', base, [check]], ['review', 'T001', base, result.dispatches[0].head], 'merge'])
})

for (const [count, handoff] of [[2, 'todo'], [1, 'todo'], [1, 'cut']]) {
  test('request hands off ' + count + ' task(s) after ' + handoff + ' without planning again', async t => {
    const { result, events } = await runRequest(t, { count, handoff })
    const ids = count === 2 ? ['T001', 'T002'] : ['T001']
    assert.deepEqual(events.filter(e => e === 'request' || e[0] === 'implement'), ['request', ...ids.map(id => ['implement', id])])
    assert.deepEqual(result.finished, ids)
    assert.equal(result.reason, 'scope-done')
    assert.equal(result.objectiveComplete, true)
  })
}

test('a new failure reopens the self-claimed task for repair before review or merge', async t => {
  const { result, events, root } = await runRequest(t, { broken: true })
  assert.equal(result.dispatches[0].checkGate.held, true)
  assert.equal(result.recovery.taskId, 'T001')
  assert.equal(result.checkGates.T001.repairs, 1)
  assert.deepEqual(result.finished, [])
  assert.equal(events.length, 2)
  assert.match(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /T001 .*doing@\d+\.test/)
})
