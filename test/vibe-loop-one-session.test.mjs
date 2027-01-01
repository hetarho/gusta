import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { agentPrompt, recoveryText } from '../src/agent-adapter.mjs'
import { vibePlanApply } from '../src/spec-apply.mjs'
import { vibePlanPush, vibePlanSync } from '../src/vibe-plan.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { commit, fixture, git } from './helpers/landing-fixture.mjs'
import { vibeTask } from './helpers/unit-policy.mjs'

test('request instructions fit their budget without loading a planning skill', async () => {
  const prompt = await agentPrompt({ role: 'unit', workspace: process.cwd(), tag: 'ab', requestFile: '/tmp/request.txt', recovery: { reason: 'request', request: 'Work' } }, 'codex')
  const instructions = prompt.slice(prompt.indexOf('Run one gusta-start'), prompt.indexOf('Assignment JSON:'))
  // Measured 5818 characters and 7587 bytes with the breadth rule (T1030).
  assert.ok(instructions.length <= 5850 && Buffer.byteLength(instructions) <= 7620)
  assert.doesNotMatch(instructions, /gusta-(?:update-ssot|create-task)|Do not implement/)
  assert.match(instructions, /For handoff run cliCommand vibe task gaps <new IDs> --request-file '\/tmp\/request\.txt' .*impl notes.*SSOT.*narrowed.*vibe plan-push/)
  assert.match(instructions, /also when gaps are skipped, compare the whole plan with the request: .*as broad as written .*each kind the code already takes\. .*impl notes and with cliCommand vibe inbox add --kind decided .*--about direction/)
  assert.ok(instructions.indexOf('compare the whole plan') < instructions.indexOf('vibe plan-apply --commit'))
  assert.doesNotMatch(prompt.slice(prompt.indexOf('Assignment JSON:')), /requestFile/)
  let last = -1
  for (const step of ['Work', 'cliCommand vibe status --section summary', 'cliCommand vibe brief <IDs>', 'cliCommand vibe plan-apply --schema',
    'cliCommand vibe plan-apply --commit --file <json> --tag ab', 'cliCommand vibe plan-push --commit <sha>', 'cliCommand vibe task start <ID> --tag ab',
    'cliCommand vibe check --tier task --task <ID> -- <command>', 'cliCommand vibe task done <ID> --tag ab']) {
    const index = instructions.indexOf(step)
    assert.ok(index > last, step)
    last = index
  }
})

// Real checkout and task lifecycle, deterministic adapter, no model, external service or integration branch.
async function runRequest(t, { count = 1, handoff, replay, broken = false, local = false, remote = false, maxUnits } = {}) {
  const { root, temporary } = await fixture(t, [])
  const requestFile = path.join(temporary, 'request.txt'), file = path.join(temporary, 'plan.json')
  const tasks = Array.from({ length: count }, (_, i) => ({ key: 'item-' + i, title: 'Item ' + i, decisions: ['ARCH-1'],
    goal: 'Write an item.', acceptance: ['Check the item.'], ...(i ? { dep: ['item-0'] } : {}) }))
  await writeFile(requestFile, 'Write items.')
  await writeFile(file, JSON.stringify({ schemaVersion: 1, tasks }))
  if (remote) {
    // A configured remote without a plan branch. Publication updates only refs/heads/plans.
    const bare = path.join(temporary, 'remote.git')
    await git(root, 'init', '--bare', bare)
    await git(root, 'remote', 'add', 'origin', bare)
  }
  const offline = remote ? '- session-push: false\n- coord-push: false\n' : ''
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: trunk\n- plan: ${local ? '-' : 'plans'}\n- push: false\n${offline}`)
  const base = await commit(root, 'settings')
  if (!local) await git(root, 'branch', 'plans')
  const publish = () => !local && git(root, 'update-ref', 'refs/heads/plans', 'HEAD', base)
  await git(root, 'switch', '-c', 'implementation')
  const events = [], tag = 'test', check = { command: 'node --test item.test.mjs', ok: false }
  const partial = ['continue', 'partial-cut', 'parked', 'later-park', 'later-wait'].includes(handoff)
  const reviewed = new Set()
  const done = (kind, id) => ({ exitCode: 0, result: { kind, id, outcome: 'completed', next: '', pushed: false } })
  const execute = async (_, job) => {
    if (job.role === 'reviewer') {
      if (partial) for (const { base, head } of job.ranges ?? [{ base: job.baseCommit, head: job.commit }]) {
        const commits = await git(root, 'rev-list', base + '..' + head)
        for (const sha of commits.stdout.trim().split('\n')) reviewed.add(sha)
      }
      events.push(['review', job.taskId, job.baseCommit, job.commit])
      return { exitCode: 0, result: { verdict: 'approved', summary: 'Ready', findings: [] } }
    }
    let id = job.brief?.taskId
    assert.equal(job.requestFile, job.recovery?.reason === 'request' ? requestFile : undefined)
    if (job.recovery?.reason === 'request') {
      assert.equal(job.recovery.requestFile, undefined)
      if (!events.length && (replay || handoff === 'sync')) {
        const other = path.join(temporary, 'other')
        await git(root, 'worktree', 'add', other, 'plans')
        const first = await vibePlanApply({ targetRoot: other, tag: 'other', file, commit: true })
        assert.equal(first.tasks[0].id, 'T001')
        if (!replay) await vibePlanSync({ targetRoot: root })
        await writeFile(file, JSON.stringify({ schemaVersion: 1, tasks: [{ ...tasks[0], key: 'item-1', title: 'Item 1' }] }))
      }
      if (['empty', 'sync'].includes(handoff) && !events.length) {
        events.push('continue planning')
        return { exitCode: 0, result: { ...done('planning', '-').result, outcome: 'continue' } }
      }
      if (events[0] === 'continue planning') assert.match(recoveryText(job.recovery), /plan-apply/)
      if (job.recovery.from) {
        events.push('publish')
        assert.equal(job.recovery.from, base)
        assert.doesNotMatch(recoveryText(job.recovery), /plan-apply/)
        assert.match(recoveryText(job.recovery), /compare the whole plan with the request/)
        assert.match(recoveryText(job.recovery), /plan-push --commit/)
        if (handoff === 'refused') return { exitCode: 0, result: { kind: 'planning', id: 'T001', outcome: 'parked', pushed: false, next: '' } }
        await publish()
        return done('planning', 'T001')
      }
      events.push('request')
      const plan = await vibePlanApply({ targetRoot: root, tag, file, commit: true })
      if (replay) {
        // The measured sessions rebased onto the competing plan before publishing again.
        if (replay === 'continue') {
          await assert.rejects(git(root, 'rebase', 'plans'))
          const state = 'spec/STATE.md'
          assert.equal((await git(root, 'diff', '--name-only', '--diff-filter=U')).stdout.trim(), state)
          const upstream = (await git(root, 'show', 'plans:' + state)).stdout
          const row = (await git(root, 'show', plan.commit + ':' + state)).stdout.match(/^\| T002 .*$/m)[0]
          await writeFile(path.join(root, state), upstream.replace(/^\| T001 .*$/m, line => line + '\n' + row))
          await git(root, 'update-index', state)
          await git(root, '-c', 'core.editor=true', 'rebase', '--continue')
        }
        const pushed = await vibePlanPush({ targetRoot: root, tag, commit: ['HEAD'] })
        assert.equal(pushed.merge, replay === 'merge' ? 'merge' : 'none')
        assert.notEqual(pushed.published, plan.commit)
      } else if (handoff === 'cut' || handoff === 'restart' || partial) await publish()
      if (handoff === 'restart') {
        process.listeners('SIGTERM').at(-1)('SIGTERM')
        return { exitCode: 1, stopped: 'signal', signal: 'SIGTERM', result: null }
      }
      if (['cut', 'unpublished', 'refused'].includes(handoff)) return { exitCode: 1, stopped: 'unit-timeout', result: null }
      if (handoff === 'todo') return done('planning', plan.tasks.map(task => task.id).join(' '))
      id = plan.tasks[0].id
    } else events.push(['implement', id])
    const options = { targetRoot: root, tag, task: id }
    if (events.length === 2 && handoff === 'later-park') return { exitCode: 0, result: { ...done('task', id).result, outcome: 'parked' } }
    if (events.length === 2 && handoff === 'later-wait') {
      const blocker = { dependency: 'external job', resume: 'job finished', until: 'false' }
      return { exitCode: 0, result: { ...done('task', id).result, outcome: 'blocked', blocker } }
    }
    if (!partial || ['parked', 'later-park'].includes(handoff) || job.recovery?.reason === 'request') await vibeTask({ ...options, step: 'start' })
    const taskFile = path.join(root, 'spec/tasks', id + '.item-' + (Number(id.slice(1)) - 1) + '.md')
    if (partial && job.recovery?.reason === 'request') {
      await writeFile(path.join(root, 'first.txt'), 'first part')
      await commit(root, 'start ' + id)
      const checks = { last: [check] }
      if (handoff === 'parked') return { exitCode: 0, result: { ...done('task', id).result, outcome: 'parked' }, checks }
      return handoff === 'partial-cut' ? { exitCode: 1, stopped: 'unit-timeout', result: null, checks }
        : { exitCode: 0, result: { ...done('task', id).result, outcome: 'continue', next: 'finish' }, checks }
    }
    const content = (await readFile(taskFile, 'utf8')).replace('- [ ]', '- [v]')
      .replace(/^## result\n[\s\S]*$/m, '## result\n- outcome: item written\n- at: -\n- verified: item check\n- limits: -\n')
    await writeFile(taskFile, content)
    await writeFile(path.join(root, id + '.txt'), 'item')
    await vibeTask({ ...options, step: 'done' })
    await commit(root, 'finish ' + id)
    return { ...done('task', id), checks: { last: partial ? [] : [check] } }
  }
  const limit = maxUnits ?? (broken ? (partial ? 2 : 1) : 4)
  const run = () => vibeLoop({ tag, requestFile, targetRoot: root, adapter: 'fixture', review: 'all', maxUnits: limit, integrationWait: false }, {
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
  if (handoff === 'restart') assert.equal((await run()).reason, 'signal')
  const result = await run()
  assert.ok(!result.error, result.error)
  return { result: JSON.parse(await readFile(result.manifest, 'utf8')), events, base, reviewed, check, root, run }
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

for (const replay of ['merge', 'continue']) {
  test('request adopts only its own closed task after publication via ' + replay, async t => {
    const { result, events } = await runRequest(t, { replay })
    assert.deepEqual(result.scope, ['T002'])
    assert.deepEqual(result.finished, ['T002'])
    assert.equal(result.units, 1)
    assert.equal(events.at(-1), 'merge')
  })
}

test('request keeps its own claim after rebase and plan-push', async t => {
  const { result } = await runRequest(t, { replay: 'continue', handoff: 'continue', maxUnits: 1 })
  assert.deepEqual(result.scope, ['T002'])
  assert.equal(result.checkGates.T002.selfClaimed, true)
  assert.deepEqual(result.finished, [])
})

for (const [count, handoff] of [[2, 'todo'], [1, 'todo'], [1, 'cut'], [2, 'cut'], [1, 'restart']]) {
  test('request hands off ' + count + ' task(s) after ' + handoff + ' without planning again', async t => {
    const { result, events } = await runRequest(t, { count, handoff })
    const ids = count === 2 ? ['T001', 'T002'] : ['T001']
    assert.deepEqual(events.filter(e => e === 'request' || e === 'publish' || e[0] === 'implement'), ['request', ...ids.map(id => ['implement', id])])
    assert.deepEqual(result.finished, ids)
    assert.equal(result.reason, 'scope-done')
    assert.equal(result.objectiveComplete, true)
  })
}

for (const [handoff, own] of [['empty', 'T001'], ['sync', 'T002']]) {
  test('unfinished planning resumes without adopting other tasks after ' + handoff, async t => {
    const { result, events } = await runRequest(t, { handoff })
    assert.deepEqual(events.slice(0, 2), ['continue planning', 'request'])
    assert.deepEqual(result.scope, [own])
    assert.deepEqual(result.finished, [own])
    assert.equal(result.objectiveComplete, true)
  })
}

for (const [mode, config] of [['published', {}], ['local', { local: true }], ['local plan with remote', { remote: true }]]) {
  test(mode + ' continuation keeps its first check and both implementation commits in review', async t => {
    const { result, events, base, reviewed, check } = await runRequest(t, { ...config, handoff: 'continue' })
    assert.deepEqual(events.slice(0, 3), ['request', ['implement', 'T001'], ['compare', base, [check]]])
    assert.equal(result.dispatches.length, 2)
    for (const { head } of result.dispatches) assert.ok(reviewed.has(head), head)
    assert.equal(result.objectiveComplete, true)
  })

  test(mode + ' cut during implementation keeps the failed first check and holds the later close', async t => {
    const { result, events, base, check } = await runRequest(t, { ...config, handoff: 'partial-cut', broken: true })
    assert.deepEqual(events, ['request', ['implement', 'T001'], ['compare', base, [check]]])
    assert.equal(result.dispatches[1].checkGate.held, true)
    assert.deepEqual(result.finished, [])
  })
}

for (const handoff of ['parked', 'later-park']) test(handoff + ' releases the claim but holds the commits out of integration', async t => {
  const parkedAt = handoff === 'later-park' ? 2 : 1
  const { result, events, root, base, check, reviewed, run } = await runRequest(t, { handoff })
  assert.equal(result.reason, 'parked-only')
  assert.equal(result.units, parkedAt)
  assert.equal(result.dispatches.at(-1).result.outcome, 'parked')
  assert.deepEqual(events, parkedAt === 1 ? ['request'] : ['request', ['implement', 'T001']])
  assert.ok(result.dispatches.every(entry => entry.task === 'T001' && !entry.subject))
  assert.match(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /T001 .*todo/)
  assert.match(await readFile(path.join(root, 'spec/tasks/T001.item-0.md'), 'utf8'), /> st:todo /)
  assert.equal(result.request.planned, true)
  assert.equal(result.recovery, null)
  assert.deepEqual(result.scope, ['T001'])
  assert.deepEqual(result.finished, [])
  assert.equal(result.checkGates.T001.base, base)
  assert.deepEqual(result.checkGates.T001.runs, [check])
  assert.equal(result.taskParts.T001.parts.at(-1).head, result.dispatches[0].head)
  assert.equal(result.integration, null)

  // Once runnable again, the same tag must judge the earlier work before landing it.
  const resumed = await run()
  assert.equal(resumed.reason, 'scope-done', resumed.error)
  assert.deepEqual(events.slice(parkedAt, parkedAt + 2), [['implement', 'T001'], ['compare', base, [check]]])
  assert.deepEqual(events.slice(parkedAt + 2).map(event => Array.isArray(event) ? event[0] : event), ['review', 'merge'])
  assert.ok(reviewed.has(result.dispatches[0].head))
  assert.ok(reviewed.has(resumed.integration.landed))
})

for (const [handoff, maxUnits] of [['continue', 1], ['later-wait', 2]]) test(handoff + ' keeps unfinished implementation out of integration', async t => {
  const { result, check, events } = await runRequest(t, { handoff, maxUnits })
  assert.equal(result.dispatches.length, maxUnits)
  if (handoff === 'later-wait') assert.equal(result.dispatches.at(-1).waiting, true)
  assert.deepEqual(result.checkGates.T001.runs, [check])
  assert.equal(result.taskParts.T001.parts.at(-1).head, result.dispatches[0].head)
  assert.equal(events.includes('merge'), false)
  assert.equal(result.integration, null)
})

test('a cut before publication resumes the original plan before implementation', async t => {
  const { result, events } = await runRequest(t, { handoff: 'unpublished' })
  assert.deepEqual(events.slice(0, 3), ['request', 'publish', ['implement', 'T001']])
  assert.deepEqual(result.finished, ['T001'])
})

test('a refused publication after a cut keeps the plan parked and out of integration', async t => {
  const { result, events, base } = await runRequest(t, { handoff: 'refused' })
  assert.deepEqual(events, ['request', 'publish'])
  assert.equal(result.request.planned, false)
  assert.equal(result.reason, 'parked-only')
  assert.equal(result.recovery.from, base)
})

test('a new failure reopens the self-claimed task for repair before review or merge', async t => {
  const { result, events, root } = await runRequest(t, { broken: true })
  assert.equal(result.dispatches[0].checkGate.held, true)
  assert.equal(result.recovery.taskId, 'T001')
  assert.equal(result.checkGates.T001.repairs, 1)
  assert.deepEqual(result.finished, [])
  assert.equal(events.length, 2)
  assert.match(await readFile(path.join(root, 'spec/STATE.md'), 'utf8'), /T001 .*doing@\d+\.test/)
})
