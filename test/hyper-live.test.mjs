import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { create } from '../src/hyper-live.mjs'
import { createLiveStore, LIVE, MASK } from '../src/hyper-live-store.mjs'
import { UNIT_PREFIX, unitName } from '../src/hyper-live-units.mjs'

const SECRET = 'sk-live-4f9a'
const ROOT = '/srv/gusta/app', TREES = '/srv/gusta/.gusta-worktrees/app-1234abcd'
const hash = letter => letter.repeat(40)
const A = hash('a'), B = hash('b'), C = hash('c')

// A server whose store is a real one in a temporary folder and whose units, Git, ports, probe and clock are in
// memory. `world` holds what they answer and what they were asked. The parts `real` names are the service's own.
async function machine(t, { projectAccess = async () => ({}), prepare = () => {}, root = ROOT, real = [], ...given } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-live-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  const world = {
    time: Date.parse('2026-12-25T10:00:00Z'), settings: { land: 'main' }, remote: true, tips: { remote: A, local: A }, onBranch: new Set([A, B, C]),
    trees: new Map(), up: new Set(), keepsEnding: new Set(), asked: [], git: [], nextPort: 4700,
    build: async () => ({ ok: true, code: 0, result: 'success', output: 'built\n' }), start: async () => ({ ok: true }), answers: async () => true,
    ...given,
  }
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
    stop: async name => { said('stop', name, store.read('app').published); world.up.delete(name); return { ok: true } },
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
    if (command === 'show') return `${rest.at(-1)}\n2026-12-24T09:00:00+00:00\nSubject of ${rest.at(-1).slice(0, 4)}\n`
    if (command === 'rev-list') return '3\n'
    if (command === 'worktree' && rest[0] === 'add') world.trees.set(rest.at(-2), rest.at(-1))
    if (command === 'worktree' && rest[0] === 'remove') world.trees.delete(rest.at(-1))
    return ''
  }
  const context = {
    env: {}, clock: () => world.time,
    services: { projects: { find: async id => id === 'app' ? { id: 'app', name: 'App', root } : undefined } },
    deps: { projectAccess, live: {
      store, units, git, settings: async () => world.settings, treeHome: async () => TREES, freePort: async () => world.nextPort++,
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
  return { base, store, world, live, publish, calls, context }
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
  assert.deepEqual(calls('start'), [[{ project: 'app', version: first.version, cwd: tree, port: 4700, command: 'npm start', envFile }]])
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
  const { store, world, calls } = await machine(t, { prepare: ({ store, world }) => {
    store.write('down', record('v2'))
    store.write('up', record('v2'))
    store.write('halted', record('v2', true))
    store.write('app', { ...store.read('app'), versions: [version('v1', 4803)], published: null })
    for (const name of [unitName('down', 'v1'), unitName('up', 'v2'), unitName('halted', 'v2'), unitName('app', 'v1'), unitName('down', 'v3', { build: true }), unitName('gone', 'v9')]) world.up.add(name)
  } })
  assert.deepEqual(calls('start'), [[{ project: 'down', version: 'v2', cwd: `${TREES}/live-v2`, port: 4802, command: 'serve v2', envFile: store.copyFile('down', 'v2') }]])
  assert.deepEqual([...world.up].sort(), [unitName('down', 'v2'), unitName('up', 'v2')])
  assert.deepEqual(calls('stop').map(([name]) => name).sort(), [unitName('app', 'v1'), unitName('down', 'v3', { build: true }), unitName('down', 'v1'), unitName('gone', 'v9'), unitName('halted', 'v2')].sort())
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
    for (const answer of [await publish(), await live.start('app'), await live.stop('app'), await live.returnTo('app', 'v1'), await live.remove('app')]) {
      assert.deepEqual(answer, { ok: false, refused: true, reason: state.reason })
    }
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
  assert.deepEqual(await live.state('app'), { hosting: true, state: 'not set up', running: false, commands: true, commit: null, ahead: null, versions: [], lastBuild: null, valuesNewer: false, keepsEnding: false, publishing: null })
  world.build = async () => ({ ok: true, output: `token ${SECRET}\n` })
  const first = await publish(), unit = unitName('app', first.version)
  const version = { id: first.version, commit: A, subject: 'Subject of aaaa', committedAt: '2026-12-24T09:00:00+00:00', publishedAt: '2026-12-25T10:00:01.000Z' }
  assert.deepEqual(await live.state('app'), {
    hosting: true, state: 'running', running: true, commands: true,
    commit: { id: A, subject: version.subject, at: version.committedAt, publishedAt: version.publishedAt, version: first.version },
    ahead: 3, versions: [{ ...version, published: true }],
    lastBuild: { version: first.version, commit: A, ok: true, reason: null, at: version.publishedAt },
    valuesNewer: false, keepsEnding: false, publishing: null,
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
  const { store, world, live, publish } = await machine(t, { root, real: ['git', 'treeHome'], projectAccess: async () => ({ as }) })
  const first = await publish()
  assert.deepEqual([first.ok, first.commit], [true, own(other, 'rev-parse', 'HEAD')])
  const [{ worktree, subject }] = store.read('app').versions
  assert.deepEqual([own(worktree, 'rev-parse', 'HEAD'), subject, path.dirname(path.dirname(worktree))], [first.commit, 'First', path.join(base, '.gusta-worktrees')])
  for (const command of ['fetch', 'rev-parse', 'show', 'worktree']) assert.ok(asked.some(args => args.includes(command)), command)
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
