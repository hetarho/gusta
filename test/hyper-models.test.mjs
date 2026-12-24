import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { modelChoices, modelLists, MODELS } from '../src/hyper-models.mjs'

const entry = (tool, ...models) => ({ tool, status: 'ok', models: models.map(model => ({ model })) })

// `world.tool` is the tool the conversation runs and `world.tools` what the machine lists. Both can change.
function setup(t, world = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-models-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  Object.assign(world, { tool: 'claude', tools: [entry('claude', 'opus', 'sonnet'), entry('codex', 'terra')], now: 0, reads: 0, ...world })
  const file = path.join(dir, 'state/models.json'), events = []
  const open = () => modelChoices({ file, clock: () => world.now, announce: (key, now) => events.push([key, now]),
    catalog: async () => { world.reads++; if (!world.tools) throw new Error('no tools'); return { tools: world.tools } } })
  const tools = { known: () => world.tool, find: async () => world.found ?? null }
  return { world, file, events, open, tools, choices: open(), later: () => { world.now += MODELS.keepMs } }
}

test('one read of the tools serves every caller for its time and leaves out what cannot be chosen', async () => {
  let now = 0, reads = 0
  const list = modelLists(async () => { reads++; return { tools: [
    { tool: 'claude', status: 'ok', models: [{ model: 'opus' }, { model: 'old', superseded: 'opus' }, { model: 'two words' }] },
    { tool: 'codex', status: 'models-unavailable', models: [] },
  ] } }, () => now)
  assert.deepEqual(await Promise.all([list('claude'), list('claude')]), [['opus'], ['opus']])
  assert.equal(reads, 1)
  assert.deepEqual(await Promise.all([list('codex'), list('codex')]), [null, null])
  assert.equal(reads, 2, 'a tool that was missing is looked up again, once for all')
  now = MODELS.keepMs - 1
  await list('claude')
  assert.equal(reads, 2)
  now = MODELS.keepMs
  await list('claude')
  assert.equal(reads, 3)
})

test('a choice is stored privately, told and kept over a restart, and null takes it back', async t => {
  const { choices, tools, file, events, open } = setup(t)
  const models = ['opus', 'sonnet']
  assert.deepEqual(await choices.state('a', tools), { tool: 'claude', model: null, models })
  assert.deepEqual(await choices.choose('a', tools, { tool: 'claude', model: 'opus' }), { tool: 'claude', model: 'opus', models })
  assert.equal(statSync(file).mode & 0o777, process.platform === 'win32' ? 0o666 : 0o600)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: { claude: 'opus' } })
  assert.equal((await open().state('a', tools)).model, 'opus')
  assert.equal((await choices.state('b', tools)).model, null)
  await choices.choose('a', tools, { tool: 'claude', model: null })
  assert.deepEqual(events, [['a', { tool: 'claude', model: 'opus' }], ['a', { tool: 'claude', model: null }]])
  assert.deepEqual(await open().turn('a'), {})
})

test('a wrong tool or model is refused with the present state and changes nothing', async t => {
  const { choices, tools, events, world } = setup(t)
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  const data = { tool: 'claude', model: 'opus', models: ['opus', 'sonnet'] }
  for (const body of [{ tool: 'claude', model: 'terra' }, { tool: 'codex', model: 'terra' }, { tool: 'codex', model: null }]) {
    await assert.rejects(choices.choose('a', tools, body), { statusCode: 409, data })
  }
  for (const body of [undefined, {}, { tool: 'claude' }, { tool: 'claude', model: 1 }, { model: 'opus' }]) {
    await assert.rejects(choices.choose('a', tools, body), { statusCode: 400 })
  }
  world.tool = undefined
  assert.deepEqual(await choices.state('b', tools), { tool: null, model: null, models: [] })
  assert.equal(events.length, 1)
})

test('a turn keeps the choices of its start', async t => {
  const { choices, tools } = setup(t)
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  const turn = choices.turn('a')
  await choices.choose('a', tools, { tool: 'claude', model: 'sonnet' })
  assert.deepEqual([await turn, await choices.turn('a')], [{ claude: 'opus' }, { claude: 'sonnet' }])
})

test('a choice rests while another tool runs or its model is not listed, and counts again after', async t => {
  const { choices, tools, world, events, later } = setup(t)
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  const seen = async () => (await choices.state('a', tools)).model
  const run = async tool => { world.tool = tool; choices.ran('a', tool); await new Promise(setImmediate) }
  await run('codex')
  assert.equal(await seen(), null)
  await run('claude')
  assert.equal(await seen(), 'opus')
  assert.deepEqual(events.slice(1), [['a', { tool: 'codex', model: null }], ['a', { tool: 'claude', model: 'opus' }]])

  world.tools = [entry('claude', 'sonnet')]
  later()
  assert.deepEqual([await seen(), await choices.turn('a')], [null, {}])
  // A list that cannot be read says nothing against the choice.
  world.tools = null
  later()
  assert.deepEqual([await choices.state('a', tools), await choices.turn('a')], [{ tool: 'claude', model: 'opus', models: [] }, { claude: 'opus' }])
})

test('a tool that changes while the models are read is read again', async t => {
  const { choices, tools, world } = setup(t)
  const state = choices.state('a', tools)
  world.tool = 'codex'
  assert.deepEqual(await state, { tool: 'codex', model: null, models: ['terra'] })
})

test('a conversation keeps its own choice, and one without starts with the choice made last in its place', async t => {
  const { choices, tools, file, events, open } = setup(t)
  const model = async (key, from = choices) => (await from.state(key, tools)).model
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  assert.equal(await model('a/1'), 'opus', 'the choice of the earlier version')
  await choices.choose('a/2', tools, { tool: 'claude', model: 'sonnet' }, ['a/1', 'a/2'])
  assert.deepEqual([await model('a/1'), await model('a/2'), await model('a/3'), await model('b/1')], ['opus', 'sonnet', 'sonnet', null])
  await choices.choose('a/1', tools, { tool: 'claude', model: null }, ['a/1', 'a/2', 'a/3'])
  assert.deepEqual([await model('a/1'), await model('a/2'), await model('a/3'), await model('a/4')], [null, 'sonnet', 'sonnet', null])
  assert.deepEqual([await open().turn('a/1'), await open().turn('a/2')], [{}, { claude: 'sonnet' }])
  assert.deepEqual(events.map(([key]) => key), ['a', 'a/2', 'a/1'])
  await choices.choose('ab/1', tools, { tool: 'claude', model: 'opus' })
  choices.forget('a')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'ab/1': { claude: 'opus' }, ab: { claude: 'opus' } })
})

test('a removed place loses its choice, and a damaged file loses the choices only', async t => {
  const { choices, tools, file, open } = setup(t)
  for (const key of ['a', 'b']) await choices.choose(key, tools, { tool: 'claude', model: 'opus' })
  choices.forget('a')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { b: { claude: 'opus' } })
  for (const text of ['{', 'null', '7', '[1]', '{"a":null}', '{"a":{"claude":["opus"],"codex":"--flag","other":"x"}}']) {
    writeFileSync(file, text)
    const again = open()
    assert.deepEqual(await again.turn('a'), {}, text)
    assert.equal((await again.choose('a', tools, { tool: 'claude', model: 'opus' })).model, 'opus')
  }
})
