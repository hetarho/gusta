import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openConversation, PLANNER, SERVER } from '../src/conversations.mjs'
import { create as createTimer } from '../src/host-yammy.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { CONTRACT, projectId } from '../src/web-contract.mjs'
import { createJournal } from '../src/web-journal.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import { askPlanner, create, routes, YAMMY } from '../src/web-yammy.mjs'
import { openWorkspace } from '../src/work-folder.mjs'
import { changeYammyRun, readYammyRun } from '../src/yammy-run.mjs'
import { claudeLine } from './helpers/fake-coordinator.mjs'
import { lockKit, SERVER_VERSION } from './helpers/kit.mjs'

Object.assign(YAMMY, { lookMs: 10, waitMs: 20, heldMs: 20 })
const say = (text, pick) => ({ action: 'say', text, ...(pick && { pick }) })
const LINK = /\[[^\]]*\]\(\/rooms\/[^)]*\)/
const option = (name, address = `https://p.test/${name}`) => ({ name, ...(address && { address }) })

// A server's services with the real rooms and engine. Its Claude answers each prompt at once, and one with `work on` once it
// is told to `finish`. One with `hold on` answers after a restart alone. `steps`: what the planning agent does in order, each as the CLI leaves it in the run file; a function
// is called with the options of its session, and a list that is empty waits. For two runs it holds such a list for each focus.
// Without `settings` a run has too little time for a second proposal.
function setup(t, steps = [], { settings = '- yammy-hours: 0.3\n' } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-web-yammy-'))), root = path.join(base, 'app'), bin = path.join(base, 'bin')
  const log = path.join(base, 'prompts'), before = process.env.XDG_STATE_HOME
  let running = []
  const stop = async () => { for (const service of running.reverse()) await service.dispose(); running = [] }
  process.env.XDG_STATE_HOME = path.join(base, 'state')
  t.after(async () => {
    await stop()
    before === undefined ? delete process.env.XDG_STATE_HOME : process.env.XDG_STATE_HOME = before
    rmSync(base, { recursive: true, force: true })
  })
  for (const folder of [path.join(root, 'spec'), path.join(root, '.claude/skills/gusta'), bin]) mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: acceptEdits\n- land: main\n- push: false\n${settings}`)
  writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  lockKit(root, SERVER_VERSION)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2)
if (args.includes('--help') || args.includes('--version') || args[0] === 'auth') process.exit(0)
const prompt = ${claudeLine}[0].text, last = prompt.slice(Math.max(0, prompt.lastIndexOf('Message: '), prompt.lastIndexOf('Server: ')))
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(last) + '\\n')
fs.appendFileSync(${JSON.stringify(log + '-sessions')}, JSON.stringify({ resumed: args.includes('--resume'), prompt }) + '\\n')
// As \`vibe yammy run-build\` leaves it.
if (last.includes('cut here')) {
  const file = ${JSON.stringify(path.join(root, '.git/gusta/v1/yammy-run.json'))}, state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.run.build ??= { at: new Date().toISOString(), tasks: ['T001', 'T002'], id: state.run.id + '/build', sent: false }
  fs.writeFileSync(file, JSON.stringify(state))
}
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'example-session' }))
console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] }, isReplay: true }))
const answer = result => console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'example-session', result }))
const link = last.includes('GUSTA server: the Yammy run') && ${LINK}.exec(last)
if (last.includes('fail now')) process.exit(1)
if (last.includes('hold on') && !last.includes('The server restarted')) setInterval(() => {}, 1000)
else if (link) answer('A showcase was made, please check it: ' + link[0])
else if (last.includes('is complete')) answer('The branch has the measurement.')
else if (!last.includes('work on') || last.includes('The server restarted')) answer('Done ' + fs.readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').length + '.')
else setInterval(() => {}, 1000)
`, { mode: 0o755 })
  const id = projectId(root), place = `room:${id}`, project = { id, name: 'app', root }, runtime = path.join(root, '.git/gusta/v1')
  const journal = createJournal({ dir: path.join(base, 'state/gusta/web/events') }), asked = []
  const exhibits = { sketch: { waiting: [], past: [], unsaved: [] }, showcase: { waiting: [], past: [] } }
  const context = {
    root: base, journal, settings: {}, clock: Date.now, controlUrl: 'http://127.0.0.1:4600',
    env: { PATH: bin + path.delimiter + process.env.PATH, HOME: base, XDG_STATE_HOME: path.join(base, 'state') }, services: {},
    deps: { projectAccess: async () => null, accountSignIn: async () => true, agentCatalog: async () => ({ tools: [] }), ownModel: async () => null,
      async askPlanner(options) {
        asked.push(options)
        const queue = Array.isArray(steps) ? steps : steps[runsOf(await readYammyRun(runtime)).find(({ id }) => id === options.id).focus]
        let step = queue.shift()
        if (typeof step === 'function') step = await step(options)
        if (!step) return new Promise((_, reject) => {
          if (options.signal.aborted) reject(new Error('killed'))
          options.signal.addEventListener('abort', () => reject(new Error('killed')), { once: true })
        })
        const { action, text, pick, reason } = step, run = options.id
        if (action === 'say') return { action, ...await changeYammyRun(runtime, 'next', { id: run, text, pick }) }
        if (action === 'stop') return { action, text, ...await changeYammyRun(runtime, 'stop', { id: run, reason, detail: text }) }
        return { action, text, ...await changeYammyRun(runtime, 'finish', { id: run, state: action, title: text }) }
      } },
  }
  // Each start is one of the server: the services of the earlier one have ended.
  async function start() {
    await stop()
    const { services } = context
    for (const name of Object.keys(services)) delete services[name]
    Object.assign(services, { projects: { list: async () => [project], find: async key => key === id ? project : undefined }, exhibits: { exhibits: async () => structuredClone(exhibits) } })
    services.conversations = conversationsModule.create(context)
    services.rooms = roomsModule.create(context)
    services.notices = noticesModule.create(context)
    services.yammy = create(context)
    running = [services.conversations, services.rooms, services.notices, services.yammy]
    await services.yammy.resume()
    await services.rooms.deliverKept()
    return services
  }
  const until = async (found, what = 'it never happened') => {
    for (let n = 0; !await found(); n++) {
      assert.ok(n < 1000, what)
      await delay(10)
    }
  }
  const frames = (...types) => journal.since(0, [place]).filter(({ kind, data }) => kind === 'frame' && types.includes(data.type)).map(({ data }) => data)
  const state = () => readYammyRun(runtime)
  return {
    id, root, place, runtime, context, journal, exhibits, asked, steps, start, stop, until, frames, state,
    services: context.services,
    prompts: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    sessions: () => readFileSync(log + '-sessions', 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    told: () => until(async () => { const { run } = await state(); return run.told && !context.services.yammy.speaks(id, run.conversation) }, 'the run was never told'),
    notices: () => journal.since(0, ['lobby']).filter(({ kind }) => kind === 'notice').map(({ data }) => [data.kind, data.alert, data.summary]),
    talk: async conversation => (await (await openConversation(root, conversation)).read(conversation)).turns
      .flatMap(turn => [[turn.parts?.[0].authors?.[0] ?? 'owner', turn.request], ['coordinator', turn.answer ?? turn.ended]]),
    record: async conversation => (await context.services.conversations.read(place, conversation)).conversation,
  }
}
const runsOf = ({ run, earlier }) => [run, ...earlier].filter(Boolean)
// A step of the planning agent that waits until the test opens its gate.
function gate() {
  let open
  const passed = new Promise(resolve => { open = resolve })
  return { open, step: step => () => passed.then(() => step) }
}
const topic = (conversation, slug, names, address) => ({ slug, title: slug, day: null, conversation, options: names.map(name => option(name, address)) })

test('a run goes from the start over talk, pick and showcase to one request with the link to the showcase', async t => {
  const steps = [
    say('Plan a login page.'),
    say('I pick wireframe b, build the showcase.', { kind: 'sketch', slug: 'login', option: 'B' }),
    async () => { room.exhibits.showcase.waiting = [topic(talk, 'login', ['one', 'two'])]; return say('Variant one it is.', { kind: 'showcase', slug: 'login', option: 'one' }) },
    say('Take the one that is not there.', { kind: 'showcase', slug: 'login', option: 'nine' }),
    { action: 'complete', text: 'A login page' },
  ]
  const room = setup(t, steps), { rooms, yammy, conversations } = await room.start(), shown = []
  room.journal.subscribe(({ kind, data, conversation }) => {
    if (kind === 'rooms' && data.yammy && data.yammy.step !== 'next') shown.push([data.yammy.step, data.state])
    // The coordinator's first answer comes with wireframes.
    if (kind === 'frame' && data.type === 'answer' && !room.exhibits.sketch.waiting.length) room.exhibits.sketch.waiting = [topic(conversation, 'login', ['a', 'b'])]
  })
  const { id: mine } = await rooms.newConversation(room.id)
  const [route] = routes(room.context, yammy)
  assert.deepEqual([route.method, route.path], ['POST', '/api/rooms/:id/yammy'])
  const page = await route.handler({ params: { id: room.id }, body: { hours: 0.3, level: 'ux', text: ' the login ' } })
  const talk = page.conversation.id
  assert.deepEqual([page.conversation.mark, page.conversation.open, page.turns], ['yammy', true, []])
  assert.deepEqual((await conversations.list(room.place, { open: true })).conversations.map(({ id }) => id), [mine, talk])
  await room.told()
  const { run, picks } = await room.state(), link = `[login](/rooms/${room.id}?view=showcase&topic=login)`
  assert.deepEqual([run.state, run.level, run.focus, run.title, run.closed], ['complete', 'ux', 'the login', 'A login page', false])
  // A pick is found in its topic, and the one that is not there changed nothing.
  assert.deepEqual(picks, [{ kind: 'sketch', slug: 'login', option: 'b' }, { kind: 'showcase', slug: 'login', option: 'one' }])
  const said = await room.talk(talk)
  assert.deepEqual(said.filter((_, index) => index !== 8), [[PLANNER, 'Plan a login page.'], ['coordinator', 'Done 1.'], [PLANNER, 'I pick wireframe b, build the showcase.'], ['coordinator', 'Done 2.'],
    [PLANNER, 'Variant one it is.'], ['coordinator', 'Done 3.'], [PLANNER, 'Take the one that is not there.'], ['coordinator', 'Done 4.'], ['coordinator', `A showcase was made, please check it: ${link}`]])
  assert.equal(said[8][0], SERVER)
  assert.match(said[8][1], /every showcase variant.*unfinished/)
  assert.match(said[8][1], /two or more options.*display order.*best use case, trade-off and what was seen or measured.*provisional pick.*reason/)
  assert.match(said[8][1], /expected effects as expected.*no real difference or objection/)
  assert.match(said[8][1], new RegExp(`^GUSTA server: the Yammy run ${run.id} is complete: A login page\\.`))
  assert.deepEqual(run.talk.map(({ by, text }) => [by, text]).slice(0, 2), [['planner', 'Plan a login page.'], ['coordinator', 'Done 1.']])
  assert.deepEqual(room.notices(), [['question', 'question', `A showcase was made, please check it: ${link}`]])
  // Every device saw the steps, and the conversation as working all the while.
  assert.deepEqual([...new Set(shown.map(([step]) => step))], ['looking', 'planning', 'sketching', 'showcase', 'asking'])
  assert.deepEqual([...new Set(shown.slice(1).map(([, state]) => state))], ['working'])
  const [listed] = await rooms.list()
  assert.deepEqual([listed.yammy, listed.state, (await room.record(talk)).state, (await room.record(mine)).state], [null, 'question', 'question', 'idle'])
  // The conversation of the owner got nothing. Closing the tab ends the wait.
  await conversations.setOpen(room.place, talk, false)
  await room.until(async () => (await room.state()).run.closed && rooms.state(room.id) === 'idle')
  assert.equal((await room.state()).held.length, 1)
})

test('an improvement without a screen asks for the branch and the measurement', async t => {
  const room = setup(t, [say('Make it faster.'), { action: 'complete', text: 'Faster lists' }]), { yammy } = await room.start()
  await yammy.start(room.id)
  await room.told()
  assert.match(room.prompts()[1], /There is no showcase: name the branch and its measurement/)
  assert.match(room.prompts()[1], /one result in the entire run.*what changes for the owner.*strongest reason against adoption/)
  assert.deepEqual(room.notices(), [['question', 'question', 'The branch has the measurement.']])
})

test('a run that found nothing gives no notice and closes its tab, and the last message says so', async t => {
  const room = setup(t, [say('What is there?'), { action: 'empty', text: 'Nothing is worth proposing.' }]), { yammy } = await room.start()
  const { conversation: { id } } = await yammy.start(room.id)
  await room.told()
  const { mark, open } = await room.record(id)
  assert.deepEqual([(await room.state()).run.state, room.notices(), mark, open], ['empty', [], 'yammy', false])
  assert.deepEqual(room.frames('notice').map(({ text }) => text), ['Nothing is worth proposing.'])
})

test('the owner who writes takes the run over: the planning agent is killed and the tab stays', async t => {
  const room = setup(t, [say('What is there?')]), { yammy, rooms } = await room.start()
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await room.until(() => room.asked.length === 2)
  await rooms.receive(room.id, { type: 'send', text: 'Mine now.', conversation })
  await room.until(() => room.frames('answer').length === 2)
  assert.deepEqual([room.asked[1].signal.aborted, (await room.state()).run.state, yammy.now(room.id), yammy.speaks(room.id, conversation)], [true, 'taken', null, false])
  const { mark, open, state } = await room.record(conversation)
  assert.deepEqual([mark, open, state, room.notices()], [null, true, 'idle', []])
})

test('Stop kills the planning agent\'s session or the coordinator\'s turn, and the last message says what exists', async t => {
  // While the planning agent writes.
  const room = setup(t, [say('Plan it.')]), { yammy, rooms } = await room.start()
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await room.until(() => room.asked.length === 2)
  room.exhibits.showcase.waiting = [topic(conversation, 'login', ['one'], null)]
  await rooms.receive(room.id, { type: 'stopRun', conversation })
  assert.notEqual(yammy.now(room.id)?.step, 'planning')
  await room.told()
  assert.equal(room.asked[1].signal.aborted, true)
  assert.equal(room.frames('notice').at(-1).text, `The owner stopped this Yammy run. It leaves: the showcase [login](/rooms/${room.id}?view=showcase&topic=login) (unfinished).`)
  assert.deepEqual([(await room.state()).run.reason, room.notices(), (await room.record(conversation)).open], ['owner', [], true])
  // While the coordinator works. The turn's end comes before the last message.
  room.exhibits.showcase.waiting = []
  room.steps.push(say('Please work on it.'))
  const { conversation: { id: next } } = await yammy.start(room.id)
  await room.until(() => room.prompts().length === 2)
  assert.deepEqual([yammy.now(room.id)].map(({ conversation, step }) => [conversation, step]), [[next, 'planning']])
  assert.equal(await yammy.stop(room.id, conversation), false)
  await rooms.receive(room.id, { type: 'stopRun', conversation: next })
  await room.told()
  const last = room.frames('answer', 'notice').slice(-2)
  assert.deepEqual([last[0].stopped, last[1].text], [true, 'The owner stopped this Yammy run. Nothing was made.'])
  assert.equal(room.asked.length, 3)
})

test('Stop ends the work runs of the conversation and leaves those of others', async t => {
  const room = setup(t, [say('Plan it.')]), { yammy } = await room.start()
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await room.until(() => room.asked.length === 2)
  const works = withWorks(t, room, conversation)
  await yammy.stop(room.id, conversation)
  await room.told()
  await room.until(() => works[0].process.signalCode && works[1].process.signalCode)
  assert.deepEqual(works.map(({ process }) => process.signalCode), ['SIGTERM', 'SIGTERM', null])
})

// Two work runs of the conversation and one of another, each with a process, and the first with a branch of its own.
function withWorks(t, room, conversation) {
  const git = (...args) => execFileSync('git', ['-C', room.root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
  const base = git('rev-parse', 'HEAD'), ahead = git('commit-tree', '-p', base, '-m', 'faster', `${base}^{tree}`)
  git('branch', 'work-mine', ahead)
  git('branch', 'work-empty', base)
  git('branch', 'work-other', ahead)
  const works = ['mine', 'empty', 'other'].map(id => ({ id, process: execWait(t) }))
  const groups = Object.fromEntries(works.map(({ id, process }) => [id, { id, status: 'active', branch: `work-${id}`, baseCommit: base, conversation: id === 'other' ? 'elsewhere' : conversation,
    runner: { id: `run-${id}`, pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() } }]))
  writeFileSync(path.join(room.runtime, 'state.json'), JSON.stringify({ schemaVersion: 1, groups, attempts: {}, history: [] }))
  return works
}

test('Stop while the coordinator writes the request ends the run and its works, and the owner is not asked', async t => {
  const room = setup(t, [say('Make it faster.'), { action: 'complete', text: 'Faster lists, hold on' }]), { yammy, rooms } = await room.start()
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await room.until(() => room.prompts().length === 2)
  assert.deepEqual([yammy.now(room.id).step, (await room.state()).run.state], ['asking', 'complete'])
  const works = withWorks(t, room, conversation)
  await rooms.receive(room.id, { type: 'stopRun', conversation })
  assert.notEqual(yammy.now(room.id)?.step, 'asking')
  await room.told()
  await room.until(() => works[0].process.signalCode && works[1].process.signalCode)
  const { run } = await room.state()
  assert.deepEqual([run.state, run.reason, works[2].process.signalCode, room.notices()], ['stopped', 'owner', null, []])
  assert.equal(room.frames('notice').at(-1).text, 'The owner stopped this Yammy run. It leaves: the branch work-mine.')
  assert.notEqual(rooms.state(room.id), 'question')
  // A restart asks nothing either.
  await room.start()
  assert.notEqual(room.services.rooms.state(room.id), 'question')
  assert.equal(room.frames('notice').length, 1)
})

test('of a Stop and the request at the end of the run only the first one counts', async t => {
  // The notice of the request is under way when the owner presses Stop.
  const room = setup(t, [say('Make it faster.'), { action: 'complete', text: 'Faster lists' }]), { yammy, rooms, notices } = await room.start(), { yammy: post } = notices
  let going, send
  const sent = new Promise(resolve => { send = resolve })
  notices.yammy = async (...all) => { going = true; await sent; return post(...all) }
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await room.until(() => going)
  await rooms.receive(room.id, { type: 'stopRun', conversation })
  send()
  await room.told()
  assert.deepEqual([(await room.state()).run.state, room.frames('notice'), room.notices()], ['complete', [], [['question', 'question', 'The branch has the measurement.']]])
  assert.equal(rooms.state(room.id), 'question')

  // The Stop comes while the server writes the request that the coordinator did not.
  const other = setup(t, [say('Make it faster.'), { action: 'complete', text: 'Faster lists, fail now' }]), { yammy: runs, rooms: others } = await other.start(), { branchOf } = others
  others.branchOf = async (id, talk) => {
    others.branchOf = branchOf
    await others.receive(id, { type: 'stopRun', conversation: talk })
    return branchOf(id, talk)
  }
  await runs.start(other.id)
  await other.told()
  assert.deepEqual([(await other.state()).run.state, other.notices()], ['stopped', []])
  assert.deepEqual(other.frames('notice').map(({ text }) => text), ['The owner stopped this Yammy run. Nothing was made.'])
  assert.notEqual(others.state(other.id), 'question')
})

test('the last message of a stopped run names the branch of its work folder', async t => {
  const room = setup(t, [say('Make it faster.')]), { yammy } = await room.start()
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await room.until(() => room.asked.length === 2)
  const { folder } = await openWorkspace(room.root, conversation)
  writeFileSync(path.join(folder, 'list.txt'), 'faster')
  await yammy.stop(room.id, conversation)
  await room.told()
  assert.equal(room.frames('notice').at(-1).text, `The owner stopped this Yammy run. It leaves: the branch gusta-chat-${conversation.slice(0, 8)}.`)
})

test('each message is delivered and answered by its id, also when two say nearly or just the same', async t => {
  const texts = ['Use foo-bar', 'Use foobar', 'Use foobar'], room = setup(t, [...texts.map(text => say(text)), { action: 'complete', text: 'Names' }]), { yammy } = await room.start()
  await yammy.start(room.id)
  await room.told()
  assert.deepEqual(room.frames('start').slice(0, 3).map(({ text }) => text), texts)
  assert.deepEqual((await room.state()).run.talk.filter(({ by }) => by === 'coordinator').map(({ text }) => text), ['Done 1.', 'Done 2.', 'Done 3.'])
})

test('the line that asks for the request stays the server\'s in the history, for the coordinator and over a restart', async t => {
  const room = setup(t, [say('Make it faster.'), { action: 'complete', text: 'Faster lists, hold on' }])
  await room.start()
  const { conversation: { id: conversation } } = await room.services.yammy.start(room.id)
  await room.until(() => room.prompts().length === 2 && room.journal.since(0, [room.place]).filter(({ kind, data }) => kind === 'session' && data.id).length)
  assert.match(room.prompts()[1], /^Server: GUSTA server: the Yammy run .* is complete/)
  await room.start()
  await room.told()
  const { run } = await room.state(), lines = room.frames('start').slice(1)
  assert.deepEqual(lines.map(({ author, message, again }) => [author, message, again]), [[SERVER, run.id, undefined], [SERVER, run.id, true]])
  assert.match(room.prompts()[2], /^Server: The server restarted.*You were answering this message of the server, not of the owner\./s)
  const store = await openConversation(room.root, conversation)
  assert.deepEqual((await store.read(conversation)).turns.map(({ parts }) => parts[0].authors), [[PLANNER], [SERVER], [SERVER]])
  assert.deepEqual((await store.context(room.root)).history.map(({ author }) => author), ['planning agent', 'server'])
  assert.deepEqual(room.notices(), [['question', 'question', 'The branch has the measurement.']])
})

const starts = room => room.frames('start').map(({ author, message, again }) => [author, message, again])

test('an adopted proposal is built in a new session of the same conversation, and the planning agent gets one answer', async t => {
  const room = setup(t, [say('Plan it.'), say('Adopted, cut here.'), say('Anything left?'), { action: 'complete', text: 'Lists' }])
  const { yammy } = await room.start()
  await yammy.start(room.id)
  await room.told()
  const { run } = await room.state(), build = run.build.id
  assert.equal(run.build.sent, true)
  assert.deepEqual(starts(room).map(([author, message]) => [author, message === build]), [[PLANNER, false], [PLANNER, false], [SERVER, true], [PLANNER, false], [SERVER, false]])
  const sessions = room.sessions()
  assert.deepEqual(sessions.map(({ resumed }) => resumed), [false, true, false, true, true])
  // The new session gets the saved history.
  assert.match(sessions[2].prompt, /Adopted, cut here\./)
  for (const part of [run.id, 'Plan it.', 'T001, T002', 'vibe brief', 'spec/ssot/', 'orchestrator adopted', 'implementation', 'review', 'landing']) assert.ok(room.prompts()[2].includes(part), part)
  assert.deepEqual(run.talk.map(({ text }) => text), ['Plan it.', 'Done 1.', 'Adopted, cut here.', 'Done 2.\n\nDone 3.', 'Anything left?', 'Done 4.'])
  assert.equal(room.asked.length, 4)
})

test('a restart before or after the build message sends it once', async t => {
  const room = setup(t, [say('Adopted, cut here.')]), file = path.join(room.runtime, 'yammy-run.json')
  const { yammy, rooms } = await room.start(), line = rooms.lineOfRun
  let tried = 0
  // The server is about to go: nothing is taken any more.
  rooms.lineOfRun = async () => { tried++; return { ok: false, reason: 'paused' } }
  await yammy.start(room.id)
  await room.until(() => tried)
  assert.deepEqual([(await room.state()).run.build.sent, room.asked.length, typeof line], [false, 1, 'function'])
  await room.start()
  await room.until(() => room.asked.length === 2)
  // Between the message and its record.
  await room.stop()
  const state = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(state.run.talk.pop().text, 'Done 1.\n\nDone 2.')
  state.run.build.sent = false
  writeFileSync(file, JSON.stringify(state))
  await room.start()
  await room.until(() => room.asked.length === 3)
  const { run } = await room.state()
  assert.deepEqual([run.build.sent, run.talk.at(-1).text], [true, 'Done 1.\n\nDone 2.'])
  assert.equal(starts(room).filter(([, message]) => message === run.build.id).length, 1)
})

test('a first turn that failed or a run that was stopped or taken over gets no build message', async t => {
  await t.test('failed', async t => {
    const room = setup(t, [say('cut here and fail now')]), { yammy } = await room.start()
    await yammy.start(room.id)
    await room.told()
    assert.deepEqual([(await room.state()).run.reason, starts(room).length], ['error', 1])
  })
  for (const [name, step, input] of [['stopped', 'stop', { reason: 'owner' }], ['taken over', 'take', {}]]) await t.test(name, async t => {
    const room = setup(t, [say('Adopted, cut here.')]), { yammy, rooms } = await room.start(), line = rooms.lineOfRun
    let result
    // It ends right before the message goes out.
    rooms.lineOfRun = async (...given) => {
      const { run } = await room.state()
      await changeYammyRun(room.runtime, step, { ...(step === 'take' ? { conversation: run.conversation } : { id: run.id }), ...input })
      return result = await line(...given)
    }
    await yammy.start(room.id)
    await room.until(() => result)
    assert.deepEqual([result.ok, result.reason, starts(room).length, (await room.state()).run.build.sent], [false, 'ended', 1, false])
  })
})

test('no update of the project\'s GUSTA begins while the planning agent writes, nor it during one', async t => {
  const room = setup(t), { yammy, rooms } = await room.start(), ended = []
  room.services.kit = { workEnded: id => ended.push(id) }
  // An install for a tool works: the planning agent waits for its end.
  let finish
  const install = rooms.changeKit(room.id, () => new Promise(resolve => { finish = resolve }), 'codex')
  await room.until(() => finish)
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  await delay(100)
  assert.deepEqual([room.asked.length, await rooms.working()], [0, []])
  finish('installed')
  assert.equal(await install, 'installed')
  await room.until(() => room.asked.length === 1)
  assert.deepEqual((await rooms.working()).map(({ kind, conversation }) => [kind, conversation]), [['run', conversation]])
  await assert.rejects(rooms.changeKit(room.id, async () => 'installed', 'codex'), { refused: 'working' })
  lockKit(room.root, '0.0.1')
  await assert.rejects(rooms.changeKit(room.id, async () => 'updated'), { refused: 'working' })
  // What was put off is tried again once it has ended.
  assert.deepEqual(ended, [])
  await yammy.stop(room.id, conversation)
  await room.told()
  assert.deepEqual([ended.includes(room.id), await rooms.working()], [true, []])
  assert.equal(await rooms.changeKit(room.id, async () => 'updated'), 'updated')
})

test('the time limit cuts the turn that works, and the owner gets one notice of a run that ends', async t => {
  // 2.9 s.
  const room = setup(t, [say('Please work on it.')], { settings: '- yammy-hours: 0.0008\n' }), { yammy } = await room.start()
  await yammy.start(room.id)
  await room.until(() => room.prompts().length === 1)
  await room.told()
  assert.deepEqual([(await room.state()).run.reason, room.frames('answer').length], ['time-limit', 1])
  assert.deepEqual(room.notices(), [['done', 'ended', 'This Yammy run stopped at its time limit. Nothing was made.']])
})

for (const [name, steps, notice] of [
  ['a question only the owner can answer', [say('Plan it.'), { action: 'stop', reason: 'question', text: 'May it delete the old data?' }], /only you can answer: May it delete the old data\? Nothing was made\.$/],
  ['a turn of the coordinator that fails', [say('fail now')], /^This Yammy run stopped by an error\. .+ Nothing was made\.$/],
  ['a planning agent that breaks', [() => { throw new Error('no session') }], /^This Yammy run stopped by an error\. no session Nothing was made\.$/],
]) {
  test(`${name} stops the run with the reason and one notice`, async t => {
    const room = setup(t, [...steps]), { yammy } = await room.start()
    await yammy.start(room.id)
    await room.told()
    assert.deepEqual(room.notices().map(([kind, alert]) => [kind, alert]), [['done', 'ended']])
    assert.match(room.notices()[0][2], notice)
    assert.match(room.frames('notice').at(-1).text, notice)
  })
}

test('a restart goes on without a message twice, wherever it comes, and asks the owner once', async t => {
  const room = setup(t, [say('Please work on it.')])
  await room.start()
  const { conversation: { id: conversation } } = await room.services.yammy.start(room.id)
  await room.until(() => room.prompts().length === 1 && room.journal.since(0, [room.place]).some(({ kind, data }) => kind === 'session' && data.id))
  // In the turn of the coordinator, which goes on by itself.
  await room.start()
  assert.deepEqual([room.services.yammy.now(room.id)?.conversation, (await room.record(conversation)).mark], [conversation, 'yammy'])
  await room.until(() => room.asked.length === 2)
  assert.match((await room.state()).run.talk.at(-1).text, /^Done 2\.$/)
  // In a session of the planning agent, which is asked again.
  room.steps.push(say('And a second page.'))
  await room.start()
  await room.until(() => room.asked.length === 4)
  // Between the delivery of a message and its record.
  await room.stop()
  const file = path.join(room.runtime, 'yammy-run.json'), state = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(state.run.talk.pop().by, 'coordinator')
  state.run.next.delivered = false
  writeFileSync(file, JSON.stringify(state))
  room.steps.push({ action: 'complete', text: 'Two pages' })
  await room.start()
  await room.told()
  // After the notice, and before the run knows of it.
  await room.stop()
  const ended = JSON.parse(readFileSync(file, 'utf8'))
  delete ended.run.told
  writeFileSync(file, JSON.stringify(ended))
  await room.start()
  await room.told()
  await room.start()
  const starts = room.frames('start').filter(({ again }) => !again).map(({ text }) => text.split('\n')[0].replace(ended.run.id, 'ID'))
  assert.deepEqual(starts, ['Please work on it.', 'And a second page.', 'GUSTA server: the Yammy run ID is complete: Two pages. The planning agent has left.'])
  assert.deepEqual(room.notices(), [['question', 'question', 'The branch has the measurement.']])
  assert.equal(room.services.rooms.state(room.id), 'question')
})

test('a room has one working run, and a refused start leaves nothing', async t => {
  const room = setup(t, [say('Plan alpha.')]), { yammy, conversations } = await room.start()
  const refusal = (body, options) => yammy.start(room.id, body, options).then(() => null, ({ statusCode, data }) => [statusCode, data.reason, data.conversation])
  const kept = async () => [(await conversations.list(room.place, { limit: Infinity })).conversations.map(({ id }) => id),
    (await conversations.list(room.place, { open: true })).conversations.map(({ id }) => id)]
  const { conversation: { id: alpha } } = await yammy.start(room.id, { hours: 1, text: 'alpha' })
  const one = await kept()
  for (const body of [{}, { text: ' Alpha! ' }, { text: 'gamma' }]) assert.deepEqual(await refusal(body), [409, 'working', alpha])
  assert.deepEqual(await refusal({}, { interval: true }), [409, 'working', alpha])
  assert.deepEqual(await kept(), one)
})

test('a restart goes on with both runs of a file of the version before and sends no message twice', async t => {
  const on = gate(), steps = { alpha: [say('Please plan alpha.')], beta: [say('Please plan beta.')] }
  const room = setup(t, steps), file = path.join(room.runtime, 'yammy-run.json'), read = () => JSON.parse(readFileSync(file, 'utf8'))
  // Only such a file holds two working runs: the first is set aside while the server starts the second.
  await room.start()
  const { conversation: { id: alpha } } = await room.services.yammy.start(room.id, { text: 'alpha' })
  await room.until(() => room.asked.length === 2)
  await room.stop()
  const before = ({ series, number, ...run }) => run, aside = before(read().run)
  writeFileSync(file, JSON.stringify({ ...read(), series: undefined, run: null }))
  await room.start()
  const { conversation: { id: beta } } = await room.services.yammy.start(room.id, { text: 'beta' })
  await room.until(() => room.asked.length === 4)
  await room.stop()
  writeFileSync(file, JSON.stringify({ ...read(), series: undefined, run: before(read().run), earlier: [aside] }))
  for (const name of ['alpha', 'beta']) steps[name].push(on.step({ action: 'complete', text: name }))
  await room.start()
  assert.deepEqual((({ conversation, step, focus, proposals }) => [conversation, step, focus, proposals])(room.services.yammy.now(room.id)), [beta, 'planning', 'beta',
    [{ conversation: alpha, number: 1, title: null, state: 'working' }, { conversation: beta, number: 2, title: null, state: 'working' }]])
  await room.until(() => room.asked.length === 6)
  on.open()
  await room.until(async () => runsOf(await room.state()).every(run => run.told))
  await room.start()
  const starts = room.frames('start').filter(({ again }) => !again).map(({ text }) => text.split('\n')[0].replace(/run \S+ is/, 'run ID is'))
  assert.deepEqual(starts.sort(), ['GUSTA server: the Yammy run ID is complete: alpha. The planning agent has left.',
    'GUSTA server: the Yammy run ID is complete: beta. The planning agent has left.', 'Please plan alpha.', 'Please plan beta.'])
  assert.deepEqual(room.notices(), [['question', 'question', 'The branch has the measurement.'], ['question', 'question', 'The branch has the measurement.']])
  assert.deepEqual([(await room.record(alpha)).state, (await room.record(beta)).state], ['question', 'question'])
  // Nothing is started after them.
  assert.deepEqual([runsOf(await room.state()).length, room.services.yammy.now(room.id)], [2, null])
})

test('a held room starts no run, and one that is held between two turns waits', async t => {
  // The second message comes while the room is held.
  const room = setup(t, [say('Plan it.'), () => { lockKit(room.root, older); return say('Go on.') }]), { yammy, rooms } = await room.start(), older = '0.0.1'
  lockKit(room.root, older)
  await assert.rejects(yammy.start(room.id), error => error.statusCode === 409 && error.data.reason === 'held' && error.message.includes(older))
  assert.deepEqual([(await room.state()).run, (await room.services.conversations.list(room.place, { limit: Infinity })).conversations], [null, []])
  lockKit(room.root)
  const { conversation: { id: conversation } } = await yammy.start(room.id)
  const states = async () => [rooms.state(room.id), (await rooms.list())[0].state, (await room.record(conversation)).state]
  await room.until(() => room.asked.length === 2)
  await room.until(async () => rooms.state(room.id) === 'idle', 'the room that waits for its update still works')
  await delay(100)
  // It stays undelivered, and the update finds nothing that works. The clients offer it by the same state (WEB-46).
  assert.deepEqual([room.frames('start').length, (await room.state()).run.state, await rooms.working()], [1, 'working', []])
  assert.deepEqual([await states(), yammy.now(room.id).conversation], [['idle', 'idle', 'idle'], conversation])
  // The update ends just after the message was refused once more: the run goes on with it.
  const { send } = rooms
  let updated
  rooms.send = async (...all) => {
    try { return await send(...all) } catch (error) {
      updated ??= await rooms.changeKit(room.id, async () => { lockKit(room.root); return 'updated' })
      throw error
    }
  }
  await room.until(() => room.asked.length === 3)
  assert.equal(updated, 'updated')
  assert.equal(room.frames('start')[1].text, 'Go on.')
  assert.deepEqual(await states(), ['working', 'working', 'working'])
})

test('a run at the interval that the room refuses leaves no conversation, line or notice', async t => {
  const room = setup(t), { rooms } = await room.start(), logs = []
  const timer = createTimer({ env: {}, log: text => logs.push(text), services: room.services,
    deps: { yammyTimer: { due: async () => ({ due: true }), timers: { set() {}, clear() {} } } } })
  lockKit(room.root, '0.0.1')
  await timer.begin()
  timer.dispose()
  lockKit(room.root)
  rooms.startable = async () => null
  const next = createTimer({ env: {}, log: text => logs.push(text), services: room.services,
    deps: { yammyTimer: { due: async () => ({ due: true }), timers: { set() {}, clear() {} } } } })
  await next.begin()
  next.dispose()
  assert.deepEqual(logs, ['held', 'quota'].map(reason => `The Yammy run at the interval is put off in project ${room.id}: ${reason}.\n`))
  assert.deepEqual([(await room.state()).run, (await room.services.conversations.list(room.place, { limit: Infinity })).conversations, room.notices(), room.frames('notice')], [null, [], [], []])
})

test('a start is refused with its reason', async t => {
  const room = setup(t), { yammy, rooms } = await room.start(), refusal = (body, options) => yammy.start(room.id, body, options).then(() => null, ({ statusCode, data }) => [statusCode, data.reason])
  assert.deepEqual(await refusal({ hours: 3 }), [400, 'value'])
  assert.deepEqual(await refusal({ level: 'all' }), [400, 'value'])
  assert.deepEqual(await refusal({ text: 'x'.repeat(24001) }), [400, 'value'])
  await assert.rejects(yammy.start('elsewhere'), { statusCode: 404 })
  // No interval is set, so none is due.
  assert.deepEqual(await refusal({}, { interval: true }), [409, 'off'])
  const { startable } = rooms
  rooms.startable = async () => null
  assert.deepEqual(await refusal({}), [409, 'quota'])
  rooms.startable = startable
  assert.deepEqual((await room.services.conversations.list(room.place, { limit: Infinity })).conversations.filter(({ mark }) => mark), [])
  const both = await Promise.all([refusal({ hours: 2 }), refusal({ hours: 2 })])
  assert.deepEqual(both, [null, [409, 'working']])
  await assert.rejects(yammy.start(room.id), error => error.data.reason === 'working' && typeof error.data.conversation === 'string')
})

test('/gusta-yammy in a room starts a run with the rest of the line, and a request about a candidate stays a message', async t => {
  const room = setup(t, [], { settings: '- yammy-hours: 2\n- yammy-level: product\n' }), { yammy, rooms } = await room.start(), marked = []
  room.services.rights = { markExternal: (...all) => marked.push(all), isExternal: async () => false, commanded: () => [], endExternal: async () => {}, remark() {} }
  const { id: conversation } = await rooms.newConversation(room.id)
  const { yammy: { conversation: started } } = await rooms.receive(room.id, { type: 'send', text: '/gusta-yammy show errors better', conversation }, { external: true })
  assert.deepEqual([started, marked], [yammy.now(room.id).conversation, [[room.id, started]]])
  const { run } = await room.state()
  assert.deepEqual([run.focus, run.hours, run.level, room.frames('start'), (await room.record(conversation)).title], ['show errors better', 2, 'product', [], ''])
  await assert.rejects(rooms.receive(room.id, { type: 'send', text: '/gusta-yammy', conversation }), { statusCode: 409 })
  await yammy.stopAll(room.id)
  await room.told()
  // As the sheet of an earlier client sends it.
  await rooms.receive(room.id, { type: 'send', text: '/gusta-yammy 4h level:design\nthe start\nscreen', conversation })
  const { run: next } = await room.state()
  assert.deepEqual([next.focus, next.hours, next.level], ['the start\nscreen', 4, 'design'])
  for (const text of ['/gusta-yammy', '/gusta-yammy improve the list', '/gusta-yammy 목록 화면을 빠르게']) assert.equal(yammy.starts(text), true, text)
  for (const text of ['/gusta-yammy show the candidates', '/gusta-yammy 후보 보기', '/gusta-yammy 선택한 후보 반영', '/gusta-yammy list', '/gusta-yammy apply 2', '/gusta-yammy Continue with yammy:tag', '/gusta-yammys', 'hello', undefined]) {
    assert.equal(yammy.starts(text), false, text)
  }
})

const LONG = { settings: '- yammy-hours: 2\n' }
// The proposals the devices are shown, as [number, title, state] each, and their conversations.
const shownIn = room => room.services.yammy.now(room.id)?.proposals.map(({ number, title, state }) => [number, title, state])
const talksOf = room => room.services.yammy.now(room.id).proposals.map(({ conversation }) => conversation)
const tabsOf = async room => (await room.services.conversations.list(room.place, { limit: Infinity })).conversations.length

test('after a complete proposal the next one begins in a new conversation without an answer of the owner, one at a time', async t => {
  const room = setup(t, [say('Plan a login page.'), { action: 'complete', text: 'A login page' }, say('Plan a list.'), { action: 'complete', text: 'A list' }], LONG), { yammy, rooms } = await room.start()
  let most = 0
  room.journal.subscribe(({ kind, data }) => { if (kind === 'rooms' && data.yammy) most = Math.max(most, data.yammy.proposals.filter(({ state }) => state === 'working').length) })
  const { conversation: { id: first } } = await yammy.start(room.id, { text: 'the start' })
  await room.until(() => room.asked.length === 5)
  assert.deepEqual([shownIn(room), most], [[[1, 'A login page', 'waiting'], [2, 'A list', 'waiting'], [3, null, 'working']], 1])
  const talks = talksOf(room), { conversation, step, focus, deadline } = yammy.now(room.id), { series, run } = await room.state()
  assert.deepEqual([new Set(talks).size, talks[0], conversation, step, focus, deadline, run.deadline], [3, first, talks[2], 'looking', 'the start', series.deadline, deadline])
  for (const talk of talks) assert.deepEqual((({ mark, open }) => [mark, open])(await room.record(talk)), ['yammy', true])
  assert.deepEqual(await Promise.all(talks.map(async talk => (await room.record(talk)).state)), ['question', 'question', 'working'])
  assert.deepEqual(room.notices().map(([kind]) => kind), ['question', 'question'])
  assert.deepEqual((await rooms.list())[0].yammy, yammy.now(room.id))
  // A start is refused with the newest conversation and opens none.
  await assert.rejects(yammy.start(room.id, { text: 'other' }), ({ statusCode, data }) => statusCode === 409 && data.reason === 'working' && data.conversation === talks[2])
  assert.equal(await tabsOf(room), 3)
  // The owner's word in one that waits, and a closed tab, leave the run as it is.
  await rooms.receive(room.id, { type: 'send', text: 'I take it.', conversation: first })
  await room.services.conversations.setOpen(room.place, talks[1], false)
  await room.until(() => JSON.stringify(shownIn(room)) === JSON.stringify([[1, 'A login page', 'taken'], [2, 'A list', 'stopped'], [3, null, 'working']]))
  assert.match(room.frames('notice').at(-1).text, /^The owner took over this conversation\. The Yammy proposal .* ended here, and Yammy goes on in another conversation\./)
  assert.equal(room.asked.length, 5)
})

test('Stop ends one proposal and the next begins, and the route ends the whole run', async t => {
  const room = setup(t, [say('Plan it.')], LONG), { yammy, rooms } = await room.start(), { conversation: { id: first } } = await yammy.start(room.id)
  const stopAll = () => routes(room.context, yammy)[1].handler({ params: { id: room.id } })
  await room.until(() => room.asked.length === 2)
  await rooms.receive(room.id, { type: 'stopRun', conversation: first })
  await room.until(() => room.asked.length === 3)
  assert.equal(room.asked[1].signal.aborted, true)
  assert.deepEqual(shownIn(room), [[1, null, 'stopped'], [2, null, 'working']])
  assert.equal(room.frames('notice').at(-1).text, 'The owner stopped this proposal. Nothing was made. Yammy goes on with its next proposal in another conversation.')
  const { state, yammy: now } = await stopAll()
  assert.deepEqual([state, now], ['idle', null])
  await room.told()
  await delay(100)
  const { series } = await room.state()
  assert.deepEqual([series.state, series.reason, room.asked.length, await tabsOf(room), room.notices(), (await rooms.list())[0].yammy], ['ended', 'owner', 3, 2, [], null])
  assert.equal(room.frames('notice').at(-1).text, 'The owner stopped this Yammy run. Nothing was made.')
  await assert.rejects(stopAll(), ({ statusCode, data }) => { assert.deepEqual([statusCode, data], [409, { state: 'idle', status: data.status, yammy: null, reason: 'no-run' }]); return true })
  await assert.rejects(yammy.stopAll('elsewhere'), { statusCode: 404 })
})

test('between two proposals the run waits for a move and a held room, and the update does not wait for it', async t => {
  const room = setup(t, [say('Plan it.'), { action: 'complete', text: 'One' }], LONG), { yammy, rooms } = await room.start()
  let paused = false
  room.services.owner = { paused: () => paused }
  const { notices } = room.services, { yammy: post } = notices
  // The room is held and a move is told of once the owner is asked.
  notices.yammy = async (...all) => { lockKit(room.root, '0.0.1'); paused = true; return post(...all) }
  await yammy.start(room.id)
  await room.until(() => yammy.now(room.id)?.step === 'next')
  await delay(100)
  assert.deepEqual([shownIn(room), await tabsOf(room), await rooms.working()], [[[1, 'One', 'waiting']], 1, []])
  paused = false
  await delay(100)
  assert.deepEqual([await tabsOf(room), yammy.now(room.id).step], [1, 'next'])
  assert.equal(await rooms.changeKit(room.id, async () => { lockKit(room.root); return 'updated' }), 'updated')
  await room.until(() => room.asked.length === 3)
  assert.deepEqual(shownIn(room), [[1, 'One', 'waiting'], [2, null, 'working']])
})

test('the whole run is stopped between two proposals, and no further tab opens', async t => {
  const room = setup(t, [say('Plan it.'), { action: 'complete', text: 'One' }], LONG), { yammy } = await room.start()
  let paused = false
  room.services.owner = { paused: () => paused }
  const { notices } = room.services, { yammy: post } = notices
  notices.yammy = async (...all) => { paused = true; return post(...all) }
  await yammy.start(room.id)
  await room.until(() => yammy.now(room.id)?.step === 'next')
  await yammy.stopAll(room.id)
  paused = false
  await delay(100)
  const { run, series } = await room.state()
  assert.deepEqual([yammy.now(room.id), run.state, series.reason, await tabsOf(room), room.services.rooms.state(room.id)], [null, 'complete', 'owner', 1, 'question'])
})

test('the owner who takes a proposal over keeps the turn, and the next begins beside it', async t => {
  const room = setup(t, [say('Plan it.')], LONG), { yammy, rooms } = await room.start(), { conversation: { id: first } } = await yammy.start(room.id)
  await room.until(() => room.asked.length === 2)
  await rooms.receive(room.id, { type: 'send', text: 'Please work on it.', conversation: first })
  await room.until(() => room.asked.length === 3)
  assert.deepEqual([shownIn(room), (await room.record(first)).state, (await room.record(first)).mark], [[[1, null, 'taken'], [2, null, 'working']], 'working', null])
  assert.equal(room.frames('answer').length, 1)
  assert.notEqual(yammy.now(room.id).conversation, first)
})

for (const [name, steps, reason] of [
  ['an empty proposal', [say('What is there?'), { action: 'empty', text: 'Nothing.' }], null],
  ['a usage limit', [say('Plan it.'), { action: 'stop', reason: 'usage-limit', text: 'No account.' }], 'usage-limit'],
  ['an error', [say('Plan it.'), () => { throw new Error('no session') }], 'error'],
]) {
  test(`after ${name} no further conversation opens`, async t => {
    const room = setup(t, steps, LONG), { yammy } = await room.start()
    await yammy.start(room.id)
    await room.told()
    await delay(100)
    const { series } = await room.state()
    assert.deepEqual([series.state, series.reason, yammy.now(room.id), room.asked.length, runsOf(await room.state()).length], ['ended', reason, null, 2, 1])
    // The place always has a tab: a closed last one leaves the empty conversation of the owner.
    assert.deepEqual((await room.services.conversations.list(room.place, { limit: Infinity })).conversations.filter(({ mark }) => mark).length, 1)
  })
}

test('with too little time or no account left the run ends between two proposals, and only the account is told', async t => {
  const one = () => [say('Plan it.'), { action: 'complete', text: 'One' }]
  const late = setup(t, one()), { yammy } = await late.start()
  await yammy.start(late.id)
  await late.told()
  await late.until(async () => (await late.state()).series.state === 'ended')
  assert.deepEqual([(await late.state()).series.reason, await tabsOf(late), late.notices().length, late.frames('notice')], ['late', 1, 1, []])

  const spent = setup(t, one(), LONG), { yammy: other, rooms } = await spent.start(), { conversation: { id } } = await other.start(spent.id)
  rooms.startable = async () => null
  await spent.until(() => spent.notices().length === 2)
  const text = 'This Yammy run stopped before its next proposal: no allowed account has quota left.'
  assert.deepEqual([(await spent.state()).series.reason, await tabsOf(spent), other.now(spent.id), spent.notices()[1]], ['usage-limit', 1, null, ['done', 'ended', text]])
  assert.deepEqual([spent.frames('notice').map(({ text }) => text), (await spent.record(id)).state], [[text], 'question'])
})

test('three proposals in a row that end by a question end the run', async t => {
  const ask = { action: 'stop', reason: 'question', text: 'Which one?' }, room = setup(t, [ask, ask, ask], LONG), { yammy } = await room.start()
  await yammy.start(room.id)
  await room.until(async () => (await room.state()).series.state === 'ended' && !yammy.now(room.id))
  assert.deepEqual([(await room.state()).series.reason, await tabsOf(room), room.notices().length], ['stuck', 3, 3])
  assert.deepEqual(room.frames('notice').map(({ text }) => [text.startsWith('This proposal stopped at a question'), text.includes('Yammy goes on')]), [[true, true], [true, true], [false, false]])
})

test('a restart between two proposals begins the next once, and one within a proposal goes on', async t => {
  const room = setup(t, [say('Plan it.'), { action: 'complete', text: 'One' }, say('Plan more.')], LONG)
  await room.start()
  let paused = false
  room.services.owner = { paused: () => paused }
  const { notices } = room.services, { yammy: post } = notices
  notices.yammy = async (...all) => { paused = true; return post(...all) }
  await room.services.yammy.start(room.id)
  await room.until(() => room.services.yammy.now(room.id)?.step === 'next')
  await room.start()
  await room.until(() => room.asked.length === 4)
  assert.deepEqual([shownIn(room), await tabsOf(room)], [[[1, 'One', 'waiting'], [2, null, 'working']], 2])
  await room.start()
  await room.until(() => room.asked.length === 5)
  assert.deepEqual([shownIn(room), await tabsOf(room)], [[[1, 'One', 'waiting'], [2, null, 'working']], 2])
  assert.deepEqual(room.frames('start').filter(({ author, again }) => author === PLANNER && !again).map(({ text }) => text), ['Plan it.', 'Plan more.'])
  assert.equal(room.notices().length, 1)
  // Also after the owner took the last one over: its conversation has no mark any more.
  paused = true
  room.services.owner = { paused: () => paused }
  await room.services.rooms.receive(room.id, { type: 'send', text: 'Mine.', conversation: talksOf(room)[1] }).catch(() => {})
  await room.until(() => shownIn(room)[1][2] === 'taken')
  await room.start()
  await room.until(() => room.asked.length === 6)
  assert.deepEqual(shownIn(room), [[1, 'One', 'waiting'], [2, null, 'taken'], [3, null, 'working']])
})

test('the next proposal of a run that an external session started is marked as its first', async t => {
  const room = setup(t, [say('Plan it.'), { action: 'complete', text: 'One' }], LONG), { yammy } = await room.start(), marked = []
  room.services.rights = { markExternal: (_, conversation) => marked.push(conversation), isExternal: async () => false, commanded: () => marked, endExternal: async () => {}, remark() {} }
  await yammy.start(room.id, {}, { external: true })
  await room.until(() => room.asked.length === 3)
  assert.deepEqual(marked, talksOf(room))
})

test('a removed project ends its run, also between two proposals', async t => {
  const room = setup(t, [], LONG), { yammy } = await room.start()
  await yammy.start(room.id)
  await room.until(() => room.asked.length === 1)
  await yammy.forget(room.id)
  await delay(50)
  assert.deepEqual([(await room.state()).series.state, yammy.now(room.id), room.asked.length], ['ended', null, 1])
})

test('the planning agent runs in a process of its own that is killed whole', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'gusta-ask-planner-')), log = path.join(base, 'log'), released = []
  t.after(() => rmSync(base, { recursive: true, force: true }))
  appendFileSync(log, '')
  const launcher = (script, stop) => ({ prepareCli: async ({ args, cwd }) => ({ command: process.execPath, args: ['-e', script, ...args, cwd], env: { PATH: process.env.PATH }, release: () => released.push('released'), stop }) })
  const { signal } = new AbortController()
  const answer = await askPlanner({ root: base, id: 'r1', env: {}, signal, launcher: launcher('console.log(JSON.stringify(process.argv.slice(1)))') })
  assert.deepEqual(answer, ['vibe', 'yammy', 'run-next', '--target', base, '--id', 'r1', '--json', base])
  await assert.rejects(askPlanner({ root: base, id: 'r1', env: {}, signal, launcher: launcher('console.error("no session"); process.exit(1)') }), /no session/)
  assert.deepEqual(released, ['released', 'released'])
  // A session that is told to end is stopped where it runs. One that is told so before its start does not start.
  const stopped = path.join(base, 'stopped'), waits = { ...launcher(`setInterval(() => require('node:fs').existsSync(${JSON.stringify(stopped)}) && process.exit(), 10)`, () => writeFileSync(stopped, '')) }
  const end = new AbortController(), session = askPlanner({ root: base, id: 'r1', env: {}, signal: end.signal, launcher: waits })
  await delay(50)
  end.abort()
  await assert.rejects(session, /gave no answer/)
  assert.equal(existsSync(stopped), true)
  assert.equal(await askPlanner({ root: base, id: 'r1', env: {}, signal: end.signal, launcher: launcher('') }), undefined)
  assert.equal(released.length, 4)
  // Without a project user the CLI of this package runs. It has no run to go on with, and in no repository it breaks.
  const env = { ...process.env, XDG_STATE_HOME: path.join(base, 'state') }
  await assert.rejects(askPlanner({ root: base, id: 'r1', env, signal }), /Git/)
  execFileSync('git', ['init', '-q', base])
  execFileSync('git', ['-C', base, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  assert.equal((await askPlanner({ root: base, id: 'r1', env, signal })).reason, 'no-run')
  // It is killed whole, too.
  const hangs = path.join(base, 'hangs.mjs'), kill = new AbortController()
  writeFileSync(hangs, `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(log)}, String(process.pid))\nsetInterval(() => {}, 1000)\nawait new Promise(() => {})\n`)
  const own = askPlanner({ root: base, id: 'r1', env: { ...env, NODE_OPTIONS: `--import=${hangs}` }, signal: kill.signal })
  for (let n = 0; !readFileSync(log, 'utf8') && n < 500; n++) await delay(10)
  const pid = Number(readFileSync(log, 'utf8'))
  process.kill(pid, 0)
  kill.abort()
  await assert.rejects(own, /gave no answer/)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

function execWait(t) {
  const { spawn } = process.getBuiltinModule('node:child_process')
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => child.kill('SIGKILL'))
  return child
}

test('the contract names what a run may be started with and the steps it shows', () => {
  assert.deepEqual([CONTRACT.yammyHours, CONTRACT.yammySteps.length, CONTRACT.routes.startYammy.path], [[1, 2, 4, 8], 6, '/api/rooms/:id/yammy'])
  assert.deepEqual([CONTRACT.yammyProposalStates, CONTRACT.yammyRefusals, CONTRACT.routes.stopYammy], [['working', 'waiting', 'taken', 'stopped'],
    ['value', 'held', 'working', 'quota', 'failed'], { method: 'POST', path: '/api/rooms/:id/yammy/stop' }])
})
