// The loop that leads an omakase project (ARCH-59): real rooms, conversations, notices, proposals and records. What a model
// would answer is injected: the core's own step, the orchestrator of a proposal and the coordinator's Claude.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { openConversation, PLANNER } from '../src/conversations.mjs'
import { create as createTimer } from '../src/host-yammy.mjs'
import { endLanded, LOOK_SERVE, serveLanded, servingOf } from '../src/omakase-serve.mjs'
import { changeOmakase, nextOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { takePictures } from '../src/page-pictures.mjs'
import { allowRoute, filterAnswer } from '../src/publish-external-allow.mjs'
import { CONTRACT, projectId, webStateDir } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import { create, OMAKASE_LOOP, routes } from '../src/web-omakase.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import * as yammyModule from '../src/web-yammy.mjs'
import { changeYammyRun, readYammyRun } from '../src/yammy-run.mjs'
import { claudeLine } from './helpers/fake-coordinator.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'
import { leaveLook, known, questions, objection, answers, passTrial } from './helpers/omakase-record.mjs'

Object.assign(yammyModule.YAMMY, { lookMs: 5, waitMs: 10, heldMs: 10 })
Object.assign(OMAKASE_LOOP, { lookMs: 10, waitMs: 10, heldMs: 10 })
const tool = (...models) => ({ installed: true, loggedIn: true, models: models.map(model => ({ model, efforts: ['medium', 'high'] })) })
const FINDING = { text: 'The list does not load.', blocking: true }

// `leaves`: the proposals that end without a way. `blocks`: how many reviews of the whole find what blocks. `before(call)` is
// asked before each answer of a model with its name: a promise holds that answer back until it resolves.
async function setup(t, { leaves = [], blocks = 0, features = ['Timer', 'Sounds'], before = () => {}, looks = { findBrowser: async () => '/browser', serveLanded: async () => null } } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-loop-'))), root = path.join(base, 'omakase-aaaaaa'), bin = path.join(base, 'bin')
  const kept = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(key => [key, process.env[key]]), log = path.join(base, 'prompts')
  Object.assign(process.env, { XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') })
  for (const folder of [path.join(root, 'spec'), path.join(root, '.claude/skills/gusta'), bin]) mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: acceptEdits\n- land: main\n- push: false\n- yammy-interval: 1h\n')
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root, SERVER_VERSION)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2)
if (args.includes('--help') || args.includes('--version') || args[0] === 'auth') process.exit(0)
const prompt = ${claudeLine}[0].text, last = prompt.slice(Math.max(0, prompt.lastIndexOf('Message: ')))
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(last) + '\\n')
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'example-session' }))
console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] }, isReplay: true }))
const limit = ${JSON.stringify(path.join(base, 'limit'))}
if (fs.existsSync(limit)) {
  console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Number(fs.readFileSync(limit, 'utf8')) } }))
  console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'limit' }))
  process.exit(1)
}
console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'example-session', result: 'It is built.' }))
`, { mode: 0o755 })
  const id = projectId(root), place = `room:${id}`, project = { id, name: path.basename(root), root }, runtime = path.join(root, '.git/gusta/v1')
  const journal = createJournal({ dir: path.join(base, 'state/gusta/web/events') }), calls = []
  const read = () => readOmakase(runtime), change = async (step, input) => (await changeOmakase(runtime, step, input)).record
  // One answer of a model: `name` says which. A session that is killed answers nothing.
  async function model(name, signal) {
    calls.push(name)
    const killed = new Promise((_, reject) => {
      const kill = () => reject(new Error('killed'))
      if (signal.aborted) kill()
      signal.addEventListener('abort', kill, { once: true })
    })
    killed.catch(() => {})
    await Promise.race([Promise.resolve(before(name, calls.filter(call => call === name).length)), killed])
  }
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600', services: {},
    env: { PATH: bin + path.delimiter + process.env.PATH, HOME: base, XDG_STATE_HOME: path.join(base, 'state') },
    deps: { projectAccess: async () => null, accountSignIn: async () => true, ownModel: async () => null,
      agentCatalog: async () => buildCatalog({ claude: tool('opus'), codex: tool('gpt-sol') }, ['claude', 'codex']),
      omakaseLooks: looks,
      // As `vibe omakase next`: one round, one review or the plan.
      async askOmakase({ args, signal }) {
        assert.deepEqual(args, ['vibe', 'omakase', 'next', '--target', root, '--json'])
        const record = await read(), { step, round, discussion, missing, id: look } = nextOmakase(record, Date.now())
        if (step === 'look-words') { await leaveLook(change, look); return { ok: true, did: step } }
        // With no step due it writes the report of the end.
        await model(['message', 'final-review'].includes(step) ? `${step} ${round}` : step === 'none' ? 'report' : step, signal)
        if (step === 'message') for (const participant of missing) await change(step, { participant, round, discussion, line: `Line ${round} of ${participant}`, text: `Text ${round} of ${participant}`,
          ...(round === 1 && { ideas: [{ known, name: `Idea of ${participant}`, purpose: 'Helps', who: 'People', instead: 'Existing tools', better: 'Easier' }] }), ...(round === 3 && { ranking: ['i1', 'i2'] }) })
        else if (step === 'plan') await change(step, { questions, name: 'Tea Timer', purpose: 'Times tea', vision: ['People forget their tea.'], features: features.map(title => ({ title, want: `The ${title} works.` })) })
        else if (step === 'plan-review') await change(step, { participant: missing[0], findings: [{ ...objection, text: 'Sounds are late.' }] })
        else if (step === 'settle-plan') await passTrial(change, await change(step, { answers: [{ ...answers[0], answer: 'It comes second.' }] }))
        else if (step === 'final-review') await change(step, { participant: missing[0], findings: round <= blocks ? [FINDING] : [] })
        return { ok: true, did: step }
      },
      // As `vibe yammy run-next` of the orchestrator: one message, and then the end.
      async askPlanner({ id: run, signal }) {
        const { omakase, talk } = (await readYammyRun(runtime)).run
        await model(`${omakase} ${talk.length ? 'end' : 'talk'}`, signal)
        if (!talk.length) return { action: 'say', ...await changeYammyRun(runtime, 'next', { id: run, text: `Build ${omakase}.` }) }
        if (leaves.includes(omakase)) return { action: 'leave', text: 'No way.', ...await changeYammyRun(runtime, 'stop', { id: run, reason: 'leave', detail: 'No way.' }) }
        return { action: 'complete', text: `Built ${omakase}`, ...await changeYammyRun(runtime, 'finish', { id: run, state: 'complete', title: `Built ${omakase}`, commit: 'abc' }) }
      } },
  }
  const { services } = context
  let running = []
  const stop = async () => { for (const service of running.reverse()) await service.dispose(); running = [] }
  // Each start is one of the server, in the order of src/web-server.mjs.
  async function start() {
    await stop()
    for (const name of Object.keys(services)) delete services[name]
    const named = () => ({ ...project, name: services.omakase?.nameOf(id) ?? project.name })
    Object.assign(services, { previews: { productAddress: label => `https://${label}.preview.example`, list: async () => [] },
      projects: { list: async () => [named()], find: async key => key === id ? named() : undefined, make: async (_, { begin }) => { await begin(project); return { project, undo: async () => {} } } },
      exhibits: { exhibits: async () => ({ sketch: { waiting: [], past: [], unsaved: [] }, showcase: { waiting: [], past: [] } }) } })
    services.conversations = conversationsModule.create(context)
    services.rooms = roomsModule.create(context)
    services.notices = noticesModule.create(context)
    services.yammy = yammyModule.create(context)
    services.omakase = await create(context)
    running = [services.conversations, services.rooms, services.notices, services.yammy, services.omakase]
    await services.rooms.resume()
    await services.yammy.resume()
    await services.rooms.deliverKept()
  }
  t.after(async () => {
    await stop()
    for (const [key, value] of kept) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(base, { recursive: true, force: true })
  })
  const until = async (found, what = 'it never happened') => {
    for (let n = 0; !await found(); n++) {
      assert.ok(n < 1500, `${what}: ${calls.join(', ')}`)
      await delay(10)
    }
  }
  await start()
  const turns = async conversation => (await (await openConversation(root, conversation)).read(conversation, { limit: Infinity }))?.turns ?? []
  return {
    id, root, place, runtime, project, context, services, journal, calls, read, change, start, stop, until, turns,
    // The coordinator's account is at its limit until `at` (seconds).
    limit: at => writeFileSync(path.join(base, 'limit'), String(at)),
    press: () => services.omakase.start({ hours: 24 }),
    // The owner approves what is proposed, after which the work goes on by itself.
    async approve() {
      await until(() => services.omakase.now(id)?.state === 'proposing', 'nothing was proposed')
      assert.equal((await services.omakase.approve(id, { version: (await read()).proposals.at(-1).version })).state, 'building')
    },
    rewrite: fields => writeFileSync(omakaseFile(runtime), JSON.stringify({ ...JSON.parse(readFileSync(omakaseFile(runtime), 'utf8')), ...fields })),
    prompts: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    asked: () => until(async () => (await read()).state === 'asking' && services.omakase.now(id).state === 'asking', 'the work never ended'),
    // The report is asked for after the owner is, and holds nothing up.
    reported: () => until(() => calls.includes('report'), 'no report was asked for'),
    // The marked conversations in the order of their tabs: title, whether each is open and its state.
    tabs: async () => (await services.conversations.list(place, { open: true })).conversations.filter(({ mark }) => mark),
    // Beside the one request at the end, see test/web-omakase-owner.test.mjs.
    notices: () => journal.since(0, ['lobby']).filter(({ kind, data }) => kind === 'notice' && !(data.kind === 'question' && data.run)).map(({ data }) => data.summary),
    rooms: () => journal.since(0, ['lobby']).filter(({ kind, data }) => kind === 'rooms' && data).map(({ data }) => data),
  }
}
const CORE = ['message 1', 'message 2', 'message 4', 'message 3', 'plan', 'plan-review', 'settle-plan']
const proposal = name => [`${name} talk`, `${name} end`]
const RELEASES = [1, 2, 3].flatMap(() => proposal('release'))

test('the steps go from the discussion to the review, each feature in a marked conversation of its own, and nothing is told', async t => {
  const room = await setup(t, { leaves: ['f1'], features: ['Timer', 'Sounds', 'Themes'] }), { room: id, conversation } = await room.press()
  assert.equal(id, room.id)
  await room.approve()
  await room.asked()
  await room.reported()
  // A feature that was left out is followed by the next one.
  assert.deepEqual(room.calls, [...CORE, ...['foundation', 'design', 'f1', 'f2', 'f3'].flatMap(proposal), 'final-review 1', ...RELEASES, 'report'])
  const record = await room.read()
  assert.deepEqual([record.foundation.state, record.features.map(({ state, reason }) => [state, reason]), record.end.reason, record.repairs],
    ['landed', [['left', 'No way.'], ['landed', null], ['landed', null]], 'publish', 0])
  assert.match(record.end.detail, /nothing was published/)

  // Each tab has its title and is over: it asks nothing.
  const tabs = await room.tabs()
  assert.deepEqual(tabs.map(({ title, mark, state }) => [title, mark, state]), ['Foundation', 'Look', 'Timer', 'Sounds', 'Themes', 'Deployment', 'Deployment', 'Deployment'].map(title => [title, 'yammy', 'idle']))
  const runs = await readYammyRun(room.runtime)
  assert.deepEqual([runs.run.told, runs.run.closed, room.services.rooms.state(room.id)], [true, true, 'question'])
  const [, , left, sounds] = await Promise.all(tabs.map(({ id }) => room.turns(id)))
  assert.deepEqual(sounds.map(({ request, answer }) => [request, answer]), [['Sounds', 'The Sounds works.'], ['Build f2.', 'It is built.']])
  assert.equal(left.length, 2)
  const lines = room.journal.since(0, [room.place]).filter(({ data }) => data.type === 'notice').map(({ data }) => data.text)
  assert.deepEqual(lines.slice(0, 3), ['Done: Built foundation', 'Done: Built design', 'This proposal was left out: No way. Nothing was made.'])

  // The first conversation has what the participants wrote, as the planning agent's, each with its writer.
  const first = await room.turns(conversation)
  assert.deepEqual(first.map(({ parts }) => [parts.length, parts[0].messages.map(text => text.split('\n')[0]), new Set(parts[0].authors)]), [
    [1, ['Claude · Ideas', 'Codex · Ideas'], new Set([PLANNER])], [1, ['Claude · Objections', 'Codex · Objections'], new Set([PLANNER])], [1, ['Claude · Revision', 'Codex · Revision'], new Set([PLANNER])], [1, ['Claude · Vote', 'Codex · Vote'], new Set([PLANNER])],
    [1, ['Claude · Plan'], new Set([PLANNER])], [1, ['Codex · Review of the plan'], new Set([PLANNER])], [1, ['Codex · Review before the deployment'], new Set([PLANNER])]])
  assert.equal(first[0].parts[0].messages[1], 'Codex · Ideas\n\nLine 1 of p2\n\nText 1 of p2')
  assert.deepEqual(first.map(({ answer }) => answer.split('\n')[0]), ['The ideas:', 'After the objections:', 'After the revision:', 'The choice is "Idea of p1".', '1. Timer: The Timer works.', 'The plan of "Tea Timer" is settled.', 'Nothing blocks the deployment.'])
  assert.match(first[5].answer, /- It comes second\./)
  assert.equal((await room.services.conversations.read(room.place, conversation)).conversation.mark, null)

  // Every device followed the steps, and the settled name replaced the first one.
  const events = room.rooms().filter(({ omakase }) => omakase), steps = events.map(({ omakase }) => omakase.step)
  assert.deepEqual(steps.filter((step, index) => step !== steps[index - 1]), ['discussing', 'planning', 'trying', 'proposing', 'foundation', 'design', 'building', 'checking', 'publishing', 'asking'])
  assert.deepEqual([...new Set(events.map(({ name, omakase }) => `${name} ${omakase.named}`))], [`${room.project.name} false`, 'Tea Timer true'])
  assert.ok(events.some(({ state, omakase }) => state === 'working' && omakase.step === 'discussing'))
  assert.deepEqual([events.at(-1).omakase.landed, events.at(-1).omakase.planned, (await room.services.rooms.list())[0].omakase.state], [2, 3, 'asking'])
  assert.deepEqual(room.notices(), [])
})

test('language: a change applies to what is written from then on, and what stands is kept', async t => {
  let room
  room = await setup(t, { features: ['Timer'], before: name => name === 'f1 end' ? room.change('language', { language: 'ko' }) : undefined })
  const { conversation } = await room.services.omakase.start({ hours: 24, language: 'en' })
  await room.approve()
  await room.asked()
  assert.deepEqual((await room.tabs()).map(({ title }) => title), ['Foundation', 'Look', 'Timer', '배포', '배포', '배포'])
  const turns = await room.turns(conversation)
  assert.deepEqual(turns.map(({ answer }) => answer.split('\n')[0]), ['The ideas:', 'After the objections:', 'After the revision:', 'The choice is "Idea of p1".', '1. Timer: The Timer works.', 'The plan of "Tea Timer" is settled.', '배포를 막는 문제가 없습니다.'])
  assert.deepEqual([turns[0], turns.at(-1)].map(({ parts }) => parts[0].messages[0].split('\n')[0]), ['Claude · Ideas', 'Codex · 배포 전 검토'])
  assert.match((await room.read()).end.detail, /공개된 것이 없습니다/)
})

test('what blocks in the review is repaired and looked at again', async t => {
  const room = await setup(t, { blocks: 1, features: ['Timer'] }), { conversation } = await room.press()
  await room.approve()
  await room.asked()
  await room.reported()
  assert.deepEqual(room.calls.slice(CORE.length), [...proposal('foundation'), ...proposal('design'), ...proposal('f1'), 'final-review 1', ...proposal('repair'), 'final-review 2', ...RELEASES, 'report'])
  assert.deepEqual((await room.tabs()).map(({ title }) => title).slice(2, 5), ['Timer', 'Repair 1', 'Deployment'])
  assert.deepEqual((await room.turns(conversation)).slice(-2).map(({ answer }) => answer), ['Findings that block the deployment: 1.', 'Nothing blocks the deployment.'])
  assert.deepEqual(room.notices(), [])
})

test('a restart in each step goes on and sends no message twice', async t => {
  // Each model is cut at its first answer to each question, and answers the next server.
  let cut
  const room = await setup(t, { features: ['Timer'], before: (name, times) => times === 1 && !name.startsWith('release') ? new Promise(() => cut?.(name)) : undefined })
  const wanted = [...CORE, ...['foundation', 'design', 'f1'].flatMap(proposal), 'final-review 1']
  const next = () => new Promise(resolve => { cut = resolve })
  let reached = next()
  const { conversation } = await room.press()
  for (const name of wanted) {
    // The restart before left the proposal waiting.
    if (name === 'foundation talk') await room.approve()
    assert.equal(await Promise.race([reached, delay(15_000, 'nothing', { ref: false })]), name)
    reached = next()
    await room.start()
  }
  await room.asked()
  await room.reported()
  assert.deepEqual(room.calls, [...wanted.flatMap(name => [name, name]), ...RELEASES, 'report'])
  const tabs = await room.tabs(), first = await room.turns(conversation)
  assert.deepEqual(tabs.map(({ title }) => title), ['Foundation', 'Look', 'Timer', 'Deployment', 'Deployment', 'Deployment'])
  assert.deepEqual([first.length, new Set(first.map(({ message }) => message)).size], [7, 7])
  for (const { id } of tabs) assert.equal((await room.turns(id)).length, 2)
  assert.equal(room.prompts().length, tabs.length)
  const started = room.journal.since(0, [room.place]).filter(({ data }) => data.type === 'start').map(({ data }) => data.message)
  assert.equal(new Set(started).size, started.length)
  assert.deepEqual(room.notices(), [])
})

test('a wait for a limit calls no model until its time, also after a restart and within a proposal', async t => {
  let wait = null
  const room = await setup(t, { features: ['Timer'], before: name => name === wait?.name ? wait.reached() : undefined })
  // The model `name` meets a limit until `ms` from then on. Nothing is asked before, over a restart too.
  const limited = (name, ms) => new Promise(resolve => {
    wait = { name, reached: async () => {
      wait = null
      const until = new Date(Date.now() + ms).toISOString()
      await room.change('wait', { until })
      resolve({ until, calls: room.calls.length })
      // The core ends its command then, with nothing done.
      await new Promise(() => {})
    } }
  })
  const quiet = async ({ until, calls }) => {
    await room.start()
    assert.deepEqual([room.services.omakase.now(room.id).step, room.services.omakase.now(room.id).waitUntil], ['waiting', until])
    await room.until(() => room.calls.length > calls)
    assert.ok(Date.now() >= Date.parse(until), 'a model was asked before the time')
  }
  const talk = limited('message 2', 1200)
  await room.press()
  await quiet(await talk)
  await room.approve()
  await quiet(await limited('f1 end', 1200))
  await room.asked()
  assert.deepEqual([room.calls.filter(name => name === 'message 2').length, room.calls.filter(name => name === 'f1 end').length, room.notices()], [2, 2, []])
})

test('a coordinator at its limit does not end the proposal: the orchestrator is asked again once an account can run', async t => {
  let resets
  const room = await setup(t, { features: ['Timer'], before: name => name === 'f1 talk' ? room.limit(resets = Math.ceil(Date.now() / 1000) + 2) : undefined })
  await room.press()
  await room.approve()
  await room.until(async () => (await room.read()).waitUntil)
  assert.deepEqual([(await room.read()).waitUntil, room.calls.at(-1), (await readYammyRun(room.runtime)).run.state], [new Date(resets * 1000).toISOString(), 'f1 talk', 'working'])
  await room.until(() => room.calls.includes('f1 end'))
  assert.ok(Date.now() >= resets * 1000)
  const { talk } = (await readYammyRun(room.runtime)).run
  assert.match(talk.at(-1).text, /^\(This turn has no answer/)
  assert.deepEqual(room.notices(), [])
})

test('a limit in the session that builds makes the proposal wait, and the orchestrator hears what the planning answered', async t => {
  let resets
  const room = await setup(t, { features: ['Timer'] }), file = path.join(room.runtime, 'yammy-run.json'), line = room.services.rooms.lineOfRun
  const send = room.services.rooms.send
  room.services.rooms.send = async (...given) => {
    const sent = await send(...given), state = JSON.parse(readFileSync(file, 'utf8'))
    if (state.run.omakase === 'f1' && !state.run.build) writeFileSync(file, JSON.stringify({ ...state, run: { ...state.run, build: { at: new Date().toISOString(), tasks: ['T001'], id: `${state.run.id}/build`, sent: false } } }))
    return sent
  }
  room.services.rooms.lineOfRun = (...given) => {
    room.limit(resets = Math.ceil(Date.now() / 1000) + 2)
    return line(...given)
  }
  await room.press()
  await room.approve()
  await room.until(() => room.calls.includes('f1 end'))
  assert.ok(Date.now() >= resets * 1000)
  const { run } = await readYammyRun(room.runtime)
  assert.match(run.talk.at(-1).text, /^It is built\.\n\n\(This turn has no answer/)
  assert.deepEqual(room.notices(), [])
})

test('a first turn that meets its limit after it asked for the building gets no build message, and the proposal goes on', async t => {
  const room = await setup(t, { features: ['Timer'], before: name => name === 'f1 talk' ? room.limit(Math.ceil(Date.now() / 1000) + 2) : undefined })
  const file = path.join(room.runtime, 'yammy-run.json'), { rooms } = room.services, { send } = rooms, lines = []
  rooms.send = async (...given) => {
    const state = JSON.parse(readFileSync(file, 'utf8'))
    if (state.run.omakase === 'f1' && !state.run.build) writeFileSync(file, JSON.stringify({ ...state, run: { ...state.run, build: { at: new Date().toISOString(), tasks: ['T001'], id: `${state.run.id}/build`, sent: false } } }))
    return send(...given)
  }
  rooms.lineOfRun = async (...given) => { lines.push(given) }
  await room.press()
  await room.approve()
  await room.until(() => room.calls.includes('f1 end'))
  const { run } = await readYammyRun(room.runtime)
  assert.match(run.talk.at(-1).text, /^\(This turn has no answer/)
  // A repeated `run-build` is told to build in the session it has, which is a new one.
  assert.deepEqual([lines, run.build.sent], [[], true])
})

test('without an account that can run the work waits in place of its end', async t => {
  const room = await setup(t, { features: ['Timer'], before: name => name === 'settle-plan' ? void (room.context.deps.accountSignIn = async () => false) : undefined })
  await room.press()
  await room.approve()
  await room.until(async () => (await room.read()).waitUntil)
  assert.deepEqual([(await room.read()).state, room.calls.at(-1), await room.tabs()], ['building', 'settle-plan', []])
})

test('a held room waits and goes on after its update', async t => {
  const room = await setup(t, { features: ['Timer'], before: name => name === 'message 1' ? lockKit(room.root, '0.0.1') : undefined })
  await room.press()
  await room.until(async () => (await room.read()).messages.length === 2)
  const calls = room.calls.length
  await delay(150)
  assert.deepEqual([room.calls.length, room.services.omakase.writes(room.id)], [calls, []])
  lockKit(room.root, SERVER_VERSION)
  await room.approve()
  await room.asked()
  assert.equal(room.calls[1], 'message 2')
})

test('Yammy now and the interval start nothing in an omakase project, and Stop lets it rest', async t => {
  const room = await setup(t, { before: name => name === 'message 2' || name === 'f1 end' ? new Promise(resolve => { open = resolve }) : undefined }), logs = []
  let open
  const { conversation } = await room.press(), { services } = room
  await room.until(() => open)
  await assert.rejects(services.yammy.start(room.id), error => error.statusCode === 409 && error.data.reason === 'working' && error.data.conversation === conversation)
  await assert.rejects(services.rooms.receive(room.id, { type: 'send', text: '/gusta-yammy', conversation }), error => error.data.reason === 'working')
  const timer = createTimer({ ...room.context, log: line => logs.push(line), clock: () => Date.now() + 48 * 3600000 })
  await timer.begin()
  timer.dispose()
  assert.deepEqual([logs, (await readYammyRun(room.runtime)).run, services.omakase.writes(room.id), (await services.rooms.working()).map(({ conversation }) => conversation)], [[], null, [conversation], [conversation]])
  // No update of the project's GUSTA begins beside the session.
  await assert.rejects(services.rooms.changeKit(room.id, () => assert.fail('it began'), 'claude'), error => error.refused === 'working')
  open()
  await room.approve()
  await room.until(() => room.calls.at(-1) === 'f1 end')
  const { conversation: talk } = services.yammy.now(room.id)
  assert.equal(await services.yammy.stop(room.id, talk), true)
  await room.until(() => services.omakase.now(room.id).step === 'resting')
  assert.deepEqual([(await room.read()).resume, (await room.read()).features[0].state, room.calls.at(-1), room.notices()], ['building', 'working', 'f1 end', []])
})

test('a removed project is led no further, and a step that keeps failing ends the work with its error', async t => {
  let reached
  const gone = new Promise(resolve => { reached = resolve })
  const room = await setup(t, { before: name => name === 'foundation end' ? new Promise(() => reached()) : undefined })
  await room.press()
  await room.approve()
  await gone
  const calls = room.calls.length
  await room.services.rooms.close(room.id)
  room.services.omakase.forget(room.id)
  await delay(100)
  assert.deepEqual([room.calls.length, room.services.omakase.now(room.id), (await readYammyRun(room.runtime)).run.state], [calls, null, 'stopped'])

  const broken = await setup(t)
  broken.context.deps.askOmakase = async () => { throw new Error('the disk is full') }
  await broken.press()
  await broken.asked()
  const { end } = await broken.read()
  assert.deepEqual([end.reason, end.detail, broken.notices()], ['error', 'the disk is full', []])
})

// ---- The looks at the product

const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
// A product that is served and a browser that takes a picture of each page. `log` tells the order.
const camera = (log, { pages = ['/', '/list'], missing = [], shoot } = {}) => ({
  findBrowser: async () => '/browser',
  serveLanded: async () => { log.push('serve'); return { port: 21000, pages, before: ['/there'] } },
  tryLanded: async () => ({ commit: 'abc', results: [], reason: 'no-command' }),
  endLanded: async (_, { before }) => { log.push(`end ${before}`) },
  takePictures: shoot ?? (async ({ origin, paths, out }) => {
    log.push(`${origin} ${paths}`)
    return { ok: true, missing, files: paths.filter(page => !missing.includes(page)).map((page, index) => { const file = path.join(out, `${index}-390.png`); writeFileSync(file, Buffer.concat([PNG, Buffer.from([index])])); return { path: page, width: 390, file } }) }
  }),
})

test('each landed feature is looked at while the product runs, and its pictures are read by the id of the look', async t => {
  const log = [], room = await setup(t, { looks: camera(log, { pages: ['/', '/list', '/gone'], missing: ['/gone'] }), leaves: ['f2'], features: ['Timer', 'Sounds'] })
  const { conversation } = await room.press()
  await room.approve()
  await room.asked()
  // The feature that was left out has none, and the product has ended after its pictures.
  assert.deepEqual(log, ['serve', 'http://localhost:21000 /,/list,/gone', 'end /there'])
  const { looks: [look], ...record } = await room.read()
  assert.deepEqual([look.id, look.feature, look.seen, look.pictures.map(({ file }) => file), record.looks], ['l1', 'f1', true, ['looks/l1/0-390.png', 'looks/l1/1-390.png'], undefined])
  for (const { file } of look.pictures) assert.ok(existsSync(path.join(room.runtime, file)), file)
  assert.deepEqual(look.tried, { commit: 'abc', results: [], reason: 'no-command' })
  assert.deepEqual(look.missed, ['/gone'])

  // An external session reads the same, and no answer names a file.
  const { omakase } = room.services, shown = await omakase.record(room.id)
  assert.deepEqual(shown.looks, [{ id: 'l1', feature: 'f1', at: look.at, seen: true, state: 'skipped', pictures: [{ path: '/', width: 390 }, { path: '/list', width: 390 }], changes: [] }])
  assert.deepEqual(filterAnswer('roomOmakase', shown).looks, shown.looks)
  const { path: address } = CONTRACT.routes.omakasePicture, { handler } = routes({}, omakase).find(route => route.path === address)
  assert.deepEqual(allowRoute('GET', address.replace(':id', room.id).replace(':look', 'l1').replace(':picture', '1'), { projects: new Set([room.id]) }).params, { id: room.id, look: 'l1', picture: '1' })
  const get = (look, picture, id = room.id) => handler({ params: { id, look, picture } })
  // The server's copy: what a session writes in the project changes no picture.
  writeFileSync(path.join(room.runtime, look.pictures[1].file), 'other')
  assert.deepEqual(await get('l1', '1'), { type: 'image/png', body: Buffer.concat([PNG, Buffer.from([1])]) })
  for (const [name, picture, id] of [['l1', '2'], ['l2', '0'], ['..', '0'], ['l1', '../l1/0'], ['l1/../l1', '0'], ['l1', '0', 'other']]) {
    await assert.rejects(get(name, picture, id), error => error.statusCode === 404, `${name} ${picture}`)
  }
  const kept = path.join(webStateDir(room.context.env), 'omakase-looks', room.id)
  assert.ok(existsSync(kept))
  assert.ok(!(await room.turns(conversation)).some(({ answer }) => /no browser/.test(answer)))
  omakase.forget(room.id)
  await room.until(() => !existsSync(kept), 'the pictures stayed')
})

test('without a browser, a serve command or an answer the look goes on unseen, and a missing browser is told once', async t => {
  const log = [], ways = { browser: { findBrowser: async () => null, serveLanded: async () => null },
    command: { findBrowser: async () => '/browser', serveLanded: async () => null },
    start: { findBrowser: async () => '/browser', serveLanded: async () => { throw new Error('It ended.') } },
    answer: camera(log, { pages: ['/'], shoot: async () => ({ ok: false, reason: 'no-answer', missing: ['/'] }) }) }
  t.mock.method(process, 'emitWarning', () => {})
  for (const [way, looks] of Object.entries(ways)) await t.test(way, async t => {
    const room = await setup(t, { looks })
    await room.press()
    await room.approve()
    await room.asked()
    const missed = way === 'answer' ? ['/'] : []
    assert.deepEqual((await room.read()).looks.map(({ seen, pictures, missed }) => [seen, pictures, missed]), [[false, [], missed], [false, [], missed]])
    const told = room.journal.since(0, [room.place]).filter(({ data }) => data.type === 'notice' && /no browser/.test(data.text))
    assert.equal(told.length, way === 'browser' ? 1 : 0)
    if (way === 'browser') assert.equal(told[0].conversation, room.services.omakase.now(room.id).conversation)
  })
  assert.deepEqual(log, ['serve', 'end /there', 'serve', 'end /there'])
})

test('a stop during a look ends the product, and the look begins again', async t => {
  const log = []
  let shots = 0, dark
  const looks = camera(log, { shoot: async () => ++shots === 1 ? new Promise(resolve => { dark = () => resolve({ ok: false, reason: 'no-answer' }) }) : { ok: false, reason: 'no-answer' } })
  const room = await setup(t, { looks: { ...looks, endLanded: async (...args) => { await looks.endLanded(...args); dark?.() } }, features: ['Timer'] })
  await room.press()
  await room.approve()
  await room.until(() => dark, 'no picture was taken')
  assert.equal((await room.services.omakase.stop(room.id)).state, 'resting')
  await room.until(() => log.includes('end /there'), 'the product still runs')
  assert.deepEqual((await room.read()).looks, [])
  await room.services.omakase.goOn(room.id)
  await room.asked()
  assert.deepEqual([shots, (await room.read()).looks.map(({ seen }) => seen), log.at(-1)], [2, [false], 'end /there'])
})

test('a feature that a look dropped is not counted as planned', async t => {
  const room = await setup(t)
  await room.press()
  await room.until(async () => (await room.read()).state === 'proposing')
  await room.stop()
  const { features } = await room.read(), at = new Date().toISOString()
  room.rewrite({ state: 'resting', resume: 'building', features: [...features.length ? features : [{ id: 'f1', cycle: 1, title: 'Timer', want: 'It works.', state: 'landed', reason: null }], { id: 'f9', cycle: 1, title: 'Extra', want: 'More.', state: 'dropped', reason: 'Nobody needs it.', at }] })
  await room.start()
  const shown = await room.services.omakase.record(room.id)
  assert.equal(room.services.omakase.now(room.id).planned, shown.features.length - 1)
  assert.ok(CONTRACT.omakaseFeatureStates.includes(shown.features.at(-1).state))
})

test('the land branch is served by the commands of the architecture, and its worktree goes with what the build changed', async t => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-serve-'))), git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const server = "require('node:http').createServer((_, res) => res.end(require('node:fs').readFileSync('made') + [process.argv[2], process.env.DATA_DIR].join())).listen(process.env.PORT, '127.0.0.1')"
  mkdirSync(path.join(root, 'spec/ssot'), { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- land: main\n')
  writeFileSync(path.join(root, 'server.cjs'), server)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  git('add', '.')
  git('commit', '-q', '-m', 'start')
  assert.equal(await serveLanded(root), null)

  const architecture = '- ARCH-2 [o] Serving\n  - build: `echo built > made`\n  - serve: `node server.cjs`\n  - pages: `/` `/list` `list` `/`\n'
  assert.deepEqual(servingOf(architecture), { build: 'echo built > made', serve: 'node server.cjs', look: null, pages: ['/', '/list'] })
  writeFileSync(path.join(root, 'spec/ssot/ARCH.md'), architecture)
  git('add', '.')
  git('commit', '-q', '-m', 'commands')
  const { port, pages, before } = await serveLanded(root), url = `http://127.0.0.1:${port}/`
  t.after(() => endLanded(root, { before }).catch(() => {}))
  assert.deepEqual([pages, await (await fetch(url)).text(), git('worktree', 'list').trim().split('\n').length], [['/', '/list'], 'built\n,', 2])
  await endLanded(root, { before })
  await assert.rejects(fetch(url))
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1)

  // The look command serves in place of `serve`, after the build and without the data folder. `/` comes first.
  const inherited = process.env.DATA_DIR
  process.env.DATA_DIR = '/the/data'
  t.after(() => inherited === undefined ? delete process.env.DATA_DIR : process.env.DATA_DIR = inherited)
  const many = Array.from({ length: 13 }, (_, at) => `\`/p?at=${at}\``).join(' ')
  writeFileSync(path.join(root, 'spec/ssot/ARCH.md'), `${architecture.replace(/pages: .*/, `pages: ${many} \`//other\` \`/\``)}  - look: \`node server.cjs looked\`\n`)
  git('commit', '-q', '-am', 'look')
  const looked = await serveLanded(root)
  assert.deepEqual([looked.pages.length, looked.pages[0], looked.pages[1]], [12, '/', '/p?at=0'])
  assert.equal(await (await fetch(`http://127.0.0.1:${looked.port}/`)).text(), 'built\nlooked,')
  await endLanded(root, { before: looked.before })

  // A `/` that answers 500 costs its own address alone: the product is served, the others are pictured and `/` is missed.
  writeFileSync(path.join(root, 'server.cjs'), "require('node:http').createServer((req, res) => { res.statusCode = req.url === '/' ? 500 : 200; res.end('page') }).listen(process.env.PORT, '127.0.0.1')")
  writeFileSync(path.join(root, 'spec/ssot/ARCH.md'), architecture)
  git('commit', '-q', '-am', 'failing first page')
  const readyMs = LOOK_SERVE.readyMs, shots = mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-shots-'))
  t.after(() => { LOOK_SERVE.readyMs = readyMs; rmSync(shots, { recursive: true, force: true }) })
  LOOK_SERVE.readyMs = 20_000
  writeFileSync(path.join(shots, 'chromium'), `#!${process.execPath}\nconst file = process.argv.find(arg => arg.startsWith('--screenshot=')).slice(13)\nrequire('node:fs').writeFileSync(file, Buffer.from('${PNG.toString('hex')}', 'hex'))\n`, { mode: 0o755 })
  const partly = await serveLanded(root)
  const taken = await takePictures({ origin: `http://127.0.0.1:${partly.port}`, paths: partly.pages, out: path.join(shots, 'out') }, { env: { PATH: shots }, platform: 'linux' })
  await endLanded(root, { before: partly.before })
  assert.deepEqual([taken.ok, taken.files?.map(({ path }) => path), taken.missing], [true, ['/list', '/list'], ['/']])

  // One that never answers leaves nothing either.
  writeFileSync(path.join(root, 'spec/ssot/ARCH.md'), architecture.replace('node server.cjs', 'exit 3'))
  git('commit', '-q', '-am', 'broken')
  await assert.rejects(serveLanded(root), /not served|띄우지/)
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1)
})
