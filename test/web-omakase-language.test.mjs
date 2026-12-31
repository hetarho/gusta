// The language of three texts in the conversations of an omakase project (WEB-68): the line that ends a proposal, the answer
// to advice and what stands in the place of a secret value in the first message of a proposal. No model or engine runs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { changeOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { languageFile, setUiLanguage } from '../src/ui-language.mjs'
import { projectId, webStateDir } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as omakaseModule from '../src/web-omakase.mjs'
import * as projectsModule from '../src/web-projects.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import * as yammyModule from '../src/web-yammy.mjs'
import { changeYammyRun, readYammyRun } from '../src/yammy-run.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'
import { plannedOmakase } from './helpers/omakase-record.mjs'

const SECRET = 'example-value-0123456789abcdef'
const DONE = { en: 'Done: Base', ko: '마쳤습니다: Base' }
const HIDDEN = { en: '(This text held a secret value and is not shown.)', ko: '(비밀 값이 들어 있어 표시하지 않습니다.)' }
const WORKING = { en: 'Taken as advice. The orchestrator reads it before its next message, and the work goes on.', ko: '조언으로 전했습니다. 오케스트레이터가 다음 메시지를 쓰기 전에 읽고, 작업은 계속됩니다.' }
const RESTING = { en: 'Taken as advice. The orchestrator reads it once the work goes on.', ko: '조언으로 전했습니다. 작업이 다시 이어지면 오케스트레이터가 읽습니다.' }
// The recorded language, that of the server (null: it cannot be read) and the one that is written.
const CASES = [['ko', 'en', 'ko'], ['en', 'ko', 'en'], ['ko', null, 'ko'], [undefined, 'ko', 'ko'], ['fr', 'ko', 'ko'], [undefined, null, 'en']]

async function display(language) {
  rmSync(languageFile(), { recursive: true, force: true })
  if (language) await setUiLanguage(language)
  else mkdirSync(languageFile(), { recursive: true })
}

// A project whose foundation is due.
async function setup(t, language, shown) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-language-'))), folders = path.join(base, 'root'), root = path.join(folders, 'app')
  const saved = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(key => [key, process.env[key]])
  Object.assign(process.env, { XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') })
  const running = []
  t.after(async () => {
    for (const service of running.reverse()) await service.dispose?.()
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(base, { recursive: true, force: true })
  })
  mkdirSync(path.join(root, 'spec'), { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- agents: claude\n- land: main\n')
  // Without a GUSTA of this version the room is held, and no proposal begins.
  mkdirSync(path.join(root, '.claude/skills/gusta'), { recursive: true })
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root, SERVER_VERSION)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  const runtime = path.join(root, '.git/gusta/v1'), id = projectId(root)
  await plannedOmakase(runtime, Date.now, { features: 1, language: language === 'fr' ? undefined : language })
  if (language === 'fr') writeFileSync(omakaseFile(runtime), JSON.stringify({ ...JSON.parse(readFileSync(omakaseFile(runtime), 'utf8')), language }))
  await display(shown)
  const env = { PATH: process.env.PATH, HOME: base, XDG_STATE_HOME: path.join(base, 'state'), OPENAI_API_KEY: SECRET }
  const journal = createJournal({ dir: path.join(webStateDir(env), 'events') })
  const context = { root: folders, env, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600', services: {}, deps: { projectAccess: async () => null } }
  return { id, root, runtime, env, journal, context, services: context.services, running, project: { id, name: 'app', root } }
}

// The proposal loop with a stand-in for the rooms, which keeps what is written. `finish`: called before the proposal ends.
async function proposals(t, language, shown, finish = () => {}) {
  const at = await setup(t, language, shown), told = [], written = [], kept = []
  at.services.rooms = { startable: async () => 'claude', kit: async () => null, changesKit: () => false, rests: () => true, yammyChanged: async () => {},
    write: async (id, conversation, turn) => { written.push(turn); return true },
    tell: async (id, text) => { told.push(text); kept.push(text) } }
  at.services.conversations = { startRun: async (place, { accept }) => { const id = '11111111-1111-4111-8111-111111111111'; return await accept(id) ? { id } : null } }
  at.services.exhibits = { exhibits: async () => ({ sketch: { waiting: [] }, showcase: { waiting: [] } }) }
  Object.assign(at.context.deps, {
    openConversation: async () => ({ read: async () => ({ turns: [{ told: kept }] }) }),
    askPlanner: async ({ id }) => {
      await finish(at, kept)
      return changeYammyRun(at.runtime, 'finish', { id, state: 'complete', title: 'Base', commit: 'abc' })
    } })
  const yammy = yammyModule.create(at.context)
  at.running.push(yammy)
  const run = await yammy.propose(at.project, { omakase: 'foundation', title: 'Title', text: 'Text', provider: 'claude', language: 'ko', changed() {} })
  return { ...at, told, written, run }
}

test('a proposal ends with its line in the recorded language, and no failed read of a language holds its end', async t => {
  for (const [language, shown, expected] of CASES) await t.test(`${language} ${shown}`, async t => {
    const { told, written, run, runtime } = await proposals(t, language, shown)
    assert.deepEqual(told, [DONE[expected]])
    assert.equal(run.state, 'complete')
    assert.ok(run.closed && run.told)
    assert.ok((await readYammyRun(runtime)).run.told)
    assert.equal(written[0].language, 'ko', 'the first message has the language that the caller gave')
  })
})

test('a proposal ends in the language recorded at its end, and with one line where the other language has it already', async t => {
  await t.test('changed while it worked', async t => {
    const { told } = await proposals(t, 'en', 'en', ({ runtime }) => changeOmakase(runtime, 'language', { language: 'ko' }))
    assert.deepEqual(told, [DONE.ko])
  })
  for (const before of ['en', 'ko']) await t.test(`told in ${before}`, async t => {
    const { told, run } = await proposals(t, before === 'en' ? 'ko' : 'en', 'en', (at, kept) => { kept.push(DONE[before]) })
    assert.deepEqual(told, [])
    assert.ok(run.closed && run.told)
  })
  await t.test('a record that cannot be read', async t => {
    const { told, run } = await proposals(t, 'en', 'ko', ({ context }) => {
      // As the project user where there is one: only the read of the omakase record at the end fails.
      let reads = 0
      context.deps.projectAccess = async () => ({ invoke: async (module, name, ...args) => {
        if (name === 'readOmakase') { reads++; throw new Error('no record') }
        return (await import(new URL(module, new URL('../src/', import.meta.url))))[name](...args)
      } })
      t.after(() => assert.equal(reads, 1))
    })
    assert.deepEqual(told, [DONE.ko])
    assert.ok(run.closed && run.told)
  })
})

// The real rooms and the owner's word. `proposed`: what the loop gave to the proposal, which never ends.
async function rooms(t, language, shown) {
  const at = await setup(t, language, shown), { services, context } = at, proposed = []
  await registerProject({ targetRoot: at.root, exact: true, mark: false, kitless: true })
  services.projects = projectsModule.create(context)
  services.conversations = conversationsModule.create(context)
  services.rooms = roomsModule.create(context)
  services.yammy = { now: () => null, starts: () => false, writes: () => [], stop: async () => false, propose: (project, options) => { proposed.push(options); return new Promise(() => {}) } }
  const { id: conversation } = await services.conversations.create(`room:${at.id}`)
  writeFileSync(path.join(webStateDir(at.env), 'omakase-consents.json'), JSON.stringify({ [at.id]: { conversation } }))
  services.omakase = await omakaseModule.create(context)
  at.running.push(services.conversations, services.rooms, services.omakase)
  const texts = type => at.journal.since(0, [`room:${at.id}`]).filter(({ kind, data }) => kind === 'frame' && data.type === type).map(({ data }) => data.text)
  return { ...at, conversation, proposed, texts, write: text => services.rooms.receive(at.id, { type: 'send', text, conversation }) }
}

test('advice is answered in the recorded language while the work goes on and while it rests', async t => {
  for (const [language, shown, expected] of CASES) await t.test(`${language} ${shown}`, async t => {
    const room = await rooms(t, language, shown), answers = () => room.texts('answer').filter(text => [WORKING, RESTING].some(words => Object.values(words).includes(text)))
    await room.write('Keep it short.')
    await changeOmakase(room.runtime, 'stop')
    await room.write('Use green.')
    assert.deepEqual(answers(), [WORKING[expected], RESTING[expected]])
    // What stands keeps its language, and the next answer has the new one. Work without a recorded one takes no change.
    const other = expected === 'ko' ? 'en' : 'ko', next = ['ko', 'en'].includes(language) ? other : expected
    await changeOmakase(room.runtime, 'language', { language: other })
    await room.write('No sound.')
    assert.deepEqual(answers(), [WORKING[expected], RESTING[expected], RESTING[next]])
    assert.deepEqual((await readOmakase(room.runtime)).advice.map(({ text }) => text), ['Keep it short.', 'Use green.', 'No sound.'])
  })
})

test('a refusal of advice keeps the display language, and nothing is kept', async t => {
  const room = await rooms(t, 'ko', 'en')
  await assert.rejects(room.write('x'.repeat(2001)), /^Error: Advice can contain up to/)
  await assert.rejects(room.write(`Use ${SECRET}`), /^Error: The text holds a secret value/)
  await assert.rejects(room.write('/status'), /^Error: While Yammy Omakase works here/)
  assert.deepEqual((await readOmakase(room.runtime)).advice, [])
})

test('the first message of a proposal hides a secret value in the language that the work had when it opened', async t => {
  for (const [language, shown, expected] of CASES) await t.test(`${language} ${shown}`, async t => {
    const room = await rooms(t, language, shown)
    await room.services.omakase.resume()
    for (let n = 0; !room.proposed.length; n++) {
      assert.ok(n < 500, 'nothing was proposed')
      await delay(10)
    }
    const [{ title, text, provider, language: given }] = room.proposed
    assert.deepEqual([given, title], [expected, { en: 'Foundation', ko: '기초' }[expected]])
    await room.services.rooms.write(room.id, room.conversation, { message: '22222222-2222-4222-8222-222222222222', messages: [title], answer: `${text} ${SECRET}`, provider, language: given })
    assert.equal(room.texts('answer').at(-1), HIDDEN[expected])
  })
})
