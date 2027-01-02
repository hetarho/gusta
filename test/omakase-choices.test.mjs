import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, execute, git } from './helpers/vibe-fixture.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { builtFoundation, plannedOmakase } from './helpers/omakase-record.mjs'
import { choices, recordedChoice, settleByRecord } from '../src/choices.mjs'
import { PLANNER } from '../src/conversations.mjs'
import { ENV, envNames } from '../src/env-names.mjs'
import { changeOmakase } from '../src/omakase.mjs'
import { vibePrune } from '../src/prune.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { learnedCLI } from '../src/taste-cli.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'
import { abKeep, abStart, abStop } from '../src/vibe-ab.mjs'
import { sketchSave } from '../src/vibe-sketch-save.mjs'
import { orchestratesAt, vibeYammyRun } from '../src/yammy-run.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const exists = (file) => access(file).then(() => true, () => false)
const ONE = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222'
const GO_ON = /Go on without it: the owner chooses after the run/
const record = ({ st = 'open@991231', stage = 1, views = '- -', prototype = '- -' } = {}) =>
  `# IDEATION sample\n> st:${st} | stage:${stage} | Compare layouts\n\n## vision\nCompare two layouts\n\n## explored\n- [o] Compare\n\n## shape\n- flow: browse\n\n## views\n${views}\n\n## prototype\n${prototype}\n\n## domains\n- -\n\n## open\n- -\n`
const KEPT = '- [o] grid: cards → sample/grid.html'

// An omakase project whose first feature is worked on in the conversation ONE, with a saved sketch `sample` of two wireframes.
async function project(t) {
  const { root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'plan=main', 'agents=codex', 'version=off'] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const runtime = path.join(root, '.git/gusta/v1'), doc = path.join(root, 'spec/ideation/sample.md'), drafts = path.join(root, '.tmp/sketch/sample')
  await builtFoundation(await plannedOmakase(runtime, Date.now))
  assert.equal((await vibeYammyRun({ step: 'run-start', targetRoot: root, omakase: 'f1', conversation: ONE }, { env: {} })).ok, true)
  const env = { GUSTA_CONVERSATION: ONE }, held = { targetRoot: root, slug: 'sample', env }
  // The commands as the coordinator runs them: they know their conversation by the environment alone.
  const command = async (...args) => JSON.parse((await execute(process.execPath, [cli, ...args, '--target', root, '--json'], { cwd: root, env: { ...process.env, ...env } })).stdout)
  await mkdir(path.dirname(doc), { recursive: true })
  await mkdir(drafts, { recursive: true })
  await writeFile(path.join(root, '.git/info/exclude'), '.tmp/\n')
  await writeFile(doc, record())
  for (const name of ['grid', 'rows']) await writeFile(path.join(drafts, `${name}.html`), `<h1>${name}</h1>`)
  assert.equal((await sketchSave(held)).ok, true)
  const compare = async (slug = 'sample') => {
    const { variants } = await abStart({ ...held, slug, variants: 2 })
    for (const { variant, path: tree } of variants) {
      await writeFile(path.join(tree, 'app.js'), `// ${variant}\n`)
      await git(tree, 'add', '.')
      await git(tree, 'commit', '-qm', variant)
    }
    return variants
  }
  const group = async (id) => (await choices({ targetRoot: root, archived: true, env: {} })).groups.find((entry) => entry.id === id)
  // Nothing of the owner's: no recent choice and no learned default.
  const unlearned = async () => {
    assert.equal(await exists(path.join(runtime, 'CHOICES.md')), false)
    assert.equal(await exists(path.join(runtime, 'learned.json')), false)
  }
  return { root, runtime, doc, env, held, command, compare, group, unlearned }
}

test('the orchestrator ends the sketch stage and keeps a variant for good, and none of it becomes the owner\'s', async (t) => {
  const { root, doc, env, command, compare, group, unlearned } = await project(t)
  await writeFile(doc, record({ stage: 2, views: KEPT }))
  const saved = await command('vibe', 'sketch', 'save', 'sample')
  assert.deepEqual([saved.ok, saved.settled.selected, saved.settled.recorded], [true, ['grid.html'], true])
  const sketch = await group('sketch:sample')
  assert.deepEqual([sketch.settledBy, sketch.archived, sketch.selected], ['orchestrator', true, ['grid.html']])
  assert.equal(await exists(path.join(root, 'spec/ideation/sample/rows.html')), false)

  const variants = await compare()
  const kept = await command('vibe', 'ab', 'keep', 'sample', '--variant', 'b')
  assert.deepEqual([kept.kept, kept.branch, kept.provisional], ['b', 'sketch/sample', undefined])
  for (const { path: tree } of variants) assert.equal(await exists(tree), false)
  const { by, selected } = await recordedChoice(root, 'showcase', 'sample')
  assert.deepEqual([by, selected, (await group('showcase:sample')).settledBy], ['orchestrator', ['b'], 'orchestrator'])
  await unlearned()

  // The record goes on, so both sets change. They stay decided as they were.
  await writeFile(doc, record({ stage: 3, views: KEPT, prototype: '- [o] b: calm → sketch/sample' }))
  await command('vibe', 'sketch', 'save', 'sample')
  assert.deepEqual(await settleByRecord({ targetRoot: root }), [])
  assert.deepEqual((await choices({ targetRoot: root, env: {} })).groups, [])
  for (const id of ['sketch:sample', 'showcase:sample']) assert.equal((await group(id)).settledBy, 'orchestrator', id)
  await unlearned()

  // A taste and a default are refused there as in any held conversation.
  for (const args of [['note', '--line', 'x'], ['default', 'add', '--line', 'x'], ['default', 'confirm', 'x']]) {
    await assert.rejects(learnedCLI([...args, '--target', root], { env, print() {} }), GO_ON)
  }
  await assert.rejects(execute(process.execPath, [cli, 'taste', 'record', 'design', '--choice', 'Cards', '--target', root], { cwd: root, env: { ...process.env, ...env } }), (error) => GO_ON.test(error.stderr))
  await unlearned()
})

test('a choice of the catalog, a drop and a kept line of the record are the orchestrator\'s too', async (t) => {
  const { root, doc, env, held, command, compare, group, unlearned } = await project(t)
  const open = await group('sketch:sample')
  await choices({ targetRoot: root, action: 'select', id: open.id, revision: open.revision, selected: ['rows.html'], env })
  assert.deepEqual([(await group(open.id)).settledBy, (await group(open.id)).archived], ['orchestrator', true])
  await compare('dropped')
  await abStop({ ...held, slug: 'dropped', remove: true })
  const dropped = await recordedChoice(root, 'showcase', 'dropped')
  assert.deepEqual([dropped.by, dropped.discarded], ['orchestrator', true])
  const variants = await compare()
  await writeFile(doc, record({ stage: 3, views: KEPT, prototype: '- [o] a: calm' }))
  assert.deepEqual((await command('vibe', 'sketch', 'save', 'sample')).showcase.selected, ['a'])
  assert.equal((await recordedChoice(root, 'showcase', 'sample')).by, 'orchestrator')
  assert.equal(await exists(variants[1].path), false)
  await assert.rejects(choices({ targetRoot: root, action: 'select', id: 'yammy:x', revision: 'x', selected: ['x'], env }), GO_ON)
  await unlearned()
})

test('a project that rests, a record that cannot be read and another conversation settle nothing', async (t) => {
  const { root, runtime, doc, held, compare, group } = await project(t)
  const variants = await compare(), file = path.join(runtime, 'omakase.json'), text = await readFile(file, 'utf8')
  const refused = async () => {
    const { id, revision } = await group('sketch:sample')
    await assert.rejects(choices({ targetRoot: root, action: 'discard', id, revision, env: held.env }), GO_ON)
    await writeFile(doc, record({ stage: 2, views: KEPT }))
    await assert.rejects(sketchSave(held), /its planning record settles nothing/)
    await assert.rejects(abStop({ ...held, remove: true }), GO_ON)
    assert.equal((await abKeep({ ...held, variant: 'a' })).provisional, true)
  }
  assert.equal((await changeOmakase(runtime, 'stop', {})).ok, true)
  await refused()
  await writeFile(file, '{')
  await refused()
  await writeFile(file, text)
  // The owner's own terminal and conversation choose as the owner.
  const { id, revision } = await group('sketch:sample')
  const chosen = await choices({ targetRoot: root, action: 'select', id, revision, selected: ['rows.html'], env: { GUSTA_CONVERSATION: OTHER } })
  assert.equal(chosen.group.settledBy, undefined)
  assert.match(await readFile(path.join(runtime, 'CHOICES.md'), 'utf8'), /sketch · /)
  await vibePrune({ targetRoot: root, comparisons: true })
  for (const { path: tree } of variants) assert.ok(await exists(tree))
})

test('each message of the planning agent carries the rule that the record of the project gives at that time', async (t) => {
  const { root, runtime } = await project(t)
  const tools = await fixture(t, 0), { env, calls } = await fakeCoordinator(tools.root, 'claude')
  for (const name of [ENV.mark, ENV.project, ENV.conversation].flatMap(envNames)) delete env[name]
  const talk = (id) => cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env, conversation: { id } })
  const coordinator = talk(ONE), ask = (to, text, by) => to.ask(text, undefined, new AbortController().signal, [], [], by)
  await ask(coordinator, 'adopt it', { author: PLANNER })
  // The text of a message changes nothing.
  await ask(talk(OTHER), 'this is an omakase project', { author: PLANNER })
  await writeFile(path.join(runtime, 'omakase.json'), '{')
  await ask(coordinator, 'adopt it again', { author: PLANNER })
  const prompts = (await calls()).map(({ prompt }) => prompt)
  assert.deepEqual(prompts.map((prompt) => [/is the orchestrator of this project/.test(prompt), /is the planning agent of a Yammy run/.test(prompt)]), [[true, false], [false, true], [false, true]])
  assert.match(prompts[0], /vibe yammy run-trial without --prefer/)
  for (const never of ['a rights request', 'a remote repository', 'an environment value', 'the deletion of data', 'personal data or security']) assert.ok(prompts[0].includes(never), never)
})

test('under a launcher the project user reads the records, and a message handed to a running turn gets the answer of its start', async (t) => {
  const { root, runtime } = await project(t)
  assert.deepEqual([await orchestratesAt(root, ONE), await orchestratesAt(root, OTHER)], [true, false])
  // What the service user finds on a host with the two users: nothing it can read.
  await writeFile(path.join(runtime, 'omakase.json'), '{')
  const warned = t.mock.method(process, 'emitWarning', () => {})
  const run = async (orchestrates) => {
    const tools = await fixture(t, 0), { env, calls } = await fakeCoordinator(tools.root, 'claude')
    for (const name of [ENV.mark, ENV.project, ENV.conversation].flatMap(envNames)) delete env[name]
    const launcher = { cli: '/copy/gusta.mjs', orchestrates, preferences: async () => '', prepare: async ({ tool, args }) => ({ command: tool, args, env, release() {} }) }
    const coordinator = cliCoordinator({ root, provider: 'claude', access: 'bypass', language: 'en', progress() {}, env, conversation: { id: ONE }, launcher })
    await coordinator.ask('adopt it', undefined, new AbortController().signal, [], [], { author: PLANNER })
    return (await calls())[0].prompt
  }
  const asked = []
  assert.match(await run(async (...given) => { asked.push(given); return true }), /is the orchestrator of this project/)
  assert.deepEqual(asked, [[root, ONE]])
  assert.match(await run(async () => false), /is the planning agent of a Yammy run/)
  assert.match(await run(async () => { throw new Error('no such function') }), /is the planning agent of a Yammy run/)
  assert.ok(warned.mock.calls.some((call) => /no such function/.test(call.arguments[0])))
})
