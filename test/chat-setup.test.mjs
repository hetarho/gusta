import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { buildCatalog, modelMemory } from '../src/agent-catalog.mjs'
import { modelsFromSettings } from '../src/agent-policy.mjs'
import { routeAgent } from '../src/agent-route.mjs'
import { readSetup, saveSetup } from '../src/chat-setup.mjs'
import { ownSetting } from '../src/own-model.mjs'
import { globalSettingsFile, readSettings } from '../src/settings.mjs'

const model = (name, extra = {}) => ({ model: name, efforts: ['low'], context: null, ...extra })
const catalog = async () => buildCatalog({
  claude: { installed: true, loggedIn: true, models: [model('opus'), model('sonnet')] },
  codex: { installed: true, loggedIn: true, models: [model('sol'), model('old', { superseded: 'sol' })] },
}, null)

async function project(t, lines = '') {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-setup-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(async () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(temporary, { recursive: true, force: true })
  })
  const root = path.join(temporary, 'project')
  await mkdir(path.join(root, 'spec'), { recursive: true })
  const file = path.join(root, 'spec/SETTINGS.md')
  await writeFile(file, '# SETTINGS\n' + lines)
  const written = async (target = file) => (await readFile(target, 'utf8')).match(/^- [\w-]+: \S+/gm) ?? []
  const save = fields => saveSetup({ root, yammyLevel: 'ux', ...fields }, { catalog })
  return { root, file, written, save }
}

test('setup reads each tool with its selectable models and the saved choice, also one the tool no longer lists', async t => {
  const { root } = await project(t, '- agents-models: claude:sonnet,codex:old\n')
  const read = () => readSetup({ root, env: {} }, {
    inspect: async () => ({ providers: ['claude', 'codex', 'agy'].map(provider => ({ provider, compatible: true })) }), catalog,
  })
  const { tools } = await read()
  assert.deepEqual(tools.map(({ usageReason }) => usageReason), ['no-report-yet', 'tool-reports-none', 'tool-reports-none'])
  assert.deepEqual(tools.map(({ tool, models, model }) => [tool, models, model]),
    [['claude', ['opus', 'sonnet'], 'sonnet'], ['codex', ['sol'], 'old'], ['agy', [], 'difficulty']])
  assert.deepEqual(tools[1].names, { sol: 'sol', old: 'old' })
})

test('a saved model the tool no longer lists runs by difficulty until the tool is set to its own setting', async t => {
  const { root, save, written } = await project(t, '- agents-models: claude:sonnet,codex:old\n')
  const route = async () => routeAgent({ policy: { tools: ['codex'], switchAt: 90 }, catalog: await catalog(),
    models: modelsFromSettings((await readSettings({ root })).settings) })
  const before = await route()
  assert.match(before.warning, /codex:old/)
  assert.equal(before.chosen.model, 'sol')
  // Another tool's change leaves it as it is.
  await save({ models: { claude: 'opus' } })
  assert.equal((await written())[0], '- agents-models: claude:opus,codex:old')
  await save({ models: { codex: null } })
  assert.equal((await written())[0], '- agents-models: claude:opus,codex:own')
  const after = await route()
  assert.deepEqual([after.warning, after.source, after.chosen.model], [undefined, 'own', null])
})

test('setup reads the saved Yammy hours beside the scope, and never saves them', async t => {
  const { root, save } = await project(t, '- yammy-hours: 1.5\n- yammy-level: ux\n')
  const read = await readSetup({ root, env: {} }, { inspect: async () => ({ providers: [] }), catalog })
  assert.deepEqual([read.yammyHours, read.yammyLevel], ['1.5', 'ux'])
  await assert.rejects(save({ yammyHours: '8' }), /저장할 수 있습니다/)
})

test('setup saves the changed choices to the project and keeps the other tools', async t => {
  const { save, written } = await project(t, '- agents-models: codex:sol\n')
  await save({ models: { claude: 'opus' } })
  assert.deepEqual(await written(), ['- agents-models: codex:sol,claude:opus', '- yammy-level: ux'])
  await save({ models: { codex: null } })
  assert.deepEqual(await written(), ['- agents-models: codex:own,claude:opus', '- yammy-level: ux'])
  await save({ models: { codex: 'difficulty' } })
  assert.deepEqual(await written(), ['- agents-models: codex:difficulty,claude:opus', '- yammy-level: ux'])
})

test('setup saves the choices to global settings when the owner picks all projects', async t => {
  const { save, written, file } = await project(t)
  const before = await readFile(file, 'utf8')
  await save({ global: true, models: { claude: 'opus' } })
  await save({ global: true, models: { codex: 'sol' } })
  assert.deepEqual(await written(globalSettingsFile()), ['- yammy-level: ux', '- agents-models: claude:opus,codex:sol'])
  assert.equal(await readFile(file, 'utf8'), before)
  // A project without its own line starts from the inherited choices.
  await save({ models: { claude: 'sonnet' } })
  assert.deepEqual(await written(), ['- yammy-level: ux', '- agents-models: claude:sonnet,codex:sol'])
  // In global settings too, the own setting is written by its word over another choice.
  await save({ global: true, models: { codex: null } })
  assert.deepEqual(await written(globalSettingsFile()), ['- yammy-level: ux', '- agents-models: claude:opus,codex:own'])
})

test('a project that saves one choice keeps the inherited ones, the own setting included', async t => {
  const { save, written } = await project(t)
  await save({ global: true, models: { codex: 'sol' } })
  await save({ global: true, models: { codex: null } })
  await save({ models: { claude: 'opus' } })
  assert.deepEqual(await written(), ['- yammy-level: ux', '- agents-models: codex:own,claude:opus'])
})

test('setup shows by difficulty for a tool without a saved choice and saves the own setting by its word', async t => {
  const { root, file, written } = await project(t)
  const save = models => saveSetup({ root, yammyLevel: 'ux', models }, { catalog: () => assert.fail('no model to check') })
  const read = async () => (await readSetup({ root, env: {} }, { inspect, catalog })).tools.map(({ tool, model }) => [tool, model])
  const before = await readFile(file, 'utf8')
  assert.deepEqual(await read(), [['claude', 'difficulty'], ['codex', 'difficulty'], ['agy', 'difficulty']])
  // Neither a read nor a save of another setting writes a choice.
  assert.equal(await readFile(file, 'utf8'), before)
  await save({ claude: 'difficulty' })
  assert.deepEqual(await written(), ['- yammy-level: ux'])
  await save({ claude: null })
  assert.deepEqual(await written(), ['- yammy-level: ux', '- agents-models: claude:own'])
  assert.deepEqual(await read(), [['claude', null], ['codex', 'difficulty'], ['agy', 'difficulty']])
  await save({ claude: null, codex: 'difficulty' })
  assert.deepEqual(await written(), ['- yammy-level: ux', '- agents-models: claude:own'])
})

test('setup without a changed choice leaves the choices alone', async t => {
  const { root, written } = await project(t)
  const save = fields => saveSetup({ root, yammyLevel: 'ux', ...fields }, { catalog: () => assert.fail('no model to check') })
  for (const fields of [{}, { models: {} }, { models: { claude: 'difficulty' } }]) await save(fields)
  assert.deepEqual(await written(), ['- yammy-level: ux'])
})

test('setup refuses a model the tool does not list and writes nothing', async t => {
  const { save, file } = await project(t)
  const before = await readFile(file, 'utf8')
  for (const models of [{ claude: 'sol' }, { codex: 'old' }, { agy: 'opus' }, { claude: 'opus', codex: 'gone' }, { other: null }, { claude: 1 }, null, 'claude:opus', []]) {
    await assert.rejects(save({ models }), { name: 'SkillPackageError' }, JSON.stringify(models))
    await assert.rejects(save({ models, global: true }), { name: 'SkillPackageError' }, JSON.stringify(models))
  }
  assert.equal(await readFile(file, 'utf8'), before)
  await assert.rejects(readFile(globalSettingsFile()), { code: 'ENOENT' })
})

const inspect = async () => ({ providers: ['claude', 'codex', 'agy'].map(provider => ({ provider, compatible: true })) })
const named = tools => tools.map(({ tool, models, names, own }) => [tool, models, names, own])

test('setup names each model with its version and the model of the tool\'s own setting, read once for a tool', async t => {
  const { root } = await project(t)
  const asked = []
  const own = async tool => {
    asked.push(tool)
    return { claude: 'claude-opus-5-6', codex: 'gpt-5.6-sol' }[tool]
  }
  const { tools } = await readSetup({ root, env: {} }, { inspect, catalog, own, reported: modelMemory() })
  assert.deepEqual(named(tools), [
    ['claude', ['opus', 'sonnet'], { opus: 'opus 5.6', sonnet: 'sonnet' }, { model: 'claude-opus-5-6', name: 'opus 5.6' }],
    ['codex', ['sol'], { sol: 'sol' }, { model: 'gpt-5.6-sol', name: 'gpt-5.6-sol' }],
    ['agy', [], {}, null],
  ])
  // A tool that is not installed is not asked.
  assert.deepEqual(asked.sort(), ['claude', 'codex'])
})

test('setup whose reader fails gives names without a version and no own setting, and asks once', async t => {
  const { root } = await project(t)
  const asked = []
  const own = tool => {
    asked.push(tool)
    if (tool === 'claude') throw new Error('cannot start')
    return Promise.reject(new Error('timed out'))
  }
  const { tools } = await readSetup({ root, env: {} }, { inspect, catalog, own, reported: modelMemory() })
  assert.deepEqual(named(tools).slice(0, 2), [['claude', ['opus', 'sonnet'], { opus: 'opus', sonnet: 'sonnet' }, null], ['codex', ['sol'], { sol: 'sol' }, null]])
  assert.deepEqual(asked.sort(), ['claude', 'codex'])
})

test('the own setting is read by one command that calls no model, and a tool that is silent or missing gives null', async t => {
  const { root } = await project(t)
  const started = []
  const fake = says => (command, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
    child.kill = () => {
      child.stdout.end()
      setImmediate(() => child.emit('close', null))
      return true
    }
    started.push({ command, args, cwd: options.cwd })
    setImmediate(() => says(child))
    return child
  }
  const read = (spawn, timeout) => ownSetting({ tool: 'claude', cwd: root, env: {}, spawn, timeout })
  assert.equal(await read(fake(child => child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-6' }) + '\n'))), 'claude-opus-5-6')
  assert.equal(await read(fake(() => {}), 20), null)
  assert.equal(await read(fake(child => {
    child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' }))
    child.kill()
  })), null)
  assert.equal(started.length, 3, 'nothing is tried again')
  assert.ok(started.every(({ command, args, cwd }) => command === 'claude' && args.join(' ').includes('-p /usage') && cwd === root))
})

test('setup reads and saves by difficulty as a choice of its own, without asking for the models', async t => {
  const { root, written } = await project(t, '- agents-models: claude:difficulty,codex:sol\n')
  const read = await readSetup({ root, env: {} }, { inspect, catalog })
  assert.deepEqual(read.tools.map(({ tool, model }) => [tool, model]), [['claude', 'difficulty'], ['codex', 'sol'], ['agy', 'difficulty']])
  const save = models => saveSetup({ root, yammyLevel: 'ux', models }, { catalog: () => assert.fail('no model to check') })
  await save({ codex: 'difficulty' })
  assert.deepEqual(await written(), ['- agents-models: claude:difficulty,codex:difficulty', '- yammy-level: ux'])
  // Every tool back at its own setting.
  await save({ claude: null, codex: null })
  assert.deepEqual(await written(), ['- agents-models: claude:own,codex:own', '- yammy-level: ux'])
})
