import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { vibeClaim, vibeStatus } from '../src/vibe.mjs'
import { COORD_BRANCH, openCoord } from '../src/coord-branch.mjs'
import { EMPTY_SESSIONS } from '../src/coord-doc.mjs'
import { openProposals } from '../src/exhibits.mjs'
import { CONTRACT } from '../src/web-contract.mjs'
import { create, PROGRESS, readLanes, readProject, readProposals, readRegistered, readSessions, readWork, reservedSessions, routes, runningSessions, workByConversation } from '../src/web-progress.mjs'
import { routes as roomRoutes } from '../src/web-rooms.mjs'
import { SESSION_ACTIVE_HEADER } from '../src/state-doc.mjs'
import { archiveTask, fixture, git } from './helpers/vibe-fixture.mjs'

const execute = promisify(execFile)
const AT = '2026-01-01T00:00:00.000Z', NOW = Date.parse(AT)
const none = { question: null, tool: null, model: null, account: null }
const NO_TASKS = { remaining: null, free: null, ready: null, lanes: [] }
const UNRESERVED = { reserved: null, finished: null }

// Whatever the read may not use throws when it is touched: the inbox, the conversations and the rights requests.
const untouched = name => new Proxy({}, { get: (target, key) => { throw new Error(`${name}.${String(key)} was read`) } })

function setup({ readSessions, proposals = [], previews = [], projectAccess = async () => null } = {}) {
  const listeners = new Set(), time = { now: NOW }, calls = []
  const context = {
    env: {}, clock: () => time.now,
    journal: { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } },
    services: {
      projects: { find: async id => id === 'a' ? { id, name: 'app', root: '/srv/a' } : undefined },
      previews: { standing: id => previews.filter(({ project }) => project === id) },
      inbox: untouched('inbox'), conversations: untouched('conversations'), rights: untouched('rights'), rooms: untouched('rooms'),
    },
    deps: { projectAccess, readProject: async root => { calls.push(root); return { sessions: readSessions ? await readSessions() : [], proposals, lanes: NO_TASKS } } },
  }
  const service = create(context), [route, work, ...others] = routes(context, service)
  assert.deepEqual([work.path, others], [CONTRACT.routes.roomWork.path, []])
  return { service, calls, time, listeners, get: id => route.handler({ params: { id } }), emit: event => { for (const fn of listeners) fn(event) }, route }
}

test('no room route reads a report', () => {
  assert.deepEqual(roomRoutes({}, {}).filter(({ path }) => path.includes('/reports')), [])
})

test('the route answers the Yammy candidates and the sessions, and nothing of branch previews, tasks or the inbox', async () => {
  const preview = (kind, name, project = 'a') => ({ id: `${project}-${name}`, project, kind, name, url: `https://${name}.example`, port: 4000, openedAt: AT, lastSeenAt: AT })
  const proposals = CONTRACT.proposalKinds.map(kind => ({ kind, id: `${kind}:a`, title: `title ${kind}` }))
  const sessions = [{ kind: 'loop', tag: 'night', task: 'T001', ...none, startedAt: AT, seenAt: AT }]
  const { get, route } = setup({ readSessions: () => sessions, proposals,
    previews: [preview('branch', 'feature'), preview('sketch', 'idea'), preview('variant', 'b'), preview('branch', 'other', 'b')] })
  assert.deepEqual([route.method, route.path], [CONTRACT.routes.roomProgress.method, CONTRACT.routes.roomProgress.path])
  // A sketch or a comparison without a choice and a branch's working screen are in the exhibits read (WEB-53).
  assert.deepEqual(await get('a'), {
    at: AT,
    ...NO_TASKS,
    proposals: [{ kind: 'yammy', id: 'yammy:a', title: 'title yammy' }],
    running: { count: 1, sessions: sessions.map(row => ({ ...row, ...UNRESERVED })) },
  })
  await assert.rejects(get('b'), { statusCode: 404 })
})

test('the project is read as the second user when there is one', async () => {
  const invoked = []
  const { get, calls } = setup({ projectAccess: async () => ({ invoke: async (...args) => { invoked.push(args); return { sessions: [], proposals: [], lanes: NO_TASKS } } }) })
  await get('a')
  // Each call starts a process: one read of Progress is one call.
  assert.deepEqual([invoked, calls], [[['./web-progress.mjs', 'readProject', '/srv/a']], []])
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
  emit({ stream: 'room:a', kind: 'conversations' })
  emit({ stream: 'system', kind: 'notices' })
  await get('a')
  assert.equal(calls.length, 2)
  emit({ stream: 'system', kind: 'previews' })
  const during = get('a')
  await new Promise(setImmediate)
  // Changed while it is read: the result is answered but not kept.
  emit({ stream: 'system', kind: 'previews' })
  await during
  await get('a')
  assert.equal(calls.length, 4)
  service.dispose()
  assert.equal(listeners.size, 0)
})

test('a failed read and one that takes too long are refused with a reason, and the next request reads again', async t => {
  const answers = [() => { throw new Error('broken record\nstack') }, () => new Promise(() => {}), () => []]
  const { get, calls } = setup({ readSessions: () => answers.shift()() })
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
  const sessions = reservedSessions(runningSessions({
    now: at(50),
    others: [row('unit', { doing: 'T001' }), row('review', { doing: 'T002', stale: true }), row('away', { host: 'two', doing: 'T003' }), row('person', { mode: 'pair' }), row('gone'), row('quiet', { stale: true })],
    loops: [
      { tag: 'unit', startedAt: AT, heartbeatAt: at(30), job: { role: 'unit', task: 'T001', route, startedAt: at(25) } },
      { tag: 'review', startedAt: AT, heartbeatAt: at(30), job: { role: 'reviewer', task: 'T002', route, startedAt: at(25) } },
      { tag: 'gone', host: 'one', lost: true },
    ],
    workers: [{ kind: 'worker', tag: 'group', task: 'T004', tool: 'codex', startedAt: AT, seenAt: at(40) }],
    scouts: [{ question: 'Where?', tool: 'claude', model: 'haiku', account: null, startedAt: AT, pid: 1 }],
  }))
  const known = { question: null, tool: 'claude', model: 'opus', account: 'work' }
  assert.deepEqual(sessions, [
    { kind: 'loop', tag: 'unit', task: 'T001', ...known, startedAt: AT, seenAt: at(30) },
    { kind: 'loop', tag: 'review', task: 'T002', ...none, startedAt: AT, seenAt: at(30) },
    { kind: 'reviewer', tag: 'review', task: 'T002', ...known, startedAt: at(25), seenAt: at(30) },
    { kind: 'session', tag: 'away', task: 'T003', ...none, startedAt: AT, seenAt: at(20) },
    { kind: 'session', tag: 'person', task: null, ...none, startedAt: AT, seenAt: at(20) },
    { kind: 'worker', tag: 'group', task: 'T004', ...none, tool: 'codex', startedAt: AT, seenAt: at(40) },
    { kind: 'scout', tag: null, task: null, question: 'Where?', tool: 'claude', model: 'haiku', account: null, startedAt: AT, seenAt: at(50) },
  ].map(row => ({ ...row, ...UNRESERVED })))
  assert.ok(sessions.every(({ kind }) => CONTRACT.progressKinds.includes(kind)))
})

test('each session gets its reservation, and one that only holds one is listed too', () => {
  const rows = runningSessions({
    now: at(50),
    others: [row('night'), row('idle'), row('person', { mode: 'pair' }), row('gone'), row('lost'), row('away', { host: 'two' }), row('old', { stale: true }),
      row('int'), row('int2', { doing: 'T009' })],
    loops: [
      { tag: 'night', startedAt: AT, heartbeatAt: at(30), job: { role: 'reviewer', task: 'T002', startedAt: at(25) } },
      { tag: 'gone', host: 'one', lost: true }, { tag: 'lost', host: 'one', lost: true },
    ],
    workers: [{ kind: 'worker', tag: 'group', owner: 'int', task: 'T004', startedAt: AT, seenAt: at(40) }, { kind: 'worker', tag: 'group', owner: 'int', task: 'T005', startedAt: AT, seenAt: at(40) }],
  })
  const reservations = ['night', 'idle', 'person', 'gone', 'away', 'old', 'int', 'no-row'].map((tag, index) => ({ tag, reserved: index + 1, finished: 0 }))
  const sessions = reservedSessions(rows, [...reservations, { tag: 'int2' }])
  assert.deepEqual(sessions.map(({ kind, tag, reserved, finished }) => [kind, tag, reserved, finished]), [
    ['loop', 'night', 1, 0], ['reviewer', 'night', null, null],
    ['session', 'idle', 2, 0], ['session', 'person', 3, 0], ['session', 'gone', 4, 0],
    // Another machine's reservation is no sign of a running loop either.
    ['session', 'away', 5, 0],
    // A count that is not given is null.
    ['session', 'int2', null, null],
    // The group's own row gives way to its workers.
    ['worker', 'group', 7, 0], ['worker', 'group', null, null],
  ])
  // A release ends the reservation alone: the kind of a session stays. A loop whose host is gone leaves the list.
  const kinds = list => list.filter(({ tag }) => ['night', 'idle', 'person', 'away', 'int2'].includes(tag)).map(({ kind, tag }) => [kind, tag])
  const released = reservedSessions(rows)
  assert.deepEqual(kinds(released), kinds(sessions))
  assert.deepEqual([released.some(({ tag }) => tag === 'gone'), released.every(({ reserved }) => reserved === null)], [false, true])
  assert.ok(sessions.every(entry => Object.keys(entry).length === 11 && !['owner', 'registered', 'lost'].some(mark => mark in entry)))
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
  await mkdir(path.join(root, 'spec/ideation/first'), { recursive: true })
  await writeFile(path.join(root, 'spec/ideation/first.md'), '# First\n> st:open@260101 | stage:1 | First idea\n\n## explored\n- [?] One way\n- [?] Another way\n')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'ideas')
  // Planning without a wireframe is no proposal.
  assert.deepEqual(await readProposals(root), [])
  await writeFile(path.join(root, 'spec/ideation/first/one.html'), '<h1>one</h1>')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'sketch')
  const before = await snapshot(root)
  assert.deepEqual(await readProposals(root), [{ kind: 'sketch', id: 'sketch:first', title: 'First idea' }])
  assert.deepEqual(await snapshot(root), before)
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
  const sessions = await readSessions(root)
  assert.deepEqual(await snapshot(root), before)
  assert.deepEqual(sessions.map(({ kind, tag, task, question, tool, model, account }) => [kind, tag, task, question, tool, model, account]), [
    ['loop', 'night', 'T001', null, 'claude', 'opus', 'work'],
    ['worker', 'group', 'T002', null, 'codex', 'm', null],
    ['scout', null, null, 'Where?', 'claude', null, null],
  ])
  // The reviewer of the finished unit runs, then its review ends.
  await put(path.join(loop, 'loop.json'), { ...state, dispatches: [{ dispatch: 'before' }, { dispatch: 'now' }] })
  await put(path.join(loop, 'review.job.json'), { role: 'reviewer', attempt: 'loop-night-run-2', taskId: 'T001', route: { tool: 'agy' } })
  await utimes(path.join(loop, 'review.job.json'), new Date(now + 1000), new Date(now + 1000))
  const kinds = async () => (await readSessions(root)).filter(({ tag }) => tag === 'night').map(({ kind, tool }) => [kind, tool])
  assert.deepEqual(await kinds(), [['loop', null], ['reviewer', 'agy']])
  await put(path.join(loop, 'loop.json'), { ...state, dispatches: [{ dispatch: 'now' }], reviews: [{ unit: 2, task: 'T001' }] })
  assert.deepEqual(await kinds(), [['loop', null]])
})

test('the sessions of the coordination record are read without its inbox, the task list or a task file', async t => {
  const { root } = await fixture(t, 2)
  const coord = await openCoord({ cwd: root, branch: COORD_BRANCH, push: false, remote: null })
  const seen = new Date().toISOString().slice(0, 16) + 'Z'
  await coord.update(() => [EMPTY_SESSIONS, '## active', ...SESSION_ACTIVE_HEADER, `| night | other | autopilot | ${seen} | ${seen} | T001 | gusta-night | - |`, '',
    '## inbox', '- 260101 parked T001: wait', ''].join('\n'))
  // Neither is needed: the read works with the task list and the task files gone.
  await writeFile(path.join(root, 'spec/STATE.md'), (await readFile(path.join(root, 'spec/STATE.md'), 'utf8')).replace(/^\| T\d+ .*\n/gm, ''))
  await rm(path.join(root, 'spec/tasks'), { recursive: true })
  const sessions = await readSessions(root)
  assert.deepEqual(sessions.map(({ kind, tag, task }) => [kind, tag, task]), [['session', 'night', 'T001']])
  assert.deepEqual(Object.keys(reservedSessions(sessions)[0]).sort(), ['account', 'finished', 'kind', 'model', 'question', 'reserved', 'seenAt', 'startedAt', 'tag', 'task', 'tool'])

  // An inbox line that only STATE holds makes the full view ask the record for its history. The session read never does.
  await writeFile(path.join(root, 'spec/STATE.md'), `${await readFile(path.join(root, 'spec/STATE.md'), 'utf8')}\n## inbox\n- 260101 parked T001: old\n`)
  const { inspectWorkspace } = await import('../src/workspace.mjs'), { coordView } = await import('../src/vibe-coord.mjs'), { vibeSession } = await import('../src/vibe-session.mjs')
  const inspection = await inspectWorkspace({ targetRoot: root })
  const spied = () => {
    const commands = []
    return { commands, coord: { git: async (cwd, args) => { commands.push(args); return (await execute('git', args, { cwd, encoding: 'utf8' })).stdout } } }
  }
  const history = ({ commands }) => commands.filter(args => args[0] === 'log' && args.includes('-p')).length
  const full = spied(), active = spied()
  await coordView(await vibeSession({ targetRoot: root, inspection }), { fetch: false, injected: full })
  const rows = await readRegistered(inspection, active)
  assert.deepEqual([history(full), history(active)], [1, 0])
  assert.deepEqual(rows.map(({ tag, doing, inbox, unlanded }) => [tag, doing, inbox, unlanded]), [['night', 'T001', undefined, undefined]])
})

test('the answer carries the tasks and lanes that `vibe status --section progress` prints, and nothing changes', async t => {
  const { root } = await fixture(t, 3)
  for (const [id, lane] of [['T001', 'a'], ['T002', 'a']]) {
    await writeFile(path.join(root, `spec/tasks/${id}.example.md`), `# ${id} Example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/ | lane:${lane}\n\n## result\n`)
  }
  await archiveTask(root, 'T001')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'lanes')
  await vibeClaim({ targetRoot: root, tag: 'night', task: 'T002', mode: 'autopilot' })
  const context = { env: {}, journal: { subscribe: () => () => {} }, services: { projects: { find: async id => ({ id, root }) } }, deps: { projectAccess: async () => null } }
  const before = await snapshot(root)
  const answer = await create(context).progress('a')
  assert.deepEqual(await snapshot(root), before)
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const print = async () => JSON.parse((await execute(process.execPath, [cli, 'vibe', 'status', '--section', 'progress', '--target', root])).stdout)
  const printed = await print()
  // The server passes on the counts and the lanes of the core.
  const shared = ({ remaining, free, ready, lanes }) => ({ remaining, free, ready, lanes })
  assert.deepEqual(shared(answer), shared(printed))
  assert.deepEqual([answer.remaining, answer.free, answer.ready], [2, 1, 0])
  // T002 is night's, and T003 declares the same files.
  const waits = [{ lane: null, free: 1, ready: 0, tasks: [{ id: 'T003', title: 'example', state: 'files', tag: 'night' }] }]
  assert.deepEqual(answer.lanes, waits)
  assert.deepEqual(answer.running.sessions.map(({ tag, reserved, finished }) => [tag, reserved, finished]), [['night', null, null]])
  await vibeClaim({ targetRoot: root, tag: 'night', tasks: ['T002'] })
  const reserved = await create(context).progress('a')
  assert.deepEqual(reserved.running.sessions.map(({ tag, reserved, finished }) => [tag, reserved, finished]), [['night', 1, 0]])
  assert.deepEqual((await print()).reservations, [{ tag: 'night', reserved: 1, finished: 0 }])
  // Read together, the three say what each says alone.
  await mkdir(path.join(root, 'spec/ideation/first'), { recursive: true })
  await writeFile(path.join(root, 'spec/ideation/first.md'), '# First\n> st:open@260101 | stage:1 | First idea\n\n## explored\n- [?] One way\n')
  await writeFile(path.join(root, 'spec/ideation/first/one.html'), '<h1>one</h1>')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'sketch')
  const unchanged = await snapshot(root), together = await readProject(root)
  assert.deepEqual(await snapshot(root), unchanged)
  assert.deepEqual(together, { sessions: await readSessions(root), proposals: await readProposals(root), lanes: await readLanes(root) })
  assert.deepEqual([together.sessions.length, together.proposals.length, together.lanes.reservations.length], [1, 1, 1])
  await vibeClaim({ targetRoot: root, tag: 'night', release: true })
  const released = await create(context).progress('a')
  assert.deepEqual([reserved, released].map(({ running }) => running.sessions.map(({ kind, tag }) => [kind, tag])), [[['session', 'night']], [['session', 'night']]])

  // Another clone claims the task without a lane, and the remote holds that. Neither the endpoint nor the CLI
  // fetches it. Once this clone has taken it in, both show it.
  const remote = path.join(path.dirname(root), 'remote.git'), other = path.join(path.dirname(root), 'other')
  await git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'main')
  await git(root, 'clone', '-q', remote, other)
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false']]) await git(other, 'config', key, value)
  await vibeClaim({ targetRoot: other, tag: 'far', task: 'T003', mode: 'autopilot', host: 'far' })
  assert.deepEqual([shared(await readLanes(root)), shared(await print())], [shared(printed), shared(printed)])
  await vibeStatus({ targetRoot: root, section: 'summary' })
  const taken = await readLanes(root)
  // night's start never reached the remote, so taking far's in gives it up: T002 is free again and waits for far's files.
  assert.deepEqual(taken.lanes, [{ lane: 'a', free: 1, ready: 0, tasks: [{ id: 'T002', title: 'example', state: 'files', tag: 'far' }] }])
  assert.deepEqual(shared(await print()), shared(taken))
})

test('one read that fails refuses the whole answer with its reason', async t => {
  const { root } = await fixture(t, 1)
  // Only the read of the sessions opens the records of the loops.
  await mkdir(path.join(root, '.git/gusta/v1'), { recursive: true })
  await writeFile(path.join(root, '.git/gusta/v1/loops'), '')
  const reason = await readSessions(root).then(() => assert.fail('the sessions were read'), ({ message }) => message.split('\n')[0])
  await Promise.all([readProposals(root), readLanes(root)])
  const context = { env: {}, journal: { subscribe: () => () => {} }, services: { projects: { find: async id => ({ id, root }) } }, deps: { projectAccess: async () => null } }
  await assert.rejects(create(context).progress('a'), { statusCode: 424, data: { reason: 'failed' }, message: `The progress could not be read: ${reason}` })
})

test('a project without Git or without spec/ answers no session, no proposal and no task', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-progress-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const step of [() => {}, () => git(root, 'init', '-q')]) {
    await step()
    assert.deepEqual([await readSessions(root), await readProposals(root), await readLanes(root)], [[], [], { ...NO_TASKS, reservations: [] }])
    assert.deepEqual(await readProject(root), { sessions: [], proposals: [], lanes: { ...NO_TASKS, reservations: [] } })
  }
})

// The records of runs as they write them: `loop` and `group` put one, `minutes` is how long ago it started.
function records(root) {
  const runtime = path.join(root, '.git/gusta/v1'), now = Date.now(), groups = {}, attempts = {}
  const time = minutes => new Date(now - minutes * 60_000).toISOString()
  const alive = { pid: process.pid, host: os.hostname() }
  const put = async (file, value) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(value)) }
  const loop = (tag, minutes, more) => put(path.join(runtime, 'loops', tag, 'loop.json'),
    { running: true, status: 'boundary', cwd: root, ...alive, startedAt: time(minutes), heartbeatAt: time(0), scope: null, finished: [], dispatches: [], reviews: [], ...more })
  const scout = (name, minutes, more) => put(path.join(runtime, 'scouts', `${name}.json`), { ...alive, startedAt: time(minutes), until: time(-1), ...more })
  const group = async (id, minutes, more, ...units) => {
    groups[id] = { id, status: 'active', createdAt: time(minutes), runner: { id: `run-${id}`, ...alive, startedAt: time(minutes), heartbeatAt: time(0) }, ...more }
    units.forEach((unit, index) => { attempts[`${id}-${index}`] = { id: `${id}-${index}`, group: id, createdAt: time(minutes), ...unit } })
    await put(path.join(runtime, 'state.json'), { schemaVersion: 1, groups, attempts, history: [] })
  }
  const busy = (id, taskId, role) => ({ taskId, status: 'doing', dispatch: { runner: `run-${id}`, role, status: 'running', startedAt: time(1) } })
  return { time, put, loop, scout, group, busy, runtime }
}

test('the running work of a room is one row for each conversation, newest first', async t => {
  const { root } = await fixture(t, 3)
  const { time, loop, scout, group, busy } = records(root)
  await writeFile(path.join(root, 'spec/tasks/done/T009.old.md'), '---\ngusta-kind: task\n---\n# T009 Repair the old list\n> st:done@261112\n')
  const step = (task, phase) => ({ task, phase, at: time(0) })
  // Two runs of one conversation: a finished task outside the scope does not count.
  await loop('one', 60, { conversation: 'c-one', scope: ['T001', 'T002', 'T003'], finished: ['T001', 'T900'], step: step('T002', 'implementation') })
  await group('one-group', 30, { conversation: 'c-one', taskScope: ['T002', 'T003'] },
    { taskId: 'T002', status: 'integrated' }, busy('one-group', 'T003', 'reviewer'))
  // Without a scope the total is not known, and the search started last.
  await loop('open', 50, { conversation: 'c-two', finished: ['T001', 'T002'], step: step('T003', 'verification') })
  await scout('two', 20, { conversation: 'c-two' })
  await scout('three', 70, { conversation: 'c-three' })
  // A conversation that is gone and none at all: each run stands by itself, named by its task.
  await loop('gone-talk', 80, { conversation: 'c-gone', status: 'held-wait', scope: ['T001'], step: step('T001', 'integration') })
  await loop('terminal', 90, { scope: ['T009'], step: step(null, 'verification') })
  await loop('bare', 100, {})
  // An ended run and a loop whose host is gone.
  await loop('ended', 5, { running: false, conversation: 'c-ended' })
  await loop('lost', 5, { pid: 2 ** 30, conversation: 'c-lost' })

  const asked = []
  const titles = { 'c-one': 'Repair order', 'c-two': 'Second', 'c-three': '', 'c-ended': 'Ended', 'c-lost': 'Lost' }
  const context = { env: {}, journal: { subscribe: () => () => {} }, deps: { projectAccess: async () => null, readProject: () => assert.fail('the progress was read') },
    services: { projects: { find: async id => ({ id, root }) },
      rooms: { titles: async (id, ids) => { asked.push([id, [...ids].sort()]); return new Map(Object.entries(titles).filter(([key]) => ids.includes(key))) } } } }
  const service = create(context), [, route] = routes(context, service)
  const answer = await route.handler({ params: { id: 'a' } })
  assert.ok(Date.parse(answer.at))
  assert.deepEqual(asked, [['a', ['c-gone', 'c-one', 'c-three', 'c-two']]])
  assert.deepEqual(answer.work.map(({ startedAt, ...row }) => row), [
    { conversation: 'c-two', title: 'Second', finished: 2, total: null, phase: 'search' },
    { conversation: 'c-one', title: 'Repair order', finished: 2, total: 5, phase: 'review' },
    { conversation: 'c-three', title: '', finished: null, total: null, phase: 'search' },
    { conversation: null, title: 'example', finished: 0, total: 1, phase: 'waiting' },
    { conversation: null, title: 'Repair the old list', finished: 0, total: 1, phase: 'verification' },
    { conversation: null, title: null, finished: 0, total: null, phase: null },
  ])
  assert.deepEqual(answer.work.map(({ startedAt }) => startedAt), [...answer.work.map(({ startedAt }) => startedAt)].sort().reverse())
  // The service names the runs, for the coordinator. A scout has no tag.
  assert.deepEqual((await service.work('a')).work.map(({ tags }) => tags), [['open'], ['one-group', 'one'], [], ['gone-talk'], ['terminal'], ['bare']])
})

test('the phase of a loop and of a work group, and which groups run', async t => {
  const { root } = await fixture(t, 1)
  const { time, put, loop, group, busy, runtime } = records(root)
  const phases = async () => Object.fromEntries((await readWork(root)).map(run => [run.tag, run.phase]))
  // A loop without a step has the role of its current job.
  await loop('unit', 9, { status: 'unit' })
  await put(path.join(runtime, 'loops/unit/now.job.json'), { role: 'unit', brief: { taskId: 'T001' } })
  await group('worker', 9, {}, busy('worker', 'T001', 'worker'))
  await group('both', 9, {}, busy('both', 'T001', 'worker'), busy('both', 'T002', 'reviewer'))
  const runner = (id, more) => ({ runner: { id: `run-${id}`, pid: process.pid, host: os.hostname(), startedAt: time(9), heartbeatAt: time(0), ...more } })
  await group('checking', 9, { ...runner('checking', { decisionWait: {} }), operation: { kind: 'finishing' } })
  await group('merging', 9, { operation: { kind: 'integrating', attempt: 'merging-0' } }, { taskId: 'T001', status: 'integrating' })
  await group('asking', 9, runner('asking', { decisionWait: {} }), { taskId: 'T001', status: 'blocked' })
  await group('limited', 9, runner('limited', { limitWait: {} }))
  await group('between', 9, {})
  await group('over', 9, { ...runner('over', { pid: 2 ** 30, limitWait: {} }), operation: { kind: 'finishing' } })
  assert.deepEqual(await phases(), { unit: 'implementation', worker: 'implementation', both: 'review', checking: 'verification', merging: 'integration', asking: 'waiting', limited: 'waiting' })
  assert.equal((await readWork(root)).find(({ tag }) => tag === 'merging').taskTitle, 'example')
})

test('the running work is read without the lanes and the proposals, and nothing changes', async t => {
  const { root } = await fixture(t, 1)
  assert.deepEqual(await readWork(root), [])
  await records(root).loop('night', 1, { step: { task: 'T001', phase: 'implementation', at: AT } })
  // Both of those reads of Progress fail on this checkout.
  await mkdir(path.join(root, 'spec/SETTINGS.md'))
  await assert.rejects(readLanes(root))
  await assert.rejects(readProposals(root))
  const before = await snapshot(root)
  assert.deepEqual((await readWork(root)).map(({ tag, taskTitle }) => [tag, taskTitle]), [['night', 'example']])
  assert.deepEqual(await snapshot(root), before)
  // A title that cannot be read refuses the whole read.
  await rm(path.join(root, 'spec/STATE.md'))
  await mkdir(path.join(root, 'spec/STATE.md'))
  const context = { env: {}, journal: { subscribe: () => () => {} }, services: { projects: { find: async id => ({ id, root }) } }, deps: { projectAccess: async () => null } }
  await assert.rejects(create(context).work('a'), { statusCode: 424, data: { reason: 'failed' }, message: /^The running work could not be read: / })
})

test('a count that one run does not know is not known for the conversation', () => {
  const run = (tag, more) => ({ tag, conversation: 'c', startedAt: AT, phase: null, taskTitle: null, finished: 1, total: 2, ...more })
  const [row] = workByConversation([run('a'), run('b', { finished: null, total: null })], new Map([['c', 'Title']]))
  assert.deepEqual([row.finished, row.total], [1, null])
})
