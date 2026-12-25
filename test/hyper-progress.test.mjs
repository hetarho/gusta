import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { COORD_BRANCH, openCoord } from '../src/coord-branch.mjs'
import { EMPTY_SESSIONS, UNLANDED_HEADER } from '../src/coord-doc.mjs'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { create, openProposals, PROGRESS, projectParts, readProject, readProposals, routes } from '../src/hyper-progress.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

const AT = '2026-01-01T00:00:00.000Z', NOW = Date.parse(AT)
const EMPTY = projectParts({})
const none = { question: null, tool: null, model: null, account: null }

// Conversation c1 asks for its run, c2 waits for a rights request alone, c3 asks for an approval and c4 works.
function setup({ readProject, proposals = [], projectAccess = async () => null, services = {} } = {}) {
  const listeners = new Set(), time = { now: NOW }, calls = []
  const talks = [['c1', 'question'], ['c2', 'question'], ['c3', 'question'], ['c4', 'working']].map(([id, state]) => ({ id, state, title: `title ${id}`, status: '', at: AT, open: true, result: null }))
  const frames = { c1: [{ type: 'questions', questions: { count: 2, work: 'group' } }], c2: [{ type: 'questions', questions: null }], c3: [{ type: 'answer', approval: true }] }
  const request = { id: 'r1', project: 'a', conversation: 'c2', kind: 'other', reason: 'why', at: AT, state: 'waiting', answer: null, words: null, result: null }
  const context = {
    env: {}, clock: () => time.now,
    journal: { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } },
    services: {
      projects: { find: async id => id === 'a' ? { id, name: 'app', root: '/srv/a' } : undefined },
      conversations: {
        list: async () => ({ conversations: talks, next: null }),
        read: async (place, id) => ({ standing: frames[id].map(data => ({ data })), frames: [] }),
      },
      rights: { list: () => ({ requests: [request, { ...request, id: 'r2', state: 'done' }], always: [], external: false }) },
      ...services,
    },
    deps: { projectAccess, readProject: async root => { calls.push(root); return readProject ? readProject() : EMPTY }, readProposals: async () => proposals },
  }
  const service = create(context), [route] = routes(context, service)
  return { service, calls, time, listeners, get: id => route.handler({ params: { id } }), emit: event => { for (const fn of listeners) fn(event) }, route }
}

test('the route answers the four parts with their counts, the time and what waits for the owner', async () => {
  const parked = [{ id: 'p', date: '260101', refs: ['T001'], text: 'decide' }]
  const entries = [{ id: 'w', date: '260102', refs: ['T002'], text: 'answer' }], proposals = [{ kind: 'sketch', id: 'sketch:a', title: 'A' }]
  const { get, route } = setup({ readProject: () => ({ ...EMPTY, parked, entries, inbox: { decided: 4, suggest: 5 } }), proposals })
  assert.deepEqual([route.method, route.path], [CONTRACT.routes.roomProgress.method, CONTRACT.routes.roomProgress.path])
  const { waiting, ...rest } = await get('a')
  assert.deepEqual(rest, {
    at: AT, holding: 6, proposals, inbox: { decided: 4, suggest: 5 },
    running: { count: 0, sessions: [] }, tasks: { count: 0, working: [], done: [], left: [], ready: [], blocked: [] }, landing: { count: 0, running: null, tag: null, holds: [] },
  })
  const question = { status: '', at: AT }
  assert.deepEqual(waiting, {
    count: 4,
    questions: [{ ...question, conversation: 'c1', title: 'title c1', count: 2, work: 'group' }, { ...question, conversation: 'c3', title: 'title c3', count: 1, work: null }],
    rights: [{ id: 'r1', conversation: 'c2', kind: 'other', reason: 'why', at: AT }],
    parked, entries,
  })
  await assert.rejects(get('b'), { statusCode: 404 })
})

test('the project is read as the second user when there is one', async () => {
  const invoked = []
  const { get, calls } = setup({ projectAccess: async () => ({ invoke: async (...args) => { invoked.push(args); return args[1] === 'readProposals' ? [] : EMPTY } }) })
  await get('a')
  assert.deepEqual([invoked, calls], [[['./hyper-progress.mjs', 'readProject', '/srv/a'], ['./hyper-progress.mjs', 'readProposals', '/srv/a']], []])
})

test('requests share a read, and its result is kept until it is old or the room changed', async () => {
  const { get, calls, time, emit, service, listeners } = setup()
  const [first, second] = await Promise.all([get('a'), get('a')])
  assert.equal(first, second)
  time.now += PROGRESS.keepMs - 1
  assert.equal(await get('a'), first)
  assert.equal(calls.length, 1)
  time.now += 1
  assert.notEqual(await get('a'), first)
  assert.equal(calls.length, 2)
  emit({ stream: 'room:b', kind: 'conversations' })
  emit({ stream: 'room:a', kind: 'frame' })
  await get('a')
  assert.equal(calls.length, 2)
  emit({ stream: 'room:a', kind: 'conversations' })
  const during = get('a')
  await new Promise(setImmediate)
  // Changed while it is read: the result is answered but not kept.
  emit({ stream: 'room:a', kind: 'rights' })
  await during
  await get('a')
  assert.equal(calls.length, 4)
  service.dispose()
  assert.equal(listeners.size, 0)
})

test('a failed read and one that takes too long are refused with a reason, and the next request reads again', async t => {
  const answers = [() => { throw new Error('broken record\nstack') }, () => new Promise(() => {}), () => EMPTY]
  const { get, calls } = setup({ readProject: () => answers.shift()() })
  const refused = reason => error => {
    assert.equal(error.statusCode, 424)
    assert.deepEqual(error.data, { reason })
    assert.ok(CONTRACT.progressRefusals.includes(reason))
    return true
  }
  await assert.rejects(get('a'), error => refused('failed')(error) && /broken record$/.test(error.message))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const late = assert.rejects(get('a'), refused('timeout'))
  while (calls.length < 2) await new Promise(setImmediate)
  t.mock.timers.tick(PROGRESS.readMs)
  await late
  assert.equal((await get('a')).at, AT)
})

const row = (tag, more) => ({ tag, host: 'one', mode: 'autopilot', since: '2026-01-01T00:00Z', at: '2026-01-01T00:10Z', lastSeen: '2026-01-01T00:20:00.000Z', doing: '-', branch: `b-${tag}`, stale: false, ...more })
const at = minute => `2026-01-01T00:${minute}:00.000Z`

test('running sessions come from the coordination record, the loops, the work groups and the scouts, each once', () => {
  const route = { tool: 'claude', model: 'opus', effort: 'high', account: 'work' }
  const { running } = projectParts({
    now: at(50),
    status: { others: [row('unit', { doing: 'T001' }), row('review', { doing: 'T002', stale: true }), row('away', { host: 'two', doing: 'T003' }), row('person', { mode: 'pair' }), row('gone'), row('quiet', { stale: true })] },
    loops: [
      { tag: 'unit', startedAt: AT, heartbeatAt: at(30), job: { role: 'unit', task: 'T001', route, startedAt: at(25) } },
      { tag: 'review', startedAt: AT, heartbeatAt: at(30), job: { role: 'reviewer', task: 'T002', route, startedAt: at(25) } },
      { tag: 'gone', host: 'one', lost: true },
    ],
    workers: [{ kind: 'worker', tag: 'group', task: 'T004', tool: 'codex', startedAt: AT, seenAt: at(40) }],
    scouts: [{ question: 'Where?', tool: 'claude', model: 'haiku', account: null, startedAt: AT, pid: 1 }],
  })
  const known = { question: null, tool: 'claude', model: 'opus', account: 'work' }
  assert.deepEqual(running, { count: 7, sessions: [
    { kind: 'loop', tag: 'unit', task: 'T001', ...known, startedAt: AT, seenAt: at(30) },
    { kind: 'loop', tag: 'review', task: 'T002', ...none, startedAt: AT, seenAt: at(30) },
    { kind: 'reviewer', tag: 'review', task: 'T002', ...known, startedAt: at(25), seenAt: at(30) },
    { kind: 'loop', tag: 'away', task: 'T003', ...none, startedAt: AT, seenAt: at(20) },
    { kind: 'session', tag: 'person', task: null, ...none, startedAt: AT, seenAt: at(20) },
    { kind: 'worker', tag: 'group', task: 'T004', ...none, tool: 'codex', startedAt: AT, seenAt: at(40) },
    { kind: 'scout', tag: null, task: null, question: 'Where?', tool: 'claude', model: 'haiku', account: null, startedAt: AT, seenAt: at(50) },
  ] })
  assert.ok(running.sessions.every(({ kind }) => CONTRACT.progressKinds.includes(kind)))
})

test('a task stands in one of three groups with its title', () => {
  const remaining = ['T001', 'T002', 'T003', 'T004', 'T005'].map(id => ({ id, title: `title ${id}`, st: id === 'T002' ? 'doing@260101.me' : 'todo' }))
  const { tasks } = projectParts({
    status: { remaining, others: [row('one', { doing: 'T001' }), row('two', { doing: 'T006' })], held: [{ id: 'T005', reason: 'landed' }],
      unlanded: [{ id: 'T003', tag: 'one' }, { id: 'T007', tag: 'one' }] },
    titles: { T001: 'other', T006: 'title T006' },
  })
  const task = id => ({ id, title: `title ${id}` })
  assert.deepEqual(tasks, { count: 6, working: ['T001', 'T006', 'T002'].map(task), done: [task('T003'), { id: 'T007', title: null }], left: [task('T004')], ready: [task('T004')], blocked: [] })
})

test('a left task can start, or names what blocks it', () => {
  const rows = { T001: {}, T002: { st: 'doing@260101.me' }, T003: {}, T004: {}, T010: {}, T011: { dep: 'T004, T090' }, T012: { dep: 'T001' },
    T013: { dep: 'T002 T003,T004' }, T014: {}, T015: { dep: 'T010' }, T016: {}, T017: { st: 'blocked@260101' }, T018: { dep: 'T007' }, T019: {}, T020: { st: 'blocked@260101' } }
  const entry = (kind, id, refs) => ({ id, kind, date: '260101', refs, text: `${kind} words` })
  const { tasks, parked, entries, inbox } = projectParts({
    status: {
      remaining: Object.entries(rows).map(([id, row]) => ({ id, title: `title ${id}`, st: 'todo', dep: '-', ...row })),
      others: [row('one', { doing: 'T001' })], unlanded: [{ id: 'T003', tag: 'one' }, { id: 'T007', tag: 'one' }],
      held: [{ id: 'T001', tag: 'one', reason: 'claimed' }, { id: 'T004', tag: null, reason: 'landed' }, { id: 'T016', tag: 'gone', reason: 'claimed' }],
    },
    inbox: [entry('parked', 'p1', ['T014', 'T015']), entry('waiting', 'w1', ['T014']), entry('decided', 'd1', ['T010']), entry('suggest', 's1', ['T010']), entry('suggest', 's2', ['-'])],
    held: ['T001', 'T003', 'T016', 'T019'].map(id => ({ id, tag: 'group' })), reasons: { T010: 'Not marked.', T017: 'The key is missing.' },
  })
  const free = { tasks: [], entries: [], session: null, marked: false, reason: null }
  const blocked = (id, by) => ({ id, title: `title ${id}`, ...free, ...by })
  // T004 is landed, and T090 is archived.
  assert.deepEqual(tasks.ready.map(({ id }) => id), ['T010', 'T011'])
  assert.deepEqual(tasks.blocked, [
    blocked('T012', { tasks: ['T001'] }), blocked('T013', { tasks: ['T002', 'T003'] }), blocked('T014', { entries: ['p1', 'w1'] }),
    blocked('T015', { tasks: ['T010'], entries: ['p1'] }), blocked('T016', { session: 'gone' }), blocked('T017', { marked: true, reason: 'The key is missing.' }), blocked('T018', { tasks: ['T007'] }),
    blocked('T019', { session: 'group' }), blocked('T020', { marked: true }),
  ])
  assert.deepEqual([...tasks.ready, ...tasks.blocked].map(({ id }) => id).sort(), tasks.left.map(({ id }) => id).sort())
  assert.deepEqual([parked, entries].map(group => group.map(({ id }) => id)), [['p1'], ['w1']])
  assert.deepEqual(inbox, { decided: 1, suggest: 2 })
})

test('a proposal is listed until something is selected or it is discarded', () => {
  const group = (kind, more) => ({ id: `${kind}:a`, kind, title: `title ${kind}`, options: [{ id: 'o' }], selected: [], revision: 'r', ...more })
  const open = CONTRACT.proposalKinds.map(kind => group(kind))
  assert.deepEqual(openProposals([...open, group('yammy', { selected: ['o'] }), group('sketch', { discarded: true })]),
    CONTRACT.proposalKinds.map(kind => ({ kind, id: `${kind}:a`, title: `title ${kind}` })))
})

test('the proposals are read from the project, and nothing in it changes', async t => {
  const { root } = await fixture(t, 1)
  assert.deepEqual(await readProposals(root), [])
  await mkdir(path.join(root, 'spec/ideation'), { recursive: true })
  await writeFile(path.join(root, 'spec/ideation/first.md'), '# First\n> st:open@260101 | stage:1 | First idea\n\n## explored\n- [?] One way\n- [?] Another way\n')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'sketch')
  const before = await snapshot(root)
  assert.deepEqual(await readProposals(root), [{ kind: 'sketch', id: 'sketch:first', title: 'First idea' }])
  assert.deepEqual(await snapshot(root), before)
})

test('landing says what runs, or what holds the finished work', () => {
  const unlanded = [{ id: 'T001', tag: 'one', branch: 'b-one' }]
  const landing = (integration, { attention, others = [], rows = unlanded, settings, ...records } = {}) => projectParts({ status: { integration, attention, others, unlanded: rows, settings }, ...records }).landing
  const hold = (reason, tag = null, detail = null) => {
    assert.ok(CONTRACT.landingHolds.includes(reason), reason)
    return { reason, tag, detail }
  }
  assert.deepEqual(landing({ phase: 'checking', owner: 'one' }), { count: 1, running: 'check', tag: 'one', holds: [] })
  // A verified gate is landing only while its owner runs. After that it waits for what the settings leave to a person.
  const verified = { phase: 'verified', owner: 'one' }, lands = { count: 1, running: 'landing', tag: 'one', holds: [] }
  assert.deepEqual(landing(verified, { others: [row('one')], settings: { landVia: 'pr', push: false } }), lands)
  assert.deepEqual(landing(verified, { groups: [{ id: 'group', branch: 'work/group', owner: 'one' }] }), lands)
  for (const [settings, reason] of [[{ landVia: 'pr', push: true }, 'waiting-pr'], [{ landVia: 'merge', push: false }, 'waiting-push'], [{ landVia: 'merge', push: true }, 'not-started'], [undefined, 'not-started']])
    for (const others of [[], [row('one', { stale: true })], [row('one', { mode: 'pair' })], [row('two')]])
      assert.deepEqual(landing(verified, { others, settings }), { count: 1, running: null, tag: 'one', holds: [hold(reason, 'one')] })
  assert.deepEqual(landing({ phase: 'failed', owner: 'one' }, { attention: [{ kind: 'gate-failed', failed: ['npm test', 'lint'] }] }).holds, [hold('checks-failed', 'one', 'npm test, lint')])
  assert.deepEqual(landing({ phase: 'conflict', owner: 'one' }, { attention: [{ kind: 'gate-failed', failed: [], error: 'both changed a' }] }).holds, [hold('conflict', 'one', 'both changed a')])
  assert.deepEqual(landing({ phase: 'waiting-agent', owner: 'one' }, { attention: [{ kind: 'gate-waiting-agent', checks: [{ id: 'x', scenario: 'look at it' }] }] }).holds, [hold('acceptance', 'one', 'look at it')])
  const participant = (tag, status) => ({ tag, branch: `b-${tag}`, status })
  // A session that gave no sign of life is not waited for.
  const participants = [participant('one', 'ready'), participant('two', 'working'), participant('quiet', 'working')]
  assert.deepEqual(landing({ phase: null, participants }, { others: [row('two'), row('quiet', { stale: true })] }).holds, [hold('session-working', 'two')])
  assert.deepEqual(landing({ phase: null, participants }).holds, [hold('not-started', 'one')])
  assert.deepEqual(landing({ phase: null, participants: [participant('one', 'paused')] }).holds, [hold('session-ended', 'one')])
  assert.deepEqual(landing({ phase: null, participants: [participant('one', 'paused')] }, { attention: [{ kind: 'acceptance-held', tag: 'one', checks: ['x'] }] }).holds, [hold('acceptance', 'one', 'x')])
  // A work group without a session of its own: its integrated tasks wait for the group while it works.
  const integrated = [{ id: 'T001', tag: 'work', branch: 'work/group' }], member = [{ tag: 'abcd1234', branch: 'work/group', status: 'working' }]
  const group = { id: 'group', branch: 'work/group', owner: 'abcd1234' }
  assert.deepEqual(landing({ phase: null, participants: member }, { rows: integrated, groups: [group] }).holds, [hold('session-working', 'group')])
  assert.deepEqual(landing({ phase: null, participants: member }, { rows: integrated, groups: [{ ...group, branch: 'work/other' }] }).holds, [hold('session-ended', 'work')])
  assert.deepEqual(landing({ phase: null, reason: 'coordination-unknown' }).holds, [hold('unknown', null, 'coordination-unknown')])
  assert.deepEqual(landing({ phase: null, participants }, { rows: [] }), { count: 0, running: null, tag: null, holds: [] })
})

test('a blocked task carries the reason its file gives', async t => {
  const { root } = await fixture(t, 2)
  const state = path.join(root, 'spec/STATE.md'), rows = await readFile(state, 'utf8')
  const name = (await readdir(path.join(root, 'spec/tasks'))).find(file => file.startsWith('T001.')), file = path.join(root, 'spec/tasks', name)
  await writeFile(state, rows.replace(/^\| T001 .*$/m, row => row.replace(/\btodo\b/, 'blocked@260101')))
  const reason = async result => {
    const content = (await readFile(file, 'utf8')).replace(/\bst:\S+/, 'st:blocked@260101').replace(/\n## result[\s\S]*$/, '')
    await writeFile(file, `${content.trimEnd()}\n\n## result\n${result}`)
    const { tasks } = await readProject(root)
    assert.deepEqual([tasks.ready.map(({ id }) => id).includes('T001'), tasks.blocked[0].id, tasks.blocked[0].marked], [false, 'T001', true])
    return tasks.blocked[0].reason
  }
  assert.equal(await reason('- outcome: the service key `API_KEY` is missing\n- limits: <what is left>\n'), 'outcome: the service key `API_KEY` is missing')
  assert.equal(await reason('x'.repeat(PROGRESS.blockChars + 1)), 'x'.repeat(PROGRESS.blockChars))
  assert.equal(await reason(''), null)
})

test('a task of a work group cannot start until its attempt is integrated or given back', async t => {
  const { root } = await fixture(t, 3)
  const file = path.join(root, '.git/gusta/v1/state.json'), now = new Date().toISOString()
  const read = async (attempt, group) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ schemaVersion: 1, groups: { group: { id: 'group', status: 'active', ...group } },
      attempts: { a: { id: 'a', group: 'group', taskId: 'T001', tasks: ['T001', 'T002'], ...attempt } }, history: [] }))
    const { tasks, running } = await readProject(root)
    return [tasks.ready.map(({ id }) => id), tasks.blocked.filter(({ session }) => session === 'group').map(({ id }) => id), running.sessions.map(({ kind }) => kind)]
  }
  const review = { status: 'reviewing', createdAt: now, heartbeatAt: now }
  assert.deepEqual(await read({ status: 'reviewing', review }), [['T003'], ['T001', 'T002'], ['reviewer']])
  for (const status of ['ready', 'approved', 'integrating', 'changes_requested', 'blocked']) assert.deepEqual(await read({ status }), [['T003'], ['T001', 'T002'], []], status)
  for (const [attempt, group] of [[{ status: 'released' }], [{ status: 'ready' }, { status: 'pruned' }]]) assert.deepEqual(await read(attempt, group), [['T001', 'T002', 'T003'], [], []])
})

// Every file below the folder with its content and time.
async function snapshot(folder) {
  const names = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort()
  return Promise.all(names.map(async file => [file, (await stat(file)).mtimeMs, createHash('sha256').update(await readFile(file)).digest('hex')]))
}

test('a project is read from its own files and records, and nothing in it changes', async t => {
  const { root } = await fixture(t, 3)
  const runtime = path.join(root, '.git/gusta/v1'), loop = path.join(runtime, 'loops/night')
  const put = async (file, value) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(value)) }
  const alive = { pid: process.pid, host: os.hostname() }, now = Date.now(), time = ms => new Date(now + ms).toISOString()
  const state = { running: true, status: 'unit', runId: 'run', cwd: root, ...alive, startedAt: time(-60_000), heartbeatAt: time(0), dispatches: [{ dispatch: 'before' }], reviews: [] }
  await put(path.join(loop, 'loop.json'), state)
  await put(path.join(loop, 'now.job.json'), { role: 'unit', brief: { taskId: 'T001' }, route: { tool: 'claude', model: 'opus', account: 'work' } })
  await put(path.join(loop, 'before.job.json'), { role: 'unit', brief: { taskId: 'T009' }, route: { tool: 'codex' } })
  await utimes(path.join(loop, 'before.job.json'), new Date(now - 30_000), new Date(now - 30_000))
  await put(path.join(runtime, 'loops/dead/loop.json'), { ...state, pid: 2 ** 30 })
  await mkdir(path.join(runtime, 'loops/broken'), { recursive: true })
  await writeFile(path.join(runtime, 'loops/broken/loop.json'), '{')
  const scout = { ...alive, question: 'Where?', tool: 'claude', model: null, account: null, startedAt: time(-1000), until: time(60_000) }
  await put(path.join(runtime, 'scouts/live.json'), scout)
  await put(path.join(runtime, 'scouts/killed.json'), { ...scout, pid: 2 ** 30 })
  await put(path.join(runtime, 'scouts/over.json'), { ...scout, until: time(-1) })
  const runner = { id: 'r', ...alive, startedAt: time(-60_000), heartbeatAt: time(0) }
  const dispatch = { runner: 'r', role: 'worker', provider: 'codex', model: 'm', status: 'running', startedAt: time(-5000) }
  await put(path.join(runtime, 'state.json'), {
    schemaVersion: 1, groups: { group: { id: 'group', status: 'active', runner } },
    attempts: { a: { id: 'a', group: 'group', taskId: 'T002', status: 'doing', dispatch }, b: { id: 'b', group: 'group', taskId: 'T003', status: 'doing', dispatch: { ...dispatch, runner: 'earlier' } } }, history: [],
  })

  const before = await snapshot(root)
  const { running, tasks, parked } = await readProject(root)
  assert.deepEqual(await snapshot(root), before)
  assert.deepEqual(parked, [])
  assert.deepEqual(running.sessions.map(({ kind, tag, task, question, tool, model, account }) => [kind, tag, task, question, tool, model, account]), [
    ['loop', 'night', 'T001', null, 'claude', 'opus', 'work'],
    ['worker', 'group', 'T002', null, 'codex', 'm', null],
    ['scout', null, null, 'Where?', 'claude', null, null],
  ])
  assert.deepEqual([tasks.working, tasks.done, tasks.left].map(group => group.map(({ id }) => id)), [['T001', 'T002'], [], ['T003']])
  assert.ok(tasks.left[0].title)

  // The reviewer of the finished unit runs, then its review ends.
  await put(path.join(loop, 'loop.json'), { ...state, dispatches: [{ dispatch: 'before' }, { dispatch: 'now' }] })
  await put(path.join(loop, 'review.job.json'), { role: 'reviewer', attempt: 'loop-night-run-2', taskId: 'T001', route: { tool: 'agy' } })
  await utimes(path.join(loop, 'review.job.json'), new Date(now + 1000), new Date(now + 1000))
  const kinds = async () => (await readProject(root)).running.sessions.filter(({ tag }) => tag === 'night').map(({ kind, tool }) => [kind, tool])
  assert.deepEqual(await kinds(), [['loop', null], ['reviewer', 'agy']])
  await put(path.join(loop, 'loop.json'), { ...state, dispatches: [{ dispatch: 'now' }], reviews: [{ unit: 2, task: 'T001' }] })
  assert.deepEqual(await kinds(), [['loop', null]])
})

test('a task that this checkout lacks gets its title from the commit of its session, and a parked entry is read whole', async t => {
  const { root } = await fixture(t, 1)
  await git(root, 'checkout', '-q', '-b', 'work')
  await mkdir(path.join(root, 'spec/tasks/done'), { recursive: true })
  await writeFile(path.join(root, 'spec/tasks/done/T008.other.md'), '# T008 Made elsewhere\n')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'done')
  const commit = await git(root, 'rev-parse', '--short=12', 'HEAD')
  await git(root, 'checkout', '-q', 'main')
  const words = 'x'.repeat(400)
  const coord = await openCoord({ cwd: root, branch: COORD_BRANCH, push: false, remote: null })
  await coord.update(() => [EMPTY_SESSIONS, '## unlanded', ...UNLANDED_HEADER, `| T008 | one | work | ${commit} | 2026-01-01T00:00Z |`, '',
    '## inbox', `- 260101 parked T001: ${words}`, '- 260101 decided T001: no', ''].join('\n'))
  const { tasks, parked, landing } = await readProject(root)
  assert.deepEqual(tasks.done, [{ id: 'T008', title: 'Made elsewhere' }])
  assert.deepEqual(parked.map(({ refs, text }) => [refs, text]), [[['T001'], words]])
  assert.deepEqual(landing.holds.map(({ reason }) => reason), ['session-ended'])
})

test('a project without spec/ answers empty parts', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-progress-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const step of [() => {}, () => git(root, 'init', '-q')]) {
    await step()
    assert.deepEqual([await readProject(root), await readProposals(root)], [EMPTY, []])
  }
})

test('the tasks a running work group integrated are not answered as left by an ended session', async t => {
  const { root } = await fixture(t, 2)
  const commit = await git(root, 'rev-parse', '--short=12', 'HEAD')
  await git(root, 'checkout', '-q', '-b', 'work/group')
  assert.equal((await (await openIntegration(await vibeSession({ targetRoot: root }))).register({ tag: 'abcd1234', verificationCommands: [] })).ok, true)
  const coord = await openCoord({ cwd: root, branch: COORD_BRANCH, push: false, remote: null })
  await coord.update(() => [EMPTY_SESSIONS, '## unlanded', ...UNLANDED_HEADER, `| T001 | work | work/group | ${commit} | 2026-01-01T00:00Z |`, ''].join('\n'))
  const now = new Date().toISOString(), runner = { id: 'r', pid: process.pid, host: os.hostname(), startedAt: now, heartbeatAt: now }
  const file = path.join(root, '.git/gusta/v1/state.json')
  const holds = async (group, attempts = {}) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ schemaVersion: 1, groups: { group: { id: 'group', status: 'active', branch: 'work/group', integrationTag: 'abcd1234', ...group } }, attempts, history: [] }))
    return (await readProject(root)).landing.holds.map(({ reason, tag }) => [reason, tag])
  }
  const dispatch = { runner: 'r', role: 'worker', provider: 'codex', status: 'running', startedAt: now }
  assert.deepEqual(await holds({ runner }, { a: { id: 'a', group: 'group', taskId: 'T002', status: 'doing', dispatch } }), [['session-working', 'group']])
  // Between two workers its runner integrates and checks.
  assert.deepEqual(await holds({ runner }), [['session-working', 'group']])
  // A worker that a person's session started has no runner.
  assert.deepEqual(await holds({}, { a: { id: 'a', group: 'group', taskId: 'T002', status: 'doing', createdAt: now, heartbeatAt: now } }), [['session-working', 'group']])
  assert.deepEqual(await holds({ runner: { ...runner, pid: 2 ** 30 } }), [['session-ended', 'work']])
})
