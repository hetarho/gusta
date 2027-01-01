// The one publishing that the press of an omakase project covers (WEB-48): the real loop, record, requests and engine of hosted
// products. The units, Git of the engine, the reviews and the release proposal are stand-ins.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { changeOmakase, nextOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { create as createLive, routes } from '../src/publish-live.mjs'
import { createLiveStore } from '../src/publish-live-store.mjs'
import { unitName } from '../src/publish-live-units.mjs'
import { CONTRACT, webStateDir } from '../src/web-contract.mjs'
import { create, OMAKASE_LOOP } from '../src/web-omakase.mjs'
import { CURRENT_KIT } from './helpers/kit.mjs'
import { builtFoundation, plannedOmakase, skipLook } from './helpers/omakase-record.mjs'

Object.assign(OMAKASE_LOOP, { lookMs: 10, waitMs: 10, heldMs: 10 })
const A = 'a'.repeat(40), B = 'b'.repeat(40), COMMANDS = { build: 'make', serve: 'make serve' }
const DONE = { state: 'complete' }

// A project whose features have landed. `release(world)` is what a release proposal does, and `review(world)` runs while the
// review does. `ask(body, project)` is a session's request to publish.
async function setup(t, { release, review = () => {} }) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-publish-'))), root = path.join(base, 'app'), env = { XDG_STATE_HOME: path.join(base, 'state') }
  mkdirSync(root)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  const runtime = path.join(root, '.git/gusta/v1'), change = await plannedOmakase(runtime, Date.now, { features: 1 })
  await builtFoundation(change)
  for (const state of ['working', 'landed']) await change('feature', { id: 'f1', state })
  await skipLook(change, 'l1')
  const file = path.join(webStateDir(env), 'omakase-consents.json'), consent = { cycle: 1, at: new Date().toISOString() }
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ app: { conversation: 'c1', consent } }))
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  const app = { id: 'app', name: 'App', root }, other = { id: 'other', name: 'Other', root }, events = [], flags = []
  const world = { tip: A, up: new Set(), built: [], proposals: 0, reviews: 0, port: 4700, build: async () => ({ ok: true, output: '' }) }
  const units = {
    outputFile: (project, version) => path.join(store.folder(project), 'output', `${version}.log`),
    build: async request => { world.built.push(request); return world.build(request) },
    start: async ({ project, version }) => { world.up.add(unitName(project, version)); return { ok: true } },
    running: async name => ({ ok: true, running: world.up.has(name), keepsEnding: false }),
    holds: async name => ({ ok: true, held: world.up.has(name) }),
    stop: async name => { world.up.delete(name); return { ok: true } },
    list: async () => ({ ok: true, units: [...world.up] }),
  }
  const git = async (_, [command, ...rest]) => command === 'rev-parse' ? `${rest.at(-1).startsWith('refs/') ? world.tip : rest.at(-1).replace('^{commit}', '')}\n`
    : command === 'show' ? rest.includes('--format=%s') ? 'Add it\n' : `${rest.at(-1)}\n2026-12-24T09:00:00Z\nAdd it\n` : ''
  const read = () => readOmakase(runtime)
  let live, omakase, table
  async function stop() { await omakase?.dispose(); await live?.dispose() }
  // Each start is one of the server.
  async function start() {
    await stop()
    const services = { previews: { productAddress: label => `https://${label}.preview.example` },
      projects: { list: async () => [app, other], find: async id => [app, other].find(project => project.id === id) },
      conversations: { resolve: async (_, id) => id ?? null, last: () => null, marked: () => true },
      rooms: { tell: async () => {}, flag: async (project, name, on) => { if (name === 'live') flags.push([project, on]) }, omakaseChanged: async () => {}, write: async () => true, kit: async () => CURRENT_KIT, changesKit: () => false },
      yammy: { now: () => null, async propose(_, { omakase: step }) {
        assert.equal(step, 'release')
        world.proposals++
        return await release(world) ?? DONE
      } } }
    const context = { env, clock: Date.now, services, journal: { append: (stream, kind, data) => events.push({ stream, kind, data }), since: () => [], subscribe: () => () => {} },
      deps: { projectAccess: async () => null,
        async askOmakase() {
          const { step, missing } = nextOmakase(await read(), Date.now())
          assert.equal(step, 'final-review')
          world.reviews++
          const commit = world.tip
          await review(world)
          await changeOmakase(runtime, step, { participant: missing[0], findings: [], commit })
          return { ok: true }
        } } }
    live = services.live = await createLive({ ...context, deps: { projectAccess: async () => ({ as: async () => ({ code: 0 }) }), live: { store, units, git, settings: async () => ({ land: 'main' }),
      treeHome: async () => '/srv/trees', dataDir: async () => '/srv/data', freePort: async () => world.port++, every: () => () => {}, sleep: async () => {}, probe: async () => true } } })
    table = routes(context, live)
    omakase = services.omakase = await create(context)
    await omakase.resume()
  }
  t.after(async () => { await stop(); rmSync(base, { recursive: true, force: true }) })
  const until = async (found, what = 'it never happened') => {
    for (let n = 0; !await found(); n++) { assert.ok(n < 1000, what); await delay(5) }
  }
  Object.assign(world, {
    root, runtime, store, events, flags, consent, start, stop, until, read, change: (step, input = {}) => changeOmakase(runtime, step, input),
    ask: (body = COMMANDS, project = 'app') => Promise.resolve(table.find(route => route.project && route.method === 'POST').handler({ project, body })).catch(error => ({ status: error.statusCode, error: error.message })),
    press: request => table.find(({ path: route }) => route === CONTRACT.routes.answerLiveRequest.path).handler({ params: { id: 'app', request }, body: { answer: 'publish' } }),
    kept: () => JSON.parse(readFileSync(file, 'utf8')).app,
    rewrite: async fields => writeFileSync(omakaseFile(runtime), JSON.stringify({ ...await read(), ...fields })),
    asked: () => until(async () => (await read()).state === 'asking' && world.kept().consent === null, 'the work never ended'),
    states: () => events.filter(({ kind }) => kind === 'publish').map(({ data }) => data.state),
    waits: () => flags.some(([, on]) => on),
  })
  return world
}

test('a request in the step publishing is carried out at once, once, and nobody is asked', async t => {
  let answers, built
  const world = await setup(t, { async release() {
    answers = await Promise.all([world.ask(), world.ask()])
    // The proposal is over before the build is.
    setTimeout(() => built({ ok: true, output: '' }), 50)
  } })
  world.build = () => new Promise(resolve => { built = resolve })
  await world.start()
  await world.asked()
  // Two at once are one publishing, and either may be the first.
  const [carried, refused] = answers[0].state ? answers : answers.toReversed()
  assert.deepEqual([carried.state, carried.commit, refused.status], ['publishing', A, 409])
  assert.match(refused.error, /being published now/)
  assert.deepEqual([world.states(), world.waits(), world.built.length, world.reviews, world.proposals], [['publishing', 'published'], false, 1, 1, 1])
  const { state, end, commit } = await world.read()
  assert.deepEqual([state, end.deployed, end.reason, commit, world.store.read('app').build], ['asking', true, null, A, 'make'])
  assert.deepEqual(world.kept(), { conversation: 'c1', consent: null, reviewed: null, published: { cycle: 1, commit: A } })

  // The consent is used up: the next one is the owner's, also when the record of the project says otherwise.
  world.tip = B
  const card = await world.ask()
  assert.deepEqual([card.state, world.waits(), world.built.length], ['waiting', true, 1])
  await world.rewrite({ state: 'publishing', end: null, consent: world.consent, reviewed: { cycle: 1, commit: B } })
  assert.equal((await world.ask()).state, 'waiting')
  await world.start()
  await delay(50)
  assert.equal((await world.ask()).state, 'waiting')
  assert.equal(world.built.length, 1)
})

test('a failed publishing keeps the consent and its reason reaches the orchestrator, and the third one ends the work', async t => {
  const seen = [], world = await setup(t, { async release() {
    const { publishFailures, publishReason } = await world.read()
    seen.push([publishFailures, publishReason, Boolean(world.kept().consent)])
    await world.ask()
  } })
  world.build = async () => ({ ok: false, reason: `The build ended ${world.built.length}.`, output: '' })
  await world.start()
  await world.asked()
  const { end, publishFailures } = await world.read()
  assert.deepEqual(seen, [[0, null, true], [1, 'The build ended 1.', true], [2, 'The build ended 2.', true]])
  assert.deepEqual([end.reason, end.detail, end.deployed, publishFailures, world.waits()], ['publish', 'The build ended 3.', false, 3, false])
  assert.equal((await world.ask()).state, 'waiting')

  const mended = await setup(t, { release: async () => void await mended.ask() })
  mended.build = async () => mended.built.length === 1 ? { ok: false, reason: 'No disk.', output: '' } : { ok: true, output: '' }
  await mended.start()
  await mended.asked()
  assert.deepEqual([(await mended.read()).end.deployed, mended.states(), mended.reviews], [true, ['publishing', 'failed', 'publishing', 'published'], 1])
})

test('a proposal that asks for nothing counts as a failed publishing', async t => {
  const world = await setup(t, { release: async () => {} })
  await world.start()
  await world.asked()
  assert.deepEqual([(await world.read()).end.reason, world.proposals, world.built.length], ['publish', 3, 0])
})

test('a request in another step, of another project or after a take-over waits for the owner', async t => {
  const cards = [], world = await setup(t, {
    async review() {
      cards.push(await world.ask())
      // What the project's own record says of the step or of a consent is not enough.
      const before = await world.read()
      await world.rewrite({ state: 'publishing', consent: world.consent, reviewed: { cycle: 1, commit: A } })
      cards.push(await world.ask())
      await world.rewrite(before)
    },
    async release() {
      cards.push(await world.ask(COMMANDS, 'other'))
      // A record of another cycle than the one that was pressed for.
      await world.rewrite({ cycle: 2 })
      cards.push(await world.ask())
      await world.rewrite({ cycle: 1 })
      await world.change('stop')
      cards.push(await world.ask())
      await world.change('go-on')
      await world.change('take')
      cards.push(await world.ask())
    },
  })
  await world.start()
  await world.until(() => cards.length === 6)
  await delay(30)
  assert.deepEqual([cards.map(({ state }) => state), world.built.length, world.kept().published], [Array(6).fill('waiting'), 0, undefined])
  // The owner's press on a card publishes it, as in any project.
  await world.press(cards.at(-1).id)
  await world.until(() => world.states().at(-1) === 'published')
  assert.equal(world.built.length, 1)
})

test('a request while the list names a needed value is refused with the reason, also for a saved one', async t => {
  const value = needed => [{ name: 'API_KEY', needed, about: 'A key', form: '', without: '' }]
  let answers
  const world = await setup(t, { async release() {
    if (answers) return
    answers = [await world.ask({ ...COMMANDS, values: value(true) })]
    world.store.setValue('app', 'API_KEY', 'sk-1')
    answers.push(await world.ask(), await world.ask({ ...COMMANDS, values: value(false) }))
  } })
  await world.start()
  await world.asked()
  assert.deepEqual(answers.map(({ status, state }) => status ?? state), [409, 409, 'publishing'])
  assert.match(answers[0].error, /needs environment values that nobody enters: API_KEY\. Change the product/)
  assert.deepEqual([world.states(), (await world.read()).publishFailures, world.waits()], [['publishing', 'published'], 0, false])
})

test('a branch that moved after the review is reviewed again before it is published', async t => {
  const answers = [], world = await setup(t, { async release() {
    if (world.proposals === 1) world.tip = B
    answers.push(await world.ask())
  } })
  await world.start()
  await world.asked()
  assert.equal(answers[0].status, 409)
  assert.match(answers[0].error, /moved since the review/)
  const { commit, publishFailures } = await world.read()
  assert.deepEqual([world.reviews, world.proposals, answers[1].commit, commit, publishFailures, world.waits()], [2, 2, B, B, 0, false])

  // One that moved while the review read it was not reviewed as it is.
  const during = await setup(t, { review: () => { during.tip = B }, release: async () => void await during.ask() })
  await during.start()
  await during.asked()
  assert.deepEqual([during.reviews, during.proposals, (await during.read()).commit], [2, 1, B])
})

test('a restart during a publishing looks what became of it before anything is asked again', async t => {
  for (const takesOver of [true, false]) {
    const world = await setup(t, { release: async () => void await world.ask() })
    let built
    world.build = () => new Promise(resolve => { built = resolve })
    await world.start()
    await world.until(() => built)
    await world.stop()
    if (takesOver) {
      // The earlier server came as far as the change of the version.
      built({ ok: true, output: '' })
      await world.until(() => world.store.read('app').published)
    }
    world.build = async () => ({ ok: true, output: '' })
    await world.start()
    await world.asked()
    const { end, commit, publishFailures } = await world.read()
    assert.deepEqual([end.deployed, commit, publishFailures, world.built.length, world.proposals, world.reviews], [true, A, 0, takesOver ? 1 : 2, takesOver ? 1 : 2, 1])
    assert.deepEqual([world.states(), world.waits()], [takesOver ? ['publishing', 'interrupted'] : ['publishing', 'interrupted', 'publishing', 'published'], false])
  }
})
