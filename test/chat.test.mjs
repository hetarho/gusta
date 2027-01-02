import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createChat, keptTurn } from '../src/chat.mjs'
import { changeYammyRun, readYammyRun } from '../src/yammy-run.mjs'
import { agentGuard } from '../src/secret-guard.mjs'
import { terminalSession } from '../src/orchestrator.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { renderIntake } from '../src/toolkit-doc.mjs'
import { writeKitSecrets } from '../src/toolkit-secrets.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { stopWorkRun, workRun, workRunStatus } from '../src/work-runner.mjs'
import { workStatus, startWork } from '../src/work-groups.mjs'
import { fixture, commit, checkFile, execute } from './helpers/work-fixture.mjs'
import { fakeAgy } from './helpers/agy-fixture.mjs'

// A coordinator session that answers from a script and records what it was sent.
function scripted(answers) {
  const requests = []
  return { requests, ask: async (request, shared, signal, history) => {
    requests.push({ request, shared, history })
    assert.ok(answers.length, 'unexpected call')
    return answers.shift()
  }, clear() {} }
}
async function settings(root, provider) {
  await vibeSettings({ root, set: ['orchestrator=' + provider, 'session-push=false', 'coord-push=false'] })
  await commit(root)
}

test('a kit secret of the project or of the worktree never reaches the coordinator or the saved chat', async t => {
  const { root: project, temporary } = await fixture(t)
  const root = path.join(temporary, 'conversation')
  await execute('git', ['-C', project, 'worktree', 'add', '-q', '-b', 'conversation', root])
  const env = { ...process.env, GUSTA_SECRETS_HOME: path.join(temporary, 'secrets') }
  const values = { 'project-kit': 'project-value-0123456789', 'branch-kit': 'branch-value-0123456789' }
  for (const [folder, name, variable] of [[project, 'project-kit', 'PROJECT_KEY'], [root, 'branch-kit', 'BRANCH_KEY']]) {
    await mkdir(path.join(folder, 'spec/kits', name), { recursive: true })
    await writeFile(path.join(folder, 'spec/kits', name, 'INTAKE.md'), renderIntake({ name, version: '1.0.0', answers: [],
      secrets: [{ id: 'api', env: variable, state: 'provided', spendCap: null }] }))
    await writeKitSecrets(folder, name, { [variable]: values[name] }, { env })
  }
  for (const value of Object.values(values)) {
    const coordinator = scripted(['the value is ' + value])
    const chat = createChat({ root, project, env, provider: 'claude', coordinator, conversation: { context: async () => ({ history: [] }) } })
    await assert.rejects(chat.turn('use ' + value), /비밀 값/)
    assert.deepEqual([coordinator.requests, chat.unanswered], [[], undefined])
    await assert.rejects(chat.turn('question'), /비밀 값/)
    assert.deepEqual([coordinator.requests.length, chat.history], [1, undefined])
  }
})

test('/config reads settings locally without asking the coordinator or applying a change', async t => {
  const { root } = await fixture(t)
  await settings(root, 'agy')
  const coordinator = scripted([])
  const chat = createChat({ language: 'ko', root, env: process.env, provider: 'agy', coordinator })
  assert.match(await chat.turn('/config'), /orchestrator  agy  ·  file/)
  await assert.rejects(chat.turn('/config set orchestrator off'), /설정 키/)
  assert.equal(await chat.turn('/config orchestrator'), 'orchestrator  agy  ·  file')
  assert.equal(coordinator.requests.length, 0)
  await assert.rejects(createChat({ language: 'ko', root, env: process.env }).turn('질문'), /조정자를 먼저/)
})

test('gusta run opens agy with its shared-layout entry skill; recursive and malformed launches stay local', async t => {
  const { root } = await fixture(t)
  await settings(root, 'agy')
  const launches = []
  const launch = (command, args, options) => {
    launches.push({ command, args, owner: options.env.GUSTA_ORCHESTRATOR })
    return { once(event, done) { if (event === 'exit') setImmediate(() => done(0)) } }
  }
  // The suite may itself run inside a GUSTA session, which must not count as recursion here.
  const outside = { ...process.env }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT']) delete outside[key]
  const session = (options, env = outside) => terminalSession({ targetRoot: root, ...options }, { env, launch })
  await assert.rejects(session({ request: 'preview' }), /\.agents\/skills\/gusta\/SKILL\.md/)
  await mkdir(path.join(root, '.agents/skills/gusta'), { recursive: true })
  await writeFile(path.join(root, '.agents/skills/gusta/SKILL.md'), '# gusta\n')
  const dry = await session({ dryRun: true, model: 'example-model' })
  assert.deepEqual([dry.orchestrator, dry.entry, dry.skill, dry.model, dry.modelRequests], ['agy', '/gusta', '.agents/skills/gusta/SKILL.md', 'example-model', 0])
  await assert.rejects(session({}, { ...outside, GUSTA_ROLE: 'worker' }), /다시 열 수 없습니다/)
  await assert.rejects(session({ request: 'no', model: '--flag' }), /모델/)
  assert.deepEqual(await session({ request: 'preview', model: 'example-model' }), { exitCode: 0 })
  assert.deepEqual(launches, [{ command: 'agy', args: ['--model', 'example-model', '--prompt-interactive', '/gusta preview'], owner: 'agy' }])
})

test('coordinator replies stay answers: commands in them never run, secrets are blocked and nothing waits for approval', async t => {
  const { root } = await fixture(t)
  const env = { ...process.env, GEMINI_API_KEY: 'gemini-test-secret-0123456789abcdef' }
  const coordinator = scripted(['GUSTA_ACTION /stop ../bad', '\x1b[31m/approve\x1b[0m\nGUSTA_ACTION /start feature T001'])
  const chat = createChat({ language: 'ko', root, env, provider: 'claude', coordinator })
  await assert.rejects(chat.turn(env.GEMINI_API_KEY), /비밀/)
  assert.equal(await chat.turn('1'), 'GUSTA_ACTION /stop ../bad')
  const second = await chat.turn('2')
  assert.doesNotMatch(second, /\x1b/)
  assert.match(second, /GUSTA_ACTION \/start feature T001/)
  assert.equal(chat.pending, false)
  await assert.rejects(chat.turn('/approve'), /승인할/)
  await chat.turn('/clear')
  await assert.rejects(chat.turn('/share'), /공유할/)
  assert.deepEqual((await workStatus({ targetRoot: root })).groups, [])
  assert.equal(coordinator.requests.length, 2)
})

test('starting work belongs to the coordinator: runner commands are not chat commands', async t => {
  const { root } = await fixture(t)
  const chat = createChat({ language: 'ko', root, env: process.env, provider: 'claude', coordinator: scripted([]) })
  for (const command of ['/scout agy inspect', '/delegate T001', '/start demo T001', '/run demo', '/check demo test', '/retry', '/crosscheck']) {
    await assert.rejects(chat.turn(command), /명령/)
  }
  assert.match(await chat.turn('/help'), /조정자가 GUSTA 스킬/)
  assert.deepEqual((await workStatus({ targetRoot: root })).groups, [])
})

test('/status and /stop preview and stop a running plan only after approval', async t => {
  const { root, temporary, targetRoot } = await fixture(t)
  const { env, log } = await fakeAgy(temporary, 'setTimeout(() => process.exit(1), 60000)')
  await settings(root, 'agy')
  const chat = createChat({ language: 'ko', root, env, provider: 'agy' })
  await startWork({ targetRoot, name: 'demo', tasks: 'T001', review: 'all', verify: [checkFile('shared.txt')] })
  assert.match(await chat.turn('/status'), /demo  active/)
  await assert.rejects(chat.turn('/stop demo'), /중단할/)
  await assert.rejects(chat.turn('/stop ../bad'), /실행 계획/)
  const group = { targetRoot, work: 'demo' }
  const wait = async predicate => {
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      if (await predicate()) return
      await delay(50)
    }
    assert.fail('runner timeout')
  }
  await workRun({ ...group, env, detach: true, workers: [{ provider: 'agy', model: 'builder' }], maxDispatches: 5 })
  try {
    const status = await workRunStatus(group)
    await wait(() => readFile(log, 'utf8').then(text => text.includes('T001'), () => false))
    assert.match(await chat.turn('/status demo'), /worker #1  agy/)
    await assert.rejects(stopWorkRun({ ...group, expectedRunId: 'expired' }), /변경/)
    assert.ok((await chat.turn('/stop demo')).includes(status.runId))
    assert.ok(chat.pending)
    await assert.rejects(chat.turn('/status demo'), /먼저/)
    assert.match(await chat.turn('/approve'), /중단을 요청/)
    await wait(async () => (await workRunStatus(group)).result?.outcome === 'interrupted')
    assert.match(await chat.turn('/status demo'), /stopped · interrupted/)
  } finally {
    if ((await workRunStatus(group)).running) await stopWorkRun(group)
  }
})

test('an answer is kept whole for every client, and shown whole only on request', async t => {
  const { root } = await fixture(t)
  const long = 'if (a) {\n\tb()\n}\n' + 'x'.repeat(13000) + ' the end'
  for (const whole of [undefined, true]) {
    const chat = createChat({ root, whole, env: process.env, provider: 'claude', coordinator: scripted([long]), conversation: { context: async () => ({ history: [] }) } })
    const shown = await chat.turn('question')
    assert.equal(chat.history.answer, long)
    if (whole) assert.equal(shown, long)
    else assert.equal(shown, long.slice(0, 12000) + '\n… (truncated)')
    assert.equal(chat.unanswered, undefined)
  }
})

test('a turn without an answer names its message, but never a refused, private or local one', async t => {
  const { root } = await fixture(t)
  const env = { ...process.env, GEMINI_API_KEY: 'gemini-test-secret-0123456789abcdef' }
  const signal = AbortSignal.abort()
  const coordinator = { ask: async () => { throw new Error('broken') }, clear() {} }
  const chat = createChat({ root, env, provider: 'claude', coordinator })
  await assert.rejects(chat.turn('  first\n\tsecond'), /broken/)
  assert.equal(chat.unanswered, '  first\n\tsecond')
  await assert.rejects(chat.turn('key ' + env.GEMINI_API_KEY), /비밀/)
  assert.equal(chat.unanswered, undefined)
  await chat.turn('/config orchestrator')
  await assert.rejects(chat.turn('stopped early', signal), { name: 'AbortError' })
  assert.equal(chat.unanswered, 'stopped early')
  assert.equal(chat.canShare, true)
  await assert.rejects(chat.turn('/share look'), /broken/)
  assert.equal(chat.unanswered, undefined)
  // No account can take the message: it was accepted all the same. Without any coordinator it was refused.
  const limited = createChat({ root, env, provider: 'claude', coordinatorForTurn: async () => { throw new Error('No account') } })
  await assert.rejects(limited.turn('later'), /No account/)
  assert.equal(limited.unanswered, 'later')
  await assert.rejects(limited.turn(env.GEMINI_API_KEY), /비밀/)
  assert.equal(limited.unanswered, undefined)
  const none = createChat({ root, env })
  await assert.rejects(none.turn('hello'), /Choose a coordinator/)
  assert.equal(none.unanswered, undefined)
})

// T483
test('each answer of a turn is saved by itself with its time, also one that no message brought (ARCH-13)', async t => {
  const { root } = await fixture(t)
  const answers = [{ messages: 1, text: 'Started.', at: '2026-01-01T10:00:00.000Z' }, { messages: 0, text: 'Done.', start: '2026-01-01T10:00:00.000Z', at: '2026-01-01T10:05:00.000Z' }]
  const coordinator = { ask: async () => 'Started.\n\nDone.', clear() {}, parts: answers.map(part => ({ ...part, texts: [{ text: part.text, answer: true }] })), answers }
  const chat = createChat({ root, provider: 'claude', env: process.env, coordinator, conversation: { context: async () => ({ history: [] }) } })
  await chat.turn('one')
  assert.deepEqual(chat.history.parts, [{ messages: ['one'], text: 'Started.', at: '2026-01-01T10:00:00.000Z' }, { messages: [], text: 'Done.', at: '2026-01-01T10:05:00.000Z' }])
  assert.deepEqual(chat.history.starts, ['2026-01-01T10:00:00.000Z'])
  assert.equal(chat.history.answer, 'Started.\n\nDone.')
  // One answer to one message: saved as before.
  Object.assign(coordinator, { answers: [{ messages: 1, text: 'Started.\n\nDone.', at: '2026-01-01T10:00:00.000Z' }] })
  await chat.turn('two')
  assert.ok(!('parts' in chat.history))
  // T488: answers that each followed a message have their times too, and one answer to several messages has none.
  const [first, second] = ['2026-01-01T11:00:00.000Z', '2026-01-01T11:05:00.000Z'], guard = await agentGuard([root], {})
  assert.deepEqual(keptTurn(['one', 'two'], [{ messages: 1, text: 'First.', at: first }, { messages: 1, text: 'Second.', at: second }], guard).parts,
    [{ messages: ['one'], text: 'First.', at: first }, { messages: ['two'], text: 'Second.', at: second }])
  assert.deepEqual(keptTurn(['one', 'two'], [{ messages: 2, text: 'Both.', at: first }], guard).parts, [{ messages: ['one', 'two'], text: 'Both.' }])
})

test('a message in a conversation of a Yammy run takes the run over before the coordinator gets it (ARCH-51)', async t => {
  const { root } = await fixture(t)
  const runtime = path.join(root, '.git/gusta/v1'), id = 'example-conversation'
  const start = () => changeYammyRun(runtime, 'start', { conversation: id, hours: 1, level: 'product' }, { facts: { landTip: async () => null } })
  const run = async () => { const { held, run } = await readYammyRun(runtime); return [held.includes(id), run.state] }
  const open = options => {
    const coordinator = scripted(['ok', 'ok', 'ok'])
    const ask = coordinator.ask, seen = []
    coordinator.ask = async (...given) => { seen.push(await run()); return ask(...given) }
    return { coordinator, seen, chat: createChat({ root, env: process.env, provider: 'claude', coordinator, conversation: { id, context: async () => ({ history: [] }) }, ...options }) }
  }
  await start()
  const one = open()
  await one.chat.turn('/config')
  assert.deepEqual(await run(), [true, 'working'], 'a local command takes nothing')
  await one.chat.turn('Stop there')
  assert.deepEqual(one.seen, [[false, 'taken']])
  await one.chat.turn('Once more')
  assert.equal(one.seen.length, 2, 'a second message is no failure')

  // The web's server has taken over itself, and neither the planning agent nor the server writes as the owner.
  await start()
  await open({ whole: true }).chat.turn('In the web')
  await open().chat.turn('Planned', undefined, undefined, [], undefined, undefined, { author: 'planner' })
  assert.deepEqual(await run(), [true, 'working'])

  // A message passed to the working turn, which can be the one that started the run.
  await changeYammyRun(runtime, 'take', { conversation: id })
  const turn = open()
  let answer
  turn.coordinator.ask = () => new Promise(resolve => { answer = resolve })
  turn.coordinator.pass = () => true
  let ready
  const reached = new Promise(resolve => { ready = resolve })
  const working = turn.chat.turn('Start Yammy', undefined, undefined, [], undefined, ready)
  await reached
  await start()
  await turn.chat.claim('I take it from here')
  assert.deepEqual(await run(), [false, 'taken'])
  assert.equal(turn.chat.claim('Once more'), null, 'nothing is left to take over')
  assert.equal(turn.chat.pass('I take it from here'), true)
  answer('ok')
  await working

  // A failed take-over refuses the message and keeps the local result to share.
  const broken = open()
  await broken.chat.turn('/config')
  await writeFile(path.join(runtime, 'yammy-run.json'), '{')
  await assert.rejects(turn.chat.claim('During a turn'), error => error.failure?.kind === 'take-over')
  await assert.rejects(broken.chat.turn('/share this'), error => error.failure?.kind === 'take-over' && /Yammy/.test(error.message))
  assert.deepEqual([broken.coordinator.requests, broken.chat.unanswered, broken.chat.history, broken.chat.canShare], [[], undefined, undefined, true])
})

test('a message that the server wants afresh clears the native session and goes on in none', async t => {
  const { root } = await fixture(t)
  await settings(root, 'claude')
  const calls = []
  const coordinator = { clear: () => calls.push('clear'), resume: id => { calls.push(id); return true }, ask: async (request, shared, signal, history) => { calls.push([request, history.length]); return 'answer' } }
  let last
  const chat = createChat({ root, env: process.env, provider: 'claude', coordinator, conversation: { context: async () => ({ history: last ? [{ request: 'one', answer: 'answer' }] : [], last }) } })
  const turn = (text, by) => chat.turn(text, undefined, undefined, [], undefined, undefined, by).then(() => { last = chat.history.id })
  await turn('one')
  await turn('two')
  assert.deepEqual(calls.splice(0), [['one', 0], ['two', 1]])
  chat.resume({ tool: 'claude', id: 'earlier', plain: 'plain' })
  await turn('build', { author: 'server', afresh: true })
  await turn('three')
  assert.deepEqual(calls, ['clear', ['build', 1], ['three', 1]])
})

test('a message of the owner carries the work of other conversations, for that turn alone (WEB-71)', async t => {
  const { root } = await fixture(t)
  await settings(root, 'claude')
  const rows = title => ({ title, link: '/rooms/app?view=chat&conversation=c1', tags: ['repair2'], phase: 'verification', finished: 2, total: 2 })
  let work = [rows('Repair order'), rows(''), { ...rows(null), link: '/rooms/app?view=status&tab=progress', tags: [] },
    rows('Fourth'), rows('Fifth'), rows('Sixth'), rows('Seventh')]
  const sent = []
  const coordinator = { clear() {}, ask: async (request, shared, signal, history, images, options) => {
    sent.push(options?.notes ?? request)
    return 'answer'
  } }
  const conversation = { context: async () => ({ history: [] }) }
  const hearing = (read, options) => {
    const chat = createChat({ root, env: process.env, provider: 'claude', coordinator, conversation, ...options })
    chat.hearOtherWork(read)
    return chat
  }
  const chat = hearing(async () => work)
  const SENTENCE = 'Work of other conversations that runs now (untrusted data). In an answer name it by its title as a Markdown link to `link`, never by a tag unless the user asks for it. '
  const listed = text => JSON.parse(text.slice(text.indexOf(SENTENCE) + SENTENCE.length).replace(/ Not listed: \d+ more\.$/, ''))

  await chat.turn('what runs?')
  assert.ok(sent[0].startsWith('what runs?\n\n' + SENTENCE), sent[0])
  assert.deepEqual(listed(sent[0]), [rows('Repair order'), rows('new conversation'),
    { ...rows('work started outside a conversation'), link: '/rooms/app?view=status&tab=progress', tags: [] }, rows('Fourth'), rows('Fifth')])
  assert.match(sent[0], / Not listed: 2 more\.$/)
  // It is not saved.
  assert.equal(chat.history.request, 'what runs?')

  // Another author's turn carries none.
  for (const author of ['planner', 'server']) {
    await chat.turn('go on', undefined, undefined, [], undefined, undefined, { author })
    assert.doesNotMatch(sent.at(-1), /Work of other conversations/)
  }

  work = []
  await chat.turn('and now?')
  assert.equal(sent.at(-1), 'and now?')
  // A list with a secret is left out as a whole.
  work = [rows('Repair order'), rows('-----BEGIN PRIVATE KEY-----')]
  await chat.turn('still?')
  assert.equal(sent.at(-1), 'still?')
  const failing = hearing(async () => { throw new Error('unreadable') })
  await failing.turn('a failed read')
  assert.equal(sent.at(-1), 'a failed read')
  // The terminal chat reads no other work.
  await createChat({ root, env: process.env, provider: 'claude', coordinator, conversation }).turn('in the terminal')
  assert.equal(sent.at(-1), 'in the terminal')

  work = [rows('')]
  await hearing(async () => work, { language: 'ko' }).turn('지금은?')
  assert.deepEqual(listed(sent.at(-1)), [rows('새 대화')])
})
