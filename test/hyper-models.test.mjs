import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { modelMemory } from '../src/agent-catalog.mjs'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { chosenRefusal, modelChoices, modelLists, MODELS, toolCatalog } from '../src/hyper-models.mjs'
import { modelEvent, modelState } from './helpers/model-state.mjs'

const entry = (tool, ...models) => ({ tool, status: 'ok', models: models.map(model => ({ model })) })

// `world.tool` is the tool the conversation runs and `world.tools` what the machine lists. Both can change.
function setup(t, world = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-models-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  Object.assign(world, { tool: 'claude', tools: [entry('claude', 'opus', 'sonnet'), entry('codex', 'terra')], now: 0, reads: 0, ...world })
  const file = path.join(dir, 'state/models.json'), events = []
  const open = () => modelChoices({ file, clock: () => world.now, announce: (key, now) => events.push([key, now]), ...world.usable && { tools: async key => world.usable(key) },
    ...world.own && { own: world.own }, reported: world.reported ?? modelMemory(),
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
  assert.deepEqual(await choices.state('a', tools), modelState('claude', null, models))
  assert.deepEqual(await choices.choose('a', tools, { tool: 'claude', model: 'opus' }), modelState('claude', 'opus', models))
  assert.equal(statSync(file).mode & 0o777, process.platform === 'win32' ? 0o666 : 0o600)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: { claude: 'opus' } })
  assert.equal((await open().state('a', tools)).model, 'opus')
  assert.equal((await choices.state('b', tools)).model, null)
  await choices.choose('a', tools, { tool: 'claude', model: null })
  assert.deepEqual(events, [['a', modelEvent('claude', 'opus')], ['a', modelEvent('claude', null)]])
  assert.deepEqual(await open().turn('a'), {})
})

test('a wrong tool or model is refused with the present state and changes nothing', async t => {
  const { choices, tools, events, world } = setup(t)
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  const data = modelState('claude', 'opus', ['opus', 'sonnet'])
  for (const body of [{ tool: 'claude', model: 'terra' }, { tool: 'codex', model: 'terra' }, { tool: 'codex', model: null }]) {
    await assert.rejects(choices.choose('a', tools, body), { statusCode: 409, data })
  }
  for (const body of [undefined, {}, { tool: 'claude' }, { tool: 'claude', model: 1 }, { model: 'opus' }]) {
    await assert.rejects(choices.choose('a', tools, body), { statusCode: 400 })
  }
  world.tool = undefined
  assert.deepEqual(await choices.state('b', tools), modelState(null, null, []))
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
  assert.deepEqual(events.slice(1), [['a', modelEvent('codex', null)], ['a', modelEvent('claude', 'opus')]])

  world.tools = [entry('claude', 'sonnet')]
  later()
  assert.deepEqual([await seen(), await choices.turn('a')], [null, {}])
  // A list that cannot be read says nothing against the choice.
  world.tools = null
  later()
  assert.deepEqual([await choices.state('a', tools), await choices.turn('a')], [{ ...modelState('claude', 'opus', []), names: { opus: 'opus' } }, { claude: 'opus' }])
})

test('a tool that changes while the models are read is read again', async t => {
  const { choices, tools, world } = setup(t)
  const state = choices.state('a', tools)
  world.tool = 'codex'
  assert.deepEqual(await state, modelState('codex', null, ['terra']))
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

// A place where claude and codex can run, and one tool for each reason that says why it cannot.
const can = tool => ({ tool, available: true, reason: null }), cannot = (tool, reason) => ({ tool, available: false, reason })
const usable = () => [can('claude'), can('codex'), cannot('agy', 'signed-out')]

test('a chosen tool is stored, told and kept over a restart, and automatic keeps the models', async t => {
  const { choices, tools, file, events, open } = setup(t, { usable })
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  const chosen = { choice: { tool: 'codex' }, tool: 'codex', model: null, models: ['terra'], names: { terra: 'terra' }, tools: usable() }
  assert.deepEqual(await choices.choose('a', tools, { choice: { tool: 'codex' } }), chosen)
  assert.deepEqual(events.at(-1), ['a', { choice: { tool: 'codex' }, tool: 'codex', model: null }])
  for (const from of [choices, open()]) assert.deepEqual([from.chosen('a'), await from.state('a', tools)], ['codex', chosen])
  // The model goes to the chosen tool before a turn ran on it. The other one's waits for a return.
  await assert.rejects(choices.choose('a', tools, { tool: 'claude', model: 'sonnet' }), { statusCode: 409, data: chosen })
  await choices.choose('a', tools, { tool: 'codex', model: 'terra' })
  assert.equal(choices.chosen('a'), 'codex', 'a request without a tool choice changes only the model')
  assert.deepEqual(await choices.turn('a'), { claude: 'opus', codex: 'terra' })
  // The engine that still runs the earlier tool takes the choice from no device.
  choices.ran('a', 'claude')
  await new Promise(setImmediate)
  assert.equal(events.length, 3)

  const automatic = await choices.choose('a', tools, { choice: { tool: null } })
  assert.deepEqual([automatic.choice, automatic.tool, automatic.model], [{ tool: null }, 'claude', 'opus'])
  assert.deepEqual(events.slice(3), [['a', modelEvent('claude', 'opus')]])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: { claude: 'opus', codex: 'terra' } })
})

test('a tool and a model for it are chosen together or not at all', async t => {
  const { choices, tools, events } = setup(t, { usable })
  for (const model of ['opus', 'gone']) {
    await assert.rejects(choices.choose('a', tools, { choice: { tool: 'codex' }, tool: 'codex', model }), { statusCode: 409 })
  }
  await assert.rejects(choices.choose('a', tools, { choice: { tool: 'codex' }, tool: 'claude', model: 'opus' }), { statusCode: 409 })
  assert.deepEqual([choices.chosen('a'), events], [null, []])
  const now = await choices.choose('a', tools, { choice: { tool: 'codex' }, tool: 'codex', model: 'terra' })
  assert.deepEqual([now.choice, now.tool, now.model, events.length], [{ tool: 'codex' }, 'codex', 'terra', 1])
})

test('a tool that cannot run is refused with its reason and stores nothing', async t => {
  let listed
  const { choices, tools, events, file } = setup(t, { usable: () => listed })
  const texts = new Set()
  for (const reason of [...CONTRACT.toolReasons, null]) {
    listed = [can('claude'), ...reason ? [cannot('codex', reason)] : []]
    await assert.rejects(choices.choose('a', tools, { choice: { tool: 'codex' } }), error => {
      texts.add(error.message)
      assert.deepEqual([error.statusCode, error.data], [409, { ...modelState('claude', null, ['opus', 'sonnet']), tools: listed, reason }])
      return true
    })
  }
  assert.equal(texts.size, CONTRACT.toolReasons.length + 1, 'each reason has a text of its own')
  for (const t of [en => en, (en, ko) => ko]) {
    const text = chosenRefusal(t, 'agy', 'signed-out-in-rooms')
    assert.match(text, /agy.*not signed in for rooms.*accounts view|agy.*작업방용으로 로그인.*계정 화면/)
    assert.doesNotMatch(text, /not installed|설치/)
  }
  for (const choice of [null, 'codex', {}, { tool: 1 }]) await assert.rejects(choices.choose('a', tools, { choice }), { statusCode: 400 })
  assert.deepEqual([events, choices.chosen('a')], [[], null])
  assert.throws(() => statSync(file), { code: 'ENOENT' })
})

test('a new conversation starts with the tool chosen last in its place, and the others keep theirs', async t => {
  const { choices, tools } = setup(t, { usable })
  await choices.choose('a/1', tools, { choice: { tool: 'codex' } }, ['a/1', 'a/2'])
  const chosen = () => ['a/1', 'a/2', 'a/3', 'b/1'].map(choices.chosen)
  assert.deepEqual(chosen(), ['codex', null, 'codex', null])
  await choices.choose('a/2', tools, { choice: { tool: null } }, ['a/1', 'a/2'])
  assert.deepEqual(chosen(), ['codex', null, null, null])
  choices.forget('a')
  assert.deepEqual(chosen(), [null, null, null, null])
})

test('a file of the earlier version has no tool chosen, and an unknown tool in the file is none', async t => {
  const { choices, tools, file, open } = setup(t)
  await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: { claude: 'opus' } }, 'the form of the earlier version')
  assert.deepEqual(await open().state('a', tools), modelState('claude', 'opus', ['opus', 'sonnet']))
  writeFileSync(file, '{"a":{":tool":"other","claude":"opus"}}')
  assert.deepEqual([open().chosen('a'), await open().turn('a')], [null, { claude: 'opus' }])
})

test('the state names each listed model and the last turn\'s with its version, and a choice keeps the tool\'s own name', async t => {
  const reported = modelMemory(), asked = []
  const own = async (key, tool) => {
    asked.push([key, tool])
    return 'claude-sonnet-5-6'
  }
  const { choices, tools, events, file } = setup(t, { own, reported })
  const first = await choices.state('a', tools)
  assert.deepEqual([first.models, first.names, 'ran' in first], [['opus', 'sonnet'], { opus: 'opus', sonnet: 'sonnet 5.6' }, false])
  const chosen = await choices.choose('a', tools, { tool: 'claude', model: 'opus' })
  assert.deepEqual([chosen.model, chosen.models], ['opus', ['opus', 'sonnet']])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: { claude: 'opus' } })
  await assert.rejects(choices.choose('a', tools, { tool: 'claude', model: 'sonnet 5.6' }), { statusCode: 409 })

  // The turn that ran the chosen alias reported which model it stands for.
  reported.add('claude-opus-5-6')
  events.length = 0
  choices.finished('a', 'claude', 'opus')
  choices.finished('a', 'claude', 'opus')
  choices.finished('a', 'claude', undefined)
  await new Promise(setImmediate)
  assert.deepEqual(events, [['a', modelEvent('claude', 'opus')]], 'the devices read again, once')
  const after = await choices.state('a', tools)
  assert.deepEqual([after.ran, after.names], [{ model: 'opus', name: 'opus 5.6' }, { opus: 'opus 5.6', sonnet: 'sonnet 5.6' }])
  assert.deepEqual(asked, [['a', 'claude']], 'one reading serves them all')
  choices.finished('a', 'codex', 'terra')
  assert.equal('ran' in await choices.state('a', tools), false, 'the last turn was of another tool')
  choices.forget('a')
  assert.equal('ran' in await choices.state('a', tools), false)
  assert.equal(asked.length, 2)
})

test('a reader of the own setting that fails leaves the names as they are and is not asked again', async t => {
  let asked = 0
  const { choices, tools, later } = setup(t, { own: async () => { asked++; throw new Error('timed out') } })
  const models = ['opus', 'sonnet']
  assert.deepEqual([await choices.state('a', tools), await choices.state('a', tools)], [modelState('claude', null, models), modelState('claude', null, models)])
  assert.equal(asked, 1)
  later()
  await choices.state('a', tools)
  assert.equal(asked, 2, 'read again only with the lists')
})

test('a tool with a sign-in of its own in the place is judged by that one alone', async () => {
  // The lobby is signed in to it and lists it, or does not have it at all.
  for (const tools of [[{ tool: 'agy', installed: true, loggedIn: true }], []]) {
    const { states } = toolCatalog({ read: async () => ({ tools }), signIn: async tool => assert.notEqual(tool, 'agy') })
    const reason = async (closed, policy = { tools: ['agy'] }) => (await states(policy, tool => tool === 'agy' ? closed : undefined)).find(({ tool }) => tool === 'agy')
    assert.deepEqual(await reason('signed-out-in-rooms'), cannot('agy', 'signed-out-in-rooms'))
    assert.deepEqual(await reason(null), can('agy'))
    assert.deepEqual(await reason(null, { tools: ['claude'] }), cannot('agy', 'not-allowed'))
  }
})
