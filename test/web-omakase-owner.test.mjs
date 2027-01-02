// What the owner of an omakase project writes and presses, and the one time the owner is asked (WEB-70): real projects, rooms,
// conversations, notices, proposals and records. What a model would answer is injected, and hosted products are a stand-in.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { openConversation } from '../src/conversations.mjs'
import { changeOmakase, nextOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { allowRoute, filterAnswer, filterEvent, filterRefusal } from '../src/publish-external-allow.mjs'
import { CONTRACT, projectId, webStateDir } from '../src/web-contract.mjs'
import { setUiLanguage } from '../src/ui-language.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import { create, OMAKASE_LOOP, routes } from '../src/web-omakase.mjs'
import * as projectsModule from '../src/web-projects.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import * as yammyModule from '../src/web-yammy.mjs'
import { orchestratorPrompt } from '../src/yammy-planner.mjs'
import { changeYammyRun, readYammyRun } from '../src/yammy-run.mjs'
import { claudeLine } from './helpers/fake-coordinator.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'
import { builtFoundation, PARTICIPANTS, plannedOmakase, leaveLook, known, questions, objection, answers, passTrial } from './helpers/omakase-record.mjs'

Object.assign(yammyModule.YAMMY, { lookMs: 5, waitMs: 10, heldMs: 10 })
Object.assign(OMAKASE_LOOP, { lookMs: 10, waitMs: 10, heldMs: 10 })
const tool = (...models) => ({ installed: true, loggedIn: true, models: models.map(model => ({ model, efforts: ['medium', 'high'] })) })
const TIP = 'c'.repeat(40), ADDRESS = 'https://tea.preview.example', GRANT = { id: 's', lobby: false }

// A project whose first feature is due. `begun`: it has only just begun to discuss. `proposes`: its proposal waits. `publishes`: a release proposal is
// published. `display`: the language of the server, `language`: the recorded one, none for an older record. `before(name)`: a promise holds that answer of a model back until it resolves.
async function setup(t, { begun = false, proposes = false, publishes = true, missing = [], display = 'en', language, before = () => {} } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-owner-'))), folders = path.join(base, 'root'), root = path.join(folders, 'app'), bin = path.join(base, 'bin')
  const saved = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(key => [key, process.env[key]]), log = path.join(base, 'prompts'), hold = path.join(base, 'hold')
  Object.assign(process.env, { XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') })
  for (const folder of [path.join(root, 'spec'), path.join(root, '.claude/skills/gusta'), bin]) mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: acceptEdits\n- land: main\n- push: false\n')
  writeFileSync(path.join(root, 'spec/STATE.md'), '# STATE\n')
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root, SERVER_VERSION)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  // While `hold` is there the coordinator works on.
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2)
if (args.includes('--help') || args.includes('--version') || args[0] === 'auth') process.exit(0)
const prompt = ${claudeLine}[0].text
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(prompt.slice(Math.max(0, prompt.lastIndexOf('Message: ')))) + '\\n')
const send = value => console.log(JSON.stringify(value))
send({ type: 'system', subtype: 'init', session_id: 'example-session' })
send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] }, isReplay: true })
const timer = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(hold)})) return
  clearInterval(timer)
  send({ type: 'result', subtype: 'success', session_id: 'example-session', result: 'It is built.' })
}, 5)
`, { mode: 0o755 })
  await registerProject({ targetRoot: root, exact: true, mark: false, kitless: true })
  const id = projectId(root), place = `room:${id}`, runtime = path.join(root, '.git/gusta/v1'), env = { PATH: bin + path.delimiter + process.env.PATH, HOME: base, XDG_STATE_HOME: path.join(base, 'state') }
  const read = () => readOmakase(runtime), change = async (step, input) => (await changeOmakase(runtime, step, input)).record
  await setUiLanguage(display)
  if (begun) await change('start', { hours: 24, participants: PARTICIPANTS })
  else if (proposes) await plannedOmakase(runtime, Date.now, { features: 1, language, approved: false })
  else await builtFoundation(await plannedOmakase(runtime, Date.now, { features: 1, language }))
  const journal = createJournal({ dir: path.join(webStateDir(env), 'events') }), calls = [], asked = [], removed = [], marked = [], erased = []
  const live = { published: null, addresses: [ADDRESS] }
  async function model(name, signal) {
    calls.push(name)
    const killed = new Promise((_, reject) => {
      if (signal.aborted) reject(new Error('killed'))
      signal.addEventListener('abort', () => reject(new Error('killed')), { once: true })
    })
    killed.catch(() => {})
    await Promise.race([Promise.resolve(before(name, calls.filter(call => call === name).length)), killed])
  }
  const context = {
    root: folders, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600', services: {}, env,
    deps: { projectAccess: async () => null, accountSignIn: async () => true, ownModel: async () => null, shareUsage: async () => {},
      agentCatalog: async () => buildCatalog({ claude: tool('opus'), codex: tool('gpt-sol') }, ['claude', 'codex']),
      omakaseLooks: { findBrowser: async () => '/browser', serveLanded: async () => null },
      // The deletion itself is test/web-omakase-away.test.mjs.
      eraseOmakase: async (...args) => { erased.push(args); return { ok: true, emptied: false, left: [] } },
      async askOmakase({ signal }) {
        const record = await read(), { step, round, discussion, missing: [participant] = [], messages, id: look } = nextOmakase(record, Date.now())
        if (step === 'look-words') { await leaveLook(change, look); return { ok: true } }
        await model(step, signal)
        if (step === 'none') {
          // As src/omakase-report.mjs: the owner may have answered before the text is there.
          const begun = await changeOmakase(runtime, 'begin-report')
          await model('report', signal)
          return begun.ok ? changeOmakase(runtime, 'report', { id: begun.record.id, cycle: begun.record.cycle, end: begun.record.end, report: report(begun.record.cycle) }) : { ok: true }
        }
        if (step === 'message') await change(step, { participant, round, discussion, line: 'Line', text: 'Text', ...(round === 1 && { ideas: [{ known, name: `Idea of ${participant}`, purpose: 'Helps', who: 'People', instead: 'Existing tools', better: 'Easier' }] }) })
        // A message that asks for a change brings a new version.
        else if (step === 'answer-owner') await change(step, { answered: messages, text: 'So it is.', ...(record.talk.at(-1).text.includes('change') && { plan: { ...record.proposals.at(-1).plan, without: ['No sound.'] }, changes: [{ part: 'without', kind: 'new', text: 'No sound.' }] }) })
        else if (step === 'plan') await change(step, { questions, name: 'Other name', purpose: 'Other', vision: [], features: [{ title: 'Themes', want: 'Two themes.' }] })
        else if (step === 'plan-review') await change(step, { participant, findings: [objection] })
        else if (step === 'settle-plan') await passTrial(change, await change(step, { answers }))
        else await change(step, { participant, findings: missing.map(text => ({ text })), ...(step === 'final-review' && { commit: TIP }) })
        return { ok: true }
      },
      async askPlanner({ id: run, signal }) {
        const { run: now } = await readYammyRun(runtime), { omakase, talk } = now
        await model(`${omakase} ${talk.length ? 'end' : 'talk'}`, signal)
        // The prompt that the core makes of the record as it stands then.
        asked.push(orchestratorPrompt({ record: await read(), run: now, at: Date.now() }))
        if (!talk.length) return changeYammyRun(runtime, 'next', { id: run, text: `Build ${omakase}.` })
        if (omakase === 'release' && publishes) {
          const allowed = await context.services.omakase.consent(id, TIP)
          assert.ok(allowed?.stands(), 'the press covers it')
          live.published = TIP
          allowed.follows(Promise.resolve({ ok: true }))
        }
        return changeYammyRun(runtime, 'finish', { id: run, state: 'complete', title: `Built ${omakase}`, commit: 'abc' })
      } },
  }
  const { services } = context
  let running = []
  const stop = async () => { for (const service of running.reverse()) await service.dispose?.(); running = [] }
  async function start() {
    await stop()
    for (const name of Object.keys(services)) delete services[name]
    services.previews = { productAddress: label => `https://${label}.preview.example`, list: async () => [], close: async () => {} }
    services.exhibits = { exhibits: async () => ({ sketch: { waiting: [], past: [], unsaved: [] }, showcase: { waiting: [], past: [] } }) }
    services.live = { state: async () => ({ addresses: live.published ? live.addresses : [] }), release: async () => ({ commit: TIP }), publishedCommit: () => live.published, neededNames: () => [], chosenData: () => null,
      remove: async project => { removed.push([project, (await services.projects.list()).length]); return { ok: true } } }
    services.rights = { markExternal: (...of) => { marked.push(of) }, remark() {}, isExternal: () => false, commanded: () => [], endExternal() {}, forget: async () => {} }
    services.projects = projectsModule.create(context)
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
  // The first conversation is there from the start, and the owner's press covers one publishing.
  const { id: conversation } = await (async () => {
    const first = conversationsModule.create({ ...context, services: { projects: projectsModule.create({ ...context, services: {} }) } }), made = await first.create(place)
    await first.dispose()
    return made
  })(), file = path.join(webStateDir(env), 'omakase-consents.json')
  writeFileSync(file, JSON.stringify({ [id]: { conversation, consent: { cycle: 1, at: new Date().toISOString() } } }))
  t.after(async () => {
    await stop()
    for (const [key, value] of saved) value === undefined ? delete process.env[key] : process.env[key] = value
    rmSync(base, { recursive: true, force: true })
  })
  const until = async (found, what = 'it never happened') => {
    for (let n = 0; !await found(); n++) {
      assert.ok(n < 1500, `${what}: ${calls.join(', ')}`)
      await delay(10)
    }
  }
  const events = (kind, stream = place) => journal.since(0, [stream]).filter(event => event.kind === kind).map(({ data }) => data)
  const table = () => routes(context, services.omakase)
  const room = {
    id, root, place, runtime, conversation, context, services, journal, calls, asked, removed, marked, erased, live, read, change, start, stop, until, events,
    // A route as the control plane calls it for a paired device, and as the external listener does for its session.
    press: async (name, body) => table().find(route => route.path === CONTRACT.routes[name].path && route.method === CONTRACT.routes[name].method).handler({ params: { id }, body, device: 'phone' }),
    async external(name, body, projects = [id]) {
      const { method, path: pattern } = CONTRACT.routes[name], entry = allowRoute(method, pattern.replace(':id', id), { ...GRANT, projects: new Set(projects) })
      if (!entry) return 'refused'
      const value = await table().find(route => route.path === pattern && route.method === method).handler({ params: entry.params, body })
      return filterAnswer(name, value, GRANT)
    },
    kept: () => JSON.parse(readFileSync(file, 'utf8'))[id],
    write: (text, talk = conversation, options) => services.rooms.receive(id, { type: 'send', text, conversation: talk }, options),
    turns: async talk => (await (await openConversation(root, talk)).read(talk, { limit: Infinity }))?.turns ?? [],
    prompts: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    works: () => writeFileSync(hold, ''), rests: () => rmSync(hold, { force: true }),
    notices: () => events('notice', 'lobby'),
    now: () => services.omakase.now(id),
    // The proposal waits, and the newest version is approved.
    async approve() {
      await until(() => services.omakase.now(id)?.state === 'proposing', 'nothing was proposed')
      return room.press('approveOmakase', { version: (await read()).proposals.at(-1).version })
    },
    tabs: async () => (await services.conversations.list(place, { open: true })).conversations,
    asks: () => until(() => services.omakase.now(id)?.state === 'asking' && room.notices().length, 'the owner was never asked'),
  }
  return room
}
const report = cycle => Object.fromEntries(['what', 'why', 'value', 'appeal', 'audience'].map(key => [key, { line: `${key} of cycle ${cycle}`, detail: 'So it is.' }]))
// A gate for `before`: `reached` resolves when the model with this name is asked, and `open` lets it answer.
function gate(wanted, time = 1) {
  let reach, open
  const reached = new Promise(resolve => { reach = resolve }), opened = new Promise(resolve => { open = resolve })
  return { reached, open, before: (name, times) => name === wanted && times === time ? (reach(), opened) : undefined }
}

test('a message during the work is advice: no turn starts, nothing is taken over, and the next prompt of the orchestrator holds it', async t => {
  const talk = gate('f1 talk'), room = await setup(t, { before: talk.before }), { services } = room
  await room.start()
  await talk.reached
  const [, tab] = await room.tabs(), { cycle } = await room.read()
  assert.equal(tab.mark, 'yammy')
  await room.write('Keep the list short.')
  // Into the conversation of the proposal, beside a coordinator that works there.
  room.works()
  talk.open()
  await room.until(() => room.prompts().length === 1)
  const busy = await room.write('Use green.', tab.id)
  assert.equal(busy.state, 'working')
  await delay(50)
  // The hand-over of the lobby is the owner's word too.
  assert.equal((await services.rooms.admission(room.id)).admitted, true)
  assert.equal((await services.rooms.send(room.id, 'No sound at night.')).ok, true)
  assert.deepEqual([room.prompts().length, (await readYammyRun(room.runtime)).run.takenAt, services.yammy.now(room.id).conversation], [1, null, tab.id])
  assert.equal((await room.tabs())[1].mark, 'yammy')
  // What it cannot be is refused, and the conversation stays the work's.
  for (const frame of [{ type: 'attach', index: 0, mediaType: 'image/png', data: '' }, { type: 'send', text: 'See', images: 1 }, { type: 'send', text: '/status' }]) {
    await assert.rejects(services.rooms.receive(room.id, { ...frame, conversation: tab.id }), error => error.statusCode === 409)
  }
  await assert.rejects(room.write('x'.repeat(2001)), error => error.statusCode === 400 && error.data.reason === 'value')

  room.rests()
  await room.until(() => room.asked.length === 2)
  assert.match(room.asked[0], /Advice of the owner that you have not read yet\n- "Keep the list short\."\n\n?Follow/)
  assert.match(room.asked[1], /- "Use green\."\n- "No sound at night\."/)
  assert.deepEqual([(await room.read()).advice.map(({ text }) => text), (await room.read()).cycle], [['Keep the list short.', 'Use green.', 'No sound at night.'], cycle])

  // Kept as the owner's where it was written, and marked. The coordinator that worked did not get it.
  const own = (await room.turns(room.conversation)).filter(({ parts }) => !parts), [, green] = await room.turns(tab.id)
  assert.deepEqual(own.map(({ request }) => request), ['Keep the list short.', 'No sound at night.'])
  assert.match(own[0].answer, /^Taken as advice/)
  assert.deepEqual([green.request, green.parts], ['Use green.', undefined])
  const frames = room.events('frame').filter(({ advice }) => advice)
  assert.deepEqual(frames.map(({ type, text, author }) => [type, text, author]), [['start', 'Keep the list short.', undefined], ['passed', 'Use green.', undefined], ['start', 'No sound at night.', undefined]])
  // One page shows each message once.
  await room.asks()
  const page = await services.conversations.read(room.place, tab.id)
  assert.equal(page.turns.filter(({ request }) => request === 'Use green.').length + page.frames.filter(({ data }) => data.text === 'Use green.').length, 1)
})

test('the end is asked once: one notice, one notification and a room that needs an answer, also over a restart', async t => {
  // The report does not come here, so the card has its facts alone.
  const room = await setup(t, { missing: ['The list is not sorted.'], before: name => name === 'report' ? new Promise(() => {}) : undefined })
  await room.start()
  await room.asks()
  const [notice] = room.notices()
  assert.deepEqual([room.notices().length, notice.kind, notice.alert, notice.conversation.id, notice.summary], [1, 'question', 'question', room.conversation, `Tea Timer is published. ${ADDRESS}`])
  assert.equal(room.services.rooms.state(room.id), 'question')
  assert.deepEqual((await room.press('roomOmakase')).ask, { deployed: true, reason: null, address: ADDRESS, purpose: 'Times tea', landed: ['Title 1'], left: [], missing: ['The list is not sorted.'] })
  await room.start()
  await room.until(() => room.services.rooms.state(room.id) === 'question')
  await delay(50)
  assert.deepEqual([room.notices().length, room.kept().consent], [1, null])

  // An ordinary message now: the coordinator gets it, and the project is still the work's.
  await room.write('Is it fast?')
  await room.until(() => room.prompts().at(-1).includes('Is it fast?'))
  await room.until(async () => (await room.turns(room.conversation)).at(-1).request === 'Is it fast?')
  assert.deepEqual([(await room.read()).advice, room.now().state, room.services.rooms.state(room.id)], [[], 'asking', 'question'])
})

test('the report follows the request: the notice does not wait for it, and it comes to the same card and to an external session', async t => {
  const held = gate('report'), room = await setup(t, { before: held.before }), scope = { ...GRANT, projects: new Set([room.id]) }
  await room.start()
  await held.reached
  assert.deepEqual([room.notices().length, room.services.rooms.state(room.id)], [1, 'question'])
  const { ask: before } = await room.press('roomOmakase'), count = room.events('omakase').length
  assert.equal('report' in before, false)
  held.open()
  await room.until(() => room.events('omakase').length > count)
  const { ask, ...record } = await room.press('roomOmakase'), told = room.journal.since(0, [room.place]).filter(({ kind }) => kind === 'omakase').at(-1)
  assert.deepEqual([ask, told.data.ask, record.state], [{ ...before, report: report(1) }, ask, 'asking'])
  assert.deepEqual([(await room.external('roomOmakase')).ask, filterEvent(told, scope).data.ask], [ask, ask])
  assert.doesNotMatch(JSON.stringify(room.events('omakase')), /reportDue/)
  // A restart shows it and writes none.
  await room.start()
  await room.until(() => room.services.rooms.state(room.id) === 'question')
  await delay(50)
  assert.deepEqual([(await room.press('roomOmakase')).ask, room.notices().length, room.calls.filter(name => name === 'report').length], [ask, 1, 1])

  // Another cycle begins without it and gets its own, after a proposal that has a notice too.
  assert.equal((await room.press('moreOmakase', { hours: 24, text: 'More themes.' })).ask, null)
  await room.approve()
  await room.until(async () => (await room.press('roomOmakase')).ask?.report, 'the second report never came')
  assert.deepEqual([(await room.press('roomOmakase')).ask.report, room.notices().map(({ alert }) => alert)], [report(2), ['question', 'proposal', 'question']])
})

test('an answer of the owner does not wait for the report, and a report that fails leaves the one request', async t => {
  const stuck = gate('report'), room = await setup(t, { before: stuck.before })
  await room.start()
  await stuck.reached
  // The session is killed with the answer.
  const answer = await room.press('takeOmakase')
  assert.deepEqual([answer.state, 'report' in answer.ask], ['taken', false])
  stuck.open()
  await delay(50)
  assert.equal((await room.read()).end.report, undefined)

  const failing = await setup(t, { before: name => { if (name === 'report') throw new Error('no session') } })
  await failing.start()
  await failing.until(() => failing.calls.includes('report'))
  await delay(50)
  const { ask, state } = await failing.press('roomOmakase')
  assert.deepEqual([state, ask.deployed, ask.address, 'report' in ask, failing.notices().length, failing.calls.filter(name => name === 'report').length], ['asking', true, ADDRESS, false, 1, 1])
})

test('work that ends by failing steps asks at once and then has its report', async t => {
  const room = await setup(t, { before: name => { if (name === 'final-review') throw new Error('the disk is full') } })
  await room.start()
  await room.until(async () => (await room.read()).end?.report, 'the report never came')
  assert.deepEqual([(await room.read()).end.reason, room.notices().map(({ summary }) => summary)], ['error', ['Tea Timer ended without a deployment. It stopped by an error.']])
})

test('an end without a deployment says so with its reason and no address, and nothing was told before it', async t => {
  const held = gate('f1 talk'), room = await setup(t, { publishes: false, before: held.before }), { journal, services } = room
  await room.start()
  await held.reached
  const project = { id: room.id, name: 'app' }
  journal.append(room.place, 'rights', { id: 'r', state: 'waiting', kind: 'other', reason: 'why' })
  journal.append(room.place, 'publish', { id: 'q', state: 'waiting', commit: TIP, subject: 'Add it' })
  for (const change of ['failed', 'keeps-ending']) journal.append(room.place, 'live', { change, commit: TIP, reason: 'why' })
  journal.append('system', 'previews', { failed: { project: room.id, name: 'n', reason: 'why' } })
  journal.append('system', 'accounts', { switch: { project, tool: 'claude', from: 'a', to: 'b' } })
  await services.notices.ended(room.id, { run: 'night', conversation: room.conversation, summary: { finished: [], leftParked: [], inbox: null, checks: { items: [], more: 0 }, next: null } })
  held.open()
  await room.asks()
  await services.notices.list()
  assert.deepEqual(room.notices().map(({ kind, alert, summary }) => [kind, alert, summary]), [['question', 'question', 'Tea Timer ended without a deployment. Its publishing failed three times.']])
  assert.equal(services.rooms.state(room.id), 'question')
  const { ask, end } = await room.press('roomOmakase')
  assert.deepEqual([ask.deployed, ask.reason, ask.address, end.reason], [false, 'publish', null, 'publish'])
  // After it the room tells its owner as any other.
  journal.append(room.place, 'live', { change: 'failed', commit: TIP, reason: 'why' })
  assert.equal((await services.notices.list()).length, 2)
})

const SECRET = '-----BEGIN PRIVATE KEY-----', HIDDEN = { en: '(This text held a secret value and is not shown.)', ko: '(비밀 값이 들어 있어 표시하지 않습니다.)' }
test('language: the request, the card and the conversation of an end without a deployment are in the recorded language', async t => {
  const notice = { en: 'Tea Timer ended without a deployment. It stopped by an error.', ko: 'Tea Timer이(가) 배포 없이 끝났습니다. 오류로 멈췄습니다.' }
  const left = { en: 'The work ended before it had landed.', ko: '반영되기 전에 작업이 끝났습니다.' }, ideas = { en: 'The ideas:', ko: '나온 아이디어:' }
  for (const [display, language] of [['en', 'ko'], ['ko', 'en'], ['ko', undefined], ['en', undefined]]) await t.test(`${display} ${language}`, async t => {
    const room = await setup(t, { display, language }), expected = language ?? display, other = expected === 'ko' ? 'en' : 'ko'
    await room.change('error', {})
    const record = JSON.parse(readFileSync(omakaseFile(room.runtime), 'utf8'))
    record.messages[0].text = SECRET
    writeFileSync(omakaseFile(room.runtime), JSON.stringify(record))
    await room.start()
    await room.asks()
    const [told] = room.notices()
    assert.deepEqual([room.notices().length, told.summary, told.language], [1, notice[expected], language])
    const card = await room.press('roomOmakase')
    assert.deepEqual([card.ask.left, card.messages[0].text], [[{ title: 'Title 1', reason: left[expected] }], HIDDEN[expected]])
    const turns = await room.turns(room.conversation)
    assert.equal(turns[0].answer.split('\n')[0], ideas[expected])
    assert.equal(turns[0].parts[0].messages[0], HIDDEN[expected])

    // The display language is read again only for a record without its own. What stands in the conversation stays.
    await setUiLanguage(other)
    assert.equal((await room.press('roomOmakase')).ask.left[0].reason, left[language ?? other])
    await room.start()
    await room.until(() => room.services.rooms.state(room.id) === 'question')
    assert.deepEqual([room.notices().length, (await room.turns(room.conversation)).map(({ answer }) => answer)], [1, turns.map(({ answer }) => answer)])
  })
})

test('language: the notice of a deployment is in the recorded language', async t => {
  for (const [display, language, summary] of [['en', 'ko', `Tea Timer을(를) 배포했습니다. ${ADDRESS}`], ['ko', 'en', `Tea Timer is published. ${ADDRESS}`]]) await t.test(language, async t => {
    const room = await setup(t, { display, language })
    await room.start()
    await room.asks()
    assert.deepEqual(room.notices().map(({ summary, language }) => [summary, language]), [[summary, language]])
  })
})

test('Stop ends the turn and its work runs, and Go on starts the same step again', async t => {
  const room = await setup(t), { services } = room
  room.works()
  await room.start()
  await room.until(() => room.prompts().length === 1)
  const [, tab] = await room.tabs(), work = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => work.kill('SIGKILL'))
  const state = path.join(room.runtime, 'state.json'), at = new Date().toISOString()
  writeFileSync(state, JSON.stringify({ schemaVersion: 1, attempts: {}, history: [], groups: { mine: { id: 'mine', status: 'active', conversation: tab.id, runner: { id: 'run', pid: work.pid, host: os.hostname(), startedAt: at, heartbeatAt: at } } } }))
  const answer = await room.press('stopOmakase')
  assert.deepEqual([answer.state, answer.step], ['resting', 'resting'])
  await room.until(() => work.signalCode && !services.rooms.answering().length)
  assert.equal(work.signalCode, 'SIGTERM')
  room.rests()
  await delay(80)
  assert.deepEqual([room.calls, room.now().step, room.notices()], [['f1 talk'], 'resting', []])
  // While it rests a message is advice too, and a restart does not wake the work.
  await room.write('Bigger text.')
  await room.start()
  await delay(80)
  assert.deepEqual([room.calls, room.prompts().length], [['f1 talk'], 1])
  // A second press of Stop changes nothing.
  assert.equal((await room.press('stopOmakase')).state, 'resting')

  assert.equal((await room.press('goOnOmakase')).state, 'building')
  await room.until(() => room.calls.length > 1)
  assert.equal(room.calls[1], 'f1 talk')
  await room.until(() => room.asked.length > 1)
  assert.match(room.asked[1], /- "Bigger text\."/)
  assert.notEqual((await room.tabs())[2].id, tab.id)
  await room.asks()
  assert.deepEqual([(await room.read()).features[0].state, (await room.read()).end.deployed], ['landed', true])
})

test('Stop pressed twice around Go on, and the end of the period during the rest', async t => {
  const stuck = gate('message'), room = await setup(t, { begun: true, before: stuck.before })
  await room.start()
  await stuck.reached
  // The session of the core is killed, and a fresh one has the step at once.
  await room.press('stopOmakase')
  await room.press('goOnOmakase')
  await room.until(() => room.calls.length > 1)
  await room.press('stopOmakase')
  const file = path.join(room.runtime, 'omakase.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), deadline: new Date(Date.now() + 60).toISOString() }))
  await room.asks()
  assert.deepEqual([(await room.read()).end.reason, room.notices().map(({ summary }) => summary)], ['period', ['The omakase project ended without a deployment. Its period is over.']])
})

test('Take over lets the working turn end, starts no other, ends the consent and leaves an ordinary room', async t => {
  const room = await setup(t), { services } = room
  room.works()
  await room.start()
  await room.until(() => room.prompts().length === 1)
  const [, tab] = await room.tabs(), answer = await room.press('takeOmakase')
  // The stage stays in the first conversation, which only the record names from here on (WEB-69).
  assert.deepEqual([answer.state, answer.conversation], ['taken', room.conversation])
  // The turn is not cut.
  assert.equal(services.rooms.answering().length, 1)
  room.rests()
  await room.until(async () => (await room.turns(tab.id)).at(-1).answer === 'It is built.')
  await delay(80)
  const [listed] = await services.rooms.list()
  assert.deepEqual([listed.omakase, listed.name, listed.state, room.kept().consent, services.yammy.now(room.id)], [null, 'Tea Timer', 'idle', null, null])
  assert.deepEqual([room.calls, (await room.tabs()).map(({ mark }) => mark), room.notices()], [['f1 talk'], [null, null], []])
  assert.equal(await services.omakase.consent(room.id, TIP), null)
  // A message is one to the coordinator, and Yammy may start here again. The record is still read.
  await room.write('Go on with it.', tab.id)
  await room.until(() => room.prompts().at(-1).includes('Go on with it.'))
  assert.deepEqual([(await room.read()).advice, (await room.press('roomOmakase')).product.name], [[], 'Tea Timer'])
  await assert.rejects(room.press('moreOmakase', { hours: 24, text: 'More.' }), error => error.data.reason === 'failed' && error.statusCode === 424)
  // Also for the next server.
  await room.start()
  assert.deepEqual([services.omakase.now(room.id), room.calls], [null, ['f1 talk']])
})

test('Take over before the plan leaves the room under the name of its folder', async t => {
  const stuck = gate('message'), room = await setup(t, { begun: true, before: stuck.before })
  await room.start()
  await stuck.reached
  const answer = await room.press('takeOmakase')
  assert.deepEqual([answer.product, answer.ask, room.services.omakase.nameOf(room.id), room.now()], [{ name: '', purpose: '' }, null, null, null])
  await delay(50)
  assert.deepEqual([room.calls, (await room.services.rooms.list())[0].name, room.events('rooms', 'lobby').at(-1).omakase], [['message'], 'app', null])
})

test('More begins a cycle without a consent, up to a proposal, and the text is its direction', async t => {
  const room = await setup(t), { services } = room
  await room.start()
  // The work goes on, so the owner is not asked.
  await assert.rejects(room.press('moreOmakase', { hours: 24, text: 'More themes.' }), error => error.data.reason === 'failed')
  await room.asks()
  for (const body of [{}, { hours: 24 }, { hours: 24, text: ' ' }, { hours: 5, text: 'x' }, { hours: 24, text: 'x'.repeat(2001) }]) await assert.rejects(room.press('moreOmakase', body), error => error.data.reason === 'value')
  const asked = room.asked.length, before = Date.now(), HOUR = 3600000
  // Two presses at once are one cycle.
  const presses = await Promise.allSettled([1, 2].map(() => room.press('moreOmakase', { hours: 72, text: 'More themes.' })))
  const answer = presses.find(({ status }) => status === 'fulfilled'), second = presses.find(({ status }) => status === 'rejected')
  assert.deepEqual([answer.value.state, answer.value.cycle, answer.value.ask, second.reason.data], ['planning', 2, null, { reason: 'failed' }])
  assert.equal(room.kept().consent, null)
  assert.notEqual(services.rooms.state(room.id), 'question')
  const approved = await room.approve(), { consent } = room.kept()
  assert.ok(Date.parse(approved.deadline) >= before + 72 * HOUR)
  assert.equal(consent.cycle, 2)
  assert.ok(Date.parse(consent.at) >= before)
  assert.notEqual(services.rooms.state(room.id), 'question')
  assert.equal((await room.turns(room.conversation)).find(({ request }) => request === 'More themes.').parts, undefined)
  await room.until(() => room.notices().length === 3, 'the owner was never asked again')
  // The product keeps its name, and its new version used the consent up.
  const record = await room.read()
  assert.deepEqual([record.product.name, record.features.map(({ title, state }) => [title, state]), record.end.deployed, room.kept().consent], ['Tea Timer', [['Title 1', 'landed'], ['Themes', 'landed']], true, null])
  assert.deepEqual((await room.press('roomOmakase')).ask.landed, ['Themes'])
  assert.match(room.asked[asked], /- "More themes\."/)
  assert.equal(services.rooms.state(room.id), 'question')
})

test('Put away stops the work, stops the product, takes the project off the list and then deletes it', async t => {
  const room = await setup(t), { services } = room
  room.works()
  await room.start()
  await room.until(() => room.prompts().length === 1)
  await assert.rejects(room.press('awayOmakase', {}), error => error.data.reason === 'value')
  const answer = await room.press('awayOmakase', { yes: true })
  assert.equal(answer.state, 'away')
  // The product stops while the project is still listed.
  assert.deepEqual([room.removed, await services.projects.list(), services.omakase.now(room.id), room.kept(), room.notices()], [[[room.id, 1]], [], null, undefined, []])
  // The folder goes to the eraser, and the server deletes its copy of the conversations after it.
  await room.until(async () => !(await room.turns(room.conversation)).length, 'the conversations were not deleted')
  assert.deepEqual([room.erased.map(([root]) => root), (await room.read()).state], [[room.root], 'away'])
  assert.deepEqual([(await readYammyRun(room.runtime)).run.state, room.calls], ['stopped', ['f1 talk']])
  await assert.rejects(room.press('roomOmakase'), error => error.statusCode === 404)
})

test('an external session reads the record and its events without the agents, and stops, goes on, takes over and advises', async t => {
  const held = gate('f1 talk'), room = await setup(t, { before: held.before }), { services } = room, scope = { ...GRANT, projects: new Set([room.id]) }
  await room.start()
  await held.reached
  const HIDDEN = /"(?:tool|account|model|effort)"|claude|codex|opus|gpt-sol/i
  const record = await room.external('roomOmakase')
  assert.deepEqual([record.state, record.participants, record.features[0].title, record.messages.length], ['building', [{ id: 'p1' }, { id: 'p2' }], 'Title 1', 8])
  assert.equal(record.conversation, room.conversation)
  assert.doesNotMatch(JSON.stringify(record), HIDDEN)
  // The same record names them for a paired device.
  assert.deepEqual((await room.press('roomOmakase')).participants[0], { id: 'p1', tool: 'claude', account: 'default', model: 'opus', effort: null })

  await room.write('Shorter.', room.conversation, { external: true })
  assert.deepEqual((await room.external('stopOmakase')).state, 'resting')
  assert.deepEqual((await room.external('goOnOmakase')).state, 'building')
  assert.deepEqual((await room.external('takeOmakase')).state, 'taken')
  // Each of them marked the room (WEB-33).
  assert.deepEqual(room.marked, Array(4).fill([room.id, room.conversation]))

  const events = room.journal.since(0, [room.place]).filter(({ kind }) => kind === 'omakase'), shown = events.map(event => filterEvent(event, scope))
  assert.ok(events.length >= 4)
  assert.ok(shown.every(({ data }) => data.conversation === room.conversation))
  assert.doesNotMatch(JSON.stringify(shown), HIDDEN)
  // A message has its text once: in the first event that names it.
  assert.deepEqual([shown[0].data.messages.every(({ text }) => text === 'text'), shown.slice(1).some(({ data }) => data.messages.some(({ text }) => text !== undefined))], [true, false])
  assert.equal(filterEvent(events[0], { ...GRANT, projects: new Set(['other']) }), null)

  // The writer of a message in the first conversation is not told by its tool either.
  const page = filterAnswer('roomConversation', await services.conversations.read(room.place, room.conversation), scope)
  assert.ok(page.turns.some(({ request }) => request.startsWith('Ideas\n')))
  assert.doesNotMatch(JSON.stringify(page.turns), /Claude · |Codex · /)

  // The rest is a trusted device's, and a room out of scope does not exist.
  for (const name of ['omakase', 'startOmakase', 'approveOmakase', 'anotherOmakase', 'moreOmakase', 'awayOmakase']) {
    assert.equal(await room.external(name, { hours: 24, text: 'x', yes: true }), 'refused')
  }
  for (const act of [() => services.omakase.start({ hours: 24 }, { external: true }), () => services.omakase.approve(room.id, { version: 1 }, { external: true }), () => services.omakase.another(room.id, {}, { external: true }), () => services.omakase.more(room.id, { hours: 24, text: 'x' }, { external: true }), () => services.omakase.away(room.id, { yes: true }, { external: true })]) {
    await assert.rejects(act(), error => error.statusCode === 403 && error.data.reason === 'trusted')
  }
  for (const name of ['roomOmakase', 'stopOmakase', 'goOnOmakase', 'takeOmakase', 'approveOmakase', 'anotherOmakase', 'moreOmakase', 'awayOmakase']) assert.equal(await room.external(name, {}, ['other']), 'refused')
  assert.deepEqual(filterRefusal('stopOmakase', { reason: 'failed', account: 'hidden' }), { reason: 'failed' })
})

test('a proposal is told once in the recorded language, also over a new version and a restart, and another idea tells again', async t => {
  const room = await setup(t, { proposes: true, language: 'ko' }), { services } = room
  await room.start()
  await room.until(() => room.notices().length)
  const [notice] = room.notices()
  // The room has no name before the approval, and the notice says what is proposed.
  assert.deepEqual([notice.kind, notice.alert, notice.language, notice.project.name, notice.conversation.id], ['question', 'proposal', 'ko', '이름을 정하는 중', room.conversation])
  assert.match(notice.summary, /"Tea Timer"/)
  assert.deepEqual([services.rooms.state(room.id), room.now().step, room.now().named, room.now().planned, room.calls], ['question', 'proposing', false, 0, []])
  // A consent of before is none for this proposal.
  assert.equal(room.kept().consent, null)

  assert.equal((await room.write('Please change it.')).proposalTalk, true)
  await room.until(async () => (await room.read()).proposals.length === 2)
  const record = await room.press('roomOmakase')
  assert.deepEqual([record.state, record.answering, record.proposals.map(({ version, changes }) => [version, changes]), record.talk.map(({ by, text, answers, version }) => [by, text, answers, version])],
    ['proposing', false, [[1, []], [2, [{ part: 'without', kind: 'new', text: 'No sound.' }]]], [['owner', 'Please change it.', undefined, undefined], ['p1', 'So it is.', ['t1'], 2]]])
  assert.equal('vision' in record.proposals[0].plan, false)
  // The talk stands in the record alone, and no coordinator was asked.
  assert.deepEqual([(await room.turns(room.conversation)).filter(({ parts }) => !parts), room.events('frame').filter(({ advice }) => advice), record.advice, room.prompts()], [[], [], [], []])
  for (const [frame, why] of [[{ type: 'attach', index: 0, mediaType: 'image/png', data: '' }, /proposal/], [{ type: 'send', text: 'See', images: 1 }, /no photos/], [{ type: 'send', text: '/status' }, /in words/]]) {
    await assert.rejects(services.rooms.receive(room.id, { ...frame, conversation: room.conversation }), error => error.statusCode === 409 && why.test(error.message))
  }
  await assert.rejects(room.write('x'.repeat(2001)), error => error.data.reason === 'value')

  await room.start()
  await room.until(() => services.rooms.state(room.id) === 'question')
  await delay(80)
  assert.deepEqual([room.notices().length, room.now().state, room.calls], [1, 'proposing', ['answer-owner']])

  await assert.rejects(room.press('anotherOmakase', { text: 'x'.repeat(2001) }), error => error.data.reason === 'value')
  const answer = await room.press('anotherOmakase', { text: ' For runners. ' })
  assert.deepEqual([answer.state, answer.proposals[1].turnedDown.text, services.rooms.state(room.id) === 'question'], ['discussing', 'For runners.', false])
  await room.until(() => room.notices().length === 2, 'the second proposal was never told')
  const { proposals } = await room.press('roomOmakase')
  assert.deepEqual(proposals.map(({ version, cycle, discussion }) => [version, cycle, discussion]), [[1, 1, 1], [2, 1, 1], [3, 1, 2]])
  // Each idea has its plan in the conversation.
  const plans = (await room.turns(room.conversation)).filter(({ answer }) => answer?.split('\n')[0] === '1. Themes: Two themes.')
  assert.equal(plans.length, 1)
  assert.match(plans[0].answer, /Fast\? · 기준: Under ten seconds/)
})

test('only the approval of the newest version, once every message has its answer, builds and allows one publishing', async t => {
  const held = gate('answer-owner'), room = await setup(t, { proposes: true, before: held.before })
  await room.start()
  await room.write('Please change it.')
  await held.reached
  const refused = answering => ({ statusCode, data }) => statusCode === 409 && data.reason === 'changed' && data.record.answering === answering && data.record.state === 'proposing'
  await assert.rejects(room.press('approveOmakase', { version: 1 }), refused(true))
  held.open()
  await room.until(async () => (await room.read()).proposals.length === 2)
  await assert.rejects(room.press('approveOmakase', { version: 1 }), error => refused(false)(error) && error.data.record.proposals.at(-1).version === 2)
  for (const body of [undefined, {}, { version: '2' }]) await assert.rejects(room.press('approveOmakase', body), error => error.data.reason === 'value')
  assert.deepEqual([room.kept().consent, (await room.read()).features], [null, []])

  const before = Date.now(), answer = await room.press('approveOmakase', { version: 2 })
  assert.deepEqual([answer.state, answer.product.name, room.kept().consent.cycle, room.services.rooms.state(room.id) === 'question'], ['building', 'Tea Timer', 1, false])
  assert.ok(answer.proposals[1].approvedAt && Date.parse(answer.deadline) >= before + 24 * 3600000)
  await assert.rejects(room.press('approveOmakase', { version: 2 }), error => error.data.reason === 'failed')
  await room.until(() => room.notices().length === 2)
  assert.deepEqual([(await room.read()).end.deployed, room.kept().consent, room.notices().map(({ alert }) => alert)], [true, null, ['proposal', 'question']])
})

test('an answer that keeps failing leaves the proposal waiting and is tried again', async t => {
  const room = await setup(t, { proposes: true, before: (name, times) => { if (name === 'answer-owner' && times <= OMAKASE_LOOP.tries + 1) throw new Error('no session') } })
  await room.start()
  await room.write('Is it free?')
  await room.until(async () => (await room.read()).talk.length === 2)
  assert.deepEqual([(await room.read()).state, room.calls.length], ['proposing', OMAKASE_LOOP.tries + 2])
})

test('Another idea, Take over and Put away end an answer that is being written', async t => {
  for (const [name, body, state] of [['anotherOmakase', {}, 'discussing'], ['takeOmakase', undefined, 'taken'], ['awayOmakase', { yes: true }, 'away']]) await t.test(name, async t => {
    const held = gate('answer-owner'), room = await setup(t, { proposes: true, before: name => held.before(name, 1) ?? (name === 'message' ? new Promise(() => {}) : undefined) })
    await room.start()
    await room.write('Is it free?')
    await held.reached
    assert.equal((await room.press(name, body)).state, state)
    await room.until(() => !room.services.omakase.writes(room.id).length || room.calls.at(-1) === 'message')
    held.open()
    await delay(50)
    const record = await room.read()
    assert.deepEqual([record.talk.length, room.calls], [1, state === 'discussing' ? ['answer-owner', 'message'] : ['answer-owner']])
  })
})

test('an external session reads the proposal without the agents and writes about it, and gives no answer to it', async t => {
  const room = await setup(t, { proposes: true })
  await room.start()
  await room.until(() => room.notices().length)
  await room.write('Is it free?', room.conversation, { external: true })
  await room.until(async () => (await room.read()).talk.length === 2)
  assert.deepEqual(room.marked, [[room.id, room.conversation]])
  const record = await room.external('roomOmakase'), whole = await room.press('roomOmakase')
  assert.deepEqual([record.proposals, record.talk, record.answering], [whole.proposals, whole.talk, false])
  assert.deepEqual(record.talk.map(({ by }) => by), ['owner', 'p1'])
  assert.doesNotMatch(JSON.stringify(record), /"(?:tool|account|model|effort|vision)"|claude|codex/i)
  for (const name of ['approveOmakase', 'anotherOmakase']) assert.equal(await room.external(name, { version: 1 }), 'refused')
  assert.equal((await room.read()).state, 'proposing')
})
