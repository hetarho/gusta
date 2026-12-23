import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, hyperStateDir } from '../src/hyper-contract.mjs'
import { create as createOwnerView, routes as ownerRoutes } from '../src/hyper-owner-view.mjs'
import { ownerCLI, PROMOTE } from '../src/hyper-promote.mjs'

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
