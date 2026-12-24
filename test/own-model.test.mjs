import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { addAccount } from '../src/accounts.mjs'
import { ownModel } from '../src/own-model.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'

const live = () => new AbortController().signal

// A process that answers each line of its input, or its start, with events. It ends only when it is stopped.
function fakeProcess(answer, { onStart = [] } = {}) {
  const seen = { args: null, received: [], stopped: false, ended: false }
  const start = async (args, signal) => {
    seen.args = args
    const child = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }
    signal.addEventListener('abort', () => { seen.stopped = true; child.stdout.end() })
    const say = events => { for (const event of events) child.stdout.write((typeof event === 'string' ? event : JSON.stringify(event)) + '\n') }
    child.stdin.setEncoding('utf8').on('data', text => {
      for (const line of text.trim().split('\n')) {
        const message = JSON.parse(line)
        seen.received.push(message)
        say(answer?.(message) ?? [])
      }
    })
    say(onStart)
    return { child, end: () => { seen.ended = true } }
  }
  return { start, seen }
}

test('Claude tells its own model in the first event of a command that calls no model', async () => {
  const { start, seen } = fakeProcess(null, { onStart: ['not json', { type: 'system', subtype: 'hook' }, { type: 'system', subtype: 'init', model: 'sample-model[1m]' }] })
  assert.equal(await ownModel({ tool: 'claude', start, signal: live() }), 'sample-model[1m]')
  assert.deepEqual(seen.args.slice(0, 2), ['-p', '/usage'])
  assert.ok(seen.args.includes('--no-session-persistence') && !seen.args.includes('--setting-sources') && !seen.args.includes('--model'))
  assert.deepEqual([seen.stopped, seen.ended], [true, true])
})

test('Codex tells its configured model, or the default of its list, without a thread', async () => {
  for (const [model, methods] of [['configured', ['initialize', 'initialized', 'config/read']], [null, ['initialize', 'initialized', 'config/read', 'model/list']]]) {
    const { start, seen } = fakeProcess(({ id, method }) => ({
      initialize: [{ id, result: {} }, { method: 'status/changed', params: {} }],
      'config/read': [{ id, result: { config: { model } } }],
      'model/list': [{ id, result: { data: [{ model: 'other', isDefault: false }, { model: 'standard', isDefault: true }] } }],
    })[method])
    assert.equal(await ownModel({ tool: 'codex', start, signal: live() }), model ?? 'standard')
    assert.deepEqual(seen.args, ['app-server'])
    assert.deepEqual(seen.received.map(({ method }) => method), methods)
    assert.equal(seen.stopped, true)
  }
})

test('an answer that gives no usable model is null, and agy is not asked', async () => {
  const claude = model => fakeProcess(null, { onStart: [{ type: 'system', subtype: 'init', model }] }).start
  for (const model of [undefined, '', '--help', 'a b', 'a\nb', 7]) assert.equal(await ownModel({ tool: 'claude', start: claude(model), signal: live() }), null)
  const refused = fakeProcess(({ id, method }) => method === 'config/read' ? [{ id, error: { message: 'unknown' } }] : [])
  assert.equal(await ownModel({ tool: 'codex', start: refused.start, signal: live() }), null)
  assert.equal(await ownModel({ tool: 'claude', start: async () => { throw new Error('no tool') }, signal: live() }), null)
  assert.equal(await ownModel({ tool: 'agy', start: () => assert.fail('started'), signal: live() }), null)
})

test('a silent process ends at the time limit, and a stopped turn stops the read', async () => {
  const silent = fakeProcess()
  assert.equal(await ownModel({ tool: 'claude', start: silent.start, signal: live(), timeout: 20 }), null)
  assert.equal(silent.seen.stopped, true)
  // A start that never comes back holds nothing either.
  assert.equal(await ownModel({ tool: 'claude', start: () => new Promise(() => {}), signal: live(), timeout: 20 }), null)
  const controller = new AbortController(), stopped = fakeProcess()
  const reading = ownModel({ tool: 'codex', start: stopped.start, signal: controller.signal })
  controller.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stopped.seen.stopped, true)
})

// A coordinator goes back to automatic. Its processes are played: a turn answers, a read tells the own model.
async function backToAutomatic(t, options) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-own-model-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const starts = []
  const spawn = (command, args, { cwd, env }) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
    starts.push({ command, args, cwd, env })
    setImmediate(() => {
      child.stdout.end([{ type: 'system', subtype: 'init', model: 'own-model' }, { type: 'result', subtype: 'success', session_id: 's1', result: 'ok' }].map(event => JSON.stringify(event) + '\n').join(''))
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  const coordinator = cliCoordinator({ root, provider: 'claude', account: 'team', instructions: 'Role.', env: { PATH: process.env.PATH }, spawn, progress() {}, ...options })
  coordinator.use('model-a')
  await coordinator.ask('one', undefined, live())
  coordinator.use(null)
  await coordinator.ask('two', undefined, live())
  assert.equal(starts.length, 3)
  return { root, starts }
}

test('the read runs in the folder of the conversation with the account of the turn', async t => {
  const config = await mkdtemp(path.join(os.tmpdir(), 'gusta-own-model-config-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(config, { recursive: true, force: true })
  })
  const { dir } = await addAccount('claude', 'team')
  const { root, starts: [, read, turn] } = await backToAutomatic(t)
  assert.ok(read.args.includes('/usage'))
  assert.deepEqual([read.command, read.cwd, read.env.CLAUDE_CONFIG_DIR], ['claude', root, dir])
  assert.deepEqual([turn.cwd, turn.env.CLAUDE_CONFIG_DIR], [root, dir])
  assert.equal(turn.args[turn.args.indexOf('--model') + 1], 'own-model')
})

test('with a launcher the read starts through it, as a turn does', async t => {
  const prepared = []
  let released = 0, stops = 0
  const launcher = { cli: '/copy/gusta.mjs', async prepare(options) {
    prepared.push(options)
    return { command: 'launched', args: options.args, env: {}, release() { released++ }, async stop() { stops++ } }
  } }
  const { root, starts } = await backToAutomatic(t, { launcher })
  assert.deepEqual(starts.map(({ command }) => command), ['launched', 'launched', 'launched'])
  for (const { tool, account, cwd } of prepared) assert.deepEqual([tool, account, cwd], ['claude', 'team', root])
  assert.ok(prepared[1].args.includes('/usage'))
  assert.ok(released >= 3)
  assert.equal(stops, 1, 'only the read is stopped, once it has its answer')
})
