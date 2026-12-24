import assert from 'node:assert/strict'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, hyperStateDir, serverFile } from '../src/hyper-contract.mjs'
import { create as createOwnerView, routes as ownerRoutes } from '../src/hyper-owner-view.mjs'
import { checkPromotion, keepVersion, ownerCLI, PROMOTE, runVersionWatcher, transactionFile } from '../src/hyper-promote.mjs'
import { readUpgradeCandidate, upgradeCandidateFile, upgradeRunFile, versionRoot } from '../src/hyper-upgrade.mjs'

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
  const settings = { 'hyper-bind': '127.0.0.1', 'hyper-hosts': 'phone.example', 'hyper-dev-port': '4602' }
  const deps = { env, owner, settings, now: () => clock, sleep: async ms => { clock += ms }, output: text => { output += text },
    startDev: async () => { operations.push('startDev'); await mkdir(hyperStateDir(env), { recursive: true }); await writeFile(path.join(hyperStateDir(env), 'server-dev.json'), JSON.stringify({ control: {} })); return { address: 'https://phone.example:4602' } },
    stopDev: async () => { operations.push('stopDev') },
    callLocal: async (route, body) => {
      operations.push(`${route}:${Object.keys(body ?? {}).join(',')}`)
      if (route === CONTRACT.localRoutes.status) return { rooms: [] }
      if (body?.check) return { commit: fails && state.prod === 'next' ? 'not-ready' : state.prod, skipped: [] }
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
  const service = await createOwnerView({ env: f.deps.env, instance: 'prod', journal: { append: (...event) => events.push(event) }, deps: {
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
  await mkdir(hyperStateDir(env), { recursive: true })
  await writeFile(unitFile, 'old unit\n')
  await writeFile(serverFile(env), JSON.stringify({ pid: 123, root: '/srv/gusta' }))
  const directory = path.join(versionRoot(env), '2.0.0')
  await writeFile(upgradeCandidateFile(env), JSON.stringify({ version: '2.0.0', from: '1.0.0', directory, executable: path.join(directory, 'bin', 'gusta.mjs'), baseOnly: false }))
  const deps = { ...f.deps, env, home, root: '/tmp/elsewhere', PATH: '/bin', setPrevious: async () => {},
    callSystem: async (_command, args) => { if (args.includes('restart')) restarts.push(args); return { code: 0, stdout: '', stderr: '' } },
    startWatcher: options => runVersionWatcher(options), checkPromotion: async () => true,
  }
  const watch = () => runVersionWatcher({ env, owner: deps.owner, callSystem: deps.callSystem, callLocal: deps.callLocal, check: deps.checkPromotion, stop: deps.stopDev, setPrevious: deps.setPrevious })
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

// Prod's answer to "is the lobby answering?" while `turn.open`. `turn.ends` closes it when the clock gets there.
function lobbyTurn(f, turn = { open: true }) {
  const call = f.deps.callLocal, system = f.deps.callSystem
  turn.starts = []
  f.deps.callLocal = async (route, body, options) => {
    if (route !== CONTRACT.localRoutes.owner || !body?.answering) return call(route, body, options)
    if (f.now() >= turn.ends) turn.open = false
    return { answering: turn.open }
  }
  f.deps.callSystem = async (command, args) => { if (args.includes('start')) turn.starts.push(args); return system(command, args) }
  f.deps.startWatcher = () => assert.fail('the command waited for the watcher')
  turn.watch = change => runVersionWatcher({ env: f.env, owner: f.deps.owner, callSystem: f.deps.callSystem, callLocal: f.deps.callLocal, check: f.deps.checkPromotion,
    now: f.deps.now, sleep: f.deps.sleep, stop: f.deps.stopDev, setPrevious: f.deps.setPrevious, ...change })
  return turn
}
const aside = ['--user', 'start', '--no-block', 'gusta-hyper-promote.service']
const phase = async f => JSON.parse(await readFile(transactionFile(f.env), 'utf8')).phase

test('a keep and an undo of a version during a lobby turn return before the move, and prod restarts when the turn ends', async t => {
  const f = await versionFixture(t), turn = lobbyTurn(f)
  for (const [action, version, unit] of [['keep', '2.0.0', /2\.0\.0/], ['undo', '1.0.0', /^old unit\n$/]]) {
    const before = f.restarts.length, began = f.now()
    Object.assign(turn, { open: true, ends: began + 5 * PROMOTE.pollMs, starts: [] })
    const held = await ownerCLI('owner', [action], f.deps)
    assert.deepEqual([held.state, held.version], ['held', version])
    assert.ok(f.output().endsWith(`${held.message}\n`))
    assert.match(held.message, new RegExp(`Prod moves to version ${version} when the lobby's answer ends, after 10 minutes at most`))
    assert.deepEqual(turn.starts, [aside])
    assert.equal(f.restarts.length, before)
    const result = await turn.watch({ sleep: async ms => { assert.equal(f.restarts.length, before); assert.equal(await phase(f), 'waiting'); await f.deps.sleep(ms) } })
    assert.deepEqual([result.state, result.version], ['kept', version])
    assert.equal(f.now(), turn.ends)
    assert.equal(f.restarts.length, before + 1)
    assert.match(await readFile(f.unitFile, 'utf8'), unit)
  }
})

test('a turn that never ends holds the move until the cap only', async t => {
  const f = await versionFixture(t), turn = lobbyTurn(f)
  await ownerCLI('owner', ['keep'], f.deps)
  let restartedAt
  const system = f.deps.callSystem
  f.deps.callSystem = async (command, args) => { if (args.includes('restart')) restartedAt = f.now(); return system(command, args) }
  assert.equal((await turn.watch()).state, 'kept')
  assert.equal(PROMOTE.turnWaitMs, 600_000)
  assert.equal(restartedAt, PROMOTE.turnWaitMs)
  assert.equal(f.restarts.length, 1)
})

test('a prod that does not answer the question, an older one and one where only a room works hold nothing back', async t => {
  const working = { rooms: { list: () => [{ state: 'working' }] }, lobby: { answering: () => false } }
  const route = ownerRoutes({ services: working }, {}).find(item => item.path === CONTRACT.localRoutes.owner)
  const answers = [async () => { throw new Error('no answer') }, async () => ({ ok: true }), body => route.handler({ body })]
  for (const answer of answers) {
    const f = await versionFixture(t), call = f.deps.callLocal
    f.deps.callLocal = async (url, body, options) => body?.answering ? answer(body) : call(url, body, options)
    f.deps.sleep = async () => assert.fail('the move waited')
    assert.equal((await ownerCLI('owner', ['keep'], f.deps)).state, 'kept')
    assert.equal(f.restarts.length, 1)
  }
  working.lobby.answering = () => true
  assert.deepEqual(await route.handler({ body: { answering: true } }), { answering: true })
  // A server without a lobby.
  assert.deepEqual(await ownerRoutes({ services: {} }, {}).at(-1).handler({ body: { answering: true } }), { answering: false })
})

test('a watcher that ended while it waited goes on with the same wait and restarts prod once', async t => {
  const f = await versionFixture(t), turn = lobbyTurn(f)
  await ownerCLI('owner', ['keep'], f.deps)
  let sleeps = 0
  await assert.rejects(turn.watch({ sleep: async ms => { if (++sleeps > 3) throw new Error('killed'); await f.deps.sleep(ms) } }), /killed/)
  assert.equal(await phase(f), 'waiting')
  assert.equal(f.restarts.length, 0)
  assert.equal(f.state.prod, 'old')
  assert.equal((await turn.watch()).state, 'kept')
  assert.equal(f.now(), PROMOTE.turnWaitMs)
  assert.deepEqual(await turn.watch(), { state: 'idle' })
  assert.equal(f.restarts.length, 1)
})

test('a second owner command is refused at once while a move waits', async t => {
  const f = await versionFixture(t), turn = lobbyTurn(f)
  await ownerCLI('owner', ['keep'], f.deps)
  for (const action of ['keep', 'undo', 'drop', 'candidate']) await assert.rejects(ownerCLI('owner', [action], f.deps), { statusCode: 409, message: /earlier owner move has not ended/ })
  assert.ok(turn.starts.every(args => args.includes('--no-block')))
  assert.equal(await phase(f), 'prepared')
  assert.equal(f.restarts.length, 0)
})

test('a command whose watcher began to wait after it was started leaves the move to come', async t => {
  const f = await versionFixture(t), turn = lobbyTurn(f, { open: false })
  // The lobby takes a message now, and the wait outlasts the command's call of systemctl.
  f.deps.startWatcher = async () => {
    turn.open = true
    await turn.watch({ sleep: async () => { throw new Error('systemctl start timed out') } })
  }
  assert.equal((await ownerCLI('owner', ['keep'], f.deps)).state, 'held')
  assert.equal(await phase(f), 'waiting')
  turn.open = false
  assert.equal((await turn.watch()).state, 'kept')
  assert.equal(f.restarts.length, 1)
})
