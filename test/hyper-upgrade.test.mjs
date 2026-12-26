import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises'
import * as nodeFiles from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, hyperStateDir, ownerDir, serverFile } from '../src/hyper-contract.mjs'
import { createDevOwner } from '../src/hyper-dev.mjs'
import { checkPromotion, ownerCLI, resultFile, runVersionWatcher, transactionFile } from '../src/hyper-promote.mjs'
import { openOwner } from '../src/hyper-owner.mjs'
import { CATALOG } from '../src/hyper-screens.mjs'
import { getPackageInfo } from '../src/package-info.mjs'
import { create, installArguments, migrateAdditions, reportMove, routes, UPGRADE, upgradeCandidateFile, upgradeCLI, upgradeRunFile, versionRoot } from '../src/hyper-upgrade.mjs'

async function contents(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath ?? entry.path, entry.name)).sort()
  return Promise.all(files.map(async file => [path.relative(dir, file), await readFile(file, 'utf8')]))
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-upgrade-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = { XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state') }
  const dir = ownerDir(env)
  for (const entry of ['screens', 'memory', 'procedures', '.git/refs/gusta']) await mkdir(path.join(dir, entry), { recursive: true })
  await writeFile(path.join(dir, '.git/refs/gusta/prod'), `${'a'.repeat(40)}\n`)
  await writeFile(path.join(dir, 'theme.json'), JSON.stringify({ format: 1, values: { 'color-canvas': '#123' } }))
  await writeFile(path.join(dir, 'additions.json'), JSON.stringify({ format: 1, additions: [] }))
  await writeFile(path.join(dir, 'memory/note.md'), 'keep')
  const info = { name: '@example/tool', version: '1.0.0' }, calls = [], baseThemes = []
  const deps = { env, skipServiceUser: true, getPackageInfo: async () => info, output: () => {},
    home: path.join(root, 'home'), stopDev: async () => {},
    owner: { candidate: async () => ({ commit: null }), migrationData: async () => ({ backup: {} }) },
    loadMigration: async () => ({ migrateAdditions: async () => ({ additions: [], changed: false }) }),
    keepVersion: async () => ({ state: 'kept', message: 'Kept.' }),
    startDev: async options => { calls.push(options.executable); baseThemes.push(await (await createDevOwner({ env })).theme()); return { address: 'https://phone.example:4602' } },
    installPackage: async ({ prefix, name, version }) => {
      const packageDir = path.join(prefix, 'node_modules', ...name.split('/'))
      await mkdir(path.join(packageDir, 'bin'), { recursive: true })
      await writeFile(path.join(packageDir, 'package.json'), JSON.stringify({ name, version }))
      await writeFile(path.join(packageDir, 'bin/gusta.mjs'), 'candidate')
    },
  }
  return { env, dir, deps, calls, info, baseThemes }
}

test('version view caches one registry lookup including an equal version and failures', async () => {
  let time = 0, calls = 0, latest = '1.0.0'
  const service = await create({ env: {}, clock: () => time, deps: { getPackageInfo: async () => ({ name: '@example/tool', version: '1.0.0' }), readLatest: async () => { calls++; if (latest === 'fail') throw new Error('offline'); return latest } } })
  const route = routes({}, service).find(item => item.path === CONTRACT.routes.version.path)
  assert.deepEqual(await route.handler(), { current: '1.0.0', latest: '1.0.0' })
  await Promise.all([route.handler(), route.handler()])
  assert.equal(calls, 1)
  time += UPGRADE.checkMs
  latest = 'fail'
  assert.deepEqual(await route.handler(), { current: '1.0.0', latest: null })
  await route.handler()
  assert.equal(calls, 2)
})

test('the existing update lookup reads the equal published version in one request', async () => {
  const info = await getPackageInfo(), requests = []
  const service = await create({ env: {}, clock: () => 0, deps: { getPackageInfo: async () => info,
    registryRequest: async (url, options) => { requests.push([url, options.method ?? 'GET']); return { ok: true, json: async () => ({ name: info.name, version: info.version }) } },
  } })
  assert.deepEqual(await service.version(), { current: info.version, latest: info.version })
  assert.equal(requests.length, 1)
})

test('the version start check requires the expected process and version', async () => {
  let clock = 0, pid = 1, reported = '2.0.0'
  const args = { commit: 'one', version: '2.0.0', previousPid: 1, env: {}, now: () => clock, sleep: async ms => { clock += ms },
    readFile: async () => JSON.stringify({ pid }),
    call: async (_route, body) => body?.check ? { commit: 'one', version: reported, skipped: [] } : {},
  }
  assert.equal(await checkPromotion(args), false)
  pid = 2
  assert.equal(await checkPromotion(args), true)
  reported = '1.0.0'
  assert.equal(await checkPromotion(args), false)
})

test('upgrade installs beside prod and dev serves the base without touching owner data', async t => {
  const f = await fixture(t), prod = path.join(versionRoot(f.env), '1.0.0', 'keep.txt')
  await mkdir(path.dirname(prod), { recursive: true })
  await writeFile(prod, 'running')
  const before = await contents(f.dir), installed = []
  const result = await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], { ...f.deps, startDev: async options => { installed.push(await contents(f.dir)); return f.deps.startDev(options) } })
  assert.deepEqual(installed, [before])
  assert.equal(result.version, '2.0.0')
  assert.equal(result.baseOnly, false)
  assert.deepEqual(f.baseThemes, [''])
  assert.equal(f.calls[0], result.executable)
  assert.equal(await readFile(prod, 'utf8'), 'running')
  assert.equal(await readFile(path.join(f.dir, 'memory/note.md'), 'utf8'), 'keep')
  const owner = await createDevOwner({ env: f.env })
  assert.match(await owner.theme(), /--color-canvas: #123/)
  assert.deepEqual(await owner.screens(), { screens: [], skipped: [] })
})

test('a failed installation removes its temporary data and leaves no record', async t => {
  const f = await fixture(t)
  await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '3.0.0'], { ...f.deps, installPackage: async () => { throw new Error('install failed') } }), /install failed/)
  assert.deepEqual(await readdir(versionRoot(f.env)), [])
  await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
  assert.deepEqual(f.calls, [])
})

test('a waiting screen candidate refuses the upgrade before anything is installed', async t => {
  const f = await fixture(t)
  const deps = { ...f.deps, owner: { candidate: async () => ({ commit: 'screen-candidate' }) }, installPackage: async () => assert.fail('installed') }
  await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '2.0.0'], deps), /Keep or drop the existing owner candidate/)
  await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
})

test('a failure after dev started stops dev, restores the owner files and removes the candidate', async t => {
  const f = await fixture(t)
  for (const fails of ['migrate', 'commit']) {
    const operations = []
    const deps = { ...f.deps, stopDev: async () => { operations.push('stop') },
      owner: { candidate: async () => ({ commit: null }), migrationData: async () => ({ backup: {} }),
        restoreMigration: async () => { operations.push('restore') }, clearCandidate: async () => { operations.push('clear') },
        commitCandidate: async () => { throw new Error('commit failed') } },
      loadMigration: async () => ({ migrateAdditions: async () => { if (fails === 'migrate') throw new Error('migrate failed'); return { additions: [], changed: true } } }),
    }
    await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '2.0.0'], deps), new RegExp(`${fails} failed`))
    assert.deepEqual(operations, ['stop', 'restore', 'clear'])
    assert.deepEqual(await readdir(versionRoot(f.env)), [])
    await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
  }
})

test('the next start clears an upgrade that was cut short and a dev record of a dead process', async t => {
  const f = await fixture(t), versions = versionRoot(f.env)
  await mkdir(path.join(versions, '.install-cut'), { recursive: true })
  await mkdir(hyperStateDir(f.env), { recursive: true })
  await writeFile(upgradeCandidateFile(f.env), '')
  await writeFile(path.join(hyperStateDir(f.env), 'server-dev.json'), JSON.stringify({ pid: 7, startedAt: new Date().toISOString() }))
  await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '2.0.0'], { ...f.deps, alive: () => true }), /dev instance is already being checked/)
  await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], { ...f.deps, alive: () => false })
  assert.deepEqual(await readdir(versions), ['2.0.0'])
  await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps), /already being checked/)
})

async function promotionFixture(t) {
  const f = await fixture(t), home = path.join(f.dir, '..', '..', '..', 'home')
  const unitDir = path.join(home, '.config/systemd/user')
  await mkdir(unitDir, { recursive: true })
  const unitFile = path.join(unitDir, 'gusta-hyper.service'), unit = 'old unit\n'
  await writeFile(unitFile, unit)
  await mkdir(hyperStateDir(f.env), { recursive: true })
  await writeFile(serverFile(f.env), JSON.stringify({ pid: 123, root: '/srv/gusta', control: { host: '127.0.0.1', port: 4600 } }))
  const state = { prod: 'old-commit', previous: null, commit: null, theme: {}, skipped: [], unlisted: [] }, actions = [], notices = []
  const owner = { dir: f.dir, candidate: async () => ({ ...state }), migrationData: async () => ({ backup: {} }),
    promote: async commit => { state.previous = state.prod; state.prod = commit ?? state.commit; state.commit = null },
    returnToPrevious: async () => { state.prod = state.previous; state.previous = null; return state.prod },
    drop: async () => { actions.push('owner-drop') },
  }
  // A changed addition: the candidate waits for ownerCLI.
  const loadMigration = async () => ({ migrateAdditions: async () => ({ additions: [{ name: 'sample', result: 'changed', changes: ['Updated.'] }], changed: false }) })
  const deps = { ...f.deps, keepVersion: undefined, loadMigration, owner, home, root: f.dir, PATH: '/bin', settings: { 'hyper-bind': '127.0.0.1', 'hyper-hosts': 'phone.example', 'hyper-dev-port': '4602' },
    callSystem: async (command, args) => { actions.push([command, ...args]); return { code: 0, stdout: '', stderr: '' } },
    callLocal: async (_route, body) => { if (body?.returned) notices.push(body.returned); return {} },
    startWatcher: options => runVersionWatcher(options),
    checkPromotion: async () => true, alive: () => false, deliversWaiting: async () => true, stopDev: async () => { actions.push('stop-dev') },
    setPrevious: async (_owner, previous) => { state.previous = previous },
  }
  return { ...f, home, unitDir, unitFile, unit, state, actions, notices, owner, deps }
}

test('version keep uses an independent recovery unit and undo restores the original unit', async t => {
  const f = await promotionFixture(t)
  const candidate = await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps)
  const kept = await ownerCLI('owner', ['keep'], f.deps)
  assert.equal(kept.state, 'kept')
  assert.equal(kept.version, '2.0.0')
  assert.match(await readFile(f.unitFile, 'utf8'), /2\.0\.0.*bin\/gusta\.mjs/)
  const stable = path.join(path.dirname(versionRoot(f.env)), 'bin', 'gusta')
  assert.equal(await readlink(stable), candidate.executable)
  const watcher = await readFile(path.join(f.unitDir, 'gusta-hyper-promote.service'), 'utf8')
  assert.match(watcher, /Type=oneshot/)
  assert.match(watcher, /hyper owner _watch/)
  assert.ok(f.actions.some(action => Array.isArray(action) && action.includes('enable') && action.includes('gusta-hyper-promote.service')))
  assert.ok(f.actions.some(action => Array.isArray(action) && action.includes('restart') && action.includes('gusta-hyper.service')))
  await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
  const undone = await ownerCLI('owner', ['undo'], f.deps)
  assert.equal(undone.version, '1.0.0')
  assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
  await assert.rejects(readlink(stable), { code: 'ENOENT' })
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).state, 'none')
})

test('a failed version start restores the old unit and commit and posts a notice', async t => {
  const f = await promotionFixture(t)
  await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps)
  f.state.commit = 'candidate-commit'
  f.deps.checkPromotion = async ({ version }) => version === '1.0.0'
  const result = await ownerCLI('owner', ['keep'], f.deps)
  assert.equal(result.state, 'returned')
  assert.equal(f.state.prod, 'old-commit')
  assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
  assert.deepEqual(f.notices, ['The new version did not pass its start check.'])
  assert.equal(f.actions.filter(action => Array.isArray(action) && action.includes('restart')).length, 2)
  assert.ok(f.actions.includes('stop-dev'))
})

test('the independent watcher resumes an interrupted return from its transaction file', async t => {
  const f = await promotionFixture(t), txFile = path.join(hyperStateDir(f.env), 'owner-transaction.json')
  const stable = path.join(path.dirname(versionRoot(f.env)), 'bin', 'gusta')
  f.state.prod = 'candidate-commit'
  f.state.previous = 'old-commit'
  await writeFile(txFile, JSON.stringify({ phase: 'restoring', undo: false, unitFile: f.unitFile, stable, fromUnit: f.unit, toUnit: 'new unit\n',
    fromLink: null, toLink: '/candidate', fromCommit: 'old-commit', toCommit: 'candidate-commit', fromPrevious: null,
    fromVersion: '1.0.0', toVersion: '2.0.0', previousPid: 123 }))
  const result = await runVersionWatcher({ env: f.env, owner: f.owner, callSystem: f.deps.callSystem, callLocal: f.deps.callLocal,
    check: f.deps.checkPromotion, alive: f.deps.alive, delivers: f.deps.deliversWaiting, stop: f.deps.stopDev, setPrevious: f.deps.setPrevious })
  assert.equal(result.state, 'returned')
  assert.equal(f.state.prod, 'old-commit')
  assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
  await assert.rejects(access(txFile), { code: 'ENOENT' })
  assert.equal(f.notices.length, 1)
})

test('an undone version can be checked again, while the running and return versions are never replaced', async t => {
  const f = await promotionFixture(t)
  await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps)
  await ownerCLI('owner', ['keep'], f.deps)
  // This command still comes from the 1.0.0 copy; the selected version is what counts.
  await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps), /newer published version/)
  await ownerCLI('owner', ['undo'], f.deps)
  assert.equal((await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps)).version, '2.0.0')
  await ownerCLI('owner', ['drop'], f.deps)
  const used = path.join(versionRoot(f.env), '3.0.0')
  await writeFile(f.unitFile, `ExecStart="${used}/gusta.mjs" hyper serve\n`)
  await assert.rejects(upgradeCLI('upgrade', ['start', '--to', '3.0.0'], f.deps), /still in use/)
})

test('a second keep after a returned version still carries the migrated additions', async t => {
  const f = await promotionFixture(t)
  Object.assign(f.owner, { commitCandidate: async () => 'migrated-commit' })
  await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], { ...f.deps, loadMigration: async () => ({ migrateAdditions: async () => ({ additions: [{ name: 'sample', result: 'changed' }], changed: true }) }) })
  f.deps.checkPromotion = async ({ version }) => version === '1.0.0'
  assert.equal((await ownerCLI('owner', ['keep'], f.deps)).state, 'returned')
  f.deps.checkPromotion = async () => true
  assert.equal((await ownerCLI('owner', ['keep'], f.deps)).commit, 'migrated-commit')
})

const migrated = (...results) => async () => ({ migrateAdditions: async () => ({ additions: results.map((result, index) => ({ name: `item-${index}`, result })), changed: false }) })
const start = deps => upgradeCLI('upgrade', ['start', '--to', '2.0.0'], deps)

test('an upgrade moves to prod by itself when there is no addition or every one was kept', async t => {
  for (const results of [[], ['kept', 'kept']]) {
    const f = await promotionFixture(t), text = []
    const result = await start({ ...f.deps, loadMigration: migrated(...results), output: line => text.push(line),
      callSystem: async (command, args) => { if (args.includes('restart')) { assert.equal(f.calls.length, 1); assert.match(text.join(''), /Prod moves to 2\.0\.0 now/) } return f.deps.callSystem(command, args) } })
    assert.equal(result.moved, true)
    assert.match(await readFile(f.unitFile, 'utf8'), /2\.0\.0.*bin\/gusta\.mjs/)
    assert.doesNotMatch(text.join(''), /Check /)
    await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
    // The same return point as a keep.
    assert.equal((await ownerCLI('owner', ['undo'], f.deps)).version, '1.0.0')
    assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
  }
})

test('an upgrade with a changed or impossible addition waits on dev', async t => {
  for (const results of [['kept', 'changed'], ['not-possible']]) {
    const f = await promotionFixture(t)
    let text = ''
    const result = await start({ ...f.deps, loadMigration: migrated(...results), output: line => { text += line }, keepVersion: async () => assert.fail('moved') })
    assert.equal(result.moved, false)
    assert.match(text, /Check https:\/\/phone\.example:4602\n$/)
    assert.doesNotMatch(text, /Prod moves/)
    assert.equal(JSON.parse(await readFile(upgradeCandidateFile(f.env), 'utf8')).baseOnly, false)
  }
})

test('a failure before the move never moves prod', async t => {
  for (const step of ['installPackage', 'startDev', 'loadMigration']) {
    const f = await promotionFixture(t)
    const deps = { ...f.deps, loadMigration: migrated(), keepVersion: async () => assert.fail('moved'), [step]: async () => { throw new Error(`${step} failed`) } }
    f.owner.restoreMigration = f.owner.clearCandidate = async () => {}
    await assert.rejects(start(deps), new RegExp(`${step} failed`))
    assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
    await assert.rejects(access(upgradeCandidateFile(f.env)), { code: 'ENOENT' })
  }
})

test('a move that cannot start reports why and leaves the candidate to keep or drop', async t => {
  for (const [action, state] of [['keep', 'kept'], ['drop', 'dropped']]) {
    const f = await promotionFixture(t)
    let text = ''
    const result = await start({ ...f.deps, loadMigration: migrated(), output: line => { text += line }, startWatcher: undefined,
      callSystem: async (_command, args) => args.includes('start') ? { code: 1, stdout: '', stderr: 'no user manager' } : { code: 0, stdout: '', stderr: '' } })
    assert.equal(result.moved, false)
    assert.match(text, /The move to prod failed: .*no user manager/)
    assert.equal(f.state.prod, 'old-commit')
    assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
    await access(result.executable)
    assert.equal((await ownerCLI('owner', [action], f.deps)).state, state)
    assert.equal((await readFile(f.unitFile, 'utf8')) === f.unit, action === 'drop')
  }
})

test('prod that does not start after the upgrade moved it returns by itself', async t => {
  const f = await promotionFixture(t)
  let text = ''
  const result = await start({ ...f.deps, loadMigration: migrated('kept'), output: line => { text += line }, checkPromotion: async ({ version }) => version === '1.0.0' })
  assert.equal(result.moved, false)
  assert.match(text, /prod returned to the previous version\.\nThe candidate waits/)
  assert.equal(await readFile(f.unitFile, 'utf8'), f.unit)
  assert.equal(f.notices.length, 1)
  await access(upgradeCandidateFile(f.env))
})

// Prod runs from the versions folder, with two older versions beside it.
async function olderVersions(f) {
  const root = versionRoot(f.env)
  for (const name of ['0.8.0', '0.9.0', '1.0.0']) await mkdir(path.join(root, name), { recursive: true })
  f.unit = `ExecStart="${root}/1.0.0/bin/gusta.mjs" hyper serve\n`
  await writeFile(f.unitFile, f.unit)
  return { root, left: async () => (await readdir(root)).sort() }
}

test('a kept upgrade leaves the running version, the previous one and an install in progress', async t => {
  const f = await promotionFixture(t), { root, left } = await olderVersions(f)
  const result = await start({ ...f.deps, loadMigration: migrated(),
    checkPromotion: async () => { await mkdir(path.join(root, '.install-next')); return true } })
  assert.equal(result.moved, true)
  assert.deepEqual(await left(), ['.install-next', '1.0.0', '2.0.0'])
  assert.equal((await readRun(f.env)).unremoved, undefined)
  assert.equal((await ownerCLI('owner', ['undo'], f.deps)).version, '1.0.0')
})

test('nothing is removed when prod returned, the move could not start or the candidate waits', async t => {
  const all = ['0.8.0', '0.9.0', '1.0.0', '2.0.0']
  for (const deps of [{ loadMigration: migrated(), checkPromotion: async ({ version }) => version === '1.0.0' },
    { loadMigration: migrated(), keepVersion: async () => { throw new Error('no user manager') } }, {}]) {
    const f = await promotionFixture(t), { left } = await olderVersions(f)
    assert.equal((await start({ ...f.deps, ...deps })).moved, false)
    assert.deepEqual(await left(), all)
  }
})

test('a folder that dev runs stays, and one that cannot be removed is told without failing the upgrade', async t => {
  const f = await promotionFixture(t), { root, left } = await olderVersions(f), text = []
  await mkdir(path.join(root, '0.7.0'))
  let dev = false
  const rm = async (target, options) => {
    if (target === path.join(root, '0.8.0')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return nodeFiles.rm(target, options)
  }
  const result = await start({ ...f.deps, loadMigration: migrated(), fs: { ...nodeFiles, rm }, output: line => text.push(line), alive: () => dev,
    checkPromotion: async () => {
      dev = true
      await writeFile(path.join(hyperStateDir(f.env), 'server-dev.json'), JSON.stringify({ pid: 7, startedAt: new Date().toISOString() }))
      await writeFile(path.join(f.unitDir, 'gusta-hyper-dev.service'), `ExecStart="${root}/0.9.0/bin/gusta.mjs" hyper serve\n`)
      return true
    } })
  assert.equal(result.moved, true)
  assert.deepEqual(await left(), ['0.8.0', '0.9.0', '1.0.0', '2.0.0'])
  assert.deepEqual(shown(await readRun(f.env)).unremoved, ['0.8.0'])
  assert.match(text.join(''), /could not be removed: 0\.8\.0\n/)
})

test('the server a move started removes the older folders once the move was kept', async t => {
  const f = await promotionFixture(t), { left } = await olderVersions(f)
  await mkdir(path.join(versionRoot(f.env), '2.0.0'))
  await writeFile(f.unitFile, f.unit.replace('1.0.0', '2.0.0'))
  await writeFile(path.join(hyperStateDir(f.env), 'owner-previous-version.json'), JSON.stringify({ fromUnit: f.unit }))
  await putRun(f, { state: 'moving', from: '1.0.0', to: '2.0.0', pid: 1 })
  // The start check has not ended yet.
  await writeFile(transactionFile(f.env), JSON.stringify({ phase: 'checking', toVersion: '2.0.0' }))
  const rm = async (target, options) => {
    if (target === path.join(versionRoot(f.env), '0.9.0')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return nodeFiles.rm(target, options)
  }
  // Nobody asks for the state: the server itself sees the watcher end the move.
  let polls = 0
  const sleep = async () => {
    if (++polls !== 2) return
    assert.equal((await left()).length, 4)
    await writeFile(resultFile(f.env), JSON.stringify({ state: 'kept', version: '2.0.0' }))
    await rm(transactionFile(f.env), { force: true })
  }
  const server = await serve(f, { version: '2.0.0', fs: { ...nodeFiles, rm }, sleep })
  assert.deepEqual((await server.reached('done')).unremoved, ['0.9.0'])
  assert.deepEqual(await left(), ['0.9.0', '1.0.0', '2.0.0'])
  // dev runs the new version before prod does, and removes nothing.
  await mkdir(path.join(versionRoot(f.env), '0.8.0'))
  await (await serve(f, { version: '2.0.0', instance: 'dev' })).get()
  assert.deepEqual(await left(), ['0.8.0', '0.9.0', '1.0.0', '2.0.0'])
})

test('dropping a base-only version removes only the candidate installation', async t => {
  const f = await promotionFixture(t)
  const candidate = await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], f.deps)
  await ownerCLI('owner', ['drop'], f.deps)
  await assert.rejects(access(candidate.directory), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(f.dir, 'memory/note.md'), 'utf8'), 'keep')
  assert.equal(f.actions.includes('owner-drop'), false)
})

test('migration keeps, changes, disables and restores additions without deleting files', async () => {
  const catalog = { ...CATALOG, catalog: 2, themeTokens: CATALOG.themeTokens.filter(token => token.name !== 'font-mono') }
  const screen = (id, part = 'text') => ({ format: 1, catalog: 1, id, title: id, parts: [{ id: 'root', part, text: id }] })
  const additions = ['keep', 'change', 'broken', 'again'].map(name => ({ name, catalog: 1, files: [`screens/${name}.json`], off: name === 'again', ...(name === 'again' && { reason: 'old' }) }))
  additions.push({ name: 'colors', catalog: 1, files: ['theme.json'], off: false })
  const files = Object.fromEntries(additions.slice(0, 4).map(entry => [entry.files[0], Buffer.from(JSON.stringify(screen(entry.name, entry.name === 'broken' ? 'missing-part' : 'text')))]))
  files['theme.json'] = Buffer.from(JSON.stringify({ format: 1, values: { 'font-mono': 'monospace', 'color-canvas': '#123' } }))
  const originalBroken = files['screens/broken.json'].toString(), originalTheme = files['theme.json'].toString()
  let disabled = []
  const owner = {
    migrationData: async () => ({ additions: structuredClone(additions), files, backup: {}, disabledThemeTokens: [] }),
    setDisabledThemeTokens: async names => { disabled = names },
    saveMigratedAddition: async (name, changes, version) => { Object.assign(files, Object.fromEntries(Object.entries(changes).map(([file, text]) => [file, Buffer.from(text)]))); additions.find(entry => entry.name === name).catalog = version },
    switchOff: async (name, reason) => Object.assign(additions.find(entry => entry.name === name), { off: true, reason }),
    switchOn: async name => { const entry = additions.find(item => item.name === name); entry.off = false; delete entry.reason },
  }
  const result = await migrateAdditions({ owner, catalog, migrations: { 1: definition => definition.id === 'change' ? { definition: { ...definition, title: 'new title' }, changes: ['Updated title.'] } : { definition, changes: [] } } })
  assert.deepEqual(result.additions.map(({ name, result }) => [name, result]), [['keep', 'kept'], ['change', 'changed'], ['broken', 'not-possible'], ['again', 'kept'], ['colors', 'changed']])
  assert.deepEqual(disabled, ['font-mono'])
  assert.equal(files['screens/broken.json'].toString(), originalBroken)
  assert.equal(files['theme.json'].toString(), originalTheme)
  assert.equal(additions.find(entry => entry.name === 'broken').off, true)
  assert.equal(additions.find(entry => entry.name === 'again').off, false)
  assert.equal(JSON.parse(files['screens/change.json']).title, 'new title')
})

test('migration preserves a shared file when its additions require different results', async () => {
  const catalog = { ...CATALOG, catalog: 2 }
  const definition = { format: 1, catalog: 1, id: 'shared', title: 'before', parts: [{ id: 'root', part: 'text', text: 'shared' }] }
  const original = JSON.stringify(definition), files = { 'screens/shared.json': Buffer.from(original) }
  const additions = [{ name: 'older', catalog: 1, files: ['screens/shared.json'], off: false }, { name: 'current', catalog: 2, files: ['screens/shared.json'], off: false }]
  const owner = {
    migrationData: async () => ({ additions: structuredClone(additions), files, backup: {}, disabledThemeTokens: [] }),
    switchOff: async name => { additions.find(entry => entry.name === name).off = true },
    saveMigratedAddition: async (_name, changes) => { Object.assign(files, changes) },
    switchOn: async () => {}, setDisabledThemeTokens: async () => {},
  }
  const result = await migrateAdditions({ owner, catalog, migrations: { 1: value => ({ definition: { ...value, title: 'after' }, changes: ['Updated title.'] }) } })
  assert.deepEqual(result.additions.map(({ result }) => result), ['not-possible', 'kept'])
  assert.equal(files['screens/shared.json'].toString(), original)
  assert.equal(additions[0].off, true)
  const invalid = { ...owner, switchOff: async () => {}, migrationData: async () => ({ additions: [{ name: 'bad', catalog: -1000000000, files: [], off: true }], files: {}, backup: {}, disabledThemeTokens: [] }) }
  assert.equal((await migrateAdditions({ owner: invalid, catalog })).additions[0].result, 'not-possible')
})

test('migration disables a removed colour token without dropping its value', async () => {
  const catalog = { ...CATALOG, catalog: 2, themeTokens: CATALOG.themeTokens.filter(token => token.name !== 'color-canvas') }
  const theme = JSON.stringify({ format: 1, values: { 'color-canvas': '#123' } })
  let disabled = []
  const owner = {
    migrationData: async () => ({ additions: [{ name: 'theme', catalog: 1, files: ['theme.json'], off: false }], files: { 'theme.json': Buffer.from(theme) }, backup: {}, disabledThemeTokens: [] }),
    setDisabledThemeTokens: async names => { disabled = names }, saveMigratedAddition: async () => {}, switchOn: async () => {}, switchOff: async () => assert.fail('valid theme'),
  }
  const result = await migrateAdditions({ owner, catalog })
  assert.deepEqual(disabled, ['color-canvas'])
  assert.match(result.additions[0].changes[0], /color-canvas/)
  assert.equal(JSON.parse(theme).values['color-canvas'], '#123')
})

test('owner migration metadata hides disabled tokens and off screens while preserving their bytes', async t => {
  const f = await fixture(t), screenPath = path.join(f.dir, 'screens/sample.json')
  const definition = { format: 1, catalog: 1, id: 'sample', title: 'sample', parts: [{ id: 'root', part: 'text', text: 'sample' }] }
  await writeFile(screenPath, JSON.stringify(definition))
  await writeFile(path.join(f.dir, 'theme.json'), JSON.stringify({ format: 1, values: { 'font-mono': 'monospace', 'color-canvas': '#123' } }))
  await writeFile(path.join(f.dir, 'additions.json'), JSON.stringify({ format: 1, additions: [{ name: 'sample', purpose: 'sample', files: ['screens/sample.json'], catalog: 1, off: true }] }))
  const owner = await openOwner({ env: f.env, git: async () => Buffer.from(`${'a'.repeat(40)}\n`) })
  const data = await owner.migrationData()
  await owner.setDisabledThemeTokens(['font-mono'])
  assert.deepEqual((await owner.read('tree')).theme, { 'color-canvas': '#123' })
  assert.deepEqual((await owner.read('tree')).screens, [])
  await owner.switchOn('sample')
  assert.equal((await owner.read('tree')).screens[0].id, 'sample')
  await assert.rejects(owner.saveMigratedAddition('sample', { 'memory/note.md': 'wrong' }, 2), /Invalid addition file|cannot write/)
  await owner.restoreMigration(data.backup)
  assert.equal(await readFile(screenPath, 'utf8'), JSON.stringify(definition))
  assert.equal((await owner.read('tree')).additions[0].off, true)
  assert.equal(await readFile(path.join(f.dir, 'memory/note.md'), 'utf8'), 'keep')
})

test('upgrade migrates the working tree, repeats its report and drop restores its original files', async t => {
  const f = await fixture(t), file = path.join(f.dir, 'screens/sample.json')
  const definition = { format: 1, catalog: 1, id: 'sample', title: 'before', parts: [{ id: 'root', part: 'text', text: 'sample' }] }
  const original = JSON.stringify(definition)
  await writeFile(file, original)
  const list = JSON.stringify({ format: 1, additions: [{ name: 'sample', purpose: 'sample', files: ['screens/sample.json'], catalog: 1, off: false }] })
  await writeFile(path.join(f.dir, 'additions.json'), list)
  const real = await openOwner({ env: f.env, git: async () => Buffer.from(`${'a'.repeat(40)}\n`) })
  let candidate = null
  const owner = { ...real, candidate: async () => ({ commit: candidate }), commitCandidate: async () => { candidate = 'fake-candidate'; return candidate }, clearCandidate: async () => { candidate = null } }
  const catalog = { ...CATALOG, catalog: 2 }
  let output = ''
  const deps = { ...f.deps, owner, output: text => { output += text },
    loadMigration: async () => ({ migrateAdditions: input => migrateAdditions({ ...input, catalog, migrations: { 1: definition => ({ definition: { ...definition, title: 'after' }, changes: ['Updated title.'] }) } }) }),
    now: () => 1234, stopDev: async () => {}, settings: { 'hyper-bind': '127.0.0.1', 'hyper-hosts': 'phone.example', 'hyper-dev-port': '4602' },
  }
  const result = await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], deps)
  assert.deepEqual(f.baseThemes, [''])
  assert.equal(JSON.parse(await readFile(file, 'utf8')).title, 'after')
  assert.equal((await (await createDevOwner({ env: f.env })).screens()).screens[0].title, 'after')
  assert.equal((await readFile(path.join(f.dir, '.git/refs/gusta/prod'), 'utf8')).trim(), 'a'.repeat(40))
  assert.equal(result.report.additions[0].result, 'changed')
  assert.equal((await upgradeCLI('upgrade', ['report'], deps)).additions[0].name, 'sample')
  assert.equal((await upgradeCLI('upgrade', ['report', '--json'], deps)).to, '2.0.0')
  assert.match(output, /Updated title/)
  await ownerCLI('owner', ['drop'], deps)
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(await readFile(path.join(f.dir, 'additions.json'), 'utf8'), list)
  assert.equal(candidate, null)
  assert.equal(await readFile(path.join(f.dir, 'memory/note.md'), 'utf8'), 'keep')
})

test('a theme that cannot be migrated is switched off, its removed token disabled and nothing left skipped', async t => {
  const f = await fixture(t)
  await writeFile(path.join(f.dir, 'theme.json'), JSON.stringify({ format: 1, values: { 'font-mono': 'monospace', 'color-canvas': 'no colour' } }))
  await writeFile(path.join(f.dir, 'additions.json'), JSON.stringify({ format: 1, additions: [{ name: 'colors', purpose: 'colors', files: ['theme.json'], catalog: 1, off: false }] }))
  const owner = await openOwner({ env: f.env, git: async () => Buffer.from(`${'a'.repeat(40)}\n`) })
  assert.equal((await owner.read('tree')).theme, null)
  const catalog = { ...CATALOG, catalog: 2, themeTokens: CATALOG.themeTokens.filter(token => token.name !== 'font-mono') }
  const result = await migrateAdditions({ owner, catalog })
  assert.equal(result.additions[0].result, 'not-possible')
  assert.match(result.additions[0].changes[0], /Disabled theme token font-mono/)
  assert.deepEqual(JSON.parse(await readFile(path.join(f.dir, 'additions.json'), 'utf8')).disabledThemeTokens, ['font-mono'])
  const { theme, skipped } = await owner.read('tree')
  assert.deepEqual({ theme, skipped }, { theme: {}, skipped: [] })
})

const readRun = async env => JSON.parse(await readFile(upgradeRunFile(env), 'utf8'))
const shown = ({ pid, at, ...state }) => state

// The server's service over a fixture, with the events it appends and a wait for a state.
async function serve(f, { version = '1.0.0', latest = '2.0.0', instance = 'prod', ...deps } = {}) {
  const events = [], waits = []
  const journal = { append: (stream, kind, data) => {
    events.push([stream, kind, structuredClone(data)])
    for (const wait of waits) if (wait.name === data.state) wait.resolve(data)
  } }
  const service = await create({ env: f.env, root: f.dir, instance, journal, clock: () => 0,
    deps: { getPackageInfo: async () => ({ ...f.info, version }), readLatest: async () => latest, upgrade: { ...f.deps, ...deps } } })
  const list = routes({}, service)
  const call = ({ method, path: url }) => list.find(route => route.method === method && route.path === url).handler({})
  return { events, get: () => call(CONTRACT.routes.upgrade), post: () => call(CONTRACT.routes.startUpgrade), ping: () => call({ method: 'GET', path: CONTRACT.localRoutes.upgrade }),
    reached: name => new Promise(resolve => waits.push({ name, resolve })) }
}
const states = events => events.map(([, , data]) => data.state === 'running' ? data.step : data.state)
const putRun = async (f, record) => { await mkdir(hyperStateDir(f.env), { recursive: true }); await writeFile(upgradeRunFile(f.env), JSON.stringify(record)) }

test('the start route answers at once, reports each step as one event and one record, and refuses a second start', async t => {
  const f = await fixture(t), records = []
  let install
  const gate = new Promise(resolve => { install = resolve })
  const note = work => async options => { records.push((await readRun(f.env)).step ?? (await readRun(f.env)).state); return work(options) }
  const server = await serve(f, { installPackage: note(async options => { await gate; return f.deps.installPackage(options) }), startDev: note(f.deps.startDev),
    loadMigration: note(migrated('changed')), keepVersion: async () => assert.fail('moved') })
  assert.deepEqual(CONTRACT.eventKinds.filter(kind => kind === 'upgrade'), ['upgrade'])
  assert.deepEqual(await server.get(), { state: 'idle', from: null, to: null, step: null })
  assert.deepEqual(server.events, [])
  const waiting = server.reached('waiting')
  const [first, second] = await Promise.allSettled([server.post(), server.post()])
  assert.deepEqual(first.value, { state: 'running', from: '1.0.0', to: '2.0.0', step: 'install' })
  assert.equal(second.reason.statusCode, 409)
  await assert.rejects(server.post(), { statusCode: 409, message: 'An upgrade is already running.' })
  install()
  await waiting
  assert.deepEqual(records, ['install', 'dev', 'migrate'])
  assert.deepEqual(states(server.events), ['install', 'dev', 'migrate', 'waiting'])
  assert.ok(server.events.every(([stream, kind]) => stream === 'system' && kind === 'upgrade'))
  const state = await server.get()
  assert.equal(state.address, 'https://phone.example:4602')
  assert.equal(state.report.additions[0].result, 'changed')
  assert.deepEqual(state, server.events.at(-1)[2])
  assert.deepEqual(shown(await readRun(f.env)), state)
  assert.equal((await stat(upgradeRunFile(f.env))).mode & 0o777, 0o600)
  // The route frees its own run a few turns after the waiting state is told: until then a start is refused as running.
  let refusal
  for (let turn = 0; turn < 200; turn += 1) {
    refusal = await server.post().then(() => null, error => error)
    if (!/already running/.test(refusal?.message ?? '')) break
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(refusal?.statusCode, 409)
  assert.match(refusal.message, /2\.0\.0 waits on dev/)
  assert.equal(server.events.length, 4)
})

test('the start route refuses on dev, without a newer version and while a move or a candidate is open', async t => {
  const f = await fixture(t), never = { installPackage: async () => assert.fail('installed') }
  await assert.rejects((await serve(f, { instance: 'dev', ...never })).post(), { statusCode: 409, message: /dev instance/ })
  for (const latest of [null, '1.0.0']) await assert.rejects((await serve(f, { latest, ...never })).post(), { statusCode: 409, message: /no newer published version/ })
  const screens = await serve(f, { ...never, owner: { candidate: async () => ({ commit: 'screen' }) } })
  // A refusal changes no state, and the next press is judged again.
  for (let press = 0; press < 2; press++) await assert.rejects(screens.post(), { statusCode: 409, message: /Keep or drop the existing/ })
  assert.deepEqual(screens.events, [])
  await assert.rejects(access(upgradeRunFile(f.env)), { code: 'ENOENT' })
  await putRun(f, { state: 'moving', from: '1.0.0', to: '2.0.0', pid: 7, at: new Date().toISOString() })
  await assert.rejects((await serve(f, { ...never, alive: () => true })).post(), { statusCode: 409, message: /already running/ })
})

test('a terminal upgrade writes the same states and the server turns each into one event', async t => {
  // Another pid for the server: the command is a process of its own.
  const f = await fixture(t), server = await serve(f, { pid: -1, alive: () => true })
  await upgradeCLI('upgrade', ['start', '--to', '2.0.0'], { ...f.deps, loadMigration: migrated('changed'), callLocal: async route => { assert.equal(route, CONTRACT.localRoutes.upgrade); return server.ping() } })
  assert.deepEqual(states(server.events), ['install', 'dev', 'migrate', 'waiting'])
  assert.deepEqual(shown(await readRun(f.env)), server.events.at(-1)[2])
  await ownerCLI('owner', ['drop'], { ...f.deps, settings: {}, callLocal: async () => { throw new Error('no answer') } })
  assert.equal((await readRun(f.env)).state, 'idle')
  await server.get()
  await server.get()
  assert.deepEqual(states(server.events).slice(4), ['idle'])
})

test('a move is recorded before prod restarts, and the next server tells its result once', async t => {
  const f = await promotionFixture(t), server = await serve(f, { ...f.deps, loadMigration: migrated('kept'), startWatcher: () => new Promise(() => {}) })
  const moving = server.reached('moving')
  await server.post()
  await moving
  assert.equal((await readRun(f.env)).state, 'moving')
  const next = await serve(f, { version: '2.0.0' })
  assert.deepEqual(states(next.events), ['done'])
  const { report, ...result } = await next.get()
  assert.deepEqual(result, { state: 'done', from: '1.0.0', to: '2.0.0', step: null })
  assert.equal(report.to, '2.0.0')
  assert.equal(next.events.length, 1)
  assert.deepEqual((await serve(f, { version: '2.0.0' })).events, [])
})

test('an upgrade started while a conversation answers returns before the move, and the next server tells its result', async t => {
  const outcomes = [[async () => true, '2.0.0', { state: 'done' }],
    [async ({ version }) => version === '1.0.0', '1.0.0', { state: 'failed', reason: 'prod did not start on 2.0.0 and returned to 1.0.0' }]]
  for (const by of ['command', 'button']) for (const [checkPromotion, version, outcome] of outcomes) {
    const f = await promotionFixture(t)
    let answering = true, text = ''
    const callLocal = async (route, body, options) => body?.answering ? { answering } : f.deps.callLocal(route, body, options)
    const deps = { ...f.deps, callLocal, checkPromotion, loadMigration: migrated('kept'), startWatcher: () => assert.fail('the upgrade waited for the watcher') }
    const restarts = () => f.actions.filter(action => Array.isArray(action) && action.includes('restart')).length
    const server = await serve(f, { ...deps, alive: () => false })
    if (by === 'command') {
      const result = await start({ ...deps, output: line => { text += line } })
      assert.equal(result.moved, false)
      assert.match(text, /Prod moves to version 2\.0\.0 when the open answers end\./)
      assert.doesNotMatch(text, /The candidate waits/)
      await assert.rejects(start(deps), /An earlier owner move awaits recovery\./)
    } else {
      await server.post()
      for (let attempt = 0; server.events.at(-1)[2].waits === undefined; attempt++) {
        assert.ok(attempt < 400, 'the wait was not published')
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.deepEqual(states(server.events), ['install', 'dev', 'migrate', 'moving', 'moving'])
      await assert.rejects(server.post(), { statusCode: 409, message: /already running/ })
    }
    assert.ok(f.actions.some(action => Array.isArray(action) && action.includes('--no-block')))
    const { report, ...waiting } = await server.get()
    assert.deepEqual(waiting, { state: 'moving', from: '1.0.0', to: '2.0.0', step: null, waits: 'answer' })
    assert.deepEqual(server.events.at(-1)[2], { ...waiting, report })
    assert.equal(restarts(), 0)
    answering = false
    await runVersionWatcher({ env: f.env, owner: f.owner, callSystem: deps.callSystem, callLocal, check: checkPromotion, alive: deps.alive, delivers: deps.deliversWaiting, stop: deps.stopDev, setPrevious: deps.setPrevious })
    assert.equal(restarts(), version === '2.0.0' ? 1 : 2)
    const { report: told, ...settled } = await (await serve(f, { version, alive: () => false })).get()
    assert.deepEqual(settled, { from: '1.0.0', to: '2.0.0', step: null, ...outcome })
    assert.deepEqual(told, report)
  }
})

test('a server of the previous version tells the failed move, also after the new one had started', async t => {
  const reason = 'prod did not start on 2.0.0 and returned to 1.0.0'
  for (const state of ['moving', 'done']) for (const evidence of ['transaction', 'result']) {
    const f = await fixture(t)
    await putRun(f, { state, from: '1.0.0', to: '2.0.0', pid: 7, at: new Date().toISOString() })
    if (evidence === 'transaction') await writeFile(transactionFile(f.env), JSON.stringify({ phase: 'restoring', undo: false, toVersion: '2.0.0' }))
    else await writeFile(resultFile(f.env), JSON.stringify({ state: 'returned', version: '1.0.0' }))
    const server = await serve(f, { alive: () => false })
    assert.deepEqual(await server.get(), { state: 'failed', from: '1.0.0', to: '2.0.0', step: null, reason })
    assert.equal(server.events.length, 1)
    assert.equal((await readRun(f.env)).state, 'failed')
  }
})

test('a move starts without the result an earlier move left', async t => {
  const f = await fixture(t), seen = []
  await mkdir(hyperStateDir(f.env), { recursive: true })
  await writeFile(resultFile(f.env), JSON.stringify({ state: 'returned', version: '1.0.0' }))
  const tell = async ({ state }) => { seen.push([state, await access(resultFile(f.env)).then(() => 'result', () => 'none')]) }
  await reportMove({ tell, env: f.env, from: '1.0.0', to: '2.0.0', report: null }, async () => ({ state: 'kept' }))
  assert.deepEqual(seen, [['moving', 'none'], ['done', 'none']])
})

test('a move still being checked stays moving, and an undone version leaves no result', async t => {
  const f = await fixture(t), run = { from: '1.0.0', to: '2.0.0', pid: 7, at: new Date().toISOString() }
  await putRun(f, { state: 'moving', ...run })
  await writeFile(transactionFile(f.env), JSON.stringify({ phase: 'switching', undo: false, toVersion: '2.0.0' }))
  assert.equal((await (await serve(f, { alive: () => false })).get()).state, 'moving')
  await putRun(f, { state: 'done', ...run })
  await writeFile(transactionFile(f.env), JSON.stringify({ phase: 'checking', undo: true, toVersion: '1.0.0' }))
  assert.equal((await (await serve(f)).get()).state, 'idle')
})

test('an upgrade whose process ended is failed at the next start and can be started again', async t => {
  const f = await fixture(t)
  await putRun(f, { state: 'running', step: 'dev', from: '1.0.0', to: '2.0.0', pid: process.pid, at: new Date().toISOString() })
  const server = await serve(f, { loadMigration: migrated('changed') })
  assert.match((await server.get()).reason, /stopped in the step dev/)
  const waiting = server.reached('waiting')
  assert.equal((await server.post()).state, 'running')
  await waiting
})

test('a failure before the move ends in failed without the text of the error', async t => {
  const secret = 'token abc123 in /home/owner/.npmrc'
  for (const [key, step] of [['installPackage', 'install'], ['startDev', 'dev'], ['loadMigration', 'migrate']]) {
    const f = await fixture(t)
    Object.assign(f.deps.owner, { restoreMigration: async () => {}, clearCandidate: async () => {} })
    const server = await serve(f, { keepVersion: async () => assert.fail('moved'), [key]: async () => { throw Object.assign(new Error(secret), { code: 'E401' }) } })
    const failed = server.reached('failed')
    await server.post()
    assert.equal((await failed).reason, `The upgrade ended with an error in the step ${step} (E401).`)
    assert.doesNotMatch(await readFile(upgradeRunFile(f.env), 'utf8'), /abc123|npmrc/)
  }
  const f = await fixture(t), server = await serve(f, { owner: { candidate: async () => { throw new Error(secret) } } })
  assert.deepEqual(await server.post(), { state: 'failed', from: '1.0.0', to: '2.0.0', step: null, reason: 'The upgrade ended with an error before its first step.' })
})

test('the upgrade install asks the registry for a version published after the package list was cached', () => {
  const args = installArguments({ prefix: '/versions/2.0.0', name: '@example/tool', version: '2.0.0' })
  assert.deepEqual(args, ['install', '--prefix', '/versions/2.0.0', '--prefer-online', '--no-audit', '--no-fund', '@example/tool@2.0.0'])
  assert.equal(args.includes('--prefer-offline'), false)
})
