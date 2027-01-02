import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { pruneRecords } from '../src/prune-records.mjs'
import { createRuns } from '../src/publish-domain.mjs'
import { allowRoute } from '../src/publish-external-allow.mjs'
import { create, routes } from '../src/publish-live.mjs'
import { createLiveStore, LIVE, MASK } from '../src/publish-live-store.mjs'
import { UNIT_PREFIX, unitName } from '../src/publish-live-units.mjs'

const SECRET = 'sk-live-4f9a'
const ROOT = '/srv/gusta/app', TREES = '/srv/gusta/.gusta-worktrees/app-1234abcd'
const DATA = `${ROOT}/.git/gusta/v1/live-data`
const hash = letter => letter.repeat(40)
const A = hash('a'), B = hash('b'), C = hash('c')

// A server whose store is a real one in a temporary folder and whose units, Git, ports, probe and clock are in
// memory. `world` holds what they answer and what they were asked. The parts `real` names are the service's own.
async function machine(t, { projectAccess, prepare = () => {}, root = ROOT, real = [], services = {}, liveHosts, ...given } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  const world = {
    time: Date.parse('2026-12-25T10:00:00Z'), settings: { land: 'main' }, remote: true, tips: { remote: A, local: A }, onBranch: new Set([A, B, C]),
    trees: new Map(), up: new Set(), keepsEnding: new Set(), asked: [], git: [], nextPort: 4700,
    build: async () => ({ ok: true, code: 0, result: 'success', output: 'built\n' }), start: async () => ({ ok: true }), stop: async () => ({ ok: true }), answers: async () => true,
    holds: name => ({ ok: true, held: world.up.has(name) }),
    // What the service itself runs as the project user, and what it writes to the server's log.
    ran: [], logged: [], as: async () => ({ code: 0, stdout: '', stderr: '' }),
    ...given,
  }
  projectAccess ??= async () => ({ as: async argv => { world.ran.push(argv); return world.as(argv) } })
  const said = (...entry) => world.asked.push(entry)
  const units = {
    outputFile: (project, version) => path.join(store.folder(project), 'output', `${version}.log`),
    build: async request => { said('build', request); return world.build(request) },
    start: async request => {
      said('start', request)
      const answer = await world.start(request)
      if (answer.ok) world.up.add(unitName(request.project, request.version))
      return answer
    },
    running: async name => ({ ok: true, running: world.up.has(name), keepsEnding: world.keepsEnding.has(name) }),
    holds: async (...asked) => world.holds(...asked),
    stop: async name => {
      said('stop', name, store.read('app').published)
      const answer = await world.stop(name)
      if (answer.ok) world.up.delete(name)
      return answer
    },
    list: async (prefix = UNIT_PREFIX) => ({ ok: true, units: [...world.up].filter(name => name.startsWith(prefix)).sort() }),
  }
  const git = async (cwd, args) => {
    assert.equal(cwd, root)
    world.git.push(args.join(' '))
    const [command, ...rest] = args
    if (command === 'remote') return world.remote ? 'origin\n' : ''
    if (command === 'fetch') { if (world.offline) throw new Error('fatal: unable to access https://token@host/'); return '' }
    if (command === 'rev-parse') {
      const name = rest.at(-1).replace('^{commit}', '')
      const found = name.startsWith('refs/remotes/origin/') ? world.tips.remote : name.startsWith('refs/heads/') ? world.tips.local : [A, B, C].find(commit => commit.startsWith(name))
      return found ? `${found}\n` : null
    }
    if (command === 'merge-base') return world.onBranch.has(rest[1]) ? '' : null
    if (command === 'show') return `${rest.at(-1)}\n2026-12-24T09:00:00+00:00\n${world.subject ?? `Subject of ${rest.at(-1).slice(0, 4)}`}\n`
    if (command === 'rev-list') return '3\n'
    if (command === 'worktree' && rest[0] === 'add') world.trees.set(rest.at(-2), rest.at(-1))
    if (command === 'worktree' && rest[0] === 'remove') world.trees.delete(rest.at(-1))
    return ''
  }
  const events = []
  const context = {
    env: {}, clock: () => world.time,
    journal: { append: (stream, kind, data) => { events.push({ stream, kind, data }); return events.length } },
    services: { projects: { find: async id => id === 'app' ? { id: 'app', name: 'App', root } : undefined }, ...services },
    deps: { projectAccess, liveHosts, live: {
      store, units, git, settings: async () => world.settings, treeHome: async () => TREES, freePort: async () => world.nextPort++,
      dataDir: async () => DATA, log: line => world.logged.push(line),
      every: (ms, work) => { world.watch = work; return () => { world.watch = null } },
      sleep: async ms => { world.time += ms }, probe: async port => world.answers(port),
    } },
  }
  for (const part of real) delete context.deps.live[part]
  store.write('app', { ...store.read('app'), build: 'npm run build', serve: 'npm start' })
  store.setValue('app', 'API_KEY', SECRET)
  await prepare({ store, world })
  const live = await create(context)
  // A publishing a second later, so that its version has an id of its own.
  const publish = (...args) => { world.time += 1000; return live.publish('app', ...args) }
  const calls = kind => world.asked.filter(([name]) => name === kind).map(([, ...rest]) => rest)
  return { base, store, world, live, publish, calls, context, events }
}

test('publishing builds the remote tip in a worktree of its own and swaps only after the new version answered', async t => {
  const probes = []
  const { store, world, live, publish, calls } = await machine(t, { settings: { land: 'main', deploy: 'release' }, tips: { remote: A, local: C } })
  const first = await publish()
  assert.deepEqual(first, { ok: true, version: first.version, commit: A })
  // The branch of the deploy setting, at what the remote has.
  assert.ok(world.git.includes('fetch --quiet origin +refs/heads/release:refs/remotes/origin/release'))
  assert.ok(world.git.includes('rev-parse --verify --quiet refs/remotes/origin/release^{commit}'))
  const tree = path.join(TREES, `live-${first.version}`)
  assert.deepEqual([...world.trees], [[tree, A]])
  const envFile = store.copyFile('app', first.version)
  assert.deepEqual(calls('build'), [[{ project: 'app', version: first.version, cwd: tree, command: 'npm run build', envFile }]])
  assert.deepEqual(calls('start'), [[{ project: 'app', version: first.version, cwd: tree, port: 4700, command: 'npm start', envFile, dataDir: DATA }]])
  assert.deepEqual(calls('stop'), [])
  const [kept] = store.read('app').versions
  assert.deepEqual(kept, { id: first.version, commit: A, worktree: tree, port: 4700, serve: 'npm start', subject: 'Subject of aaaa', committedAt: '2026-12-24T09:00:00+00:00', publishedAt: '2026-12-25T10:00:01.000Z' })

  // The second version answers on its third request. Until then the record and the first unit are as they were.
  world.tips.remote = B
  world.answers = async port => {
    probes.push({ port, published: store.read('app').published, oldUp: world.up.has(unitName('app', first.version)) })
    return probes.length === 3
  }
  const second = await publish()
  assert.equal(second.ok, true)
  assert.deepEqual(probes, Array(3).fill({ port: 4701, published: first.version, oldUp: true }))
  // The old unit stops once the record names the new version.
  assert.deepEqual(calls('stop'), [[unitName('app', first.version), second.version]])
  assert.deepEqual([...world.up], [unitName('app', second.version)])
  assert.deepEqual(store.read('app').versions.map(version => [version.id, version.commit, version.port]), [[first.version, A, 4700], [second.version, B, 4701]])
  assert.equal((await live.state('app')).state, 'running')
})

test('without a deploy branch and a remote the local land branch is published', async t => {
  const { world, publish } = await machine(t, { remote: false, tips: { remote: A, local: C } })
  assert.equal((await publish()).commit, C)
  assert.ok(world.git.includes('rev-parse --verify --quiet refs/heads/main^{commit}'))
  assert.equal(world.git.some(call => call.startsWith('fetch')), false)
})

test('a failed build or a version that does not answer leaves the record and the old unit, and keeps a masked build record', async t => {
  const { base, store, world, live, publish, calls } = await machine(t)
  const first = await publish()
  const before = readFileSync(path.join(base, 'live/app/record.json'), 'utf8')
  const long = `${'x'.repeat(1023)}\n`.repeat(LIVE.recordBytes / 1024 + 8)
  world.tips.remote = B
  world.build = async () => ({ ok: false, reason: 'The build ended with exit status 2.', code: 2, result: 'exit-code', output: `${long}key=${SECRET}\nfailed\n` })
  const failed = await publish()
  assert.deepEqual(failed, { ok: false, reason: 'The build ended with exit status 2.', version: failed.version, commit: B })
  assert.equal(readFileSync(path.join(base, 'live/app/record.json'), 'utf8'), before)
  assert.deepEqual([...world.up], [unitName('app', first.version)])
  // What the failed version held is gone: its unit, its worktree and its copy of the values.
  assert.deepEqual(calls('stop'), [[unitName('app', failed.version), first.version]])
  assert.deepEqual([...world.trees.values()], [A])
  assert.equal(existsSync(store.copyFile('app', failed.version)), false)
  const record = await live.buildRecord('app', failed.version)
  assert.equal(record.ok, false)
  assert.ok(record.output.endsWith(`key=${MASK}\nfailed\n`) && !record.output.includes(SECRET))
  assert.ok(Buffer.byteLength(record.output) <= LIVE.recordBytes && record.output.startsWith('xxx'))
  let state = await live.state('app')
  assert.deepEqual([state.state, state.running, state.commit.id], ['failed', true, A])
  assert.deepEqual(state.lastBuild, { version: failed.version, commit: B, ok: false, reason: 'The build ended with exit status 2.', at: record.at })

  // A version that is built and never answers waits LIVE.answerMs and no longer.
  world.build = async () => ({ ok: true, code: 0, result: 'success', output: 'built\n' })
  world.answers = async () => false
  const started = world.time
  const silent = await publish()
  assert.equal(silent.ok, false)
  assert.match(silent.reason, /did not answer on its port within 60 seconds/)
  assert.ok(world.time - started >= LIVE.answerMs && world.time - started < LIVE.answerMs + 2000)
  assert.equal(readFileSync(path.join(base, 'live/app/record.json'), 'utf8'), before)
  assert.deepEqual([...world.up], [unitName('app', first.version)])
  assert.deepEqual([...world.trees.values()], [A])
  assert.equal((await live.buildRecord('app', silent.version)).output, 'built\n')
  assert.equal(await live.buildRecord('app', failed.version), null)

  // A unit that keeps ending fails at once, and a start that systemd refuses tells its reason masked.
  world.answers = async () => { for (const name of world.up) world.keepsEnding.add(name); return false }
  assert.match((await publish()).reason, /kept ending/)
  world.keepsEnding.clear()
  world.start = async () => ({ ok: false, reason: `systemd-run failed: bad ${SECRET}` })
  assert.equal((await publish()).reason, `systemd-run failed: bad ${MASK}`)
  assert.deepEqual([...world.up], [unitName('app', first.version)])

  // The next version that takes over ends the failure.
  world.start = async () => ({ ok: true })
  world.answers = async () => true
  const third = await publish()
  state = await live.state('app')
  assert.deepEqual([state.state, state.lastBuild.version, state.lastBuild.ok], ['running', third.version, true])
})

test('a named commit is published instead of the tip, and refused when it is not on the release branch', async t => {
  const { store, world, publish } = await machine(t, { tips: { remote: A, local: A }, onBranch: new Set([A, B]) })
  const named = await publish({ commit: B })
  assert.deepEqual([named.ok, named.commit, store.read('app').versions[0].commit], [true, B, B])
  assert.ok(world.git.includes(`merge-base --is-ancestor ${B} ${A}`))
  const before = JSON.stringify(store.read('app'))
  const off = await publish({ commit: C })
  assert.deepEqual(off, { ok: false, refused: true, reason: `The commit ${C.slice(0, 12)} is not on the release branch main.` })
  for (const bad of ['main', '--all', '', 7, hash('d')]) assert.equal((await publish({ commit: bad })).refused, true)
  assert.equal(JSON.stringify(store.read('app')), before)
  assert.equal(world.trees.size, 1)
  // The tip of a remote that does not answer is unknown, and its address is not told.
  world.offline = true
  assert.deepEqual(await publish(), { ok: false, refused: true, reason: 'The release branch main could not be fetched from origin.' })
})

test('the commands of a request are kept once its version took over, and a project without both publishes nothing', async t => {
  const { store, world, publish, calls } = await machine(t, { prepare: ({ store }) => store.write('app', { ...store.read('app'), build: null, serve: null }) })
  assert.match((await publish()).reason, /no build and serve command yet/)
  world.build = async () => ({ ok: false, reason: 'The build ended with exit status 1.', output: '' })
  const commands = { build: 'make', serve: './serve' }
  assert.equal((await publish({ commands })).ok, false)
  assert.deepEqual([store.read('app').build, store.read('app').serve], [null, null])
  world.build = async () => ({ ok: true, output: '' })
  assert.equal((await publish({ commands })).ok, true)
  assert.deepEqual([store.read('app').build, store.read('app').serve], ['make', './serve'])
  assert.deepEqual([calls('build').at(-1)[0].command, calls('start').at(-1)[0].command], ['make', './serve'])
})

test('a second change of a product is refused while a publishing runs', async t => {
  const { world, live, publish } = await machine(t)
  let built
  const building = new Promise(resolve => { built = resolve }), steps = []
  world.build = () => building
  const first = publish({ onStep: step => steps.push(step.step) })
  await new Promise(resolve => setImmediate(resolve))
  const state = await live.state('app')
  assert.deepEqual([state.state, state.publishing], ['publishing', { step: 'build', commit: A }])
  const refusal = { ok: false, refused: true, reason: 'The product is being published now. Try again when that has ended.' }
  assert.deepEqual(await publish(), refusal)
  assert.deepEqual(await live.stop('app'), refusal)
  built({ ok: true, output: '' })
  assert.equal((await first).ok, true)
  assert.deepEqual(steps, ['build', 'start'])
  assert.equal((await publish()).ok, true)
})

test('versions beyond the kept ones lose what they held, and a kept one takes over again without a build', async t => {
  const { store, world, live, publish, calls } = await machine(t)
  const made = []
  for (let n = 0; n <= LIVE.keep; n += 1) made.push((await publish()).version)
  const [oldest, second] = made, newest = made.at(-1)
  assert.deepEqual(store.read('app').versions.map(version => version.id), made.slice(1))
  assert.equal(world.trees.has(path.join(TREES, `live-${oldest}`)), false)
  assert.equal(world.trees.size, LIVE.keep)
  assert.equal(existsSync(store.copyFile('app', oldest)), false)
  assert.equal(await live.buildRecord('app', oldest), null)
  assert.equal((await live.buildRecord('app', second)).ok, true)

  const builds = calls('build').length, copy = readFileSync(store.copyFile('app', second), 'utf8')
  store.setValue('app', 'API_KEY', 'changed-since')
  world.answers = async () => store.read('app').published === newest
  const back = await live.returnTo('app', second)
  assert.deepEqual(back, { ok: true, version: second, commit: A })
  assert.equal(calls('build').length, builds)
  const { port, command, envFile } = calls('start').at(-1)[0]
  assert.deepEqual([port, command, envFile], [world.nextPort - 1, 'npm start', store.copyFile('app', second)])
  assert.equal(readFileSync(envFile, 'utf8'), copy)
  assert.deepEqual(calls('stop').at(-1), [unitName('app', newest), second])
  const record = store.read('app')
  assert.deepEqual([record.published, record.versions.at(-1).id, record.versions.at(-1).port, record.versions.length], [second, second, port, LIVE.keep])
  assert.deepEqual([...world.up], [unitName('app', second)])

  // One that does not answer leaves the published one, and its worktree stays for another try.
  world.answers = async () => false
  assert.equal((await live.returnTo('app', newest)).ok, false)
  assert.deepEqual([store.read('app').published, [...world.up]], [second, [unitName('app', second)]])
  assert.equal(world.trees.size, LIVE.keep)
  assert.equal((await live.returnTo('app', second)).refused, true)
  assert.equal((await live.returnTo('app', oldest)).refused, true)
})

test('stop sets the stopped flag and stops the unit, and start clears it and starts the published version', async t => {
  const { store, world, live, publish, calls } = await machine(t)
  assert.deepEqual(await live.stop('app'), { ok: false, refused: true, reason: 'Nothing is published yet.' })
  const { version } = await publish()
  assert.deepEqual(await live.stop('app'), { ok: true })
  assert.deepEqual([store.read('app').stopped, [...world.up]], [true, []])
  assert.equal((await live.state('app')).state, 'stopped')
  assert.deepEqual(await live.start('app'), { ok: true })
  assert.deepEqual([store.read('app').stopped, [...world.up]], [false, [unitName('app', version)]])
  const { port, cwd, command, envFile } = calls('start').at(-1)[0]
  assert.deepEqual([port, cwd, command, envFile], [4700, path.join(TREES, `live-${version}`), 'npm start', store.copyFile('app', version)])
  // A product that is up is not started twice, and a new version of a stopped one runs.
  assert.deepEqual(await live.start('app'), { ok: true })
  assert.equal(calls('start').length, 2)
  await live.stop('app')
  await publish()
  assert.equal(store.read('app').stopped, false)
})

test('at its creation the service starts what is published and not up, and stops every unit no record publishes', async t => {
  const version = (id, port) => ({ id, commit: A, worktree: `${TREES}/live-${id}`, port, serve: `serve ${id}` })
  const record = (published, stopped = false) => ({ build: 'b', serve: 'serve the next', versions: [version('v1', 4801), version('v2', 4802)], published, stopped, hosts: [] })
  const services = { projects: { find: async id => ({ id, name: id, root: ROOT }) } }
  const { store, world, calls } = await machine(t, { services, prepare: ({ store, world }) => {
    store.write('down', record('v2'))
    store.write('up', record('v2'))
    store.write('halted', record('v2', true))
    store.write('app', { ...store.read('app'), versions: [version('v1', 4803)], published: null })
    for (const name of [unitName('down', 'v1'), unitName('up', 'v2'), unitName('halted', 'v2'), unitName('app', 'v1'), unitName('down', 'v3', { build: true }), unitName('gone', 'v9')]) world.up.add(name)
  } })
  assert.deepEqual(calls('start'), [[{ project: 'down', version: 'v2', cwd: `${TREES}/live-v2`, port: 4802, command: 'serve v2', envFile: store.copyFile('down', 'v2'), dataDir: DATA }]])
  assert.deepEqual([...world.up].sort(), [unitName('down', 'v2'), unitName('up', 'v2')])
  assert.deepEqual(calls('stop').map(([name]) => name).sort(), [unitName('app', 'v1'), unitName('down', 'v3', { build: true }), unitName('down', 'v1'), unitName('gone', 'v9'), unitName('halted', 'v2')].sort())
})

test('every way to a start makes the data folder first, and one that cannot be made keeps the running version', async t => {
  const order = []
  const { world, live, publish, calls, store } = await machine(t)
  world.as = async argv => { order.push(argv[0]); return { code: 0 } }
  world.start = async () => { order.push('unit'); return { ok: true } }
  const first = await publish(), second = await publish()
  await live.returnTo('app', first.version)
  await live.stop('app')
  await live.start('app')
  assert.deepEqual(order, Array(4).fill(['install', 'unit']).flat())
  assert.deepEqual(world.ran[0], ['install', '-d', '-m', '0700', '--', DATA])
  assert.deepEqual(calls('start').map(([request]) => request.dataDir), Array(4).fill(DATA))
  // The record holds no path of it: it is computed each time.
  assert.equal(JSON.stringify(store.read('app')).includes('live-data'), false)

  world.as = async () => ({ code: 1, stderr: 'install: cannot create directory: Permission denied\n' })
  const reason = 'The data folder of the product could not be made: install: cannot create directory: Permission denied'
  const failed = await publish()
  assert.deepEqual([failed.ok, failed.reason], [false, reason])
  assert.deepEqual(await live.returnTo('app', second.version), { ok: false, reason, version: second.version, commit: A })
  assert.equal(calls('start').length, 4)
  assert.equal(store.read('app').published, first.version)
  assert.deepEqual([...world.up], [unitName('app', first.version)])
})

test('the removal of a project says where its data folder stayed, and vibe prune leaves the folder', async t => {
  const { world, live } = await machine(t)
  assert.deepEqual(await live.remove('app'), { ok: true })
  assert.deepEqual([world.ran, world.logged.length], [[['test', '-d', DATA]], 1])
  assert.ok(world.logged[0].includes(DATA))

  const bare = await machine(t, { as: async () => ({ code: 1 }) })
  assert.deepEqual(await bare.live.remove('app'), { ok: true })
  assert.deepEqual(bare.world.logged, [])

  // Far older than any record that pruning drops.
  const runtime = path.join(bare.base, 'runtime'), kept = path.join(runtime, 'live-data', 'logs', 'old.log'), at = new Date(0)
  mkdirSync(path.dirname(kept), { recursive: true })
  writeFileSync(kept, 'stored')
  utimesSync(kept, at, at)
  assert.equal((await pruneRecords({ runtime })).removed, 0)
  assert.equal(readFileSync(kept, 'utf8'), 'stored')
})

test('a server without the second user hosts nothing and says so', async t => {
  for (const projectAccess of [async () => null, async () => { throw new Error('No project session starts.') }]) {
    const { world, live, publish } = await machine(t, { projectAccess, prepare: ({ store, world }) => {
      store.write('app', { ...store.read('app'), versions: [{ id: 'v1', commit: A, worktree: `${TREES}/live-v1`, port: 4801, serve: 'npm start' }], published: 'v1' })
      world.up.add(unitName('other', 'v1'))
    } })
    assert.equal(live.hosting, false)
    const state = await live.state('app')
    assert.deepEqual([state.hosting, state.state, state.commit], [false, 'not set up', null])
    assert.match(state.reason, /hosts nothing/)
    for (const answer of [await publish(), await live.start('app'), await live.stop('app'), await live.returnTo('app', 'v1')]) {
      assert.deepEqual(answer, { ok: false, refused: true, reason: state.reason })
    }
    // A removal says what stays. A project with nothing saved has nothing to remove.
    assert.deepEqual(await live.remove('app'), { ok: false, refused: true, reason: `What the hosted product saved was not removed. ${state.reason}` })
    assert.deepEqual(await live.remove('other'), { ok: true })
    assert.deepEqual([world.asked, world.git, [...world.up]], [[], [], [unitName('other', 'v1')]])
  }
  // The same with the store and the units of the server itself: nothing is written and nothing is run.
  const state = path.join(mkdtempSync(path.join(os.tmpdir(), 'gusta-live-')), 'state')
  t.after(() => rmSync(path.dirname(state), { recursive: true, force: true }))
  const bare = await create({ env: { XDG_STATE_HOME: state }, services: {}, clock: Date.now, deps: { projectAccess: async () => null } })
  assert.deepEqual([bare.hosting, (await bare.state('app')).hosting, (await bare.publish('app')).refused, existsSync(state)], [false, false, true, false])
})

test('the state of a project tells what the view shows and holds no value', async t => {
  const { store, world, live, publish } = await machine(t)
  assert.deepEqual(await live.state('app'), { hosting: true, state: 'not set up', running: false, addresses: [], commands: true, commit: null, ahead: null, versions: [], lastBuild: null, valuesNewer: false, neededEmpty: 0, keepsEnding: false, publishing: null, changing: null })
  world.build = async () => ({ ok: true, output: `token ${SECRET}\n` })
  const first = await publish(), unit = unitName('app', first.version)
  const version = { id: first.version, commit: A, subject: 'Subject of aaaa', committedAt: '2026-12-24T09:00:00+00:00', publishedAt: '2026-12-25T10:00:01.000Z' }
  assert.deepEqual(await live.state('app'), {
    hosting: true, state: 'running', running: true, addresses: [], commands: true,
    commit: { id: A, subject: version.subject, at: version.committedAt, publishedAt: version.publishedAt, version: first.version },
    ahead: 3, versions: [{ ...version, published: true }],
    lastBuild: { version: first.version, commit: A, ok: true, reason: null, at: version.publishedAt },
    valuesNewer: false, neededEmpty: 0, keepsEnding: false, publishing: null, changing: null,
  })
  assert.ok(world.git.includes(`rev-list --count ${A}..${A}`))
  store.setValue('app', 'API_KEY', 'another-secret-value')
  world.up.delete(unit)
  world.keepsEnding.add(unit)
  const state = await live.state('app')
  assert.deepEqual([state.state, state.running, state.valuesNewer, state.keepsEnding], ['failed', false, true, true])
  for (const text of [JSON.stringify(state), JSON.stringify(await live.buildRecord('app', first.version))]) {
    assert.equal(text.includes(SECRET) || text.includes('another-secret-value'), false)
  }
  assert.equal((await live.buildRecord('app', first.version)).output, `token ${MASK}\n`)

  // Removing a project takes its units, worktrees and folder.
  world.up.add(unit)
  assert.deepEqual(await live.remove('app'), { ok: true })
  assert.deepEqual([[...world.up], world.trees.size, store.projects()], [[], 0, []])
})

test('a kept version is started with its own serve command after the commands of the project changed', async t => {
  const { store, world, live, publish, calls, context } = await machine(t)
  const first = await publish()
  const second = await publish({ commands: { build: 'make', serve: './new-serve' } })
  const command = () => calls('start').at(-1)[0].command
  assert.equal(command(), './new-serve')
  assert.equal((await live.returnTo('app', first.version)).ok, true)
  assert.equal(command(), 'npm start')
  await live.stop('app')
  await live.start('app')
  assert.deepEqual([calls('start').length, command()], [4, 'npm start'])
  // A restart of the server that finds the unit gone.
  world.up.clear()
  await create(context)
  assert.deepEqual([calls('start').length, command(), [...world.up]], [5, 'npm start', [unitName('app', first.version)]])
  // The next publishing uses the newest commands.
  assert.deepEqual([store.read('app').build, store.read('app').serve], ['make', './new-serve'])
  assert.equal((await live.returnTo('app', second.version)).ok, true)
  assert.equal(command(), './new-serve')
})

test('a swap changes the version, the commands and the stopped flag in one write of the record', async t => {
  const { store, live, publish } = await machine(t)
  const first = await publish()
  await live.stop('app')
  const before = store.read('app'), written = [], { keep, write } = store
  store.write = (project, record) => { written.push('write'); write(project, record) }
  // The server ends right at the write of the swap: nothing of the new version is in the record.
  store.keep = () => { throw new Error('ended') }
  assert.equal((await publish({ commands: { build: 'make', serve: './serve' } })).ok, false)
  assert.deepEqual([store.read('app'), written], [before, []])
  store.keep = keep
  const second = await publish({ commands: { build: 'make', serve: './serve' } })
  const { build, serve, stopped, published, versions } = store.read('app')
  assert.deepEqual([build, serve, stopped, published, versions.map(({ id }) => id)], ['make', './serve', false, second.version, [first.version, second.version]])
  assert.deepEqual(written, [])
})

test('the count of commits ahead asks the remote, and is unknown when it does not answer', async t => {
  const { world, live, publish } = await machine(t)
  await publish()
  const fetches = () => world.git.filter(call => call.startsWith('fetch')).length
  // The publishing has just asked. Readers within a few seconds share one answer.
  assert.deepEqual([(await live.state('app')).ahead, fetches()], [3, 1])
  world.time += 20_000
  world.tips.remote = B
  const states = await Promise.all([live.state('app'), live.state('app')])
  assert.deepEqual([states.map(state => state.ahead), fetches()], [[3, 3], 2])
  assert.ok(world.git.includes(`rev-list --count ${A}..${B}`))
  world.time += 20_000
  world.offline = true
  const offline = await live.state('app')
  assert.deepEqual([offline.ahead, offline.state, (await live.state('app')).ahead, fetches()], [null, 'running', null, 3])
  world.offline = false
  world.time += 20_000
  assert.equal((await live.state('app')).ahead, 3)
})

test('every Git command runs as the project user from its first call, against a real repository and its remote', { skip: process.platform !== 'linux' }, async t => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-live-git-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const env = { PATH: process.env.PATH, HOME: base, GIT_CONFIG_NOSYSTEM: '1' }
  const own = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env, encoding: 'utf8' }).trim()
  const origin = path.join(base, 'origin.git'), root = path.join(base, 'app'), other = path.join(base, 'other')
  own(base, 'init', '--quiet', '--bare', '--initial-branch=main', origin)
  own(base, 'clone', '--quiet', origin, other)
  own(other, 'checkout', '--quiet', '-B', 'main')
  own(other, 'commit', '--quiet', '--allow-empty', '-m', 'First')
  own(other, 'push', '--quiet', 'origin', 'main')
  own(base, 'clone', '--quiet', origin, root)
  // Git that this process starts itself fails here, as the project user's folder must not be opened by the server.
  const { GIT_DIR } = process.env
  process.env.GIT_DIR = path.join(base, 'not-a-repository')
  t.after(() => { if (GIT_DIR === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = GIT_DIR })
  const asked = []
  const as = ([command, ...args]) => new Promise(resolve => {
    asked.push(args)
    execFile(command, args, { env }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
  })
  const { store, world, live, publish, calls } = await machine(t, { root, real: ['git', 'treeHome', 'dataDir'], projectAccess: async () => ({ as }) })
  const first = await publish()
  assert.deepEqual([first.ok, first.commit], [true, own(other, 'rev-parse', 'HEAD')])
  const [{ worktree, subject }] = store.read('app').versions
  assert.deepEqual([own(worktree, 'rev-parse', 'HEAD'), subject, path.dirname(path.dirname(worktree))], [first.commit, 'First', path.join(base, '.gusta-worktrees')])
  for (const command of ['fetch', 'rev-parse', 'show', 'worktree']) assert.ok(asked.some(args => args.includes(command)), command)
  // The data folder is in the project's runtime folder, closed to others, and one found open is closed again.
  const data = path.join(root, '.git', 'gusta', 'v1', 'live-data')
  assert.deepEqual([calls('start').at(-1)[0].dataDir, statSync(data).mode & 0o777], [data, 0o700])
  writeFileSync(path.join(data, 'kept'), 'stored')
  chmodSync(data, 0o755)
  await live.stop('app')
  assert.deepEqual(await live.start('app'), { ok: true })
  assert.deepEqual([statSync(data).mode & 0o777, readFileSync(path.join(data, 'kept'), 'utf8')], [0o700, 'stored'])
  // A remote that does not answer has a limit that the project user's own process keeps.
  assert.ok(asked.find(args => args.includes('fetch')).includes('timeout'))
  assert.equal((await live.state('app')).ahead, 0)

  // Another clone moves the release branch.
  own(other, 'commit', '--quiet', '--allow-empty', '-m', 'Second')
  own(other, 'push', '--quiet', 'origin', 'main')
  world.time += 20_000
  assert.equal((await live.state('app')).ahead, 1)
  rmSync(origin, { recursive: true })
  world.time += 20_000
  assert.equal((await live.state('app')).ahead, null)
  assert.deepEqual(await publish({ commit: 'f'.repeat(40) }), { ok: false, refused: true, reason: 'The release branch main could not be fetched from origin.' })
})

// Calls the routes as the server does: the value answered, or the refusal with its status.
// The routes of a project session, as the server calls them with the project of the token.
function channel(context, live) {
  const table = routes(context, live).filter(route => route.project)
  return async (method, route, body) => {
    try { return await table.find(entry => entry.method === method && entry.path === route).handler({ project: 'app', body, query: new URLSearchParams() }) }
    catch (error) { return { status: error.statusCode, error: error.message } }
  }
}
const named = (name, more = {}) => ({ name, needed: true, open: false, about: `What ${name} is`, form: '', without: '', ...more })

test('the server reads the folder chosen for the data from the service, also a secret one', async t => {
  const { store, live } = await machine(t)
  store.setValue('app', 'DATA_DIR', '/var/tea')
  assert.deepEqual(live.chosenData('app'), { path: '/var/tea', open: false })
})

test('the values a project session names are answered with their state, the named ones first, and never with a value', async t => {
  const { store, live, publish, context, events } = await machine(t)
  const call = caller(context, live), put = body => channel(context, live)('PUT', CONTRACT.projectRoutes.liveValues, body)
  store.setValue('app', 'ZED', 'zed-secret')
  store.setValue('app', 'ADDED', 'added-secret')
  const list = [named('STRIPE_KEY', { form: 'sk_live_…', without: 'No payment is taken.' }), named('ZED', { needed: false }), named('MAIL_FROM'), named('API_KEY')]
  const asked = (entry, saved) => ({ name: entry.name, saved, asked: true, needed: entry.needed, open: false, about: entry.about, form: entry.form, without: entry.without })
  const values = [asked(list[0], false), asked(list[1], true), asked(list[2], false), asked(list[3], true), { name: 'ADDED', saved: true, asked: false, open: false }]
  assert.deepEqual(await put({ values: list }), { values, neededEmpty: 2 })
  assert.deepEqual(await call('liveValues'), { names: ['ADDED', 'API_KEY', 'ZED'], values })
  const read = await channel(context, live)('GET', CONTRACT.projectRoutes.live)
  assert.deepEqual([read.values, read.neededEmpty, read.valueNames, (await live.state('app')).neededEmpty], [values, 2, ['ADDED', 'API_KEY', 'ZED'], 2])
  // A changed list is told on the room's stream, and the same list again is not.
  assert.deepEqual(events, [{ stream: 'room:app', kind: 'live', data: { change: 'values' } }])
  await put({ values: list })
  assert.equal(events.length, 1)

  // The owner enters one: the count falls, and the list itself is as it was.
  assert.deepEqual(await call('setLiveValue', { body: { name: 'MAIL_FROM', value: 'shop@example.com' } }), { names: ['ADDED', 'API_KEY', 'MAIL_FROM', 'ZED'] })
  assert.deepEqual([(await call('liveValues')).values[2], (await live.state('app')).neededEmpty], [asked(list[2], true), 1])

  // A newer list replaces it whole. A saved name that left stays as not asked, and one without a value is gone.
  const next = [named('MAIL_FROM', { needed: false, about: `Sender, not ${SECRET} or zed-secret` })]
  assert.deepEqual(await put({ values: next }), { neededEmpty: 0, values: [
    { ...asked(next[0], true), about: `Sender, not ${MASK} or ${MASK}` },
    ...['ADDED', 'API_KEY', 'ZED'].map(name => ({ name, saved: true, asked: false, open: false })),
  ] })
  assert.equal(events.length, 3)
  // No list removed or changed a saved value: the copy of the next version holds each as the owner saved it.
  const { version } = await publish()
  assert.equal(readFileSync(store.copyFile('app', version), 'utf8'), `ADDED="added-secret"\nAPI_KEY="${SECRET}"\nMAIL_FROM="shop@example.com"\nZED="zed-secret"\n`)

  // A refused list says why, keeps the earlier one and tells nothing.
  const before = events.length
  for (const [body, reason] of [[{ values: [named('A'), named('A')] }, /named twice/], [{ values: [named('a-b')] }, /letters, digits/], [{}, /are a list/], [undefined, /are a list/],
    [{ values: [{ ...named('A'), value: 'x' }, named('B', { about: 'y'.repeat(LIVE.namedTextChars + 1) })] }, /longer than/]]) {
    const answer = await put(body)
    assert.ok(answer.status === 400 && reason.test(answer.error), answer.error)
  }
  assert.deepEqual([store.needs('app'), events.length], [next, before])
  // A field that is no part of an entry is not kept, so a session's text of a value has no place.
  await put({ values: [{ ...named('A'), value: 'typed-by-a-session' }] })
  const told = JSON.stringify([await call('liveValues'), await channel(context, live)('GET', CONTRACT.projectRoutes.live), events, store.needs('app')])
  for (const value of [SECRET, 'zed-secret', 'added-secret', 'shop@example.com', 'typed-by-a-session']) assert.equal(told.includes(value), false, value)

  // An external session reaches no route of the values, as none of Live but the cards.
  const external = { projects: ['app'], lobby: true }
  for (const name of ['liveValues', 'setLiveValue', 'removeLiveValue', 'live']) {
    const { method, path: route } = CONTRACT.routes[name]
    assert.equal(allowRoute(method, route.replace(':id', 'app').replace(':name', 'API_KEY'), external), null, name)
  }
  assert.equal(allowRoute('PUT', CONTRACT.projectRoutes.liveValues, external), null)
})

test('a publishing with a needed value still empty is not refused, and a server that hosts nothing takes no list', async t => {
  const { live, publish, context } = await machine(t)
  await channel(context, live)('PUT', CONTRACT.projectRoutes.liveValues, { values: [named('STRIPE_KEY'), named('OPTIONAL', { needed: false })] })
  assert.equal((await live.state('app')).neededEmpty, 1)
  assert.equal((await publish()).ok, true)
  const state = await live.state('app')
  assert.deepEqual([state.state, state.neededEmpty], ['running', 1])

  const bare = await machine(t, { projectAccess: async () => null })
  const refused = await channel(bare.context, bare.live)('PUT', CONTRACT.projectRoutes.liveValues, { values: [named('A')] })
  assert.deepEqual([refused.status, bare.store.needs('app'), (await bare.live.state('app')).neededEmpty], [409, [], 0])
})

function caller(context, live) {
  // The route of the project channel is tried in test/web-project-channel.test.mjs.
  const table = routes(context, live).filter(route => !route.project)
  assert.deepEqual(table.map(({ method, path }) => `${method} ${path}`).sort(),
    Object.values(CONTRACT.routes).filter(({ path }) => path.startsWith('/api/rooms/:id/live')).map(({ method, path }) => `${method} ${path}`).sort())
  return async (name, { body, ...params } = {}) => {
    const { method, path } = CONTRACT.routes[name]
    try { return await table.find(route => route.method === method && route.path === path).handler({ params: { id: 'app', ...params }, body }) }
    catch (error) { return { status: error.statusCode, error: error.message } }
  }
}
// Until the publishing that a route began has ended.
async function settled(live) {
  while ((await live.state('app')).publishing) await new Promise(resolve => setImmediate(resolve))
}
const changes = events => events.map(({ data }) => data.step ? `${data.change} ${data.step}` : data.change)

test('a saved value that a JSON log line escapes is masked in the kept build record and in the output', async t => {
  const { base, store, world, live, publish } = await machine(t)
  const value = 'tok "9\\z"', log = secret => `${JSON.stringify({ level: 'info', token: secret })}\n`
  store.setValue('app', 'TOKEN', value)
  world.build = async () => ({ ok: true, output: log(value) })
  const { version } = await publish()
  assert.equal(JSON.parse(readFileSync(path.join(base, 'live/app/build', `${version}.json`), 'utf8')).output, log(MASK))
  assert.equal((await live.buildRecord('app', version)).output, log(MASK))
  // A value saved after the build is masked when the record is read.
  world.build = async () => ({ ok: false, reason: 'bad', output: log('la"ter') })
  const failed = await publish()
  store.setValue('app', 'LATER', 'la"ter')
  assert.equal((await live.buildRecord('app', failed.version)).output, log(MASK))
  const file = path.join(store.folder('app'), 'output', `${version}.log`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `ready\n${log(value)}`)
  assert.deepEqual(await live.output('app'), { version, lines: ['ready', log(MASK).trimEnd()] })
})

test('a saved value in a JSON message that a logger wraps in JSON again is masked in the kept build record and in the output', async t => {
  const { base, store, world, live, publish } = await machine(t)
  const value = 'tok "9\\z"', log = secret => `${JSON.stringify({ level: 'info', msg: JSON.stringify({ token: secret }) })}\n`
  store.setValue('app', 'TOKEN', value)
  world.build = async () => ({ ok: true, output: log(value) })
  const { version } = await publish()
  assert.equal(JSON.parse(readFileSync(path.join(base, 'live/app/build', `${version}.json`), 'utf8')).output, log(MASK))
  assert.equal((await live.buildRecord('app', version)).output, log(MASK))
  const file = path.join(store.folder('app'), 'output', `${version}.log`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, log(value))
  assert.deepEqual(await live.output('app'), { version, lines: [log(MASK).trimEnd()] })
})

test('a commit subject that holds a saved value comes masked in the state, a replaced value of a kept version included', async t => {
  const { store, world, live, publish, context } = await machine(t, { subject: `Use ${SECRET} here` })
  const first = await publish()
  store.setValue('app', 'API_KEY', 'second-value')
  Object.assign(world, { subject: 'Now second-value', tips: { remote: B, local: B } })
  await publish()
  const subjects = ({ commit, versions }) => [commit.subject, ...versions.map(version => version.subject)]
  assert.deepEqual(subjects(await live.state('app')), [`Now ${MASK}`, `Use ${MASK} here`, `Now ${MASK}`])
  // The changes answer the same state.
  const call = caller(context, live)
  for (const [name, params] of [['stopLive'], ['startLive'], ['returnLive', { version: first.version }], ['publishLive']]) {
    const text = JSON.stringify(await call(name, params))
    assert.ok(text.includes(MASK), name)
    assert.equal(text.includes(SECRET) || text.includes('second-value'), false, name)
  }
  await settled(live)
})

test('no route and no event gives a saved value, and the build record and the output come masked', async t => {
  const { store, world, live, context, events } = await machine(t)
  const call = caller(context, live), answers = []
  const ask = async (...args) => { const answer = await call(...args); answers.push(answer); return answer }
  assert.deepEqual(await ask('setLiveValue', { body: { name: 'TOKEN', value: 'tok "9\\z"' } }), { names: ['API_KEY', 'TOKEN'] })
  assert.deepEqual(await ask('liveValues'), { names: ['API_KEY', 'TOKEN'], values: ['API_KEY', 'TOKEN'].map(name => ({ name, saved: true, asked: false, open: false })) })
  for (const body of [undefined, { name: SECRET, value: 'x' }, { name: 'A', value: `${SECRET}\n` }, { name: 'A' }]) assert.equal((await ask('setLiveValue', { body })).status, 400)
  assert.deepEqual(await ask('liveOutput'), { version: null, lines: [] })

  world.build = async () => ({ ok: true, output: `key=${SECRET}\n` })
  assert.equal((await ask('publishLive')).hosting, true)
  await settled(live)
  const { commit: { version } } = await ask('live')
  assert.equal((await ask('liveBuild', { version })).output, `key=${MASK}\n`)
  const file = path.join(store.folder('app'), 'output', `${version}.log`)
  assert.deepEqual(await ask('liveOutput'), { version, lines: [] })
  mkdirSync(path.dirname(file), { recursive: true })
  // The last line is still being written, and half a value has no mask.
  writeFileSync(file, `${'old\n'.repeat(300)}with ${SECRET}\n\nand tok "9\\z"\nhalf ${SECRET.slice(0, -1)}`)
  const { lines } = await ask('liveOutput')
  assert.deepEqual([lines.length, lines.slice(-4)], [200, ['old', `with ${MASK}`, '', `and ${MASK}`]])

  // A reason that quotes a value the owner replaced during the build.
  world.build = async () => { store.setValue('app', 'API_KEY', 'replaced'); return { ok: false, reason: `bad ${SECRET}`, output: SECRET } }
  world.time += 1000
  await ask('publishLive')
  await settled(live)
  const { lastBuild } = await ask('live')
  assert.deepEqual([lastBuild.ok, lastBuild.reason, events.at(-1).data.reason], [false, `bad ${MASK}`, `bad ${MASK}`])
  await ask('liveBuild', { version: lastBuild.version })
  for (const name of ['stopLive', 'startLive']) assert.equal((await ask(name)).hosting, true)
  assert.equal((await ask('returnLive', { version })).status, 409)
  assert.deepEqual(await ask('removeLiveValue', { name: 'TOKEN' }), { names: ['API_KEY'] })
  assert.equal((await ask('removeLiveValue', { name: 'TOKEN' })).status, 404)
  assert.equal((await ask('liveBuild', { version: '../values' })).status, 404)
  const told = JSON.stringify([answers, events])
  for (const value of [SECRET, 'replaced', 'tok "9\\z"', JSON.stringify('tok "9\\z"').slice(1, -1)]) assert.equal(told.includes(value), false, value)
  for (const name of Object.keys(CONTRACT.routes).filter(name => CONTRACT.routes[name].path.startsWith('/api/rooms/:id/live'))) {
    assert.deepEqual(await call(name, { id: 'other', version, name: 'API_KEY', body: { name: 'A', value: 'b' } }), { status: 404, error: 'The server has no project of that id.' }, name)
  }
  assert.deepEqual(store.names('app'), ['API_KEY'])
})

test('a publishing answers once its build begins, and its events tell each step and the end', async t => {
  const { world, live, context, events } = await machine(t)
  const call = caller(context, live)
  let built
  world.build = () => new Promise(resolve => { built = resolve })
  const begun = await call('publishLive')
  assert.deepEqual([begun.state, begun.publishing], ['publishing', { step: 'build', commit: A }])
  assert.deepEqual(changes(events), ['publishing prepare', 'publishing build'])
  assert.deepEqual(await call('stopLive'), { status: 409, error: 'The product is being published now. Try again when that has ended.' })
  built({ ok: true, output: '' })
  await settled(live)
  const { version } = (await call('live')).commit
  assert.deepEqual(changes(events), ['publishing prepare', 'publishing build', 'publishing start', 'published'])
  assert.deepEqual(events.at(-1), { stream: 'room:app', kind: 'live', data: { change: 'published', version, commit: A } })

  // Refused before the build: the press gets the reason.
  events.length = 0
  world.offline = true
  assert.deepEqual(await call('publishLive'), { status: 409, error: 'The release branch main could not be fetched from origin.' })
  assert.deepEqual(changes(events), ['publishing prepare', 'refused'])
  world.offline = false

  events.length = 0
  world.time += 1000
  world.build = async () => ({ ok: true, output: '' })
  await call('publishLive')
  await settled(live)
  events.length = 0
  assert.equal((await call('returnLive', { version })).commit.version, version)
  assert.deepEqual(changes(events), ['publishing prepare', 'publishing start', 'published'])
  world.answers = async () => false
  const newest = (await call('live')).versions.find(kept => !kept.published).id
  assert.equal((await call('returnLive', { version: newest })).status, 424)
  assert.equal(events.at(-1).data.change, 'failed')
  for (const { data } of events) assert.ok(CONTRACT.liveChanges.includes(data.change) && (!data.step || CONTRACT.liveSteps.includes(data.step)))
})

test('a product counts as stopped only after its stop succeeded', async t => {
  const { store, world, live, publish, context, events } = await machine(t)
  const call = caller(context, live)
  const { version } = await publish(), unit = unitName('app', version)
  const told = async () => { const { state, running, changing } = await live.state('app'); return [state, running, changing] }
  let during
  // The record says it first, for a restart in between.
  world.stop = async () => {
    during = [store.read('app').stopped, await told()]
    world.up.delete(unit)
    during.push(await told())
    world.up.add(unit)
    return { ok: false, reason: `systemctl stop failed: ${SECRET}` }
  }
  assert.deepEqual(await call('stopLive'), { status: 424, error: `systemctl stop failed: ${MASK}` })
  assert.deepEqual(during, [true, ['running', true, 'stop'], ['running', false, 'stop']])
  assert.deepEqual([store.read('app').stopped, await told()], [false, ['running', true, null]])
  assert.equal(events.at(-1).data.change, 'stop-failed')
  world.stop = async () => { throw new Error('no systemctl') }
  assert.equal((await call('stopLive')).status, 424)
  assert.deepEqual(await told(), ['running', true, null])

  world.stop = async () => ({ ok: true })
  assert.equal((await call('stopLive')).state, 'stopped')
  world.start = async () => { during = await told(); return { ok: false, reason: 'No room.' } }
  assert.equal((await call('startLive')).status, 424)
  assert.deepEqual([during, await told()], [['stopped', false, 'start'], ['failed', false, null]])
})

test('stop, start and a unit that keeps ending are told, the last one once', async t => {
  const { world, live, publish, context, events } = await machine(t)
  const call = caller(context, live)
  assert.equal((await call('stopLive')).status, 409)
  assert.deepEqual(events, [])
  const { version } = await publish(), unit = unitName('app', version)
  events.length = 0
  assert.equal((await call('stopLive')).state, 'stopped')
  await world.watch()
  assert.equal((await call('startLive')).state, 'running')
  assert.deepEqual(changes(events), ['stopped', 'started'])

  events.length = 0
  await world.watch()
  world.up.delete(unit)
  world.keepsEnding.add(unit)
  await world.watch()
  await world.watch()
  assert.deepEqual(events.map(({ data }) => [data.change, data.version]), [['keeps-ending', version]])
  // The owner starts it again, and it ends as before.
  await call('startLive')
  await world.watch()
  assert.deepEqual(changes(events), ['keeps-ending', 'started', 'keeps-ending'])
  world.up.clear()
  world.start = async () => ({ ok: false, reason: 'systemd-run failed' })
  assert.deepEqual(await call('startLive'), { status: 424, error: 'systemd-run failed' })
  assert.deepEqual(events.at(-1).data, { change: 'start-failed', reason: 'systemd-run failed' })
  live.dispose()
  assert.equal(world.watch, null)
})

test('a product is found by its label and host names while it is published, and keeps its label', async t => {
  const { store, world, live, publish, context } = await machine(t)
  const routed = async asked => { const { holds, ...found } = await live.route(asked) ?? {}; return found.project && found }
  const projects = [{ id: 'app', name: 'My App', root: ROOT }, { id: 'two', name: 'my-app', root: ROOT }]
  context.services.projects = { find: async id => projects.find(project => project.id === id), list: async () => projects }
  context.services.previews = { productAddress: label => world.noBase ? null : `https://${label}.preview.example.com` }
  const label = 'live--my-app'
  assert.deepEqual(await live.route({ label }), { project: 'app', stopped: false })
  assert.equal(await live.route({ label: 'live--other' }), undefined)
  assert.deepEqual((await live.state('app')).addresses, [])

  // The version that starts holds its port before the record names it.
  world.answers = async port => { assert.ok(live.holdsPort(port)); return true }
  const first = await publish()
  store.write('app', { ...store.read('app'), hosts: ['shop.example.org'] })
  const found = { project: 'app', stopped: false, port: 4700 }
  assert.deepEqual([await routed({ label }), await routed({ host: 'shop.example.org' }), await routed({ host: 'example.org' })], [found, found, undefined])
  assert.deepEqual((await live.state('app')).addresses, [`https://${label}.preview.example.com`])
  world.noBase = true
  assert.deepEqual((await live.state('app')).addresses, [])

  // Another project whose name gives the same label gets the next one, and a new version keeps the first.
  store.write('two', { ...store.read('two'), build: 'b', serve: 's' })
  world.time += 1000
  assert.equal((await live.publish('two')).ok, true)
  assert.deepEqual([(await live.route({ label })).project, (await live.route({ label: `${label}-2` })).project], ['app', 'two'])
  world.tips.remote = B
  await publish()
  assert.deepEqual(await routed({ label }), { ...found, port: 4702 })
  assert.deepEqual([4700, 4701, 4702].map(live.holdsPort), [false, true, true])
  await live.returnTo('app', first.version)
  assert.equal((await live.route({ label })).port, 4703)

  await live.stop('app')
  assert.deepEqual(await live.route({ label }), { project: 'app', stopped: true })
  assert.ok(live.holdsPort(4703))
  // A damaged record of another project closes nothing.
  writeFileSync(path.join(store.folder('two'), 'record.json'), 'x')
  assert.equal((await live.route({ host: 'shop.example.org' })).project, 'app')
})

test('a connection to a product is told to be its own only while its unit holds it', async t => {
  const { store, world, live, publish } = await machine(t)
  const first = await publish(), unit = unitName('app', first.version), asked = { label: 'live--app' }
  store.write('app', { ...store.read('app'), hosts: ['shop.example.org'] })
  const checks = []
  world.holds = (...asked) => { checks.push(asked); return { ok: true, held: world.up.has(unit) } }
  const routes = [await live.route(asked), await live.route({ host: 'shop.example.org' })]
  // Finding the product checks nothing yet: only an open connection can be told to be the product's.
  assert.deepEqual([routes.map(({ port }) => port), checks], [[4700, 4700], []])
  assert.equal(await routes[0].holds(50001), true)
  // The unit was given up after too many starts, and another program answers on the port it left.
  world.up.delete(unit)
  world.keepsEnding.add(unit)
  for (const route of routes) assert.equal(await route.holds(50002), false)
  assert.deepEqual(checks, [[unit, 4700, 50001], [unit, 4700, 50002], [unit, 4700, 50002]])
  // It is reached again once its own unit is back.
  world.up.add(unit)
  assert.equal(await routes[0].holds(50003), true)
  // A connection that cannot be checked is not used either, which is told once.
  const told = [], hear = warning => told.push(warning.message)
  process.on('warning', hear)
  t.after(() => process.off('warning', hear))
  world.holds = () => ({ ok: false, reason: 'spawn ss ENOENT' })
  for (const route of routes) assert.equal(await route.holds(50004), false)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(told.filter(text => text.includes('spawn ss ENOENT')).length, 1)
})

test('a version does not take over while something else answers on its port', async t => {
  const { store, world, publish } = await machine(t)
  const first = await publish()
  world.holds = () => ({ ok: true, held: false })
  const foreign = await publish()
  assert.deepEqual([foreign.ok, foreign.reason], [false, 'What answers on the port of the product is not its own process.'])
  world.holds = () => ({ ok: false, reason: 'spawn ss ENOENT' })
  assert.equal((await publish()).reason, 'spawn ss ENOENT')
  assert.equal(store.read('app').published, first.version)
  assert.deepEqual([...world.up], [unitName('app', first.version)])
})

// The parts of the host names that a removal reaches. `world.parts` holds what they were asked to remove.
function hostParts({ connected = true, fail = {} } = {}) {
  const parts = []
  const part = (name, asked) => async options => {
    parts.push([name, ...asked(options)])
    return fail[name] ? { ok: false, reason: fail[name] } : { ok: true }
  }
  return {
    parts,
    services: connected ? { domain: { connection: async () => ({ base: 'preview.example.com', zone: { id: 'z1', name: 'example.com' }, token: 'token' }) } } : {},
    liveHosts: {
      networkInterfaces: () => ({ eth0: [{ address: '203.0.113.7' }] }), networkAddresses: async () => [], writtenAddresses: async () => ['203.0.113.7'],
      connectedSites: async () => ({ preview: { base: 'preview.example.com', port: 4400, tokenFile: '/state/token' } }),
      configure: part('configure', () => []),
      removeRecord: part('removeRecord', ({ host }) => [host]),
      dropCertificate: part('dropCertificate', ({ name }) => [name]),
    },
  }
}
const HOSTS = ['shop.example.com', 'www.example.com']
const withHosts = store => store.write('app', { ...store.read('app'), hosts: HOSTS,
  hostStates: Object.fromEntries(HOSTS.map(host => [host, { connected: true }])) })
const removed = (parts, name) => parts.filter(([part]) => part === name).map(([, host]) => host)

test('the connected host names of the owner come before the address under the preview base', async t => {
  const { services, liveHosts } = hostParts()
  services.previews = { productAddress: label => `https://${label}.preview.example.com` }
  const { store, live, publish } = await machine(t, { services, liveHosts })
  await publish()
  const base = (await live.state('app')).addresses
  assert.equal(base.length, 1)
  withHosts(store)
  assert.deepEqual((await live.state('app')).addresses, [...HOSTS.map(host => `https://${host}`), ...base])
})

test('removing a product takes its units, host names, worktrees, build records, saved values and record', async t => {
  const { parts, services, liveHosts } = hostParts()
  const { store, world, live, publish, calls } = await machine(t, { services, liveHosts })
  const first = await publish(), second = await publish()
  world.build = async () => ({ ok: false, reason: 'no', output: 'no\n' })
  await publish()
  withHosts(store)
  const folder = store.folder('app')
  const held = [path.join(folder, 'values.json'), store.copyFile('app', first.version), store.copyFile('app', second.version),
    path.join(folder, 'build', `${second.version}.json`), path.join(folder, 'build', 'failed.attempt.json'), path.join(folder, 'record.json')]
  assert.deepEqual(held.filter(file => !existsSync(file)), [])
  const trees = [...world.trees.keys()], stopped = calls('stop').length, asked = world.git.length
  assert.equal(trees.length, 2)

  assert.deepEqual(await live.remove('app'), { ok: true })
  assert.deepEqual(calls('stop').slice(stopped).map(([name]) => name), [unitName('app', second.version)])
  assert.deepEqual(removed(parts, 'removeRecord'), HOSTS)
  assert.deepEqual(removed(parts, 'dropCertificate'), HOSTS)
  assert.equal(removed(parts, 'configure').length, HOSTS.length)
  // Git is asked to remove the version worktrees alone: nothing touches the project's folder.
  assert.deepEqual(world.git.slice(asked), trees.map(tree => `worktree remove --force ${tree}`))
  assert.deepEqual([[...world.up], world.trees.size, store.projects(), held.filter(file => existsSync(file))], [[], 0, [], []])
})

test('a step of a removal that fails is named and keeps no other step from running', async t => {
  const { parts, services, liveHosts } = hostParts({ fail: { removeRecord: 'The DNS API did not answer.' } })
  const { store, world, live, publish } = await machine(t, { services, liveHosts })
  const first = await publish()
  withHosts(store)
  world.stop = async () => ({ ok: false, reason: `systemctl stop failed: ${SECRET}` })
  const [tree] = world.trees.keys()
  world.trees.delete = () => { throw new Error('fatal: the worktree is locked') }
  const answer = await live.remove('app')
  assert.equal(answer.ok, false)
  for (const left of [`${unitName('app', first.version)} was not stopped: systemctl stop failed: ${MASK}`, ...HOSTS, 'The DNS API did not answer.', `${tree} was not removed: fatal: the worktree is locked`]) {
    assert.ok(answer.reason.includes(left), left)
  }
  assert.equal(answer.reason.includes(SECRET), false)
  assert.deepEqual(removed(parts, 'dropCertificate'), HOSTS)
  assert.deepEqual(store.projects(), [])
})

test('without a DNS token a removal takes the saved names alone', async t => {
  const { parts, services, liveHosts } = hostParts({ connected: false })
  const { store, live } = await machine(t, { services, liveHosts })
  store.write('app', { ...store.read('app'), hosts: HOSTS })
  assert.deepEqual(await live.remove('app'), { ok: true })
  assert.deepEqual([parts, store.projects()], [[], []])
})

test('a removal waits for the change of the product and of the proxy that run', async t => {
  const { parts, services, liveHosts } = hostParts()
  const { store, world, live, publish, context } = await machine(t, { services, liveHosts })
  await publish()
  withHosts(store)
  // Another change holds the proxy for as long as two waits of the removal.
  const other = createRuns({ services: context.services, subject: 'preview domain', publish: () => {} })
  let free, waits = 0
  await other.begin('connect', async () => () => new Promise(resolve => { free = resolve }))
  // A build that ends when its unit is stopped, as one of systemd does.
  let end
  world.build = () => new Promise(resolve => {
    const unit = unitName('app', world.asked.at(-1)[1].version, { build: true })
    world.up.add(unit)
    end = () => { if (!world.up.has(unit)) resolve({ ok: false, reason: 'The build was stopped before its end.' }) }
  })
  const stop = world.stop
  world.stop = async name => { setImmediate(end); return stop(name) }
  world.time += 1000
  const publishing = live.publish('app')
  await until(() => end)
  const removal = live.remove('app')
  assert.match((await live.publish('app')).reason, /being removed/)
  assert.equal((await publishing).ok, false)
  await until(() => { waits += 1; return waits > 20 })
  assert.deepEqual(removed(parts, 'removeRecord'), [])
  free()
  assert.deepEqual(await removal, { ok: true })
  assert.deepEqual(removed(parts, 'removeRecord'), HOSTS)
  assert.deepEqual([[...world.up], world.trees.size, store.projects()], [[], 0, []])
})

async function until(done) {
  for (let n = 0; n < 1000; n += 1) {
    if (done()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail('it did not happen')
}

// The owner's route, a session's set and what a session and the owner read of one name.
function values(context, live) {
  const call = caller(context, live), channelled = channel(context, live)
  return {
    call,
    owner: body => call('setLiveValue', { body }),
    set: (name, value) => channelled('POST', CONTRACT.projectRoutes.liveValues, { name, value }),
    list: entries => channelled('PUT', CONTRACT.projectRoutes.liveValues, { values: entries }),
    read: async name => (await channelled('GET', CONTRACT.projectRoutes.live)).values.find(value => value.name === name),
  }
}
// What an answer says of the kind and the value, without the texts of the list.
const kindOf = ({ open, saved, value, change }) => ({ open, saved, ...(value !== undefined && { value }), ...(change && { change }) })

test('a session sets and reads a value that is named open, and no secret or unmarked one', async t => {
  const { store, live, context, events } = await machine(t)
  const { call, set, list, read } = values(context, live)
  await list([named('SITE_TITLE', { open: true }), named('MAIL_FROM')])
  assert.deepEqual(kindOf(await read('SITE_TITLE')), { open: true, saved: false })
  const answer = await set('SITE_TITLE', 'Shop')
  assert.deepEqual([Object.keys(answer).sort(), answer.neededEmpty], [['neededEmpty', 'values'], 1])
  assert.deepEqual(answer.values[0], await read('SITE_TITLE'))
  assert.equal((await read('SITE_TITLE')).value, 'Shop')
  // The owner reads the same entry.
  assert.deepEqual((await call('liveValues')).values[0], await read('SITE_TITLE'))

  // It stays open and settable after the list drops the mark, and after it left the list.
  await list([named('SITE_TITLE'), named('MAIL_FROM')])
  await set('SITE_TITLE', 'Store')
  assert.equal((await read('SITE_TITLE')).value, 'Store')
  await list([])
  await set('SITE_TITLE', 'Outlet')
  assert.deepEqual([(await read('SITE_TITLE')).asked, (await read('SITE_TITLE')).value], [false, 'Outlet'])
  // A session's answer names a secret one and no value of it.
  assert.deepEqual(await read('API_KEY'), { name: 'API_KEY', saved: true, asked: false, open: false })

  await list([named('MAIL_FROM')])
  const before = [store.names('app'), events.length]
  for (const [name, reason] of [['API_KEY', /API_KEY cannot be open/], ['MAIL_FROM', /MAIL_FROM is not open/], ['NEVER_NAMED', /NEVER_NAMED is not open/]]) {
    const refused = await set(name, 'x')
    assert.ok(refused.status === 400 && reason.test(refused.error), refused.error)
  }
  store.setValue('app', 'STORED', 'stored-secret')
  assert.deepEqual(await set('STORED', 'stored-secret'), { status: 400, error: 'The value STORED is secret: only the owner enters it.' })
  assert.deepEqual([store.names('app'), events.length], [['API_KEY', 'SITE_TITLE', 'STORED'], before[1]])
})

test('the owner turns a value secret without sending it, and opens a secret one only with a value', async t => {
  const { store, live, publish, context } = await machine(t)
  const { owner, set, list, read } = values(context, live)
  await owner({ name: 'TITLE', value: 'Shop', open: true })
  assert.deepEqual(kindOf(await read('TITLE')), { open: true, saved: true, value: 'Shop' })
  // Without `open` the kind stays.
  await owner({ name: 'TITLE', value: 'Store' })
  assert.deepEqual(kindOf(await read('TITLE')), { open: true, saved: true, value: 'Store' })

  assert.deepEqual(await owner({ name: 'TITLE', open: false }), { names: ['API_KEY', 'TITLE'] })
  assert.deepEqual(kindOf(await read('TITLE')), { open: false, saved: true })
  assert.equal((await set('TITLE', 'x')).status, 400)
  const { version } = await publish()
  assert.match(readFileSync(store.copyFile('app', version), 'utf8'), /^TITLE="Store"$/m)

  // The name stays secret after its value is removed and the list names it open again.
  await owner({ name: 'TITLE', value: 'Again' })
  assert.deepEqual(kindOf(await read('TITLE')), { open: false, saved: true })
  await (caller(context, live))('removeLiveValue', { name: 'TITLE' })
  await list([named('TITLE', { open: true }), named('LATER', { open: true })])
  assert.deepEqual(kindOf(await read('TITLE')), { open: false, saved: false })
  assert.equal((await set('TITLE', 'x')).status, 400)
  // The choice works on a name without a value too.
  await owner({ name: 'LATER', open: false })
  assert.deepEqual([kindOf(await read('LATER')), (await set('LATER', 'x')).status], [{ open: false, saved: false }, 400])

  // A secret value becomes open only with a value sent in the same request.
  assert.equal((await owner({ name: 'TITLE', open: true })).status, 400)
  await owner({ name: 'TITLE', value: 'Again' })
  const refused = await owner({ name: 'TITLE', open: true })
  assert.ok(refused.status === 400 && /only with a value/.test(refused.error), refused.error)
  assert.deepEqual(kindOf(await read('TITLE')), { open: false, saved: true })
  await owner({ name: 'TITLE', value: 'Anew', open: true })
  assert.deepEqual(kindOf(await read('TITLE')), { open: true, saved: true, value: 'Anew' })
  for (const body of [{ name: 'TITLE' }, { name: 'TITLE', value: 'x', open: 'yes' }, { name: 'TITLE', undo: 'at', value: 'x' }, null]) {
    assert.equal((await owner(body)).status, 400, JSON.stringify(body))
  }
})

test("a session's change tells its time and the value before, and the owner takes it back until the value changed", async t => {
  const { live, context, events } = await machine(t)
  const { owner, set, list, read, call } = values(context, live)
  await list([named('LIMIT', { open: true })])
  await set('LIMIT', '10')
  const first = (await read('LIMIT')).change
  assert.deepEqual(first, { at: '2026-12-25T10:00:00.000Z', previous: null })
  // The same millisecond, and another time all the same.
  await set('LIMIT', '20')
  const second = (await read('LIMIT')).change
  assert.deepEqual(second, { at: '2026-12-25T10:00:00.001Z', previous: '10' })

  // The value that is saved already changes nothing and tells nothing.
  const told = events.length
  await set('LIMIT', '20')
  assert.deepEqual([(await read('LIMIT')).change, events.length], [second, told])

  assert.equal((await owner({ name: 'LIMIT', undo: first.at })).status, 409)
  assert.deepEqual(await owner({ name: 'LIMIT', undo: second.at }), { names: ['API_KEY', 'LIMIT'] })
  assert.deepEqual(kindOf(await read('LIMIT')), { open: true, saved: true, value: '10' })
  const taken = await owner({ name: 'LIMIT', undo: second.at })
  assert.ok(taken.status === 409 && /LIMIT has changed since/.test(taken.error), taken.error)

  // With no value before, taking it back empties the value, and the list's mark decides again.
  await owner({ name: 'LIMIT', open: false })
  await call('removeLiveValue', { name: 'LIMIT' })
  await list([named('LIMIT', { open: true }), named('MOTTO', { open: true })])
  await set('MOTTO', '')
  assert.deepEqual(kindOf(await read('MOTTO')).saved, true)
  await owner({ name: 'MOTTO', undo: (await read('MOTTO')).change.at })
  assert.deepEqual(kindOf(await read('MOTTO')), { open: true, saved: false })

  // A change by the owner clears it, and so does a turn to secret.
  await set('MOTTO', 'a')
  const before = (await read('MOTTO')).change.at
  await owner({ name: 'MOTTO', value: 'b' })
  assert.deepEqual(kindOf(await read('MOTTO')), { open: true, saved: true, value: 'b' })
  assert.equal((await owner({ name: 'MOTTO', undo: before })).status, 409)
  await set('MOTTO', 'c')
  const last = (await read('MOTTO')).change.at
  await owner({ name: 'MOTTO', open: false })
  assert.deepEqual(kindOf(await read('MOTTO')), { open: false, saved: true })
  assert.equal((await owner({ name: 'MOTTO', undo: last })).status, 409)
})

test("a session's set is told without the value, makes the values newer than what runs and is refused from outside", async t => {
  const { store, world, live, publish, context, events } = await machine(t)
  const { owner, set, list } = values(context, live)
  await list([named('TITLE', { open: true })])
  await set('TITLE', 'old-title')
  await publish()
  assert.equal((await live.state('app')).valuesNewer, false)
  const told = events.length
  await set('TITLE', 'new-title')
  assert.deepEqual(events.slice(told), [{ stream: 'room:app', kind: 'live', data: { change: 'values' } }])
  assert.equal((await live.state('app')).valuesNewer, true)
  await set('TITLE', 'old-title')
  assert.equal((await live.state('app')).valuesNewer, false)
  // A kind alone is no newer value.
  await owner({ name: 'TITLE', open: false })
  assert.equal((await live.state('app')).valuesNewer, false)
  assert.doesNotMatch(JSON.stringify([events, await live.state('app')]), /-title/)
  assert.equal(world.asked.some(entry => JSON.stringify(entry).includes('-title')), false)

  assert.equal(allowRoute('POST', CONTRACT.projectRoutes.liveValues, { projects: ['app'], lobby: true }), null)
  const bare = await machine(t, { projectAccess: async () => null })
  assert.equal((await values(bare.context, bare.live).set('TITLE', 'x')).status, 409)
  assert.deepEqual(store.names('app'), ['API_KEY', 'TITLE'])
})

test('an open value is read in a build record and an output line, and a secret one of the same text is not', async t => {
  const { store, world, live, publish, context } = await machine(t)
  const { owner } = values(context, live)
  await owner({ name: 'TITLE', value: 'open-title', open: true })
  await owner({ name: 'MODE', value: 'both-text', open: true })
  await owner({ name: 'PIN', value: 'both-text' })
  world.build = async () => ({ ok: true, output: `open-title both-text ${SECRET}\n` })
  const { version } = await publish()
  assert.equal((await live.buildRecord('app', version)).output, `open-title ${MASK} ${MASK}\n`)
  const file = path.join(store.folder('app'), 'output', `${version}.log`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `open-title ${SECRET}\n`)
  assert.deepEqual((await live.output('app')).lines, [`open-title ${MASK}`])
  // Turned secret, it is masked at the next read of a record that was written with it.
  await owner({ name: 'TITLE', open: false })
  assert.equal((await live.buildRecord('app', version)).output, `${MASK} ${MASK} ${MASK}\n`)
  assert.deepEqual((await live.output('app')).lines, [`${MASK} ${MASK}`])
})
