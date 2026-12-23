import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, hyperStateDir, ownerDir, serverFile } from '../src/hyper-contract.mjs'
import { createDevOwner } from '../src/hyper-dev.mjs'
import { checkPromotion, ownerCLI, runVersionWatcher } from '../src/hyper-promote.mjs'
import { openOwner } from '../src/hyper-owner.mjs'
import { CATALOG } from '../src/hyper-screens.mjs'
import { getPackageInfo } from '../src/package-info.mjs'
import { create, migrateAdditions, routes, UPGRADE, upgradeCandidateFile, upgradeCLI, versionRoot } from '../src/hyper-upgrade.mjs'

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
    checkPromotion: async () => true, stopDev: async () => { actions.push('stop-dev') },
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
    check: f.deps.checkPromotion, stop: f.deps.stopDev, setPrevious: f.deps.setPrevious })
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
