import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFile, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createChat } from '../src/chat.mjs'
import { workMonitor, editorMonitor, watchQuestions, monitorTaskReader } from '../src/work-monitor.mjs'
import { readTaskBoard } from '../src/task-board.mjs'
import { runnerHealth } from '../src/work-runner.mjs'
import { startWork, claimWork, updateWork } from '../src/work-groups.mjs'
import { runtimeRoot, transaction } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { chatFrame } from '../src/chat-frames.mjs'
import { fixture, ready, cli, execute, commit } from './helpers/work-fixture.mjs'

test('monitor reads committed tasks without initializing runtime, contacting a model or granting claims', async t => {
  const { root, initial, temporary } = await fixture(t)
  await writeFile(path.join(root, 'spec/tasks/T001.first.md'), 'uncommitted')
  const { stdout } = await execute(process.execPath, [cli, 'work', 'monitor', '--json'], { cwd: root })
  const board = JSON.parse(stdout)
  assert.equal(board.commit, initial)
  const plain = await execute(process.execPath, [cli, 'work', 'monitor'], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: temporary } })
  assert.match(plain.stdout, /T003.*requires T001/)
  assert.doesNotMatch(plain.stdout, /schemaVersion|\x1b/)
  assert.deepEqual(board.tasks.map(task => task.ready), [true, true, false])
  assert.deepEqual(board.tasks.at(-1).waitingOn, ['T001'])
  const chat = createChat({ language: 'ko', root })
  assert.match(await chat.turn('/monitor'), /T003.*선행 T001/)
  await assert.rejects(chat.turn('/monitor missing'), /묶음/)
  const runtime = runtimeRoot(await inspectWorkspace({ targetRoot: root }))
  await assert.rejects(readFile(path.join(runtime, 'state.json')), { code: 'ENOENT' })
})

test('editor polls reuse only committed documents and see fresh claims, answers and changes of revision', async t => {
  const setup = await fixture(t)
  const { root } = setup
  const work = 'team'
  let reads = 0
  const readTasks = monitorTaskReader(options => { reads++; return readTaskBoard(options) })
  const poll = work => workMonitor({ ...setup, work }, { readTasks })
  await startWork({ ...setup, name: work })
  const before = await poll(work)
  assert.equal(before.tasks[0].assignment, null)
  await poll(work)
  const attempt = await claimWork({ ...setup, work, task: 'T001', owner: 'editor' })
  assert.equal((await poll(work)).tasks[0].assignment.owner, 'editor')
  assert.equal(before.tasks[0].assignment, null)
  const decisionFile = path.join(setup.temporary, 'question.json')
  await writeFile(decisionFile, JSON.stringify({ question: 'Choose', options: ['one', 'two'], recommendation: 'one' }))
  await updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'choose', decisionFile })
  assert.equal((await poll(work)).tasks[0].assignment.decision.question, 'Choose')
  await updateWork({ ...setup, attempt: attempt.id, status: 'doing', note: 'two' })
  assert.equal((await poll(work)).tasks[0].assignment.decision, undefined)
  assert.equal(reads, 1)
  const file = path.join(root, 'spec/tasks/T001.first.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('example', 'edited'))
  assert.equal((await poll()).tasks[0].title, 'example')
  await commit(root)
  assert.equal((await poll()).tasks[0].title, 'edited')
  assert.equal((await poll(work)).tasks[0].title, 'example')
  assert.equal(reads, 3)
})

test('monitor distinguishes pending decisions from private directives and other groups', async t => {
  const setup = await fixture(t)
  const { root, initial } = setup
  await assert.rejects(startWork({ ...setup, name: 'no', expectedHead: 'old' }), /커밋이 바뀌/)
  const taskFile = path.join(root, 'spec/tasks/T001.first.md')
  const task = await readFile(taskFile, 'utf8')
  for (const [name, file] of [['T001', taskFile], ['T002', path.join(root, 'spec/tasks/T002.second.md')]]) {
    await writeFile(file, task.replaceAll('T001', name).replace('dep:-', 'dep:- | touches:shared.txt'))
  }
  assert.notEqual(await commit(root), initial)
  const work = 'team'
  await startWork({ ...setup, name: work })
  const attempt = await claimWork({ ...setup, work, task: 'T001', owner: 'planner' })
  const decisionFile = path.join(setup.temporary, 'question.json')
  await writeFile(decisionFile, JSON.stringify({ question: 'Which format?', options: ['text', 'json'], recommendation: 'json' }))
  await updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'format', decisionFile })
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  await transaction(runtime, state => {
    const entry = state.attempts[attempt.id]
    entry.dispatch = { id: 'dispatch', role: 'worker', provider: 'claude', slot: 1, status: 'finished', stderr: 'never-expose', log: 'never-expose' }
    entry.session = { id: 'never-expose' }
  })
  const previous = await readFile(path.join(runtime, 'state.json'), 'utf8')
  const project = await workMonitor(setup)
  assert.equal(project.groups[0].questions, 1)
  assert.equal(project.tasks[0].assignment.group, work)
  assert.equal(project.tasks[0].assignment.decision, undefined)
  assert.deepEqual(project.tasks[1].conflicts, ['T001'])
  const team = await workMonitor({ ...setup, work })
  assert.equal(team.tasks[0].assignment.decision.question, 'Which format?')
  assert.equal(team.tasks[0].assignment.dispatch.provider, 'claude')
  assert.equal(team.history[0].status, 'blocked')
  assert.equal(team.summary.blocked, 1)
  assert.doesNotMatch(JSON.stringify(team), /never-expose|repo with spaces/)
  assert.equal(await readFile(path.join(runtime, 'state.json'), 'utf8'), previous)
  let poll, removed
  const notices = []
  const dispose = watchQuestions(await inspectWorkspace(setup), value => notices.push(value), {
    watch(file, options, listener) {
      assert.equal(file, path.join(runtime, 'state.json'))
      assert.equal(options.persistent, false)
      poll = listener
    },
    unwatch(file, listener) { removed = listener },
  })
  await poll()
  await poll()
  assert.deepEqual(notices, [{ count: 1, work }])
  const chat = createChat({ language: 'ko', root })
  assert.match(await chat.turn('/monitor team'), /Which format\?[\s\S]*추천  json/)
  await updateWork({ ...setup, attempt: attempt.id, status: 'doing', note: 'never-expose' })
  const current = await workMonitor({ ...setup, work })
  assert.equal(current.groups[0].questions, 0)
  await poll()
  assert.deepEqual(notices, [{ count: 1, work }, null])
  dispose()
  assert.equal(removed, poll)
  assert.ok(current.tasks[0].assignment.queued)
  assert.doesNotMatch(JSON.stringify(current), /never-expose/)
})

test('monitor includes verdict and ordered activity without the submitted checks', async t => {
  const setup = await ready(t)
  const view = await workMonitor({ ...setup, work: setup.group.id })
  assert.equal(view.tasks[0].assignment.review.verdict, 'approved')
  assert.equal(view.history[0].verdict, 'approved')
  assert.ok(view.history[0].sequence > view.history[1].sequence)
  assert.doesNotMatch(JSON.stringify(view), /accessSync/)
})

test('editor projection fits a frame and prioritizes decisions from a large board', () => {
  const tasks = Array.from({ length: 2000 }, (_, id) => ({ id, title: '가'.repeat(300) }))
  tasks.at(-1).assignment = { decision: { question: 'test' } }
  const result = editorMonitor({ groups: [], tasks, warnings: [], errors: [] })
  assert.equal(result.tasks[0].id, 1999)
  assert.equal(result.omitted.tasks + result.tasks.length, tasks.length)
  assert.ok(result.omitted.tasks > 0)
  assert.ok(chatFrame({ type: 'monitor', result }))
})

test('answers bind to the exact question and attempt, not a label reused by another decision', async t => {
  const setup = await fixture(t)
  const { root } = setup
  const work = 'team'
  await startWork({ ...setup, name: work })
  const attempt = await claimWork({ ...setup, work, task: 'T001' })
  const decisionFile = path.join(setup.temporary, 'question.json')
  const block = async question => {
    await writeFile(decisionFile, JSON.stringify({ question, options: ['text', 'json'], recommendation: 'json' }))
    return updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'format', decisionFile })
  }
  await block('Which format?')
  const env = { ...process.env, GEMINI_API_KEY: 'private-answer-value' }
  const chat = createChat({ language: 'ko', root, env })
  const other = createChat({ language: 'ko', root, env })
  const command = '/reply team T001 json  using\ntwo lines'
  await assert.rejects(chat.turn('/reply team T001 ' + env.GEMINI_API_KEY), /비밀/)
  await assert.rejects(chat.turn('/reply team T002 text'), /질문/)
  const oldKey = (await workMonitor({ ...setup, work })).tasks[0].assignment.decision.key
  const preview = await chat.turn(command, undefined, oldKey)
  assert.ok(preview.includes('json  using\\ntwo lines'))
  assert.match(preview, /Which format\?/)
  await block('Which output format?')
  await assert.rejects(chat.turn('/approve'), /변경/)
  await assert.rejects(other.turn(command, undefined, oldKey), /변경/)
  await assert.rejects(updateWork({ ...setup, attempt: attempt.id, status: 'doing', note: 'stale', expectedDecision: oldKey }), /변경/)
  const key = (await workMonitor({ ...setup, work })).tasks[0].assignment.decision.key
  await Promise.all([chat.turn(command), other.turn(command)])
  const attempts = await Promise.allSettled([chat.turn('/approve'), other.turn('/approve')])
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1)
  await assert.rejects(updateWork({ ...setup, attempt: attempt.id, status: 'doing', note: 'duplicate', expectedDecision: key }), /변경/)
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  const entry = JSON.parse(await readFile(path.join(runtime, 'state.json'), 'utf8')).attempts[attempt.id]
  assert.equal(entry.directive.note, 'json  using\ntwo lines')
  assert.equal(entry.decision.answer, entry.directive.note)
  assert.equal(entry.status, 'doing')
  await assert.rejects(chat.turn(command), /질문/)
})

test('a plan without a fast unit check lists only committed, fast scripts and the manual setup', async t => {
  const setup = await fixture(t)
  const { root } = setup
  const work = 'verify'
  const pkg = path.join(root, 'package.json')
  await writeFile(pkg, JSON.stringify({ scripts: { 'test:unit': 'node --version', 'pretest:unit': 'node -v', 'test:fast': 'playwright test', test: 'node --test', deploy: 'exit 1' } }))
  await commit(root)
  await startWork({ ...setup, name: work })
  const project = { ...setup, work }
  const monitor = await workMonitor(project)
  assert.ok(monitor.needsCheck)
  assert.deepEqual(monitor.checks, ['test:unit'])
  assert.doesNotMatch(JSON.stringify(monitor), /node --version/)
  const text = await createChat({ language: 'ko', root }).turn('/monitor ' + work)
  assert.match(text, /커밋된 스크립트  test:unit\n/)
  assert.match(text, /gusta work configure --work verify --verify/)
})

test('finishing the worker queue does not imply that final integration passed', async t => {
  const setup = await fixture(t)
  const { initial } = setup
  const work = 'team'
  await startWork({ ...setup, name: work })
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  await transaction(runtime, state => {
    const group = state.groups[work]
    group.lastRun = { outcome: 'completed' }
    group.ready = { commit: initial, verified: false }
    group.integration = { reason: 'land-unset' }
  })
  const result = await workMonitor({ ...setup, work })
  assert.equal(result.groups[0].outcome, 'completed')
  assert.deepEqual(result.finalCheck, { state: 'pending', reason: 'land-unset' })
  assert.equal(result.verified, false)
})

test('task evidence stays within the group and switches from submitted to integrated commits', async t => {
  const { integrateWork } = await import('../src/work-groups.mjs')
  const { checks } = await import('./helpers/work-fixture.mjs')
  const setup = await ready(t)
  const options = { targetRoot: setup.root, work: setup.group.id, task: 'T001' }
  await assert.rejects(workMonitor({ ...options, task: '../T001' }), /ID/)
  await assert.rejects(workMonitor({ ...options, task: 'T999' }), /묶음/)
  await assert.rejects(workMonitor({ targetRoot: setup.root, task: 'T001' }), /묶음/)
  const submission = await workMonitor(options)
  assert.equal(submission.changes.kind, 'submission')
  assert.equal(submission.reviews[0].verdict, 'approved')
  assert.ok(submission.changes.files.includes('one.txt'))
  assert.match(submission.goal, /implement/)
  assert.equal((await workMonitor({ ...options, task: 'T002' })).changes, null)
  await integrateWork({ ...setup, attempt: setup.attempt.id, verify: checks })
  const board = await workMonitor({ targetRoot: setup.root, work: options.work })
  assert.deepEqual(board.integrated.map(t => t.id), ['T001'])
  const merged = await workMonitor(options)
  const project = await workMonitor({ targetRoot: setup.root })
  assert.deepEqual(project.tasks.find(t => t.id === 'T001').covered, { work: options.work, integrated: true })
  assert.equal(merged.changes.kind, 'integration')
  assert.equal(merged.changes.commit, board.integrated[0].commit)
  assert.ok(merged.changes.files.includes('one.txt'))
  assert.match(merged.acceptance, /\[v\]/)
  assert.doesNotMatch(JSON.stringify(merged), /accessSync|stderr|repo with spaces/)
  const chat = createChat({ language: 'ko', root: setup.root })
  assert.match(await chat.turn('/monitor ' + options.work + ' T001'), /검토.*approved[\s\S]*one.txt/)
})


test('question watcher sends an empty first snapshot only once', async t => {
  const setup = await fixture(t)
  const workspace = await inspectWorkspace(setup)
  let poll, resolveFirst
  const values = []
  const first = new Promise(resolve => { resolveFirst = resolve })
  const dispose = watchQuestions(workspace, value => { values.push(value); resolveFirst() }, {
    watch(file, options, listener) { poll = listener },
    unwatch() {},
  })
  await first
  await poll()
  assert.deepEqual(values, [null])
  dispose()
})

test('a run keeps the conversation that started it, and the watcher names it with its questions', async t => {
  const setup = await fixture(t)
  const { root } = setup
  for (const [id, file] of [['T001', 'T001.first.md'], ['T002', 'T002.second.md'], ['T003', 'T003.after.md']]) {
    const document = path.join(root, 'spec/tasks', file)
    await writeFile(document, (await readFile(document, 'utf8')).replace(/(dep:\S+)/, `$1 | touches:${id}.txt`))
  }
  await commit(root)
  const conversation = '11111111-2222-3333-4444-555555555555'
  // As the coordinator's session does it, through the CLI.
  await execute(process.execPath, [cli, 'work', 'start', 'asked','--verify', 'node -v'], { cwd: root, env: { ...process.env, GUSTA_WEB_CONVERSATION: conversation } })
  await startWork({ ...setup, name: 'forged', env: { GUSTA_WEB_CONVERSATION: '../' + conversation } })
  await startWork({ ...setup, name: 'plain', env: {} })
  const workspace = await inspectWorkspace(setup)
  const record = async () => JSON.parse(await readFile(path.join(runtimeRoot(workspace), 'state.json'), 'utf8')).groups
  const groups = await record()
  assert.equal(groups.asked.conversation, conversation)
  assert.deepEqual([Object.hasOwn(groups.forged, 'conversation'), Object.hasOwn(groups.plain, 'conversation')], [false, false])

  const decisionFile = path.join(setup.temporary, 'question.json')
  await writeFile(decisionFile, JSON.stringify({ question: 'Which?', options: ['a', 'b'], recommendation: 'a' }))
  const ask = async (work, task) => {
    const attempt = await claimWork({ ...setup, work, task, owner: 'planner' })
    await updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'choose', decisionFile })
  }
  await ask('asked', 'T001')
  await ask('plain', 'T002')
  const watched = async byRun => {
    const reports = []
    let poll
    const dispose = watchQuestions(workspace, (...report) => reports.push(report), { byRun, watch(file, options, listener) { poll = listener }, unwatch() {} })
    await poll()
    return { reports, poll, dispose }
  }
  const whole = await watched(false), placed = await watched(true)
  const total = { count: 2, work: 'asked' }
  assert.deepEqual(whole.reports, [[total, []]])
  assert.deepEqual(placed.reports, [[total, [{ work: 'asked', conversation, count: 1, coordinator: false }, { work: 'plain', conversation: null, count: 1, coordinator: false }]]])

  // The count and the oldest run stay, and another run asks: only a caller that places questions hears of it.
  await transaction(runtimeRoot(workspace), state => {
    const entry = Object.values(state.attempts).find(entry => entry.group === 'plain')
    entry.group = 'forged'
  })
  await whole.poll()
  await placed.poll()
  assert.equal(whole.reports.length, 1)
  assert.deepEqual(placed.reports.at(-1), [total, [{ work: 'asked', conversation, count: 1, coordinator: false }, { work: 'forged', conversation: null, count: 1, coordinator: false }]])
  whole.dispose()
  placed.dispose()
})

test('the coordinator answers only while its runner lives with --autopilot, and a killed runner is noticed', async t => {
  const setup = await fixture(t)
  const work = (await startWork({ ...setup, name: 'asked', env: {} })).work ?? 'asked'
  const attempt = await claimWork({ ...setup, work, task: 'T001', owner: 'planner' })
  const decisionFile = path.join(setup.temporary, 'question.json')
  await writeFile(decisionFile, JSON.stringify({ question: 'Which?', options: ['a', 'b'], recommendation: 'a' }))
  await updateWork({ ...setup, attempt: attempt.id, status: 'blocked', reason: 'choose', decisionFile })
  const workspace = await inspectWorkspace(setup)
  const root = runtimeRoot(workspace)
  const run = runner => transaction(root, state => {
    if (runner) state.groups[work].runner = { id: 'run', pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString(), ...runner }
    else delete state.groups[work].runner
  })
  const said = [], timers = []
  let poll, health
  const dispose = watchQuestions(workspace, (total, runs) => said.push([total.count, runs[0].coordinator]), {
    byRun: true, watch(file, options, listener) { poll = listener }, unwatch() {},
    health: runner => health ?? runnerHealth(runner), later: again => { timers.push(again) },
  })
  await run({ autopilot: false })
  await poll()
  assert.deepEqual([said.at(-1), timers.length], [[1, false], 0])
  await run({ autopilot: true })
  await poll()
  assert.deepEqual(said.at(-1), [1, true])
  // Killed: the file stays as it is, and the watcher looks again by itself.
  health = 'host-lost'
  await timers.at(-1)()
  assert.deepEqual(said.at(-1), [1, false])
  health = undefined
  await run({ autopilot: true, startedAt: '2020-01-01T00:00:00.000Z' })
  await poll()
  assert.deepEqual(said.at(-1), [1, false])
  await run({ autopilot: true })
  await poll()
  assert.deepEqual(said.at(-1), [1, true])
  // Ended or stopped: the runner leaves its record.
  await run(null)
  await poll()
  assert.deepEqual(said.at(-1), [1, false])
  dispose()
})
