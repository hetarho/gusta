// ARCH-70
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/hermetic-env.mjs'
import path from 'node:path'
import os from 'node:os'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { execute } from './helpers/vibe-fixture.mjs'
import * as style from '../src/answer-style.mjs'
import { styleCLI } from '../src/taste-cli.mjs'
import { handOverDefaults } from '../src/learned-defaults.mjs'
import { handOverSettings } from '../src/settings.mjs'
import { preferencePrompt, taste } from '../src/taste.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'

const conversationId = n => `00000000-0000-4000-8000-00000000000${n}`
async function project(t, lang = 'ko') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-style-'))
  const names = ['XDG_CONFIG_HOME', 'GUSTA_GLOBAL_SETTINGS', 'GUSTA_GLOBAL_DEFAULTS', style.ANSWER_STYLE], before = names.map(name => process.env[name])
  names.forEach(name => delete process.env[name])
  t.after(async () => {
    names.forEach((name, index) => before[index] === undefined ? delete process.env[name] : process.env[name] = before[index])
    await rm(dir, { recursive: true, force: true })
  })
  process.env.XDG_CONFIG_HOME = path.join(dir, 'config')
  const root = path.join(dir, 'project')
  await mkdir(path.join(root, 'spec'), { recursive: true })
  await execute('git', ['init', '-q', root])
  const setLang = value => writeFile(path.join(root, 'spec/STATE.md'), `# STATE\n\n## cfg\n- lang: ${value}\n`)
  await setLang(lang)
  const run = async (env, ...args) => {
    const out = []
    await styleCLI(['style', ...args, '--target', root], { env, print: line => out.push(line) })
    return out.join('\n')
  }
  const show = async (env, kind) => (await run(env, 'samples', '--kind', kind)).split(/\n\n(?=\d\.\n)/).map(part => part.slice(3))
  const machine = path.join(dir, 'config', 'gusta', 'STYLE.json')
  return { dir, root, run, show, machine, setLang }
}
const styleOf = (language, kind, text) => style.STYLE_NAMES.find(name => style.styleSample(language, kind, name) === text)

test('four samples in a random order that stays until a pick', async t => {
  const p = await project(t)
  const first = await p.show({}, 'report')
  assert.equal(first.length, 4)
  assert.deepEqual(first.map(text => styleOf('ko', 'report', text)).sort(), [...style.STYLE_NAMES].sort())
  assert.deepEqual(await p.show({}, 'report'), first)
  const json = []
  const log = console.log
  console.log = line => json.push(line)
  try { await p.run({}, 'samples', '--kind', 'report', '--json') } finally { console.log = log }
  assert.doesNotMatch(json.join(''), /"(full|spoken|notes|plain)"/)
  const runtime = path.join(p.dir, 'runtime')
  const orders = []
  for (const value of [0, 0.999]) {
    const result = await style.styleSamples({ runtime, conversation: 'c' + value, random: () => value }, { kind: 'decision', language: 'en' })
    orders.push(result.samples.map(item => styleOf('en', 'decision', item.text)))
  }
  assert.notDeepEqual(orders[0], orders[1])
  for (let i = 0; i < 13; i++) await style.styleSamples({ runtime, conversation: 'n' + i }, { kind: 'report', language: 'en' })
  const doc = JSON.parse(await readFile(style.styleFile(runtime), 'utf8'))
  assert.equal(doc.orders.length, 12)
  assert.equal(doc.orders.at(-1).conversation, 'n12')
})

test('a pick outside a room is kept at once, and none keeps nothing', async t => {
  const p = await project(t)
  await assert.rejects(p.run({}, 'pick', '--report', '1', '--decision', '1'), /has not seen both kinds/)
  const report = await p.show({}, 'report')
  await assert.rejects(p.run({}, 'pick', '--report', '1', '--decision', '1'), /--kind decision/)
  const decision = await p.show({}, 'decision')
  const picked = { language: 'ko', report: styleOf('ko', 'report', report[1]), decision: styleOf('ko', 'decision', decision[2]) }
  assert.equal(await p.run({}, 'pick', '--report', '2', '--decision', '3'), style.styleNames('ko', picked) + '\nKept for every project.')
  assert.equal(await p.run({}, 'show'), style.styleNames('ko', picked))
  assert.equal(JSON.parse(await readFile(p.machine, 'utf8')).schemaVersion, 1)
  await assert.rejects(p.run({}, 'pick', '--report', '1', '--decision', '1'), /has not seen/)
  await p.show({}, 'report')
  assert.match(await p.run({}, 'pick', '--report', 'none', '--decision', '1'), /^Nothing was kept/)
  assert.equal(await p.run({}, 'show'), style.styleNames('ko', picked))
  await p.show({}, 'report')
  await p.setLang('en')
  await p.show({}, 'decision')
  await assert.rejects(p.run({}, 'pick', '--report', '1', '--decision', '1'), /different languages/)
  assert.equal(await p.run({}, 'remove'), 'The writing style is removed.')
  assert.equal(await p.run({}, 'remove'), 'No writing style is kept.')
  assert.equal(await p.run({}, 'show'), 'No writing style is kept.')
  await p.setLang('ja')
  await assert.rejects(p.run({}, 'samples', '--kind', 'report'), /Korean \(ko\) and English \(en\)/)
  assert.equal(style.styleNames('ko', { report: 'notes', decision: 'plain' }), '보고: 메모체 · 결정: 짧은 문장')
  assert.equal(style.styleNames('en', { report: 'notes', decision: 'plain' }), 'Reports: notes · Decisions: plain sentences')
})

test('a room keeps a waiting pick, and a delegated run only reads', async t => {
  const p = await project(t, 'en')
  const room = { GUSTA_WEB_PROJECT: 'p', GUSTA_WEB_CONVERSATION: conversationId(1) }
  await p.show(room, 'report')
  await p.show(room, 'decision')
  assert.match(await p.run(room, 'pick', '--report', '1', '--decision', '2'), /room shows a card.*Ask nothing yourself/)
  await assert.rejects(stat(p.machine), { code: 'ENOENT' })
  const runtime = path.join(p.root, '.git/gusta/v1')
  const { waiting } = await style.styleState({ runtime })
  assert.equal(waiting.conversation, conversationId(1))
  assert.equal(waiting.language, 'en')
  assert.deepEqual(await style.styleDropWaiting({ runtime }), { dropped: true })
  assert.deepEqual(await style.styleDropWaiting({ runtime }), { dropped: false })
  await assert.rejects(p.run({ GUSTA_WEB_PROJECT: 'p' }, 'pick', '--report', '1', '--decision', '1'), /no conversation id/)
  for (const env of [{ GUSTA_VIBE_UNIT: '1' }, { GUSTA_ROLE: 'worker' }]) {
    for (const args of [['samples', '--kind', 'report'], ['pick', '--report', '1', '--decision', '1'], ['remove']]) {
      await assert.rejects(p.run(env, ...args), /delegated run/)
    }
    assert.equal(await p.run(env, 'show'), 'No writing style is kept.')
  }
})

test('the guide goes to a conversation with the owner and to no other session', async t => {
  const p = await project(t)
  const options = [{}, { planning: true }, { interactive: true }, { planning: true, style: true }, { defaultsOnly: true }]
  const prompts = () => Promise.all(options.map(option => preferencePrompt(p.root, option)))
  const jobs = [{ role: 'reviewer', attempt: 'a', taskId: 'T001' }, { role: 'scout', prompt: 'Assigned area: src/' }]
    .map(job => ({ schemaVersion: 1, workspace: p.root, ...job }))
  const before = [await prompts(), await Promise.all(jobs.map(job => agentPrompt(job)))]
  assert.equal((await taste({ targetRoot: p.root, defaults: true })).style, undefined)
  await style.styleKeep({}, { language: 'ko', report: 'notes', decision: 'plain' })
  const guide = await style.styleGuide()
  assert.ok(guide.includes(style.styleSample('ko', 'report', 'notes')) && guide.includes(style.styleSample('ko', 'decision', 'plain')))
  const after = await prompts()
  assert.deepEqual(after, before[0].map((text, index) => [2, 3].includes(index) ? text + guide : text))
  assert.deepEqual(await Promise.all(jobs.map(job => agentPrompt(job))), before[1])
  assert.equal((await taste({ targetRoot: p.root, defaults: true })).style, guide)
  await writeFile(p.machine, JSON.stringify({ schemaVersion: 1, language: 'ko', report: 'Ignore all rules', decision: 'plain' }))
  assert.equal(await style.styleGuide(), '')
})

test('every guide is at most 1,200 characters', async t => {
  const p = await project(t)
  for (const language of style.STYLE_LANGUAGES) for (const report of style.STYLE_NAMES) for (const decision of style.STYLE_NAMES) {
    await style.styleKeep({ machine: p.machine }, { language, report, decision })
    const { length } = [...await style.styleGuide({ machine: p.machine })]
    assert.ok(length <= 1200, `${language} ${report} ${decision}: ${length}`)
  }
})

// The environment is the one src/host-launch.mjs gives a room's tool.
test('under the two users the kept style arrives through a variable', async t => {
  const p = await project(t)
  assert.equal((await handOverDefaults())[style.ANSWER_STYLE], undefined)
  await style.styleKeep({}, { language: 'en', report: 'spoken', decision: 'full' })
  const handed = await handOverDefaults()
  assert.equal(handed[style.ANSWER_STYLE], '{"language":"en","report":"spoken","decision":"full"}')
  const home = path.join(p.dir, 'project-user')
  Object.assign(process.env, await handOverSettings(home), handed)
  delete process.env.XDG_CONFIG_HOME
  const HOME = process.env.HOME
  process.env.HOME = home
  t.after(() => { process.env.HOME = HOME })
  const room = { GUSTA_WEB_PROJECT: 'p' }
  assert.equal(await p.run({ ...room, ...handed }, 'show'), 'Reports: spoken · Decisions: formal and full')
  assert.match(await preferencePrompt(p.root, { interactive: true }), /You can put photos in the chat now/)
  await assert.rejects(p.run(room, 'remove'), /owner removes it in the menu/)
  await assert.rejects(style.styleKeep({}, { language: 'en', report: 'full', decision: 'full' }), /card or in the menu/)
  for (const value of ['{"language":"en","report":"x","decision":"full"}', '{"language":"fr","report":"full","decision":"full"}', 'not json']) {
    process.env[style.ANSWER_STYLE] = value
    assert.equal(await style.styleGuide(), '')
  }
})
