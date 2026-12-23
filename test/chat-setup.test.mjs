import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { readSetup, saveSetup } from '../src/chat-setup.mjs'
import { globalSettingsFile } from '../src/settings.mjs'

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

test('setup reads each tool with its selectable models and the current choice or automatic', async t => {
  const { root } = await project(t, '- agents-models: claude:sonnet,codex:old\n')
  const read = () => readSetup({ root, env: {} }, {
    inspect: async () => ({ providers: ['claude', 'codex', 'agy'].map(provider => ({ provider, compatible: true })) }), catalog,
  })
  const { tools } = await read()
  assert.deepEqual(tools.map(({ usageReason }) => usageReason), ['no-report-yet', 'tool-reports-none', 'tool-reports-none'])
  assert.deepEqual(tools.map(({ tool, models, model }) => [tool, models, model]),
    [['claude', ['opus', 'sonnet'], 'sonnet'], ['codex', ['sol'], null], ['agy', [], null]])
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
  assert.deepEqual(await written(), ['- agents-models: claude:opus', '- yammy-level: ux'])
  await save({ models: { claude: null } })
  assert.deepEqual(await written(), ['- agents-models: -', '- yammy-level: ux'])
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
})

test('setup without a changed choice leaves the choices alone', async t => {
  const { root, written } = await project(t)
  const save = fields => saveSetup({ root, yammyLevel: 'ux', ...fields }, { catalog: () => assert.fail('no model to check') })
  for (const fields of [{}, { models: {} }, { models: { claude: null } }]) await save(fields)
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
