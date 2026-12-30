import test from 'node:test'
import { vibeLoop, vibeTask } from './helpers/unit-policy.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask, runEnd } from './helpers/vibe-fixture.mjs'
import { nextRung, timeboxMs, EXPLORE_EXIT_MS, executeVibeUnit } from '../src/vibe-loop.mjs'
import { vibeStatus } from '../src/vibe.mjs'
import { readSessions } from '../src/coord-doc.mjs'
import { appendInbox } from '../src/state-doc.mjs'
import { recoveryText } from '../src/agent-adapter.mjs'

import { lintSpec } from '../src/spec-lint.mjs'
import { record, vanish, resume } from './helpers/restart-loop.mjs'
import { review } from './helpers/review-loop.mjs'
import { leakedCommits, leakedFiles } from '../src/secret-guard.mjs'
import { redactSecrets } from '../src/toolkit-secrets.mjs'

// Units that end unfinished or close badly: continuation, split, park, the spec gate and its repair.
// (Split from vibe-loop.test.mjs: node --test runs files in parallel, tests in a file in order.)
const passed = async () => ({ ok: true, checks: [] })
const opts = (root) => ({ targetRoot: root, tag: 't060', provider: 'claude', maxUnits: 3 })
async function completeTask(root, id, code = `// ${id}\n`) {
  await archiveTask(root, id)
  await writeFile(path.join(root, 'app.js'), code)
  await git(root, 'add', 'spec', 'app.js')
  await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
// What the run left for other sessions: SESSIONS.md on the coordination branch, and the STATE
// sections that moved there (none may come back).
const sessions = async (root) => readSessions(await git(root, 'show', 'gusta:SESSIONS.md').catch(() => ''))
const movedSections = async (root) => (await readFile(path.join(root, 'spec/STATE.md'), 'utf8')).match(/^## (active|inbox|log)\b/gm) ?? []

const cutUnit = () => ({ exitCode: 1, stopped: 'unit-timeout', result: null })
const published = () => ({ check: async () => ({ ok: true }), push: async () => ({ ok: true, pushed: null }) })

test('a unit cut at its limit hands its uncommitted work to a fresh continuation unit; the run goes on and publishes', async (t) => {
  const { root } = await fixture(t)
  const jobs = []
  let checks = 0, pushes = 0
  const result = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed,
    execute: async (options, job, directory, limits) => {
      jobs.push({ task: job.brief?.taskId, recovery: job.recovery, timeLimit: job.timeLimit, timeoutMs: limits.timeoutMs, clean: await git(root, 'status', '--porcelain') === '' })
      if (jobs.length === 1) {
        await writeFile(path.join(root, 'app.js'), '// half of T001\n')
        await mkdir(path.join(root, 'notes'), { recursive: true }); await writeFile(path.join(root, 'notes/partial.txt'), 'measured\n')
        return cutUnit()
      }
      if (jobs.length === 2) {
        await git(root, 'checkout', job.recovery.snapshot.commit, '--', 'notes/partial.txt')
        assert.equal(await readFile(path.join(root, 'notes/partial.txt'), 'utf8'), 'measured\n')
      }
      return completeTask(root, job.brief.taskId)
    },
    check: async () => { checks++; return { ok: true } }, push: async () => { pushes++; return { ok: true, pushed: null } },
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'no-work')
  assert.deepEqual(jobs.map((job) => job.task), ['T001', 'T001', 'T002', 'T003'])
  assert.ok(jobs.every((job) => job.clean), 'every unit starts from a clean tree')
  assert.equal(jobs[0].recovery, undefined); assert.equal(jobs[0].timeoutMs, 3600000); assert.equal(jobs[0].timeLimit.minutes, 60)
  assert.equal(jobs[1].recovery.reason, 'interrupted'); assert.equal(jobs[1].recovery.cause, 'unit-timeout'); assert.equal(jobs[1].recovery.taskId, 'T001')
  assert.deepEqual(jobs[1].recovery.snapshot.files, ['app.js', 'notes/partial.txt'])
  // The continuation finished the task, so its snapshot ref is gone.
  assert.equal(await git(root, 'for-each-ref', 'refs/gusta/units'), '')
  const events = await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')
  assert.match(events, /"type":"unit-cut"/); assert.doesNotMatch(events, /"type":"failed"/)
  const { record } = await runEnd(result)
  assert.equal(record.dispatches[0].outcome, 'cut (unit-timeout)'); assert.match(record.dispatches[0].leftover.ref, /^refs\/gusta\/units\/t060\//)
  assert.equal(checks, 1); assert.ok(pushes >= 1)
})

test('a task that keeps getting cut is continued, split once, then parked; other tasks still run', async (t) => {
  const { root } = await fixture(t)
  const seen = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 12 }, { preflight: passed, ...published(),
    execute: async (options, job) => {
      const id = job.brief?.taskId
      seen.push(`${id}:${job.recovery?.reason ?? '-'}`)
      if (id !== 'T001') return completeTask(root, id)
      if (job.recovery?.reason === 'split') {
        const file = path.join(root, 'spec/tasks/T001.example.md')
        await writeFile(file, (await readFile(file, 'utf8')).replace('Fix example.', 'Fix the first half of example.'))
        await git(root, 'commit', '-qam', 'narrow T001')
        return { exitCode: 0, result: { kind: 'planning', id: 'T001', outcome: 'completed', pushed: false, next: 'implementation' } }
      }
      await writeFile(path.join(root, 'app.js'), `// attempt ${seen.length}\n`)
      return cutUnit()
    },
  })
  assert.deepEqual(seen, ['T001:-', 'T001:interrupted', 'T001:split', 'T001:-', 'T001:interrupted', 'T002:-', 'T003:-'])
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'parked-only')
  // The park is one inbox line on the coordination branch: no STATE edit and no commit of its own.
  assert.match((await sessions(root)).inbox.join('\n'), /^- \d{6} parked T001: .*refs\/gusta\/units\/t060\/\S+-5\b/m)
  assert.deepEqual([await movedSections(root), await git(root, 'log', '--format=%s', '--grep', 'park T001')], [[], ''])
  const { record, summary } = await runEnd(result)
  assert.deepEqual([summary.finished, summary.leftParked, summary.inbox.parked], [['T002', 'T003'], ['T001'], 1])
  assert.deepEqual(record.snapshots.filter((entry) => !entry.dropped).slice(-1).map(({ ref, task, fileCount }) => [/^refs\/gusta\/units\/t060\/\S+-5$/.test(ref), task, fileCount]), [[true, 'T001', 1]])
})

test('an idle cut counts as a session failure; two stop the run, which still publishes committed work', async (t) => {
  const { root } = await fixture(t)
  let calls = 0, checks = 0, pushes = 0
  const result = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed,
    execute: async (options, job) => ++calls === 1 ? completeTask(root, job.brief.taskId) : cutUnit(),
    check: async () => { checks++; return { ok: true } }, push: async () => { pushes++; return { ok: true, pushed: null } },
  })
  assert.equal(result.reason, 'session-failures'); assert.equal(result.ok, false); assert.equal(calls, 3)
  assert.equal(checks, 1); assert.ok(pushes >= 1)
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

const killed = (stopped = null) => ({ exitCode: 1, stopped, signal: 'SIGTERM', result: null })
const routeOf = ({ route }) => `${route.tool}/${route.model}@${route.effort}`

for (const hostFirst of [false, true]) test(`a unit that ended with its host is no attempt: the next run gives its task to the same route with the snapshot; host signalled first: ${hostFirst}`, async (t) => {
  const { root } = await fixture(t)
  const jobs = []
  const run = (execute) => vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(), execute: async (options, job) => { jobs.push(job); return execute(job) } })
  // The newest listener is the run's own. The test runner has one too, which a real signal would reach.
  const cut = await run(async () => {
    await writeFile(path.join(root, 'app.js'), '// half of T001\n')
    if (hostFirst) { process.listeners('SIGTERM').at(-1)('SIGTERM'); return killed('signal') }
    // The session was first: the host gets its signal while it reads what the unit left.
    setImmediate(process.listeners('SIGTERM').at(-1), 'SIGTERM')
    return killed()
  })
  const { record } = await runEnd(cut)
  assert.deepEqual([cut.reason, record.signal, record.units, record.stalled, record.priorityTask], ['signal', 'SIGTERM', 0, {}, 'T001'])
  assert.deepEqual([record.recovery.reason, record.recovery.cause, record.recovery.cuts, record.recovery.snapshot.files], ['interrupted', 'signal', undefined, ['app.js']])
  assert.equal(record.dispatches[0].signal, 'SIGTERM')
  assert.equal(await git(root, 'status', '--porcelain'), '')
  const next = await run(async (job) => completeTask(root, job.brief.taskId))
  assert.equal(next.ok, true, next.error)
  assert.deepEqual([jobs[1].brief.taskId, jobs[1].recovery.snapshot.commit, routeOf(jobs[1])], ['T001', record.recovery.snapshot.commit, routeOf(jobs[0])])
})

test('a signal that ends the session alone gives its task a fresh unit; a second in a row is a failure, and a new run starts at zero', async (t) => {
  const { root } = await fixture(t)
  const jobs = []
  const execute = async (options, job) => {
    jobs.push(job)
    if (jobs.length > 4) return completeTask(root, job.brief.taskId)
    if (jobs.length === 1) await writeFile(path.join(root, 'app.js'), '// half of T001\n')
    if (jobs.length === 4) process.listeners('SIGTERM').at(-1)('SIGTERM')
    return killed(jobs.length === 4 ? 'signal' : null)
  }
  const first = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(), execute })
  assert.equal(first.reason, 'session-failures')
  const { record } = await runEnd(first)
  // Three ends: the first is no attempt, the second and the third are the two failures in a row.
  assert.deepEqual([jobs.length, jobs.map((job) => job.brief.taskId), record.units], [3, ['T001', 'T001', 'T001'], 2])
  assert.deepEqual([routeOf(jobs[1]), jobs[1].recovery.snapshot.files], [routeOf(jobs[0]), ['app.js']])
  assert.equal(record.stalled.T001.length >= 1, true)
  assert.deepEqual(record.dispatches.map(({ outcome }) => outcome), Array(3).fill('ended by SIGTERM'))
  // The next run counts anew, and its cut by the host adds no route to those avoided.
  const second = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(), execute })
  assert.deepEqual([second.reason, (await runEnd(second)).record.stalled], ['signal', record.stalled])
})

test('the receipt of a unit names the signal that ended its session, its adapter or the tool\'s own exit code for it', async (t) => {
  const { root, temporary, initial } = await fixture(t)
  const bin = path.join(temporary, 'bin'), directory = path.join(temporary, 'logs')
  await mkdir(bin); await mkdir(directory)
  const unit = async (end) => {
    await writeFile(path.join(bin, 'claude'), `#!${process.execPath}\nif(process.argv.includes('--help'))console.log('--print');else{process.stdin.resume();process.stdin.on('end',()=>{${end}})}`, { mode: 0o755 })
    return executeVibeUnit({ provider: 'claude', tag: 't060', env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` } }, { workspace: root, role: 'unit', diffBase: initial }, directory, { stopFile: path.join(directory, 'STOP'), deadline: Date.now() + 60000, timeoutMs: 60000 })
  }
  for (const [end, signal] of [["process.kill(process.pid,'SIGTERM')", 'SIGTERM'], ['process.exit(143)', 'SIGTERM'], ["process.kill(process.ppid,'SIGTERM');setTimeout(()=>{},9000)", 'SIGTERM'], ['process.exit(1)', undefined]]) {
    const receipt = await unit(end)
    assert.deepEqual([receipt.signal, receipt.stopped, receipt.result], [signal, null, null], end)
    assert.notEqual(receipt.exitCode, 0)
  }
})

async function exploreFixture(t) {
  const made = await fixture(t)
  const file = path.join(made.root, 'spec/tasks/T001.example.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('touches:src/', 'touches:src/ | explore:2h').replace('## impl notes', '- [ ] exit: record the best measured setting.\n\n## impl notes'))
  await git(made.root, 'commit', '-qam', 'explore T001')
  return made
}

test('an explore unit runs its timebox plus exit time; units end inside the work window; an explore that no longer fits yields', async (t) => {
  const { root } = await exploreFixture(t)
  const roomy = []
  await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, ...published(),
    execute: async (options, job, directory, limits) => { roomy.push([job.brief.taskId, limits.timeoutMs]); return completeTask(root, job.brief.taskId) } })
  assert.deepEqual(roomy, [['T001', 2 * 3600000 + EXPLORE_EXIT_MS]])

  const { root: late } = await exploreFixture(t)
  let now = 0
  const jobs = []
  // 8h run, unmeasured reserve 96m: from 5h the work window has 84m left, too short for 2h30m.
  const result = await vibeLoop({ ...opts(late), tag: 't061', maxUnits: 10 }, { preflight: async () => { now = 5 * 3600000; return passed() }, now: () => now, ...published(),
    execute: async (options, job, directory, limits) => { jobs.push([job.brief.taskId, limits.timeoutMs]); now += 30 * 60000; return completeTask(late, job.brief.taskId) } })
  assert.deepEqual(jobs, [['T002', 3600000], ['T003', 54 * 60000]])
  assert.equal(result.reason, 'explore-no-time')
})

test('--tasks runs only the scoped tasks and what the run creates for them, then closes', async (t) => {
  const { root } = await fixture(t)
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('| T003 | example | ARCH | - | todo |', '| T003 | example | ARCH | T002 | todo |').replace(/## next\n[\s\S]*?(?=\n## |$)/, '## next\n- gusta-implement-task T001\n'))
  await git(root, 'commit', '-qam', 'T003 after T002')
  await assert.rejects(vibeLoop({ ...opts(root), tasks: 'T009', dryRun: true }), /tasks\/done에 없는/)
  await assert.rejects(vibeLoop({ ...opts(root), tasks: 'T003', dryRun: true }), /범위 밖 선행/)
  assert.deepEqual((await vibeLoop({ ...opts(root), tasks: 'T003,T002', dryRun: true })).scope, ['T003', 'T002'])
  const seen = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 10, tasks: 'T003,T002' }, { preflight: passed, ...published(),
    execute: async (options, job) => {
      const id = job.brief.taskId
      seen.push(id)
      if (id === 'T002') {
        await writeFile(path.join(root, 'spec/tasks/T004.example.md'), '# T004 Follow-up\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:T002 | touches:src/\n\n## goal\nFollow up.\n\n## acceptance\n- [ ] Works.\n\n## impl notes\n- -\n\n## result\n')
        await writeFile(state, (await readFile(state, 'utf8')).replace('\n\n## next', '\n| T004 | follow-up | ARCH | T002 | todo |\n\n## next'))
      }
      return completeTask(root, id)
    },
  })
  assert.deepEqual(seen, ['T002', 'T003', 'T004'])
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'scope-done')
  assert.match(await readFile(state, 'utf8'), /^\| T001 \| example \| ARCH \| - \| todo \|$/m)
  assert.deepEqual(JSON.parse(await readFile(result.manifest, 'utf8')).scope, ['T003', 'T002', 'T004'])
})

test('ladder, timebox, inbox and recovery prompt helpers', () => {
  assert.equal(nextRung({ cuts: 1, split: false }), 'interrupted')
  assert.equal(nextRung({ cuts: 2, split: false }), 'split')
  assert.equal(nextRung({ cuts: 2, split: true }), 'park')
  assert.equal(nextRung({ cuts: 3, split: false }), 'park')
  assert.equal(timeboxMs('2h'), 7200000); assert.equal(timeboxMs('90m'), 5400000); assert.equal(timeboxMs('-'), null)
  assert.equal(appendInbox('# STATE\n\n## cfg\n- level: expert\n\n## ssot\n| id |\n', '- 261110 parked T001: x'),
    '# STATE\n\n## cfg\n- level: expert\n\n## inbox\n- 261110 parked T001: x\n\n## ssot\n| id |\n')
  assert.equal(appendInbox('## cfg\n- a\n\n## inbox\n- 261101 decided ARCH-1: q → a\n\n## ssot\n', '- 261110 parked T001: x'),
    '## cfg\n- a\n\n## inbox\n- 261101 decided ARCH-1: q → a\n- 261110 parked T001: x\n\n## ssot\n')
  const snapshot = { commit: 'abc', base: 'def' }
  assert.match(recoveryText({ reason: 'interrupted', cause: 'unit-timeout', taskId: 'T001', snapshot }), /git checkout abc -- <paths>/)
  assert.match(recoveryText({ reason: 'split', taskId: 'T001', snapshot }), /Do not implement it now/)
  assert.match(recoveryText({ reason: 'blocked-task', taskId: 'T001' }), /read the blocker/)
})

// The smoke run's units closed tasks with sed: `st:done` without a date, `[x]`, free text, a `| done |` row.
async function handClose(root, id, n) {
  const name = (await readdir(path.join(root, 'spec/tasks'))).find((file) => file.startsWith(`${id}.`))
  const file = path.join(root, 'spec/tasks', name), state = path.join(root, 'spec/STATE.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('st:todo', 'st:done').replaceAll('- [ ]', '- [x]').replace(/## result\n*$/, '## result\nImplemented and tested.\n'))
  await writeFile(state, (await readFile(state, 'utf8')).replace(`| ${id} | example | ARCH | - | todo |`, `| ${id} | example | ARCH | - | done |`))
  await writeFile(path.join(root, 'app.js'), `// ${id} ${n}\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `${id} by hand`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
// gusta-implement-task §5 through the real CLI: start, check acceptance, fill the four result lines, done.
async function lifecycleClose(root, id, tag) {
  await vibeTask({ step: 'start', task: id, tag, targetRoot: root })
  const name = (await readdir(path.join(root, 'spec/tasks'))).find((file) => file.startsWith(`${id}.`))
  const file = path.join(root, 'spec/tasks', name)
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: node --test (task tier)\n- limits: -\n'))
  await writeFile(path.join(root, 'app.js'), `// ${id}\n`)
  await vibeTask({ step: 'done', task: id, tag, targetRoot: root })
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `${id} done`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: 'implementation' } }
}
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))

test('a task closed by hand is not done: one spec repair unit names the violations, a second rejection parks it, the rest runs and the close fails on lint', async (t) => {
  const { root } = await fixture(t)
  const jobs = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(),
    execute: async (options, job) => {
      const id = job.recovery?.taskId ?? job.brief.taskId
      jobs.push({ id, recovery: job.recovery?.reason ?? null, violations: job.recovery?.violations ?? null })
      return id === 'T001' ? handClose(root, id, jobs.length) : completeTask(root, id)
    } })
  assert.deepEqual(jobs.map(({ id, recovery }) => [id, recovery]), [['T001', null], ['T001', 'spec-gate'], ['T002', null], ['T003', null]])
  const violations = jobs[1].violations
  assert.ok(violations.includes('spec/tasks/done/T001.<slug>.md is missing (not archived)'), violations)
  assert.ok(violations.includes('spec/STATE.md tasks row T001 remains (st done)'), violations)
  assert.ok(violations.some((line) => /^lint: T001: st 형식 오류: done/.test(line)), violations)
  assert.match((await sessions(root)).inbox.join('\n'), /^- \d{6} parked T001: L3 quality ¦ [^\n]* ¦ 완료로 보고됐지만 수리 단위 뒤에도 spec 마감이 실패한다/m)
  assert.deepEqual(await movedSections(root), [])
  assert.deepEqual((await events(result)).filter((event) => event.type === 'spec-gate').map((event) => event.next), ['spec-gate', 'parked'])
  // The close never reads as settled work: the failed lint check replaces no-work / parked-only.
  assert.equal(result.ok, false); assert.equal(result.reason, 'failed'); assert.match(result.error, /spec lint 실패/)
  const { record, summary, checks } = await runEnd(result)
  assert.deepEqual(record.dispatches.map(({ task, outcome }) => [task, outcome]), [['T001', 'rejected by spec gate'], ['T001', 'rejected by spec gate'], ['T002', 'completed'], ['T003', 'completed']])
  assert.match(checks.join('\n'), /^spec lint: fail \(\d+ errors; first: /m)
  assert.deepEqual([record.reason, summary.finished, summary.leftParked], ['failed', ['T002', 'T003'], ['T001']])
  const status = await vibeStatus({ targetRoot: root, tag: 't060' })
  assert.equal(status.route, 'repair'); assert.equal(status.settled, false)
})

test('a task closed through the lifecycle passes the spec gate with no extra unit; the session, its claims and the finished tasks are on the coordination branch only', async (t) => {
  const { root } = await fixture(t)
  const jobs = [], seen = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(),
    execute: async (options, job) => {
      const id = job.brief.taskId
      jobs.push([id, job.recovery?.reason ?? null])
      // Every unit starts on a clean tree with the host's row already holding its task...
      seen.push([await git(root, 'status', '--porcelain'), (await sessions(root)).active.map((row) => `${row.tag} ${row.mode} ${row.doing}`).join()])
      // ...so the unit's own `vibe task start` is a claim of a registered session, not a skipped one.
      const started = await vibeTask({ step: 'start', task: id, tag: options.tag, targetRoot: root })
      assert.deepEqual([started.coordination.skipped, started.coordination.branch], [undefined, 'gusta'])
      return lifecycleClose(root, id, options.tag)
    } })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'no-work'); assert.equal(result.units, 3)
  assert.deepEqual(jobs, [['T001', null], ['T002', null], ['T003', null]])
  assert.deepEqual(seen, ['T001', 'T002', 'T003'].map((id) => ['', `t060 autopilot ${id}`]))
  assert.ok(!(await events(result)).some((event) => event.type === 'spec-gate'))
  assert.equal((await lintSpec({ targetRoot: root })).errors.length, 0)
  // After the run: no session row, the finished tasks wait in unlanded (this push landed nothing),
  // the log has their lines and, after each, the end of its reservation — and STATE got none of the
  // sections that moved, in any commit.
  const doc = await sessions(root)
  assert.deepEqual([doc.active, doc.unlanded.map((row) => `${row.id} ${row.tag} ${row.branch}`), doc.log.map((line) => line.replace(/^- \d{6} /, '').replace(/ at \S+(?: \(\d+\))?$/, ''))],
    [[], ['T001 t060 main', 'T002 t060 main', 'T003 t060 main'], ['T003', 'T002', 'T001'].flatMap((id) => ['ended the reservation of t060', `${id} done`])])
  assert.deepEqual(await movedSections(root), [])
  assert.equal(await git(root, 'log', '--format=%H', '-G', '^## (active|inbox|log)', '--', 'spec/STATE.md'), '')
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('a hand-closed task from before the run gets one repair unit first; a correct repair closes it', async (t) => {
  const { root } = await fixture(t)
  await handClose(root, 'T002', 0)
  const jobs = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(),
    execute: async (options, job) => {
      const id = job.recovery?.taskId ?? job.brief.taskId
      jobs.push([id, job.recovery?.reason ?? null])
      if (job.recovery?.reason === 'spec-gate') {
        // Undo the hand close as the repair text says, then close through the lifecycle.
        const file = path.join(root, 'spec/tasks/T002.example.md'), state = path.join(root, 'spec/STATE.md')
        await writeFile(file, (await readFile(file, 'utf8')).replace('st:done', 'st:todo').replaceAll('- [x]', '- [ ]').replace(/## result\n[\s\S]*$/, '## result\n'))
        await writeFile(state, (await readFile(state, 'utf8')).replace('| T002 | example | ARCH | - | done |', '| T002 | example | ARCH | - | todo |'))
      }
      return lifecycleClose(root, id, options.tag)
    } })
  assert.deepEqual(jobs, [['T002', 'spec-gate'], ['T001', null], ['T003', null]])
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'no-work')
})

// A unit that ended blocked with uncommitted work used to stop the run (and every restart) on a dirty
// tree. Whatever a unit leaves is now its snapshot; continue hands the rest to a fresh unit.
test('units that end continue or blocked with uncommitted work hand it on as a snapshot; the run never stops on it', async (t) => {
  const { root } = await fixture(t)
  const jobs = []
  const result = await vibeLoop({ ...opts(root), maxUnits: 10 }, { preflight: passed, ...published(),
    execute: async (options, job) => {
      const id = job.brief?.taskId
      jobs.push({ id, recovery: job.recovery, clean: await git(root, 'status', '--porcelain') === '' })
      if (jobs.length === 1) {
        await writeFile(path.join(root, 'app.js'), '// T001 implemented, typecheck to rerun\n')
        return { exitCode: 0, result: { kind: 'task', id, outcome: 'continue', pushed: false, next: 'rerun the typecheck, then close' } }
      }
      if (jobs.length === 3) {
        await mkdir(path.join(root, 'notes'), { recursive: true }); await writeFile(path.join(root, 'notes/T002.txt'), 'measured\n')
        return { exitCode: 0, result: { kind: 'task', id, outcome: 'blocked', pushed: false, next: 'wait for access', blocker: { dependency: 'staging credentials', resume: 'the owner grants access' } } }
      }
      return completeTask(root, id)
    },
  })
  assert.equal(result.ok, true, result.error); assert.equal(result.reason, 'no-work')
  assert.deepEqual(jobs.map(({ id, recovery }) => `${id}:${recovery?.reason ?? '-'}`), ['T001:-', 'T001:interrupted', 'T002:-', 'T002:blocked-task', 'T003:-'])
  assert.ok(jobs.every((job) => job.clean), 'every unit starts from a clean tree')
  assert.deepEqual([jobs[1].recovery.cause, jobs[1].recovery.next, jobs[1].recovery.snapshot.files], ['continue', 'rerun the typecheck, then close', ['app.js']])
  assert.match(recoveryText(jobs[1].recovery), /It said what remains: rerun the typecheck, then close/)
  assert.deepEqual(jobs[3].recovery.snapshot.files, ['notes/T002.txt'])
  assert.match(recoveryText(jobs[3].recovery), /The blocked unit named: staging credentials; resume when the owner grants access\./)
  const events = await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')
  assert.doesNotMatch(events, /"type":"failed"/); assert.match(events, /"type":"unit-leftover"/)
  const [first] = (await runEnd(result)).record.dispatches
  assert.equal(first.outcome, 'continue'); assert.match(first.leftover.ref, /^refs\/gusta\/units\/t060\//)
  assert.equal(await git(root, 'status', '--porcelain'), '')
})

test('a dirty tree the previous run of the tag left after its last unit is adopted as that unit\'s snapshot; other changes are refused', async (t) => {
  const { root } = await fixture(t)
  const idle = async (options, job) => ({ exitCode: 0, result: { kind: 'task', id: job.brief.taskId, outcome: 'continue', pushed: false, next: 'implement it' } })
  const first = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, ...published(), execute: idle })
  assert.equal(first.reason, 'max-units')
  // What an older host left behind: the unit's work, still uncommitted after the run closed its report.
  await writeFile(path.join(root, 'app.js'), '// half of T001\n')
  const seen = []
  const second = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, ...published(),
    execute: async (options, job) => { seen.push({ recovery: job.recovery, clean: await git(root, 'status', '--porcelain') === '' }); return completeTask(root, job.brief.taskId) },
  })
  assert.equal(second.ok, true, second.error)
  assert.deepEqual([seen.length, seen[0].clean, seen[0].recovery.taskId, seen[0].recovery.snapshot.files], [1, true, 'T001', ['app.js']])
  assert.match(seen[0].recovery.snapshot.ref, /^refs\/gusta\/units\/t060\/\S+-adopted$/)
  assert.match(await readFile(path.join(path.dirname(second.manifest), 'events.jsonl'), 'utf8'), /"type":"leftover-adopted"/)
  // A commit since that unit (not the run's report) means the changes may be anyone's: still refused.
  await writeFile(path.join(root, 'README.md'), 'moved on\n'); await git(root, 'add', 'README.md'); await git(root, 'commit', '-q', '-m', 'outside change')
  await writeFile(path.join(root, 'app.js'), '// someone else\n')
  const third = await vibeLoop({ ...opts(root), maxUnits: 1 }, { preflight: passed, ...published(), execute: () => assert.fail('no unit') })
  assert.equal(third.ok, false); assert.match(third.error, /미커밋 변경을 보존/)
  assert.equal(await readFile(path.join(root, 'app.js'), 'utf8'), '// someone else\n')
})

test('a cut unit is still checked for secret values, once, when the starts after the restart failed before they took it over', async (t) => {
  // A guard that knows one value, without the kit that a project installs for it.
  const value = 'fixture-secret-0123456789-abcdef', known = [{ id: 'api', value }], redact = (text) => redactSecrets(text, known)
  for (const place of ['commit', 'file']) {
    const { root } = await fixture(t, 2), options = { provider: 'claude', review: 'all' }, seen = []
    const secrets = async () => ({ names: ['API_KEY'], env: {}, redact, scrub: (result) => result, commits: (from, to) => leakedCommits(root, from, to, known), files: () => leakedFiles(root, known), redactFile: async () => {}, exceeded: async () => [] })
    await vanish(root, options, async (job) => {
      if (place === 'commit') { await writeFile(path.join(root, 'key.js'), `// ${value}\n`); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'key') }
      await completeTask(root, job.brief.taskId)
      if (place === 'file') await writeFile(path.join(root, 'key.js'), `// ${value}\n`)
    })
    // Two starts in a row whose supervisor does not come up, then a metadata recovery.
    for (let n = 0; n < 2; n++) {
      const failed = await resume(root, { ...options, review: undefined }, () => assert.fail('no unit'), { secrets, monitor: async () => { throw new Error('no supervisor') } })
      assert.match(failed.error, /no supervisor/)
      assert.equal((await record(root)).openUnit?.task, 'T001', `${place}: the failed start ${n + 1} keeps the cut unit`)
    }
    await vibeLoop({ targetRoot: root, tag: 'cut01', recoverMetadata: true })
    const next = await resume(root, options, async (job) => {
      seen.push([job.role, job.taskId ?? job.brief.taskId])
      assert.ok(!(await git(root, 'log', '-p', '--format=%B', 'HEAD')).includes(value), 'no session sees the value')
      return job.role === 'reviewer' ? review('approved') : completeTask(root, job.brief.taskId)
    }, { secrets })
    assert.deepEqual(seen, [['unit', 'T002'], ['reviewer', 'T002']], next.error)
    assert.deepEqual(next.secretLeaks.map(({ task, files, parked }) => [task, files, parked]), [['T001', ['key.js'], true]], place)
    const last = await record(root)
    assert.deepEqual([last.openUnit, last.cutClose], [undefined, undefined])
    assert.ok(!JSON.stringify(last).includes(value))
  }
})

test('a failed start keeps the review that the cut unit was to get, and what another scope leaves', async (t) => {
  const { root } = await fixture(t, 2), options = { provider: 'claude', review: 'all' }
  await vanish(root, options, (job) => completeTask(root, job.brief.taskId))
  await resume(root, { provider: 'claude' }, () => assert.fail('no unit'), { monitor: async () => { throw new Error('no supervisor') } })
  await resume(root, { provider: 'claude', maxUnits: 1 }, (job) => completeTask(root, job.brief.taskId))
  assert.ok((await record(root)).openReviews.T001?.lined, 'a run without reviews leaves the hold')

  // A run over another task does not take the files over, and does not forget whose they are.
  const other = await fixture(t, 2), jobs = []
  await vanish(other.root, { provider: 'claude' }, () => writeFile(path.join(other.root, 'app.js'), '// half of T001\n'))
  const refused = await resume(other.root, { provider: 'claude', tasks: ['T002'] }, () => assert.fail('no unit'))
  assert.match(refused.error, /미커밋 변경을 보존/)
  await resume(other.root, { provider: 'claude', maxUnits: 1 }, async (job) => { jobs.push(job); return completeTask(other.root, job.brief.taskId) })
  assert.deepEqual([jobs[0].brief.taskId, jobs[0].recovery.snapshot.files], ['T001', ['app.js']])
})
