import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SHOWCASE_STEPS } from '../src/branch-serve.mjs'
import { LOOK_SERVE } from '../src/omakase-serve.mjs'
import { nextOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { translator } from '../src/ui-language.mjs'
import { CONTRACT, webStateDir } from '../src/web-contract.mjs'
import { create, routes, turnsOf, viewOf } from '../src/web-omakase.mjs'
import { trialBranch } from '../src/web-omakase-trial.mjs'
import { measured, plannedOmakase } from './helpers/omakase-record.mjs'

const en = translator('en'), ko = translator('ko')
async function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gusta-trial-')), id = 'example', project = { root, id }
  const env = { HOME: root, XDG_STATE_HOME: root }, runtime = path.join(root, '.git/gusta/v1')
  execFileSync('git', ['init', '-q', root])
  const notices = [], turns = new Map(), calls = []
  const change = await plannedOmakase(runtime, Date.now, { approved: false, language: 'ko' })
  const read = () => readOmakase(runtime), save = record => writeFileSync(omakaseFile(runtime), JSON.stringify(record))
  const record = await read(), trial = record.trials[0]
  trial.open = 'serve'
  save(record)
  mkdirSync(webStateDir(env), { recursive: true })
  writeFileSync(path.join(webStateDir(env), 'omakase-consents.json'), JSON.stringify({ [id]: { conversation: 'first', consent: null } }))
  const services = {
    projects: { list: () => [project], find: () => project },
    previews: { productAddress: label => `https://${label}.preview.example` },
    rooms: { omakaseChanged() {}, flag() {}, kit() {}, changesKit: () => false, takeTabs() {},
      write(_id, conversation, turn) { turns.set(turn.message, { ...turn, conversation }); return true } },
    notices: { yammy(_id, notice) { notices.push(notice) } },
  }
  const deps = { projectAccess: async () => null,
    trialBranch(_root, branch, action, options) {
      calls.push({ action, branch, options })
      return { pid: process.pid, port: 21000, endsAt: new Date(Date.now() + 60000).toISOString() }
    } }
  const context = { env, services, deps, journal: { append() {} } }
  async function restart() {
    await services.omakase?.dispose()
    return services.omakase = await create(context)
  }
  t.after(async () => { await services.omakase?.dispose(); rmSync(root, { recursive: true, force: true }) })
  return { id, root, services, deps, restart, change, read, save, record, trial, notices, turns, calls }
}

test('restart at each trial step uses the recorded work, with no publishing consent or early notice', { timeout: 10000 }, async t => {
  const { id, services, deps, restart, change, read, save, record, trial, notices, turns } = await setup(t)
  Object.assign(record, { state: 'planning', proposals: [] })
  Object.assign(trial, { state: 'working', outcome: null, branch: null, commit: null, results: [], words: [] })
  save(record)
  const steps = []
  for (const wanted of ['trial', 'trial-review', 'settle-trial', 'none']) {
    const host = await restart()
    const reached = Promise.withResolvers()
    services.yammy = { propose(_project, head) { reached.resolve({ step: head.omakase, head }); return new Promise(() => {}) } }
    deps.askOmakase = async ({ signal }) => {
      reached.resolve(nextOmakase(await read(), Date.now()))
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ ok: true }), { once: true }))
    }
    services.notices.yammy = (_id, notice) => { notices.push(notice); reached.resolve({ step: 'none' }) }
    await host.resume()
    const due = await reached.promise
    assert.equal(due.step, wanted)
    steps.push(host.now(id).step)
    assert.equal(await host.consent(id, 'abc'), null)
    assert.equal(notices.length, wanted === 'none' ? 1 : 0)
    await host.dispose()
    if (wanted === 'trial') {
      assert.equal(due.head.title, '핵심 시험 중')
      assert.match(due.head.text, /Fast\? · 기준: Under ten seconds/)
      await change('trial', { id: trial.id, state: 'done', results: trial.questions.map(measured), branch: 'trial/t1', commit: 'abc' })
    } else if (wanted === 'trial-review') {
      assert.deepEqual(due.missing, ['p2'])
      await change(wanted, { id: trial.id, participant: 'p2', text: 'Agreed', holds: [true, true] })
    } else if (wanted === 'settle-trial') {
      assert.deepEqual(due.passed, [true, true])
      await change(wanted, { id: trial.id, action: 'propose' })
    }
  }
  assert.deepEqual(steps, ['trying', 'trying', 'trying', 'proposing'])
  assert.match([...turns.values()].at(-1).answer, /통과 · 2 · Two runs/)
  const english = turnsOf(await read(), Date.now(), en)
  assert.match(english.at(-1).messages[0], /Verdict.*Agreed.*Passed/s)
  assert.match(english.at(-1).answer, /Mark: Under ten seconds · Passed · 2/)
})

test('only the newest version gives the evidence, including the question that needed a change', async t => {
  const { record, trial } = await setup(t)
  const proposal = record.proposals[0]
  record.proposals.push({ ...proposal, version: 2, beforeCore: true, departure: { what: 'scope', why: 'time', better: 'smaller' } })
  const first = structuredClone(trial)
  Object.assign(first, { outcome: 'changed', missed: 'Slow', change: 'Less setup' })
  first.words[0].holds[0] = false
  record.trials.unshift(first)
  const [old, newest] = viewOf(record, Date.now(), en).proposals
  assert.equal('questions' in old, false)
  assert.deepEqual(newest.questions[0], { question: 'Fast?', mark: 'Under ten seconds', state: 'changed', value: '2', how: 'Two runs',
    limits: 'Small sample', judges: ['p2'], missed: 'Slow', change: 'Less setup' })
  assert.equal(newest.questions[1].state, 'passed')
  assert.deepEqual(newest.objection, { text: 'Too slow', answer: 'Removed setup' })
  assert.equal(newest.departure.better, 'smaller')
  assert.ok(newest.beforeCore && newest.canOpen)
  record.trials = []
  const { questions, objection, departure, beforeCore, canOpen } = viewOf(record, Date.now(), ko).proposals.at(-1)
  assert.deepEqual([questions, objection, departure, beforeCore, canOpen], [[], null, null, false, false])
})

test('a missed mark ends with the ideas and measurements for the owner', async t => {
  const { record, trial } = await setup(t)
  trial.outcome = 'dropped'
  trial.results[1].met = false
  record.state = 'asking'
  record.end = { reason: 'trials', deployed: false }
  const view = viewOf(record, Date.now(), en)
  assert.equal(view.ask.reason, 'trials')
  assert.equal(view.ask.missing.length, 1)
  assert.match(view.ask.missing[0], /Tea Timer.*Chosen twice · Missed · 2/)
  assert.match(viewOf(record, Date.now(), ko).ask.missing[0], /기준: Chosen twice · 미달 · 2/)
})

test('only a trusted device opens the newest core, once, until the owner answers', async t => {
  const { id, restart, calls, read, record, root } = await setup(t)
  const host = await restart(), { handler } = routes({}, host).find(route => route.path === CONTRACT.routes.openOmakaseTrial.path)
  const open = (version, device) => handler({ params: { id }, device, body: { version } })
  await assert.rejects(open(1), error => error.statusCode === 403)
  await assert.rejects(open(0, {}), error => error.data.reason === 'old-version')
  assert.equal(calls.length, 0)
  const [a, b] = await Promise.all([open(1, {}), open(1, {})])
  assert.deepEqual(a, b)
  const label = new URL(a.address).hostname.split('.')[0]
  assert.equal(host.trialRoute(label).port, 21000)
  assert.deepEqual(calls.map(call => call.action), ['serve', 'check'])
  assert.equal(calls[0].branch, 'trial/t1')
  assert.deepEqual(await trialBranch(root, 'trial/t1', 'check', { commit: 'abc' }), { reason: 'moved' })
  assert.deepEqual(await read(), record)
  await host.another(id)
  assert.equal(host.trialRoute(label), undefined)
  assert.equal(calls.at(-1).action, 'stop')
})

test('a refusal keeps the proposal and branch intact', async t => {
  const { id, restart, save, trial, record, read, deps } = await setup(t)
  for (const reason of ['moved', 'not-ready', 'failed', 'no-core']) {
    if (reason === 'no-core') { trial.open = null; save(record) }
    deps.trialBranch = () => ({ reason: reason === 'no-core' ? 'failed' : reason })
    const host = await restart()
    await assert.rejects(host.openTrial(id, { version: 1 }), error => error.data.reason === reason)
    assert.deepEqual(await read(), record)
  }
})

test('the project serves only the recorded revision, without DATA_DIR and with the showcase limit', async t => {
  const { root } = await setup(t), branch = 'trial/t1'
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'example')
  git('branch', branch)
  const commit = git('rev-parse', 'HEAD'), options = { commit, open: 'serve', takenPorts: [1234] }
  const serve = t.mock.method(SHOWCASE_STEPS, 'serve', async () => ({ commit, port: 21000 }))
  const stop = t.mock.method(SHOWCASE_STEPS, 'stop', async () => ({}))
  assert.deepEqual(await trialBranch(root, branch, 'serve', { ...options, commit: 'obsolete' }), { reason: 'moved' })
  assert.equal(serve.mock.callCount(), 0)
  assert.equal((await trialBranch(root, branch, 'serve', options)).port, 21000)
  const [target, setupOptions] = serve.mock.calls[0].arguments
  assert.deepEqual(target, { targetRoot: root, branch, command: 'unset DATA_DIR\nserve', readyTimeoutMs: LOOK_SERVE.readyMs })
  assert.deepEqual(setupOptions.takenPorts, [1234])
  assert.equal(setupOptions.limitMs, undefined)
  serve.mock.mockImplementation(async () => ({ commit: 'other' }))
  assert.deepEqual(await trialBranch(root, branch, 'serve', options), { reason: 'moved' })
  assert.equal(stop.mock.callCount(), 1)
})

test('an expired address and a newer trial both end access', async t => {
  const { id, deps, restart, save, record, trial } = await setup(t)
  const endsAt = new Date(Date.now() + 60000).toISOString()
  deps.trialBranch = () => ({ pid: process.pid, port: 21000, endsAt })
  const host = await restart()
  const { address } = await host.openTrial(id, { version: 1 })
  const label = new URL(address).hostname.split('.')[0]
  assert.ok(host.trialRoute(label))
  record.trials.push({ ...trial, id: 't2' })
  save(record)
  await host.record(id)
  assert.equal(host.trialRoute(label), undefined)
  deps.trialBranch = () => ({ pid: process.pid, port: 21000, endsAt: new Date(0).toISOString() })
  await assert.rejects((await restart()).openTrial(id, { version: 1 }), error => error.data.reason === 'not-ready')
})

for (const registered of [true, false]) test(`taking over during startup stops the trial ${registered ? 'immediately' : 'when it registers'}`, async t => {
  const { id, deps, restart, calls } = await setup(t)
  const started = Promise.withResolvers(), ready = Promise.withResolvers(), run = deps.trialBranch
  deps.trialBranch = async (...args) => {
    const result = run(...args)
    if (args[2] === 'stop' && !registered && calls.length === 2) throw new Error('No showcase yet')
    if (args[2] === 'serve') {
      started.resolve()
      await ready.promise
    }
    return result
  }
  const host = await restart()
  const opening = assert.rejects(host.openTrial(id, { version: 1 }), error => error.data.reason === 'old-version')
  await started.promise
  const watchdog = setTimeout(ready.resolve, 3000)
  try {
    await host.take(id)
    assert.deepEqual(calls.map(call => call.action), ['serve', 'stop'])
  } finally {
    clearTimeout(watchdog)
    ready.resolve()
    await opening
  }
  assert.equal(calls.length, registered ? 2 : 3)
  assert.equal(calls.at(-1).action, 'stop')
})
