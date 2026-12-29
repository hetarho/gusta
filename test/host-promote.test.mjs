import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openConversation } from '../src/conversations.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { CONTRACT, projectId, serverFile, webStateDir } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { create as createOwnerView, routes as ownerRoutes } from '../src/web-owner-view.mjs'
import { checkPromotion, deliversWaiting, keepVersion, ownerCLI, PROMOTE, resultFile, runVersionWatcher, transactionFile } from '../src/host-promote.mjs'
import { endCutTurns, goingOn, openTurns } from '../src/web-turns.mjs'
import { heldFile, heldFrames, keptMessages, leaveAsCut, waitingFile } from '../src/web-waiting.mjs'
import { readUpgradeCandidate, upgradeCandidateFile, upgradeRunFile, versionRoot } from '../src/host-upgrade.mjs'

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-promote-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = { XDG_STATE_HOME: root }, state = { prod: 'old', previous: null, commit: null, theme: {}, skipped: [], unlisted: [] }
  const operations = [], notices = []
  let clock = 0, output = '', fails = false
  const owner = {
    candidate: async () => ({ ...state }),
    commitCandidate: async () => { operations.push('commitCandidate'); state.commit = 'next'; return state.commit },
    promote: async next => { operations.push('promote'); state.previous = state.prod; state.prod = next ?? state.commit; state.commit = null },
    returnToPrevious: async () => { operations.push('return'); const next = state.previous; state.prod = next; state.previous = null; return next },
    drop: async () => { operations.push('drop'); state.commit = null },
  }
  const settings = { 'web-bind': '127.0.0.1', 'web-hostnames': 'phone.example', 'host-dev-port': '4602' }
  const deps = { env, owner, settings, alive: () => true, deliversWaiting: async () => true, now: () => clock, sleep: async ms => { clock += ms }, output: text => { output += text },
    startDev: async () => { operations.push('startDev'); await mkdir(webStateDir(env), { recursive: true }); await writeFile(path.join(webStateDir(env), 'server-dev.json'), JSON.stringify({ control: {} })); return { address: 'https://phone.example:4602' } },
    stopDev: async () => { operations.push('stopDev') },
    callLocal: async (route, body) => {
      operations.push(`${route}:${Object.keys(body ?? {}).join(',')}`)
      if (route === CONTRACT.localRoutes.status) return { rooms: [] }
      if (body?.check) return { commit: fails && state.prod === 'next' ? 'not-ready' : state.prod, skipped: [] }
      if (body?.answering) return { changing: false }
      if (body?.returned) notices.push(body.returned)
      return { ok: true }
    },
  }
  return { state, deps, operations, notices, output: () => output, failNext: () => { fails = true }, now: () => clock }
}

test('candidate validates the owner data and status reports its dev link', async t => {
  const f = await fixture(t)
  for (const change of [{ theme: null }, { skipped: [{ id: 'bad', missing: [{ name: 'part', expected: 'known' }] }] }, { unlisted: ['screens/new.json'] }]) {
    Object.assign(f.state, { theme: {}, skipped: [], unlisted: [] }, change)
    await assert.rejects(ownerCLI('owner', ['candidate'], f.deps))
    assert.ok(!f.operations.includes('commitCandidate'))
  }
  Object.assign(f.state, { theme: {}, skipped: [], unlisted: [] })
  assert.deepEqual(await ownerCLI('owner', ['candidate'], f.deps), { state: 'candidate', commit: 'next', address: 'https://phone.example:4602' })
  const status = await ownerCLI('owner', ['status', '--json'], f.deps)
  assert.deepEqual(status, { prod: 'old', previous: null, candidate: 'next', dev: true, address: 'https://phone.example:4602' })
  assert.match(f.output(), /https:\/\/phone\.example:4602/)
})

test('keep and drop move only the owner snapshot, and undo is consumed once', async t => {
  const f = await fixture(t)
  await ownerCLI('owner', ['candidate'], f.deps)
  assert.equal((await ownerCLI('owner', ['keep'], f.deps)).state, 'kept')
  assert.deepEqual([f.state.prod, f.state.previous, f.state.commit], ['next', 'old', null])
  assert.ok(f.operations.includes('stopDev'))
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'kept')
  assert.deepEqual([f.state.prod, f.state.previous], ['old', null])
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'none')
  await ownerCLI('owner', ['candidate'], f.deps)
  await ownerCLI('owner', ['drop'], f.deps)
  assert.equal(f.state.prod, 'old')
  assert.ok(f.operations.lastIndexOf('stopDev') < f.operations.lastIndexOf('drop'))
})

test('a failed start check automatically restores prod and reports the return', async t => {
  const f = await fixture(t)
  await ownerCLI('owner', ['candidate'], f.deps)
  f.failNext()
  const result = await ownerCLI('owner', ['keep'], f.deps)
  assert.equal(result.state, 'returned')
  assert.equal(f.state.prod, 'old')
  assert.equal(f.now(), PROMOTE.startCheckMs)
  assert.deepEqual(f.notices, ['The new state did not pass its start check.'])
  assert.ok(f.operations.indexOf('return') < f.operations.lastIndexOf(`${CONTRACT.localRoutes.owner}:returned`))
})

test('a second move is refused while an earlier start check is running', async t => {
  const f = await fixture(t)
  await ownerCLI('owner', ['candidate'], f.deps)
  let resume, entered
  const waiting = new Promise(resolve => { resume = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const first = ownerCLI('owner', ['keep'], { ...f.deps, checkPromotion: async () => { entered(); await waiting; return true } })
  await started
  for (const action of ['undo', 'drop', 'candidate']) await assert.rejects(ownerCLI('owner', [action], f.deps), /earlier owner move/)
  resume()
  assert.equal((await first).state, 'kept')
})

test('the owner local route exposes readiness and records a return notice', async t => {
  const f = await fixture(t), events = []
  const service = await createOwnerView({ env: f.deps.env, instance: 'prod', journal: { append: (...event) => events.push(event), since: () => [] }, deps: {
    openOwner: async () => ({ dir: '/owner', read: async () => ({ theme: {}, screens: [], skipped: [], additions: [] }) }),
    executeOwnerGit: async () => ({ stdout: 'one\n' }),
  } })
  const route = ownerRoutes({}, service).find(item => item.path === CONTRACT.localRoutes.owner)
  assert.deepEqual(await route.handler({ body: { check: true } }), { commit: 'one', skipped: [] })
  await route.handler({ body: { changed: true } })
  await route.handler({ body: { returned: 'not ready' } })
  assert.deepEqual(events, [
    ['system', 'owner', {}],
    ['lobby', 'notice', { project: null, kind: 'owner-returned', summary: 'Returned to the previous version: not ready', links: {} }],
  ])
})

test('a failed screen keep leaves the earlier return point', async t => {
  const f = await fixture(t), restored = []
  f.state.previous = 'older'
  await ownerCLI('owner', ['candidate'], f.deps)
  f.failNext()
  const result = await ownerCLI('owner', ['keep'], { ...f.deps, setPrevious: async (_owner, commit) => { restored.push(commit) } })
  assert.equal(result.state, 'returned')
  assert.deepEqual(restored, ['older'])
})

test('a definition prod already skipped does not fail the start check, a newly skipped one does', async t => {
  const f = await fixture(t)
  const skipping = ids => async (route, body) => body?.check ? { commit: f.state.prod, skipped: (ids[f.state.prod] ?? []).map(id => ({ id })) } : f.deps.callLocal(route, body)
  await ownerCLI('owner', ['candidate'], f.deps)
  assert.equal((await ownerCLI('owner', ['keep'], { ...f.deps, callLocal: skipping({ old: ['broken'], next: ['broken'] }) })).state, 'kept')
  Object.assign(f.state, { prod: 'old', previous: null })
  await ownerCLI('owner', ['candidate'], f.deps)
  assert.equal((await ownerCLI('owner', ['keep'], { ...f.deps, callLocal: skipping({ next: ['theme'] }) })).state, 'returned')
})

async function versionFixture(t) {
  const f = await fixture(t), base = f.deps.env.XDG_STATE_HOME
  const env = { XDG_STATE_HOME: base, XDG_DATA_HOME: path.join(base, 'data') }, home = path.join(base, 'home')
  const unitFile = path.join(home, '.config/systemd/user/gusta-hyper.service'), restarts = []
  await mkdir(path.dirname(unitFile), { recursive: true })
  await mkdir(webStateDir(env), { recursive: true })
  await writeFile(unitFile, 'old unit\n')
  await writeFile(serverFile(env), JSON.stringify({ pid: 123, root: '/srv/gusta' }))
  const directory = path.join(versionRoot(env), '2.0.0')
  await writeFile(upgradeCandidateFile(env), JSON.stringify({ version: '2.0.0', from: '1.0.0', directory, executable: path.join(directory, 'bin', 'gusta.mjs'), baseOnly: false }))
  const deps = { ...f.deps, env, home, root: '/tmp/elsewhere', PATH: '/bin', setPrevious: async () => {},
    callSystem: async (_command, args) => { if (args.includes('restart')) restarts.push(args); return { code: 0, stdout: '', stderr: '' } },
    startWatcher: options => runVersionWatcher(options), checkPromotion: async () => true,
  }
  const watch = () => runVersionWatcher({ env, owner: deps.owner, callSystem: deps.callSystem, callLocal: deps.callLocal, check: deps.checkPromotion, delivers: deps.deliversWaiting, stop: deps.stopDev, setPrevious: deps.setPrevious })
  return { ...f, env, deps, unitFile, restarts, watch }
}

test('a version keep run from another folder keeps the project root of the running server', async t => {
  const f = await versionFixture(t)
  assert.equal((await ownerCLI('owner', ['keep'], f.deps)).state, 'kept')
  assert.match(await readFile(f.unitFile, 'utf8'), /^WorkingDirectory=\/srv\/gusta$/m)
})

test('the exported keep step returns prod by itself when the new version does not start', async t => {
  const f = await versionFixture(t)
  f.deps.checkPromotion = async ({ version }) => version === '1.0.0'
  const result = await keepVersion({ candidate: await readUpgradeCandidate(f.env), owner: f.deps.owner, env: f.env, deps: f.deps })
  assert.equal(result.state, 'returned')
  assert.equal(f.state.prod, 'old')
  assert.equal(await readFile(f.unitFile, 'utf8'), 'old unit\n')
  assert.equal(f.restarts.length, 2)
})

// The real start check against a prod that answers as the version its unit names.
function answering(f, loads) {
  let pid = 123
  const restart = f.deps.callSystem
  f.deps.callSystem = async (command, args) => { if (args.includes('restart')) await writeFile(serverFile(f.env), JSON.stringify({ pid: ++pid, root: '/srv/gusta' })); return restart(command, args) }
  const version = async () => await readFile(f.unitFile, 'utf8') === 'old unit\n' ? '1.0.0' : '2.0.0'
  const call = f.deps.callLocal
  f.deps.callLocal = async (route, body, options) => ({ ...await call(route, body, options), ...(body?.version && { version: await version() }) })
  const asked = []
  f.deps.checkPromotion = checkPromotion
  f.deps.projectAccess = async ({ from }) => ({ copy: '/opt/gusta-hyper-running', invoke: async (module, name) => {
    asked.push([from, module, name])
    return loads(await version())
  } })
  return asked
}

test('a new version the project user cannot load returns prod to the previous version', async t => {
  const f = await versionFixture(t)
  const asked = answering(f, version => { if (version === '2.0.0') throw new Error('Cannot find module\n  package-info.mjs'); return { version } })
  const result = await ownerCLI('owner', ['keep'], f.deps)
  const reason = 'gusta-work cannot load the running version from /opt/gusta-hyper-running: Cannot find module package-info.mjs'
  assert.equal(result.state, 'returned')
  assert.equal(result.message, `The start check failed; prod returned to the previous version. ${reason}`)
  assert.deepEqual(f.notices, [`The new version did not pass its start check. ${reason}`])
  assert.equal(await readFile(f.unitFile, 'utf8'), 'old unit\n')
  assert.equal(f.restarts.length, 2)
  // Each check asks the copy of the version it starts: the candidate's, then the first copy's for the way back.
  assert.deepEqual(asked[0], [path.join(versionRoot(f.env), '2.0.0'), './package-info.mjs', 'getPackageInfo'])
  assert.deepEqual(asked.at(-1), ['/opt/gusta-hyper/gusta', './package-info.mjs', 'getPackageInfo'])
})

test('the start check asks the project user only where there is one, and refuses a copy of another version', async () => {
  const check = (projectAccess, more = {}) => {
    let clock = 0
    const reasons = []
    return checkPromotion({ commit: 'one', version: '2.0.0', executable: '/versions/2.0.0/bin/gusta.mjs', env: {}, projectAccess, now: () => clock, sleep: async ms => { clock += ms },
      call: async (_route, body) => body?.check ? { commit: 'one', version: '2.0.0', skipped: [] } : {}, refused: why => reasons.push(why), ...more }).then(passed => ({ passed, reasons }))
  }
  // Outside Linux and in a declared development run.
  assert.deepEqual(await check(async () => null), { passed: true, reasons: [] })
  const users = version => async () => ({ copy: '/copy', invoke: async () => ({ version }) })
  assert.deepEqual(await check(users('2.0.0')), { passed: true, reasons: [] })
  assert.deepEqual(await check(users('1.0.0')), { passed: false, reasons: ['gusta-work cannot load the running version from /copy: the copy is not version 2.0.0.'] })
  // A move of the owner's snapshot starts no version.
  assert.deepEqual(await check(() => assert.fail('no version moved'), { executable: undefined }), { passed: true, reasons: [] })
})

test('a return that fails its own start check ends the move instead of restarting prod again', async t => {
  const f = await versionFixture(t)
  f.deps.checkPromotion = async () => false
  const result = await ownerCLI('owner', ['keep'], f.deps)
  assert.equal(result.state, 'failed')
  assert.equal(await readFile(f.unitFile, 'utf8'), 'old unit\n')
  assert.equal(f.notices.length, 1)
  await assert.rejects(access(transactionFile(f.env)), { code: 'ENOENT' })
  assert.deepEqual(await f.watch(), { state: 'idle' })
  assert.equal(f.restarts.length, 2)
})

test('a return that keeps throwing is given up after a bounded number of reruns', async t => {
  const f = await versionFixture(t)
  const call = f.deps.callSystem
  f.deps.callSystem = async (command, args) => args.includes('restart') ? (await call(command, args), { code: 1, stdout: '', stderr: 'no start' }) : call(command, args)
  await assert.rejects(ownerCLI('owner', ['keep'], f.deps), /restart/)
  for (let attempt = 1; attempt < PROMOTE.restoreAttempts; attempt++) await assert.rejects(f.watch(), /restart/)
  const before = f.restarts.length
  assert.equal((await f.watch()).state, 'failed')
  assert.equal(f.restarts.length, before)
  await assert.rejects(access(transactionFile(f.env)), { code: 'ENOENT' })
})

test('keep refuses the record of an upgrade that did not finish', async t => {
  const f = await versionFixture(t)
  await writeFile(upgradeCandidateFile(f.env), '')
  await assert.rejects(ownerCLI('owner', ['keep'], f.deps), /did not finish.*drop/)
  assert.equal(f.restarts.length, 0)
  assert.equal((await ownerCLI('owner', ['status', '--json'], f.deps)).prod, 'old')
  await ownerCLI('owner', ['drop'], f.deps)
  await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
})

test('keep moves a waiting upgrade to moving and then to its result, and drop to idle', async t => {
  const waiting = { state: 'waiting', from: '1.0.0', to: '2.0.0', step: null, report: { additions: [] }, address: 'https://phone.example:4602' }
  const run = async (action, change = {}) => {
    const f = await versionFixture(t), reported = []
    await writeFile(upgradeRunFile(f.env), JSON.stringify(waiting))
    const read = async () => JSON.parse(await readFile(upgradeRunFile(f.env), 'utf8'))
    const callLocal = async (route, body) => { if (route === CONTRACT.localRoutes.upgrade) reported.push((await read()).state); return f.deps.callLocal(route, body) }
    const result = await ownerCLI('owner', [action], { ...f.deps, callLocal, ...change }).catch(error => error)
    return { result, reported, record: await read() }
  }
  const kept = await run('keep')
  assert.deepEqual(kept.reported, ['moving', 'done'])
  assert.deepEqual(kept.record.report, waiting.report)
  const returned = await run('keep', { checkPromotion: async ({ version }) => version === '1.0.0' })
  assert.deepEqual(returned.reported, ['moving', 'failed'])
  assert.equal(returned.record.reason, 'prod did not start on 2.0.0 and returned to 1.0.0')
  const refused = await run('keep', { startWatcher: async () => { throw new Error('no user manager') } })
  assert.match(refused.result.message, /no user manager/)
  assert.deepEqual(refused.reported, ['moving', 'waiting'])
  assert.equal(refused.record.address, waiting.address)
  assert.deepEqual((await run('drop')).reported, ['idle'])
})

const phase = async f => JSON.parse(await readFile(transactionFile(f.env), 'utf8')).phase
const watchOf = (f, change) => runVersionWatcher({ ...f.deps, check: f.deps.checkPromotion, delivers: f.deps.deliversWaiting, stop: f.deps.stopDev, ...change })

// Prod itself: the owner view with a lobby and rooms that answer in `open` and a kit service that works while
// `open.changes`, behind the local route the move asks.
async function prod(t, f, open) {
  const journal = createJournal({ dir: path.join(webStateDir(f.env), 'events') })
  const context = { env: f.env, instance: 'prod', journal, services: {
    lobby: { answering: () => open.lobby }, rooms: { answering: () => open.rooms.map(conversation => ({ project: { id: 'p1', name: 'shop' }, conversation })) },
    kit: { changing: () => Boolean(open.changes) },
  }, deps: { openOwner: async () => ({ dir: '/owner' }), sleep: () => new Promise(() => {}) } }
  const service = await createOwnerView(context), call = f.deps.callLocal
  const route = (path, method) => ownerRoutes(context, service).find(item => item.path === path && item.method === method).handler
  f.deps.callLocal = async (path, body, options) => path === CONTRACT.localRoutes.owner && body?.answering ? route(path, 'POST')({ body }) : call(path, body, options)
  return { context, service, journal, moves: () => journal.since(0, ['system']).filter(({ kind }) => kind === 'move').map(({ data }) => data),
    move: () => route(CONTRACT.routes.move.path, 'GET')({}) }
}

test('a keep and an undo restart prod at once with an open answer in the lobby and in a room, and both turns stay open for the next start', async t => {
  const f = await versionFixture(t), { journal, move, moves, service } = await prod(t, f, { lobby: ['l1'], rooms: ['r1'] })
  journal.append('lobby', 'frame', { type: 'start', text: 'Upgrade please', speaker: 'claude' }, 'l1')
  journal.append('room:p1', 'frame', { type: 'start', text: 'Add a login page', speaker: 'claude' }, 'r1')
  assert.deepEqual([move(), service.paused(), service.moving()], [{ state: 'idle' }, false, false])
  f.deps.sleep = async () => assert.fail('the move waited')
  const system = f.deps.callSystem, phases = []
  f.deps.callSystem = async (command, args) => { if (args.includes('restart')) phases.push(await phase(f)); return system(command, args) }
  for (const [action, from, to] of [['keep', '1.0.0', '2.0.0'], ['undo', '2.0.0', '1.0.0']]) {
    const result = await ownerCLI('owner', [action], f.deps)
    assert.deepEqual([result.state, result.version], ['kept', to])
    assert.deepEqual(move(), { state: 'starting', from, to, undo: action === 'undo' })
  }
  assert.deepEqual(phases, ['switching', 'switching'])
  assert.deepEqual([service.paused(), service.moving(), moves().length], [true, true, 2])
  assert.deepEqual(openTurns(journal, () => true).map(({ stream, conversation }) => [stream, conversation]), [['lobby', 'l1'], ['room:p1', 'r1']])
})

test('a move waits until the change of a project\'s GUSTA has ended, without a limit, and holds what is new from its first question', async t => {
  const f = await versionFixture(t), open = { lobby: ['l1'], rooms: [], changes: true }, { service, context, moves } = await prod(t, f, open)
  const ends = 30 * 60_000
  const result = await ownerCLI('owner', ['keep'], { ...f.deps, sleep: async ms => {
    assert.deepEqual([f.restarts.length, await phase(f), service.paused(), service.moving()], [0, 'prepared', true, true])
    await f.deps.sleep(ms)
    if (f.now() >= ends) open.changes = false
  } })
  assert.deepEqual([result.state, f.now(), f.restarts.length], ['kept', ends, 1])
  assert.deepEqual(moves(), [{ state: 'starting', from: '1.0.0', to: '2.0.0', undo: false }])
  // The next server says that none is at work, once.
  const next = await createOwnerView(context)
  assert.deepEqual([next.move(), moves().at(-1), moves().length], [{ state: 'idle' }, { state: 'idle' }, 2])
  await createOwnerView(context)
  assert.equal(moves().length, 2)
})

test('a watcher that ended while it waited goes on with the same wait, also from the phase of an earlier version, and restarts prod once', async t => {
  for (const found of ['prepared', 'waiting']) {
    const f = await versionFixture(t), open = { lobby: [], rooms: [], changes: true }
    await prod(t, f, open)
    let sleeps = 0
    // The command ends with its watcher. The move stays.
    await assert.rejects(ownerCLI('owner', ['keep'], { ...f.deps, sleep: async () => { if (++sleeps > 3) throw new Error('killed') } }), /killed/)
    assert.deepEqual([await phase(f), f.restarts.length, f.state.prod], ['prepared', 0, 'old'])
    await writeFile(transactionFile(f.env), JSON.stringify({ ...JSON.parse(await readFile(transactionFile(f.env), 'utf8')), phase: found }))
    let polls = 0
    assert.equal((await watchOf(f, { sleep: async () => { if (++polls === 2) open.changes = false } })).state, 'kept')
    assert.deepEqual([polls, await watchOf(f), f.restarts.length], [2, { state: 'idle' }, 1])
  }
})

test('a second owner command is refused at once while a move waits for a change', async t => {
  const f = await versionFixture(t), starts = [], system = f.deps.callSystem
  await assert.rejects(ownerCLI('owner', ['keep'], { ...f.deps, callLocal: async (route, body) => body?.answering ? { changing: true } : f.deps.callLocal(route, body), sleep: async () => { throw new Error('killed') } }), /killed/)
  createJournal({ dir: path.join(webStateDir(f.env), 'events') }).append('system', 'kit', { id: 'p1', state: 'running', action: 'update' })
  f.deps.callSystem = async (command, args) => { if (args.includes('start')) starts.push(args); return system(command, args) }
  f.deps.startWatcher = () => assert.fail('the command waited for the watcher')
  for (const action of ['keep', 'undo', 'drop', 'candidate']) await assert.rejects(ownerCLI('owner', [action], f.deps), { statusCode: 409, message: /move to another version is still at work/ })
  assert.deepEqual(starts, Array(4).fill(['--user', 'start', '--no-block', 'gusta-hyper-promote.service']))
  assert.deepEqual([await phase(f), f.restarts.length], ['prepared', 0])
})

test('the record of a move and its result name the conversation whose turn asked, and none for a terminal', async t => {
  const conversation = '00000000-0000-4000-8000-000000000001'
  for (const [extra, place] of [[{ GUSTA_WEB_CONVERSATION: conversation }, 'lobby'], [{ GUSTA_WEB_CONVERSATION: conversation, GUSTA_WEB_PROJECT: 'p1' }, 'p1'], [{}, null]]) {
    const f = await versionFixture(t)
    let asked
    const checkPromotion = async () => { ({ asked } = JSON.parse(await readFile(transactionFile(f.env), 'utf8'))); return true }
    assert.equal((await ownerCLI('owner', ['keep'], { ...f.deps, env: { ...f.env, ...extra }, checkPromotion })).state, 'kept')
    const result = JSON.parse(await readFile(resultFile(f.env), 'utf8'))
    assert.deepEqual([result.state, result.version, result.undo], ['kept', '2.0.0', false])
    assert.deepEqual(asked, place ? { place, conversation, at: new Date(0).toISOString() } : undefined)
    assert.deepEqual(result.asked, asked)
  }
})

test('after a failed start check each cut turn goes on once, and the one that asked reads that prod returned', async t => {
  const conversation = '00000000-0000-4000-8000-000000000001', f = await versionFixture(t)
  const dir = path.join(webStateDir(f.env), 'events'), before = createJournal({ dir })
  before.append('lobby', 'frame', { type: 'start', text: 'Upgrade please', speaker: 'claude' }, conversation)
  before.append('room:p1', 'frame', { type: 'start', text: 'Add a login page', speaker: 'claude' }, 'r1')
  // Each start of prod as the services make it: the cut turns get their ends before anything else.
  const starts = [], system = f.deps.callSystem
  const start = async () => {
    const cut = endCutTurns(createJournal({ dir }), () => true, { env: f.env, conversationOf: () => null, foldersOf: async () => null })
    await cut.shown
    return cut.goesOn
  }
  const result = await ownerCLI('owner', ['keep'], { ...f.deps, now: Date.now, env: { ...f.env, GUSTA_WEB_CONVERSATION: conversation },
    checkPromotion: async ({ version }) => version === '1.0.0',
    callSystem: async (command, args) => { const answer = await system(command, args); if (args.includes('restart')) starts.push(await start()); return answer } })
  assert.equal(result.state, 'returned')
  assert.deepEqual(starts.map(turns => turns.map(turn => turn.conversation).sort()), Array(2).fill([conversation, 'r1'].sort()))
  const journal = createJournal({ dir }), ends = journal.since(0).filter(({ data }) => data?.cut)
  assert.equal(ends.length, 2, 'each cut turn has one end')
  const text = id => goingOn(starts[1].find(turn => turn.conversation === id), { resumes: true }).entry.text
  assert.match(text(conversation), /did not pass its start check, and prod runs version 1\.0\.0 again\. Do not ask for it again\./)
  assert.doesNotMatch(text('r1'), /version/)
  // They begin on that server. No later start finds them.
  journal.append('lobby', 'frame', { type: 'start', text: 'Upgrade please', speaker: 'claude', again: true }, conversation)
  journal.append('room:p1', 'frame', { type: 'start', text: 'Add a login page', speaker: 'claude', again: true }, 'r1')
  assert.deepEqual(await start(), [])
})

test('a prod that does not run holds nothing', async t => {
  const f = await versionFixture(t), call = f.deps.callLocal
  f.deps.alive = () => false
  f.deps.callLocal = async (route, body, options) => { if (body?.answering) throw new Error('no answer'); return call(route, body, options) }
  f.deps.sleep = async () => assert.fail('the move waited')
  const system = f.deps.callSystem
  f.deps.callSystem = async (command, args) => { assert.ok(!args.includes('kill')); return system(command, args) }
  assert.equal((await ownerCLI('owner', ['keep'], f.deps)).state, 'kept')
  assert.equal(f.restarts.length, 1)
})

test('the next server starts no turn before the move is over', async t => {
  const f = await versionFixture(t), { context } = await prod(t, f, { lobby: [], rooms: [] })
  await writeFile(transactionFile(f.env), '{}')
  const next = await createOwnerView(context)
  assert.equal(next.paused(), true)
  context.deps.sleep = async () => { await rm(transactionFile(f.env), { force: true }) }
  await next.moveOver()
  assert.equal(next.paused(), false)
})

test('a version that knows no waiting messages shows them as cut by the stop, in a turn that was cut or in one of their own', async t => {
  const f = await versionFixture(t), dir = path.join(webStateDir(f.env), 'events')
  await ownerCLI('owner', ['keep'], f.deps)
  const journal = createJournal({ dir }), entry = (id, text, photo) => ({ id, text, images: photo ? [{ mediaType: 'image/png', bytes: Buffer.from('photo') }] : [] })
  journal.append('room:p1', 'frame', { type: 'start', text: 'one', speaker: 'claude' }, 'r1')
  journal.append('room:p1', 'frame', { type: 'progress', text: 'Half' }, 'r1')
  const steps = [], call = f.deps.callLocal
  f.deps.callLocal = async (route, body, options) => body?.answering ? { changing: false } : call(route, body, options)
  f.deps.deliversWaiting = async executable => { steps.push(executable); return false }
  f.deps.callSystem = async (_command, args) => {
    const verb = args.find(arg => ['stop', 'start', 'restart'].includes(arg)), waits = await access(waitingFile(f.env, 'rooms')).then(() => true, () => false)
    if (verb) steps.push([verb, waits])
    // What the stopping server leaves.
    if (verb === 'stop') {
      keptMessages({ env: f.env, name: 'rooms' }).stop([['p1/r1', [entry('a', 'look', true), entry('b', 'and this')]], ['p1/r2', [entry('c', 'other')]]])
      keptMessages({ env: f.env, name: 'lobby' }).stop([['l1', [entry('d', 'hello')]]])
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'kept')
  assert.deepEqual(steps, [null, ['stop', false], ['start', true]])
  // The version cannot deliver them, so they stay whole for the next one that can: for the owner, and for no turn.
  const rooms = keptMessages({ env: f.env, name: 'rooms' }), lobby = keptMessages({ env: f.env, name: 'lobby' })
  assert.deepEqual([rooms.due('p1/r1'), rooms.due('p1/r2'), lobby.due('l1')], [[], [], []])
  assert.deepEqual(rooms.find('p1/r1', 'a').images, [{ mediaType: 'image/png', bytes: Buffer.from('photo') }])
  assert.deepEqual(rooms.frames('p1/r1').map(({ type, id }) => [type, id]), [['waiting', 'a'], ['waiting', 'b'], ['notice', undefined]])
  // A second move back shows them no second time.
  const size = createJournal({ dir }).since(0).length
  leaveAsCut({ env: f.env })
  assert.equal(createJournal({ dir }).since(0).length, size)
  for (const id of ['a', 'b']) rooms.gone('p1/r1', id)
  rooms.gone('p1/r2', 'c')
  await assert.rejects(access(waitingFile(f.env, 'rooms')), { code: 'ENOENT' })
  // What every version does with the turns that a stop cut.
  const after = createJournal({ dir }), saved = []
  const cut = endCutTurns(after, () => true, { env: f.env, conversationOf: () => null, foldersOf: async turn => { saved.push([turn.stream, turn.conversation, turn.request]); return null } })
  await Promise.all([cut.shown, cut.saved])
  assert.deepEqual(saved, [['room:p1', 'r1', 'one\n\nlook\n[Image 1]\n\nand this'], ['room:p1', 'r2', 'other'], ['lobby', 'l1', 'hello']])
  assert.equal(after.since(0).filter(({ data }) => data.cut).length, 3)
  assert.doesNotMatch(JSON.stringify(after.since(0)), new RegExp(Buffer.from('photo').toString('base64')))
})

test('whether a version delivers what waited is read from its own files', async t => {
  const f = await fixture(t), files = { access, readFile }, root = path.join(f.deps.env.XDG_STATE_HOME, 'versions', '1.0.0'), executable = path.join(root, 'bin', 'gusta.mjs')
  assert.equal(await deliversWaiting(executable, files), true, 'unknown: an ordinary restart')
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'package.json'), '{}')
  assert.equal(await deliversWaiting(executable, files), false)
  assert.equal(await deliversWaiting(null, files, root), false)
  await writeFile(path.join(root, 'src', 'web-waiting.mjs'), 'export function keptMessages() {}\n')
  assert.equal(await deliversWaiting(executable, files), 'messages')
  await writeFile(path.join(root, 'src', 'web-waiting.mjs'), 'export function keptMessages() {}\nexport function heldFrames({ env }) {}\n')
  assert.equal(await deliversWaiting(executable, files), 'owner', 'no engine that names an author')
  await writeFile(path.join(root, 'src', 'editor-chat.mjs'), 'export const waitingFrame = ({ id, text }) => ({ id, text })\n')
  assert.equal(await deliversWaiting(executable, files), 'owner')
  await writeFile(path.join(root, 'src', 'editor-chat.mjs'), 'export const waitingFrame = ({ id, text, author }) => ({ id, text, author })\n')
  assert.equal(await deliversWaiting(executable, files), true)
})

test('what waited over the restart is held until the move is over, and not for good', async t => {
  const f = await versionFixture(t)
  let clock = 0
  const { service, context } = await prod(t, f, { lobby: [], rooms: [] })
  context.deps.sleep = async ms => { clock += ms; if (clock === 5 * PROMOTE.pollMs) await rm(transactionFile(f.env), { force: true }) }
  await service.moveOver()
  assert.equal(clock, 0)
  await writeFile(transactionFile(f.env), '{}')
  await service.moveOver()
  assert.equal(clock, 5 * PROMOTE.pollMs)
  await writeFile(transactionFile(f.env), '{}')
  await service.moveOver()
  assert.equal(clock, 5 * PROMOTE.pollMs + 2 * PROMOTE.startCheckMs)
})

// A prod of an earlier version with its journal and the systemd that runs it. `log`: every call that reaches prod, with
// the signal that a stop sends by the unit loaded then. `on(call)` runs before a call of the watcher takes hold, and true
// makes that call fail.
async function earlierProd(f, said = { ok: true }) {
  const dir = path.join(webStateDir(f.env), 'events'), journal = createJournal({ dir, clock: f.now }), call = f.deps.callLocal
  const server = { state: 'S', log: [], units: [], on: () => {}, dir,
    tell: frame => journal.append('room:p1', 'frame', frame, 'r1'),
    kit: (state, id = 'p1') => journal.append('system', 'kit', { id, state, action: 'update' }),
    open: () => openTurns(createJournal({ dir }), () => true).length,
    tx: async () => JSON.parse(await readFile(transactionFile(f.env), 'utf8')) }
  let pid = 123, loaded = 'old unit\n', watched = false
  f.deps.alive = id => id === pid && server.state !== null
  f.deps.processState = async id => { assert.equal(id, pid); server.log.push('look'); return server.state }
  f.deps.callLocal = async (route, body, options) => {
    if (server.state !== 'S') throw new Error('no answer')
    if (body?.answering && said instanceof Error) throw said
    return body?.answering ? said : call(route, body, options)
  }
  f.deps.callSystem = async (_command, args) => {
    if (args.includes('gusta-hyper-promote.service')) return { code: 0, stdout: '', stderr: '' }
    const signal = args.find(arg => arg.startsWith('--signal='))?.slice('--signal='.length), verb = signal ?? args[1]
    if (signal) assert.deepEqual(args, ['--user', 'kill', '--kill-whom=main', `--signal=${signal}`, 'gusta-hyper.service'])
    if (watched && await server.on(verb) === true || signal && !server.state) {
      server.log.push(`${verb} failed`)
      return { code: 1, stdout: '', stderr: 'no' }
    }
    if (verb === 'daemon-reload') loaded = await readFile(f.unitFile, 'utf8')
    else if (['stop', 'restart'].includes(verb) && server.state) {
      server.log.push(`${verb} by ${loaded.match(/^KillSignal=(.*)$/m)?.[1] ?? 'SIGTERM'}`)
    } else server.log.push(verb)
    if (signal) server.state = signal === 'SIGSTOP' ? 'T' : 'S'
    if (verb === 'stop') server.state = null
    if (['start', 'restart'].includes(verb)) {
      server.units.push(loaded)
      server.state = 'S'
      await writeFile(serverFile(f.env), JSON.stringify({ pid: ++pid, root: '/srv/gusta' }))
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  server.watch = change => {
    watched = true
    return runVersionWatcher({ ...f.deps, check: f.deps.checkPromotion, delivers: f.deps.deliversWaiting, stop: f.deps.stopDev, ...change })
  }
  server.keep = change => ownerCLI('owner', ['keep'], { ...f.deps, startWatcher: () => {
    assert.deepEqual(server.log, [], 'the command never freezes prod')
    return server.watch(change)
  } })
  return server
}
const frozenEnd = ['SIGSTOP', 'look', 'stop by SIGKILL', 'start']
const begin = { type: 'start', text: 'one', speaker: 'claude' }

test('an earlier prod that answers a message is ended for the move without a wait, and one that writes down what waits is not killed', async t => {
  for (const [said, by] of [[{ ok: true }, 'SIGKILL'], [{ answering: false }, 'SIGKILL'], [undefined, 'SIGKILL'], [{ answering: true, rooms: true }, 'SIGTERM'], [{ answering: false, rooms: true }, 'SIGTERM'], [new Error('500'), 'SIGTERM']]) {
    const f = await versionFixture(t), server = await earlierProd(f, said)
    server.tell(begin)
    assert.equal((await server.keep({ sleep: async () => assert.fail('the move waited') })).state, 'kept')
    assert.deepEqual(server.log, ['SIGSTOP', 'look', `stop by ${by}`, 'start'])
    assert.equal(server.open(), 1, 'the next start finds the turn')
  }
})

test('an earlier prod in the middle of a line is looked at again, and the look does not cut the line', async t => {
  const f = await versionFixture(t), server = await earlierProd(f)
  server.tell(begin)
  const file = path.join(server.dir, (await readdir(server.dir))[0]), whole = await readFile(file, 'utf8')
  await writeFile(file, `${whole}{"id":2,`)
  let polls = 0
  const result = await server.keep({ sleep: async ms => {
    assert.deepEqual(server.log, [])
    assert.equal(await readFile(file, 'utf8'), `${whole}{"id":2,`)
    if (++polls === 3) await writeFile(file, whole)
    await f.deps.sleep(ms)
  } })
  assert.deepEqual([result.state, polls], ['kept', 3])
  assert.deepEqual(server.log, frozenEnd)
})

test('an earlier prod that changes the GUSTA of a project holds the move, also when that begins right after the look', async t => {
  for (const [last, late] of [['done', false], ['failed', false], ['done', true]]) {
    const f = await versionFixture(t), server = await earlierProd(f)
    let polls = 0, works = false
    const start = () => { works = true; server.kit('running') }
    if (!late) start()
    // The change of another project that has ended says nothing about this one.
    server.kit('running', 'p2')
    server.kit('done', 'p2')
    server.on = verb => {
      if (late && polls === 0 && !works) start()
      if (verb === 'stop') assert.equal(works, false, 'the stop cut the change')
    }
    const result = await server.keep({ sleep: async ms => {
      assert.equal(server.state, 'S', 'prod goes on with the change')
      await f.deps.sleep(ms)
      if (++polls === 3) { works = false; server.kit(last) }
    } })
    assert.deepEqual([result.state, polls], ['kept', 3])
    assert.deepEqual(server.log, late ? ['SIGSTOP', 'look', 'SIGCONT', ...frozenEnd] : frozenEnd)
  }
})

test('a change of a project that a killed server left without an end does not hold a later move, one of the running server does', async t => {
  for (const left of [true, false]) {
    const f = await versionFixture(t), server = await earlierProd(f)
    const start = async () => {
      await f.deps.sleep(1)
      await writeFile(serverFile(f.env), JSON.stringify({ pid: 123, root: '/srv/gusta', startedAt: new Date(f.now()).toISOString() }))
      await f.deps.sleep(1)
    }
    // A server from before the start of this machine counts as gone.
    await f.deps.sleep(Date.now())
    if (!left) await start()
    server.kit('running')
    if (left) await start()
    const kept = server.keep({ sleep: async () => { throw new Error('the move waited') } })
    if (left) assert.equal((await kept).state, 'kept')
    else await assert.rejects(kept, /the move waited/)
    assert.deepEqual(server.log, left ? frozenEnd : [])
  }
})

test('an earlier prod without a change never runs again from the freeze to its end, and the units keep no trace of it', async t => {
  for (const passes of [true, false]) {
    const f = await versionFixture(t), server = await earlierProd(f)
    f.deps.checkPromotion = async ({ version }) => passes || version === '1.0.0'
    let toUnit
    // Recorded before the signal: a watcher that dies here must find it.
    server.on = async verb => {
      if (verb !== 'SIGSTOP') return
      const tx = await server.tx()
      assert.deepEqual([tx.phase, tx.frozen], ['prepared', true])
      toUnit = tx.toUnit
    }
    const result = await server.keep({ sleep: async () => assert.fail('the move waited') })
    assert.equal(result.state, passes ? 'kept' : 'returned')
    // The return stops the new version by its own unit.
    assert.deepEqual(server.log, passes ? frozenEnd : [...frozenEnd, 'restart by SIGTERM'])
    assert.match(toUnit, /2\.0\.0/)
    assert.doesNotMatch(toUnit, /KillSignal/)
    assert.deepEqual(server.units, passes ? [toUnit] : [toUnit, 'old unit\n'])
    assert.equal(await readFile(f.unitFile, 'utf8'), server.units.at(-1))
  }
})

test('an earlier prod that is not stopped runs again after every freeze, and the move is tried again', async t => {
  const journalFile = server => path.join(server.dir, 'events-000000000000001.jsonl')
  const cases = {
    'the signal fails': [verb => verb === 'SIGSTOP', ['SIGSTOP failed', 'SIGCONT']],
    'the journal cannot be read': [async (verb, server) => {
      if (verb === 'SIGSTOP') await mkdir(journalFile(server))
      if (verb === 'SIGCONT') await rm(journalFile(server), { recursive: true })
    }, ['SIGSTOP', 'look', 'SIGCONT']],
    'the server is in the middle of a line': [async (verb, server) => {
      if (verb === 'SIGSTOP') await writeFile(journalFile(server), '{"id":1,"stream":"lobby","kind":"frame"')
      if (verb === 'SIGCONT') await rm(journalFile(server))
    }, ['SIGSTOP', 'look', 'SIGCONT']],
    'the units cannot be loaded': [(verb, server) => verb === 'daemon-reload' && server.state === 'T', ['SIGSTOP', 'look', 'daemon-reload failed', 'SIGCONT']],
    'the stop fails': [verb => verb === 'stop', ['SIGSTOP', 'look', 'stop failed', 'SIGCONT']],
  }
  for (const [name, [on, round]] of Object.entries(cases)) await t.test(name, async t => {
    const f = await versionFixture(t), server = await earlierProd(f)
    let polls = 0
    server.on = verb => polls < 2 ? on(verb, server) : undefined
    const result = await server.keep({ sleep: async ms => {
      const { phase, frozen } = await server.tx()
      assert.deepEqual([server.state, phase, frozen], ['S', 'prepared', undefined])
      assert.equal(await readFile(f.unitFile, 'utf8'), 'old unit\n')
      assert.deepEqual(server.log.splice(0), round)
      polls++
      await f.deps.sleep(ms)
    } })
    assert.deepEqual([result.state, polls], ['kept', 2])
    assert.deepEqual(server.log, frozenEnd)
  })
  await t.test('the process does not stand still', async t => {
    const f = await versionFixture(t), server = await earlierProd(f)
    let polls = 0
    const result = await server.keep({ processState: async pid => await f.deps.processState(pid) && (polls < 2 ? 'R' : 'T'), sleep: async ms => {
      if (ms === PROMOTE.pollMs) {
        const calls = server.log.splice(0)
        assert.deepEqual([calls.filter(entry => entry !== 'look'), server.state], [['SIGSTOP', 'SIGCONT'], 'S'])
        polls++
      }
      await f.deps.sleep(ms)
    } })
    assert.deepEqual([result.state, polls], ['kept', 2])
    assert.deepEqual(server.log, frozenEnd)
  })
  await t.test('waking it fails', async t => {
    const f = await versionFixture(t), server = await earlierProd(f)
    let polls = 0
    server.on = verb => {
      if (verb === 'SIGSTOP' && polls === 0) server.kit('running')
      return verb === 'SIGCONT' && polls < 2
    }
    const result = await server.keep({ sleep: async ms => {
      assert.equal((await server.tx()).frozen, ++polls < 3 ? true : undefined)
      if (polls === 3) server.kit('done')
      await f.deps.sleep(ms)
    } })
    assert.equal(result.state, 'kept')
    assert.deepEqual(server.log, ['SIGSTOP', 'look', 'SIGCONT failed', 'SIGCONT failed', 'SIGCONT', ...frozenEnd])
  })
})

test('a watcher that died while an earlier prod was frozen wakes it, or goes on when prod had ended', async t => {
  for (const ended of [false, true]) {
    const f = await versionFixture(t), server = await earlierProd(f)
    // It dies in its call of the stop, before that reached prod or after.
    await new Promise(resolve => {
      server.on = async verb => {
        if (verb !== 'stop') return
        if (ended) server.state = null
        resolve()
        await new Promise(() => {})
      }
      server.keep()
    })
    const { phase, frozen } = await server.tx()
    assert.deepEqual([phase, frozen, server.state], ['prepared', true, ended ? null : 'T'])
    assert.match(await readFile(f.unitFile, 'utf8'), /KillSignal=SIGKILL/)
    server.log.length = 0
    server.on = () => {}
    assert.equal((await server.watch({ sleep: async () => assert.fail('the move waited') })).state, 'kept')
    // systemd starts a unit that does not run on a restart too.
    assert.deepEqual(server.log, ended ? ['SIGCONT failed', 'restart'] : ['SIGCONT', ...frozenEnd])
    assert.doesNotMatch(await readFile(f.unitFile, 'utf8'), /KillSignal/)
  }
})

test('a version that delivers waiting messages and knows no held commands gets the messages, and each held command or approval says that it did not run', async t => {
  const f = await versionFixture(t), dir = path.join(webStateDir(f.env), 'events'), steps = [], call = f.deps.callLocal
  await ownerCLI('owner', ['keep'], f.deps)
  // The version the watcher goes back to, read from its own files.
  const root = path.join(f.env.XDG_STATE_HOME, 'earlier')
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'package.json'), '{}')
  await writeFile(path.join(root, 'src', 'web-waiting.mjs'), 'export function keptMessages() {}\nexport function leaveAsCut() {}\n')
  f.deps.deliversWaiting = (executable, files) => deliversWaiting(executable, files, root)
  f.deps.callLocal = async (route, body, options) => body?.answering ? { changing: false } : call(route, body, options)
  f.deps.callSystem = async (_command, args) => {
    const verb = args.find(arg => ['stop', 'start', 'restart'].includes(arg))
    if (verb) steps.push(verb)
    // What the stopping server leaves.
    if (verb === 'stop') {
      keptMessages({ env: f.env, name: 'rooms' }).stop([['p1/r1', [{ id: 'a', text: 'look', images: [] }]]])
      heldFrames({ env: f.env, name: 'rooms' }).add('p1/r1', { id: 'p1', body: { type: 'send', text: '/yammy go', conversation: 'r1' }, options: {} })
      heldFrames({ env: f.env, name: 'lobby' }).add('l1', { body: { type: 'decision', id: 'x', approve: true, conversation: 'l1' } })
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'kept')
  assert.deepEqual(steps, ['stop', 'start'])
  // The messages are that version's to deliver.
  assert.deepEqual(keptMessages({ env: f.env, name: 'rooms' }).due('p1/r1').map(({ id }) => id), ['a'])
  for (const name of ['rooms', 'lobby']) await assert.rejects(access(heldFile(f.env, name)), { code: 'ENOENT' })
  const told = createJournal({ dir }).since(0).filter(({ kind, data }) => kind === 'frame')
  assert.deepEqual(told.map(({ stream, conversation, data }) => [stream, conversation, data.type, /did not run|실행되지 않았습니다/.test(data.text)]),
    [['room:p1', 'r1', 'notice', true], ['lobby', 'l1', 'notice', true]])
})

test('a move back to a version whose engine names no author leaves it the owner\'s waiting messages, and none of the planning agent\'s', async t => {
  for (const heldToo of [true, false]) {
    const f = await versionFixture(t), dir = path.join(webStateDir(f.env), 'events'), steps = [], call = f.deps.callLocal
    await ownerCLI('owner', ['keep'], f.deps)
    const root = path.join(f.env.XDG_STATE_HOME, 'earlier')
    await mkdir(path.join(root, 'src'), { recursive: true })
    await writeFile(path.join(root, 'package.json'), '{}')
    await writeFile(path.join(root, 'src', 'web-waiting.mjs'), `export function keptMessages() {}\n${heldToo ? 'export function heldFrames() {}\n' : ''}`)
    await writeFile(path.join(root, 'src', 'editor-chat.mjs'), 'export const waitingFrame = ({ id, text }) => ({ id, text })\n')
    f.deps.deliversWaiting = (executable, files) => deliversWaiting(executable, files, root)
    f.deps.callLocal = async (route, body, options) => body?.answering ? { changing: false } : call(route, body, options)
    f.deps.callSystem = async (_command, args) => {
      const verb = args.find(arg => ['stop', 'start', 'restart'].includes(arg))
      if (verb) steps.push(verb)
      // What the stopping server leaves.
      if (verb === 'stop') {
        keptMessages({ env: f.env, name: 'rooms' }).stop([['p1/r1', [{ id: 'a', text: 'mine', images: [] }, { id: 'b', text: 'plan it', images: [], author: 'planner' }]],
          ['p1/r2', [{ id: 'c', text: 'plan that', images: [], author: 'planner' }]]])
        heldFrames({ env: f.env, name: 'lobby' }).add('l1', { body: { type: 'decision', id: 'x', approve: true, conversation: 'l1' } })
      }
      return { code: 0, stdout: '', stderr: '' }
    }
    assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'kept')
    assert.deepEqual(steps, ['stop', 'start'])
    // Every version that knows these files takes for a turn only what is not `left`.
    const file = JSON.parse(await readFile(waitingFile(f.env, 'rooms'), 'utf8')), kept = keptMessages({ env: f.env, name: 'rooms' })
    assert.deepEqual(Object.values(file).flat().map(({ id, left, author }) => [id, left, author]), [['a', undefined, undefined], ['b', true, 'planner'], ['c', true, 'planner']])
    assert.deepEqual([kept.due('p1/r1').map(({ id }) => id), kept.due('p1/r2')], [['a'], []])
    // A command that waited is that version's to run when it knows them.
    assert.equal(heldFrames({ env: f.env, name: 'lobby' }).keys().length, heldToo ? 1 : 0)
    assert.doesNotMatch(JSON.stringify(createJournal({ dir }).since(0)), /plan it|plan that|mine/)
  }
})

test('a move back to a version whose engine names no author ends each cut turn with a message of the planning agent and saves it with its authors, and that version goes on with the owner\'s alone', async t => {
  const f = await versionFixture(t), dir = path.join(webStateDir(f.env), 'events'), steps = [], call = f.deps.callLocal
  // The store and the list of projects take their folders from the environment of the process.
  const before = { XDG_STATE_HOME: process.env.XDG_STATE_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GUSTA_GLOBAL_SETTINGS: process.env.GUSTA_GLOBAL_SETTINGS }
  t.after(() => { for (const [name, value] of Object.entries(before)) value === undefined ? delete process.env[name] : process.env[name] = value })
  delete process.env.GUSTA_GLOBAL_SETTINGS
  Object.assign(process.env, { XDG_STATE_HOME: f.env.XDG_STATE_HOME, XDG_CONFIG_HOME: path.join(f.env.XDG_STATE_HOME, 'config') })
  const base = await mkdtemp(path.join(os.tmpdir(), 'gusta-promote-root-')), root = path.join(base, 'project')
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(root)
  await registerProject({ targetRoot: root, exact: true, mark: false, kitless: true })
  await writeFile(serverFile(f.env), JSON.stringify({ pid: 123, root: base }))
  await ownerCLI('owner', ['keep'], f.deps)
  const id = projectId(root), room = `room:${id}`, [planned, mixed, again, promised, mine, lobby] = Array.from({ length: 6 }, () => randomUUID())
  const journal = createJournal({ dir }), start = (stream, conversation, text, more) => journal.append(stream, 'frame', { type: 'start', text, speaker: 'claude', ...more }, conversation)
  const planner = { author: 'planner' }
  journal.append('lobby', 'rooms', { id, state: 'working', status: 'x', kit: null })
  journal.append(room, 'conversations', { id: planned, state: 'working', status: '', open: true, result: null }, planned)
  start(room, planned, 'plan it', planner)
  journal.append(room, 'frame', { type: 'progress', text: 'Half' }, planned)
  start(room, mixed, 'my way')
  journal.append(room, 'frame', { type: 'passed', id: 'm', text: 'plan that', ...planner }, mixed)
  journal.append(room, 'frame', { type: 'passed', id: 'm', read: true }, mixed)
  start(room, again, 'plan more', { ...planner, again: true })
  start(room, promised, 'plan last', planner)
  journal.append(room, 'frame', { type: 'answer', error: true, cut: true, goesOn: promised, text: 'It goes on.' }, promised)
  start(room, mine, 'mine')
  start('lobby', lobby, 'plan here', planner)
  const earlier = path.join(f.env.XDG_STATE_HOME, 'earlier')
  await mkdir(path.join(earlier, 'src'), { recursive: true })
  await writeFile(path.join(earlier, 'package.json'), '{}')
  await writeFile(path.join(earlier, 'src', 'web-waiting.mjs'), 'export function keptMessages() {}\nexport function heldFrames() {}\n')
  await writeFile(path.join(earlier, 'src', 'editor-chat.mjs'), 'export const waitingFrame = ({ id, text }) => ({ id, text })\n')
  f.deps.deliversWaiting = (executable, files) => deliversWaiting(executable, files, earlier)
  f.deps.callLocal = async (route, body, options) => body?.answering ? { changing: false } : call(route, body, options)
  const savedParts = async (folder, conversation) => (await (await openConversation(folder, conversation)).read(conversation))?.turns.map(({ ended, parts }) => [ended, parts])
  f.deps.callSystem = async (_command, args) => {
    const verb = args.find(arg => ['stop', 'start', 'restart'].includes(arg))
    // Nothing waits, and all is written before the earlier version starts.
    if (verb) steps.push([verb, openTurns(createJournal({ dir }), () => true).length])
    return { code: 0, stdout: '', stderr: '' }
  }
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'kept')
  assert.deepEqual(steps, [['stop', 5], ['start', 1]])
  assert.deepEqual(await savedParts(root, planned), [['cut', [{ messages: ['plan it'], authors: ['planner'], text: 'Half' }]]])
  assert.deepEqual(await savedParts(root, mixed), [['cut', [{ messages: ['my way', 'plan that'], authors: ['owner', 'planner'] }]]])
  assert.deepEqual(await savedParts(root, again), [['cut', [{ messages: ['plan more'], authors: ['planner'] }]]])
  assert.deepEqual(await savedParts(base, lobby), [['cut', [{ messages: ['plan here'], authors: ['planner'] }]]])
  const after = createJournal({ dir }), events = after.since(0)
  assert.equal(events.findLast(({ kind }) => kind === 'rooms').data.state, 'idle')
  const shown = events.findLast(({ kind }) => kind === 'conversations').data
  assert.deepEqual([shown.id, shown.state, events.find(event => event.id === shown.result).data.cut], [planned, 'idle', true])
  // What the start of every version does with the turns that a stop cut.
  const cut = endCutTurns(after, () => true, { env: f.env, conversationOf: () => null, foldersOf: async () => null })
  await cut.saved
  assert.deepEqual(cut.goesOn.map(({ conversation, request }) => [conversation, request]), [[mine, 'mine']])
})
