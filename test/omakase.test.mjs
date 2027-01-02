import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixture } from './helpers/vibe-fixture.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { OMAKASE, changeOmakase, chooseParticipants, isOmakase, nextOmakase, OMAKASE_REPORT, omakaseLanguage, REVISION, ROUND_ORDER, omakaseRoutes, readOmakase, tally, discussionFinished } from '../src/omakase.mjs'
import { turnsOf } from '../src/web-omakase.mjs'
import { vibeOmakase } from '../src/vibe.mjs'
import { commandHelp, runVibeCLI } from '../src/vibe-cli.mjs'
import { answers, known, objection, passTrial, plannedOmakase, questions } from './helpers/omakase-record.mjs'

const HOUR = 3600000, START = Date.parse('2030-01-01T00:00:00Z')
const route = (tool, model, account = 'default') => ({ tool, account, model, effort: null })
const THREE = [route('claude', 'opus'), route('codex', 'gpt-sol'), route('agy', 'neon')]

// ---- Participants

const tool = (...models) => ({ installed: true, loggedIn: true, models: models.map((model) => ({ model, efforts: ['medium', 'high'] })) })
const TOOLS = { claude: tool('opus', 'sonnet', 'haiku'), codex: tool('gpt-sol', 'gpt-terra'), agy: tool('neon', 'opus') }
const routesOf = (names, more = {}) => omakaseRoutes({ catalog: buildCatalog(Object.fromEntries(names.map((name) => [name, TOOLS[name]])), names),
  limits: null, policy: { tools: names, switchAt: 90 }, minPace: 7, now: START, ...more })
const names = (routes) => chooseParticipants(routes).map(({ tool, model }) => `${tool}/${model}`)

test('up to three tools take part, and one tool alone gives further models of it', () => {
  assert.deepEqual(names(routesOf(['claude', 'codex', 'agy'])), ['claude/opus', 'codex/gpt-sol', 'agy/neon'])
  assert.deepEqual(names(routesOf(['claude', 'codex'])), ['claude/opus', 'codex/gpt-sol'])
  assert.deepEqual(names(routesOf(['claude'])), ['claude/opus', 'claude/sonnet', 'claude/haiku'])
  assert.deepEqual(names(routesOf(['codex'])), ['codex/gpt-sol', 'codex/gpt-terra'])
  // A second account of one model is no second participant, and neither is that model in another tool.
  assert.deepEqual(names([route('claude', 'opus', 'one'), route('claude', 'opus', 'two')]), ['claude/opus'])
  assert.deepEqual(names([route('claude', 'opus'), route('agy', 'opus'), route('agy', 'neon')]), ['claude/opus', 'agy/neon'])
})

test('the ranking for orchestrate names the first one, and an account at a limit takes no part', () => {
  const ranking = { orchestrate: { 'opus@5.6': 40, 'sol@6': 90 } }
  assert.equal(names(routesOf(['claude', 'codex'], { ranking }))[0], 'codex/gpt-sol')
  const limits = { entries: [{ tool: 'codex', account: 'default', reason: 'usage-limit', resetAt: new Date(START + HOUR).toISOString() }], usage: {} }
  assert.deepEqual(names(routesOf(['claude', 'codex'], { limits })), ['claude/opus', 'claude/sonnet', 'claude/haiku'])
  assert.equal(routesOf(['claude'], { efforts: { coordinator: 'max' } })[0].effort, 'high')
})

// ---- The vote

const CASE = { who: 'who', instead: 'instead', better: 'better' }
const named = (name, more) => ({ name, known, ...CASE, ...more })
const idea = (id, needs = []) => ({ id, name: id, needs })
const said = (participant, round, more) => ({ participant, round, ...more })
const IDEAS = [said('p1', 1, { ideas: [idea('a')] }), said('p2', 1, { ideas: [idea('b')] }), said('p3', 1, { ideas: [idea('c')] })]
const points = (messages) => Object.fromEntries(tally(messages, 'p1').ideas.map(({ id, points }) => [id, points]))

test('the vote gives the most points, and the ranking of the orchestrator settles a tie', () => {
  const clear = [...IDEAS, said('p1', 3, { ranking: ['a', 'b', 'c'] }), said('p2', 3, { ranking: ['b', 'a', 'c'] }), said('p3', 3, { ranking: ['b', 'c', 'a'] })]
  assert.deepEqual(points(clear), { a: 6, b: 8, c: 4 })
  assert.equal(tally(clear, 'p1').winner, 'b')
  const tied = [...IDEAS, said('p1', 3, { ranking: ['b', 'a', 'c'] }), said('p2', 3, { ranking: ['a', 'b', 'c'] })]
  assert.equal(tally(tied, 'p1').winner, 'b')
  assert.equal(tally(tied, 'p2').winner, 'a')
})

test('a withdrawn idea, and a barred one of a finished discussion, get no points, and one idea left wins without any', () => {
  const withdrawn = [...IDEAS, said('p2', 2, { withdraw: [{ idea: 'b', reason: 'too large' }, { idea: 'a', reason: 'not its own' }] })]
  const voted = [...withdrawn, said('p1', 3, { ranking: ['b', 'c', 'c', 'a'] })]
  assert.deepEqual(points(voted), { a: 1, b: 0, c: 2 })
  assert.equal(tally(voted, 'p1').ideas.find(({ id }) => id === 'b').withdrawn, 'too large')
  const barred = [said('p1', 1, { ideas: [idea('a', ['payment']), idea('d')] })]
  assert.equal(tally(barred, 'p1', { keepBarred: true }).winner, 'd')
  assert.equal(tally([said('p1', 1, { ideas: [idea('a', ['secret'])] })], 'p1', { keepBarred: true }).winner, null)
  // In a vote that is still open nothing bars an idea.
  assert.deepEqual(tally(barred, 'p1').ideas.map(({ barred }) => barred), [false, false])
})

test('an idea is out when more than half of the other voters reject it, and never wins', () => {
  const reject = (reason, ...ids) => ids.map((id) => ({ idea: id, reason }))
  const vote = (participant, rejections = [], ranking = ['a', 'b', 'c']) => said(participant, 3, { ranking, rejections })
  const of = (messages, id = 'a') => tally(messages, 'p1').ideas.find((entry) => entry.id === id).rejected
  // With three voters both others, and the author's own rejection counts for nothing.
  assert.equal(of([...IDEAS, vote('p1', reject('late', 'a')), vote('p2', reject('late', 'a')), vote('p3')]), null)
  const both = [...IDEAS, vote('p1'), vote('p2', reject('late', 'a')), vote('p3', reject('common', 'a'))]
  assert.equal(of(both), 'common')
  assert.deepEqual([points(both).a, tally(both, 'p1').winner], [9, 'b'])
  // With two voters the one other, also one that ranks nothing. Of one voter's rejections the first counts.
  assert.equal(of([...IDEAS, vote('p1'), vote('p2', [...reject('late', 'a'), ...reject('common', 'a')], [])]), 'late')
  assert.equal(tally([...IDEAS.slice(0, 2), vote('p1', reject('common', 'b')), vote('p2', reject('common', 'a'))], 'p1').winner, null)
})

// ---- The record

// A project with an injected clock. `ok` makes a change that must hold, `no` one that is refused and must write nothing.
async function project(t, participants = THREE, hours = 72, language) {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-omakase-'))
  t.after(() => rm(runtime, { recursive: true, force: true }))
  const clock = { at: START }, now = () => clock.at, file = path.join(runtime, 'omakase.json')
  const change = (step, input) => changeOmakase(runtime, step, input, { now })
  const ok = async (step, input) => {
    const result = await change(step, input)
    assert.equal(result.ok, true, `${step}: ${result.reason}`)
    return result.record
  }
  const no = async (reason, step, input) => {
    const before = await readFile(file, 'utf8')
    assert.equal((await change(step, input)).reason, reason, step)
    assert.equal(await readFile(file, 'utf8'), before, `${step} wrote`)
  }
  // From the file, as after a restart.
  const read = () => readOmakase(runtime, { now }), next = async () => nextOmakase(await read(), clock.at)
  const step = async () => (await next()).step
  await ok('start', { hours, participants, language })
  const p = { runtime, clock, now, file, change, ok, no, read, next, step }
  // Each participant that the step lacks gives `input`.
  p.each = async (name, input) => { for (const participant of (await next()).missing) await ok(name, { participant, ...input(participant) }) }
  p.say = async (more = () => ({})) => {
    const { discussion, round } = await next()
    await p.each('message', (id) => ({ discussion, round, line: 'line', text: 'text', ...(round === 1 ? { ideas: [named(`idea of ${id}`)] } : {}), ...more(id) }))
  }
  // Up to the proposal that waits, and its approval.
  p.propose = async (count = 3) => {
    await ok('plan', plan(count))
    await p.each('plan-review', challenged)
    return passTrial(ok, await ok('settle-plan', { answers }))
  }
  p.approve = async () => ok('approve', { version: (await read()).proposals.at(-1).version })
  p.plan = async (count) => { await p.propose(count); await p.approve() }
  p.discuss = async () => { for (const _ of ROUND_ORDER) await p.say() }
  // Up to the first feature.
  p.build = async (count) => {
    for (const _ of ROUND_ORDER) await p.say()
    await p.plan(count)
    await ok('foundation', { state: 'working' })
    await ok('foundation', { state: 'landed', commit: 'c0' })
    await ok('design', { state: 'working' })
    await ok('design', { state: 'landed', commit: 'c1' })
  }
  // The feature that is next, without a look after it: one whose sessions fail is skipped.
  p.feature = async (state, reason) => {
    const { id } = await next()
    await ok('feature', { id, state: 'working' })
    const record = await ok('feature', { id, state, reason, commit: state === 'landed' ? `commit-${id}` : undefined })
    return await p.step() === 'look' ? p.skipLook() : record
  }
  p.skipLook = async () => {
    const { id } = await next()
    await ok('look', { id })
    await ok('look-failed', { id })
    return ok('look-failed', { id })
  }
  p.land = async () => {
    const { id } = await next()
    await ok('feature', { id, state: 'working' })
    return ok('feature', { id, state: 'landed' })
  }
  // Up to the settling of the rest of the plan. Returns the id of the look.
  p.look = async () => {
    await p.land()
    const { id } = await next()
    await ok('look', { id, tried: passedLook })
    await p.each('look-words', () => ({ id, line: 'line', text: 'text' }))
    return id
  }
  return p
}
const passedLook = { commit: 'abc', results: questions.map((_, question) => ({ question, value: '2', met: true })), reason: null }
const plan = (count) => ({ questions, name: 'Tea Timer', purpose: 'Times tea', vision: ['line'], features: Array.from({ length: count }, (_, index) => ({ title: `F${index + 1}`, want: 'want' })) })
const challenged = () => ({ findings: [objection] })
const passed = () => ({ findings: [{ text: 'small', blocking: false }] }), blocks = () => ({ findings: [{ text: 'does not start', blocking: true }] })

test('a start needs two participants and a known period, and a project has one record', async (t) => {
  const p = await project(t)
  await p.no('exists', 'start', { hours: 24, participants: THREE })
  await rm(p.file)
  assert.equal((await p.change('start', { hours: 24, participants: THREE.slice(0, 1) })).reason, 'agents')
  assert.equal((await p.change('start', { hours: 5, participants: THREE })).reason, 'value')
  assert.equal((await p.change('stop')).reason, 'no-record')
  assert.equal(await p.read(), null)
  // The period counts from the press, which is before the record.
  const record = await p.ok('start', { hours: 24, participants: THREE, startedAt: new Date(START - HOUR).toISOString() })
  assert.equal(record.deadline, new Date(START + 23 * HOUR).toISOString())
  assert.deepEqual([record.orchestrator, record.participants[0].tool], ['p1', 'claude'])
})

test('every state leads to its next step, read again from the file each time', async (t) => {
  const p = await project(t)
  assert.deepEqual(await p.next(), { state: 'discussing', step: 'message', discussion: 1, round: 1, missing: ['p1', 'p2', 'p3'] })
  const message = { round: 1, line: 'line', text: 'text', ideas: [named('one')] }
  for (const field of ['name', 'who', 'instead', 'better']) await p.no('value', 'message', { participant: 'p1', ...message, ideas: [named('one', { [field]: ' ' })] })
  await p.ok('message', { participant: 'p2', ...message })
  assert.deepEqual((await p.next()).missing, ['p1', 'p3'])
  await p.no('recorded', 'message', { participant: 'p2', ...message })
  await p.no('participant', 'message', { participant: 'p9', ...message })
  await p.no('value', 'message', { participant: 'p1', ...message, ideas: [] })
  await p.no('not-next', 'plan', plan(3))
  await p.say()
  await p.no('recorded', 'message', { participant: 'p1', ...message })
  assert.equal((await p.next()).round, 2)
  await p.say()
  assert.equal((await p.next()).round, REVISION)
  await p.say()
  await p.say((id) => ({ ranking: id === 'p1' ? ['i2', 'i1'] : ['i1', 'i2'] }))
  assert.equal((await p.read()).winner, 'i1')
  assert.deepEqual(await p.next(), { state: 'planning', step: 'plan' })
  await p.no('features', 'plan', plan(6))
  await p.no('features', 'plan', plan(0))
  await p.ok('plan', plan(2))
  assert.deepEqual(await p.next(), { state: 'planning', step: 'plan-review', missing: ['p2', 'p3'] })
  await p.no('participant', 'plan-review', { participant: 'p1', findings: [] })
  await p.each('plan-review', challenged)
  assert.equal((await p.next()).findings.length, 2)
  await passTrial(p.ok, await p.ok('settle-plan', { answers: [{ ...answers[0], finding: '2' }], features: plan(3).features }))
  assert.deepEqual(await p.next(), { state: 'proposing', step: 'none' })
  await p.approve()
  assert.deepEqual(await p.next(), { state: 'building', step: 'foundation' })
  await p.no('not-next', 'feature', { id: 'f1', state: 'working' })
  await p.no('not-next', 'foundation', { state: 'landed' })
  await p.ok('foundation', { state: 'working' })
  await p.ok('foundation', { state: 'landed' })
  assert.deepEqual(await p.next(), { state: 'building', step: 'design' })
  await p.no('not-next', 'feature', { id: 'f1', state: 'working' })
  await p.no('not-next', 'design', { state: 'landed' })
  await p.ok('design', { state: 'working' })
  await p.ok('design', { state: 'landed' })
  assert.deepEqual(await p.next(), { state: 'building', step: 'feature', id: 'f1' })
  await p.no('not-next', 'feature', { id: 'f2', state: 'working' })
  await p.ok('feature', { id: 'f1', state: 'working' })
  assert.equal((await p.next()).id, 'f1')
  await p.no('value', 'feature', { id: 'f1', state: 'left' })
  await p.ok('feature', { id: 'f1', state: 'left', reason: 'no way' })
  await p.feature('landed')
  await p.feature('landed')
  assert.deepEqual(await p.next(), { state: 'checking', step: 'final-review', round: 1, missing: ['p2', 'p3'] })
  await p.each('final-review', blocks)
  assert.deepEqual([await p.step(), (await p.next()).findings.length], ['repair', 2])
  await p.no('not-next', 'moved')
  await p.ok('repair')
  assert.deepEqual([await p.step(), (await p.next()).round], ['final-review', 2])
  await p.each('final-review', passed)
  assert.deepEqual(await p.next(), { state: 'publishing', step: 'publish', failures: 0, reason: null })
  await p.ok('moved')
  assert.equal(await p.step(), 'final-review')
  await p.each('final-review', passed)
  await p.ok('publish', { ok: false, reason: 'no answer' })
  assert.deepEqual(await p.next(), { state: 'publishing', step: 'publish', failures: 1, reason: 'no answer' })
  const { end } = await p.ok('publish', { ok: true, commit: 'abc' })
  assert.deepEqual([end.reason, end.deployed], [null, true])
  assert.deepEqual(await p.next(), { state: 'asking', step: 'none' })
})

test('a wait holds the step until its time and never passes the deadline', async (t) => {
  const p = await project(t, THREE, 24)
  await p.ok('wait', { until: new Date(START + HOUR).toISOString() })
  assert.deepEqual(await p.next(), { state: 'discussing', step: 'wait', until: new Date(START + HOUR).toISOString() })
  p.clock.at += HOUR
  assert.equal(await p.step(), 'message')
  const record = await p.ok('wait', { until: new Date(START + 100 * HOUR).toISOString() })
  assert.equal(record.waitUntil, record.deadline)
  await p.ok('wait', {})
  assert.equal(await p.step(), 'message')
})

test('one that leaves gives its seat on, and what it wrote stays', async (t) => {
  const p = await project(t)
  await p.ok('message', { participant: 'p1', round: 1, line: 'line', text: 'text', ideas: [named('one')] })
  await p.no('participant', 'replace', { participant: 'p1', by: route('agy', 'neon') })
  const record = await p.ok('replace', { participant: 'p1', by: route('claude', 'sonnet') })
  assert.equal(record.orchestrator, 'p4')
  assert.deepEqual((await p.next()).missing, ['p2', 'p3'])
  await p.say()
  assert.deepEqual((await p.next()).missing, ['p2', 'p3', 'p4'])
  await p.ok('replace', { participant: 'p2' })
  await p.no('participant', 'replace', { participant: 'p3' })
})

// A discussion without an idea: each author withdraws its own.
async function empty(p) {
  await p.say()
  const { discussion, messages } = await p.read()
  const own = Object.fromEntries(messages.filter((message) => message.discussion === discussion && message.ideas.length).map(({ participant, ideas }) => [participant, ideas[0].id]))
  await p.say((id) => ({ withdraw: [{ idea: own[id], reason: 'weak' }] }))
}

test('a discussion that leaves no idea runs once more and then ends the work', async (t) => {
  const p = await project(t)
  await empty(p)
  assert.deepEqual([(await p.next()).discussion, (await p.next()).round], [2, 1])
  await empty(p)
  const record = await p.read()
  assert.deepEqual([record.state, record.end.reason, record.end.deployed], ['asking', 'no-idea', false])
  assert.equal(record.messages.flatMap(({ ideas }) => ideas).length, 6)
})

test('in the revision only the author changes an idea, and may withdraw it', async (t) => {
  const p = await project(t)
  await p.say((id) => ({ ideas: [named(`idea of ${id}`, { purpose: 'first', why: 'why', ...(id === 'p2' ? { needs: ['account'] } : {}) })] }))
  await p.say((id) => ({ withdraw: id === 'p3' ? [{ idea: 'i3', reason: 'first' }] : [] }))
  const change = (id, more) => ({ idea: id, purpose: '', who: 'new who', instead: 'new instead', better: 'new better', why: '', ...more })
  await p.say((id) => ({
    p1: { revisions: [change('i1', { name: 'other', better: ' ' }), change('i2'), change('i9')] },
    p2: { revisions: [change('i2', { purpose: 'second' })], rejections: [{ idea: 'i1', reason: 'common' }] },
    p3: { revisions: [change('i3', { needs: ['payment'] })], withdraw: [{ idea: 'i3', reason: 'second' }, { idea: 'i1', reason: 'not its own' }] },
  })[id])
  const record = await p.read(), [one, two, three] = tally(record.messages, 'p1').ideas
  assert.deepEqual([one.name, one.who, one.better, one.withdrawn], ['idea of p1', 'who', 'better', null])
  assert.deepEqual([two.id, two.name, two.purpose, two.who, two.why, two.barred], ['i2', 'idea of p2', 'second', 'new who', 'why', false])
  assert.deepEqual([three.withdrawn, three.barred], ['first', false])
  // Nothing that was passed as `needs` is kept.
  assert.doesNotMatch(JSON.stringify(record.messages), /"needs"/)
  assert.deepEqual(record.messages.filter(({ round }) => round === REVISION).map(({ revisions, rejections }) => [revisions.map(({ idea }) => idea), rejections]), [[[], []], [['i2'], []], [['i3'], []]])
  const { discussion, round } = await p.next(), vote = { participant: 'p1', discussion, round, line: 'line', text: 'text' }
  for (const reason of ['dull', 'late']) await p.no('value', 'message', { ...vote, rejections: [{ idea: 'i2', reason }] })
  const kept = (await p.ok('message', { ...vote, rejections: [{ idea: 'i1', reason: 'common' }, { idea: 'i2', reason: 'common' }] })).messages.at(-1)
  assert.deepEqual(kept.rejections, [{ idea: 'i2', reason: 'common' }])
})

test('a vote that leaves no idea begins a second discussion, and a second such vote ends the work', async (t) => {
  const p = await project(t)
  const talk = async () => {
    for (let round = 0; round < 3; round++) await p.say()
    const ids = tally((await p.read()).messages, 'p1').ideas.map(({ id }) => id)
    await p.say(() => ({ ranking: ids, rejections: ids.map((id) => ({ idea: id, reason: 'common' })) }))
  }
  await talk()
  assert.deepEqual([(await p.next()).discussion, (await p.next()).round], [2, 1])
  await talk()
  assert.equal((await p.read()).end.reason, 'no-idea')
})

test('a finished discussion of three rounds stays readable', async (t) => {
  const p = await project(t)
  await p.build(1)
  const record = JSON.parse(await readFile(p.file, 'utf8'))
  record.messages = record.messages.filter(({ round }) => round !== REVISION).map(({ revisions, rejections, ideas, ...message }) =>
    ({ ...message, ideas: ideas.map(({ who, instead, better, ...older }) => older) }))
  await writeFile(p.file, JSON.stringify(record))
  const older = await p.read(), { ideas, winner } = tally(older.messages, older.orchestrator)
  assert.deepEqual([older.winner, winner, older.state], [record.winner, record.winner, 'building'])
  assert.deepEqual([ideas[0].who, ideas[0].instead, ideas[0].better, ideas[0].rejected], ['', '', '', null])
  assert.equal(await p.step(), 'feature')
})

test('a record from before reads as before, and a vote that was open bars nobody', async (t) => {
  const en = (english) => english
  const edit = async (p, change) => {
    const record = JSON.parse(await readFile(p.file, 'utf8'))
    change(record)
    await writeFile(p.file, JSON.stringify(record))
  }
  const ideasOf = (record) => record.messages.flatMap(({ ideas }) => ideas)

  const open = await project(t)
  await open.say()
  await edit(open, (record) => { ideasOf(record)[0].needs = ['payment'] })
  await open.say()
  await open.say()
  await open.say(() => ({ ranking: ['i1', 'i2', 'i3'] }))
  const voted = await open.read()
  assert.deepEqual([voted.winner, voted.state, discussionFinished(voted)], ['i1', 'planning', true])
  assert.doesNotMatch(turnsOf(voted, open.clock.at, en).map(({ answer }) => answer).join(), /needs/)

  const done = await project(t)
  await done.build(1)
  await edit(done, (record) => {
    ideasOf(record).find(({ id }) => id === 'i2').needs = ['payment']
    for (const message of record.messages.filter(({ round }) => round === ROUND_ORDER.at(-1))) {
      if (message.participant !== 'p3') message.rejections = [{ idea: 'i3', reason: 'late' }]
    }
  })
  const finished = await done.read()
  const { ideas } = tally(finished.messages, finished.orchestrator, { keepBarred: discussionFinished(finished, 1) })
  assert.deepEqual(ideas.map(({ barred, rejected }) => [barred, rejected]), [[false, null], [true, null], [false, 'late']])
  const answers = turnsOf(finished, done.clock.at, en).map(({ answer }) => answer).join('\n')
  assert.match(answers, /out, because it needs payment/)
  assert.match(answers, /rejected\./)
})

test('the answers of the owner hold only in their states', async (t) => {
  const p = await project(t)
  await p.no('state', 'go-on')
  await p.no('state', 'away')
  await p.no('state', 'more', { hours: 24, text: 'go further' })
  await p.build(1)
  await p.ok('stop')
  assert.deepEqual(await p.next(), { state: 'resting', step: 'none' })
  await p.no('state', 'stop')
  await p.no('state', 'feature', { id: 'f1', state: 'working' })
  await p.ok('advice', { text: ' larger type ' })
  await p.no('value', 'advice', { text: ' ' })
  await p.ok('go-on')
  assert.equal(await p.step(), 'feature')
  await p.ok('read-advice', { ids: ['a1'] })
  await p.ok('decide', { about: 'layout', choice: 'one column', reason: 'reads well' })
  await p.feature('landed')
  await p.each('final-review', passed)
  await p.ok('publish', { ok: true, commit: 'abc' })
  await p.no('value', 'more', { hours: 24 })
  await p.no('value', 'more', { hours: 5, text: 'go further' })
  const more = await p.ok('more', { hours: 24, text: 'go further' })
  assert.deepEqual([more.state, more.cycle, more.end, more.deadline], ['planning', 2, null, new Date(START + 24 * HOUR).toISOString()])
  assert.equal(more.advice.filter(({ readAt }) => !readAt).length, 1)
  assert.equal(await p.step(), 'plan')
  // The foundation stands, and the features that landed stay in the record.
  await p.plan(1)
  assert.deepEqual(await p.next(), { state: 'building', step: 'feature', id: 'f2' })
  assert.equal((await p.read()).features.length, 2)
  assert.equal(isOmakase(await p.ok('take')), false)
  assert.equal(await p.step(), 'none')
  for (const [step, input] of [['take'], ['advice', { text: 'late' }], ['stop'], ['away'], ['more', { hours: 24, text: 'x' }]]) await p.no('state', step, input)
  const other = await project(t)
  await other.ok('stop')
  assert.equal(isOmakase(await other.ok('away')), false)
})

// ---- The proposal

const VERSION = { ...plan(2), ...CASE, without: ['no account'] }, CHANGE = { part: 'features', kind: 'gone', text: 'F3' }

test('a settled plan waits for the owner without an end, in the first and in a further cycle', async (t) => {
  const p = await project(t, THREE, 24)
  await p.discuss()
  const first = await p.propose()
  assert.deepEqual([first.features, first.product, first.proposals.length], [[], null, 1])
  assert.deepEqual([first.proposals[0].version, first.proposals[0].plan.who, first.proposals[0].plan.without, first.proposals[0].changes], [1, 'who', [], []])
  for (const days of [2, 400]) {
    p.clock.at = START + days * 24 * HOUR
    assert.deepEqual(await p.next(), { state: 'proposing', step: 'none' })
  }
  for (const step of ['stop', 'go-on', 'error', 'wait', 'foundation']) await p.no('state', step, {})
  await p.ok('advice', { text: 'calm' })
  await p.approve()
  await p.ok('error', {})
  await p.ok('more', { hours: 72, text: 'go further' })
  const { proposals, features } = await p.propose(1)
  assert.deepEqual([proposals.map(({ version, cycle }) => [version, cycle]), features.length], [[[1, 1], [2, 2]], 3])
  p.clock.at += 100 * 24 * HOUR
  assert.deepEqual(await p.next(), { state: 'proposing', step: 'none' })
  // The period of `more` begins with its approval too, and only the features of its version join.
  const more = await p.approve()
  assert.deepEqual([more.deadline, more.features.length], [new Date(p.clock.at + 72 * HOUR).toISOString(), 4])
  for (const step of ['take', 'away']) {
    const other = await project(t)
    await other.discuss()
    await other.propose()
    assert.equal(isOmakase(await other.ok(step)), false)
  }
})

test('a message of the owner is answered once, with a new version where the plan changed', async (t) => {
  const p = await project(t, THREE, 24)
  await p.discuss()
  await p.no('state', 'talk', { text: 'early' })
  await p.propose()
  await p.no('value', 'talk', { text: ' ' })
  await p.no('state', 'answer-owner', { text: 'answer', answered: ['t1'] })
  await p.ok('talk', { text: 'Why three?' })
  await p.ok('talk', { text: 'Drop one' })
  assert.deepEqual(await p.next(), { state: 'proposing', step: 'answer-owner', messages: ['t1', 't2'] })
  await p.no('value', 'answer-owner', { text: ' ', answered: ['t1'] })
  await p.no('value', 'answer-owner', { text: 'answer', answered: [] })
  await p.no('recorded', 'answer-owner', { text: 'answer', answered: ['t9'] })
  // The second one came while the first was answered.
  const alone = await p.ok('answer-owner', { text: 'They belong together.', answered: ['t1'] })
  assert.deepEqual([alone.proposals.length, alone.talk.at(-1).by, alone.talk.at(-1).version], [1, 'p1', undefined])
  assert.deepEqual((await p.next()).messages, ['t2'])
  await p.no('recorded', 'answer-owner', { text: 'answer', answered: ['t1'] })
  const answer = { text: 'Done.', answered: ['t2'], plan: VERSION, changes: [CHANGE] }
  for (const part of ['who', 'instead', 'better']) await p.no('value', 'answer-owner', { ...answer, plan: { ...VERSION, [part]: undefined } })
  await p.no('value', 'answer-owner', { ...answer, changes: [] })
  await p.no('value', 'answer-owner', { ...answer, changes: [{ ...CHANGE, kind: 'other' }] })
  await p.no('features', 'answer-owner', { ...answer, plan: { ...VERSION, features: [] } })
  // Another one can take the seat, a wait passes the old deadline, and the answer is still due.
  await p.ok('orchestrator', { participant: 'p2' })
  await p.ok('replace', { participant: 'p2', by: route('claude', 'sonnet') })
  p.clock.at += 48 * HOUR
  const until = new Date(p.clock.at + HOUR).toISOString()
  await p.ok('wait', { until })
  assert.deepEqual(await p.next(), { state: 'proposing', step: 'wait', until })
  p.clock.at += HOUR
  const { proposals, talk, plan: newest } = await p.ok('answer-owner', answer)
  assert.deepEqual([proposals.length, proposals[1].version, proposals[1].changes, talk.at(-1).by, talk.at(-1).version], [2, 2, [CHANGE], 'p4', 2])
  assert.deepEqual([newest.features.length, proposals[1].plan.without, proposals[0].plan.features.length], [2, ['no account'], 3])
  assert.equal(await p.step(), 'none')
})

test('an approval holds for the newest version alone, and the chosen period begins with it', async (t) => {
  const p = await project(t)
  assert.equal((await p.read()).deadline, new Date(START + 24 * HOUR).toISOString())
  await p.discuss()
  await p.no('state', 'approve', { version: 1 })
  await p.propose()
  await p.ok('talk', { text: 'Drop one' })
  await p.no('unanswered', 'approve', { version: 1 })
  await p.ok('answer-owner', { text: 'Done.', answered: ['t1'], plan: VERSION, changes: [CHANGE] })
  await p.no('changed', 'approve', { version: 1 })
  await p.no('value', 'approve', {})
  p.clock.at += 50 * HOUR
  const record = await p.ok('approve', { version: 2 })
  assert.deepEqual([record.state, record.features.map(({ title }) => title), record.product.name], ['building', ['F1', 'F2'], 'Tea Timer'])
  assert.equal(record.deadline, new Date(p.clock.at + 72 * HOUR).toISOString())
  assert.deepEqual(record.proposals.map(({ approvedAt }) => approvedAt), [undefined, new Date(p.clock.at).toISOString()])
  assert.equal(await p.step(), 'foundation')
  await p.no('state', 'approve', { version: 2 })
})

test('another idea starts a new discussion that keeps what was turned down, and the limit counts anew', async (t) => {
  const p = await project(t)
  await p.no('state', 'another')
  await empty(p)
  await p.discuss()
  await p.propose()
  await p.ok('talk', { text: 'Not for me' })
  await p.no('value', 'another', { text: ' ' })
  p.clock.at += 100 * HOUR
  const turned = await p.ok('another', { text: ' Something for music ' })
  assert.deepEqual(turned.proposals[0].turnedDown, { at: new Date(p.clock.at).toISOString(), text: 'Something for music' })
  assert.deepEqual([turned.state, turned.discussion, turned.plan, turned.winner, turned.deadline], ['discussing', 3, null, null, new Date(p.clock.at + 24 * HOUR).toISOString()])
  await empty(p)
  assert.deepEqual([(await p.next()).discussion, (await p.next()).round], [4, 1])
  await p.discuss()
  // The new plan is reviewed too, and one whose review failed is passed over.
  await p.ok('plan', { ...plan(1), name: 'Song Book' })
  assert.deepEqual((await p.next()).missing, ['p2', 'p3'])
  await p.ok('skip', { participant: 'p2' })
  assert.deepEqual((await p.next()).missing, ['p3'])
  await p.each('plan-review', challenged)
  const { proposals } = await passTrial(p.ok, await p.ok('settle-plan', { answers }))
  assert.deepEqual([proposals[1].version, proposals[1].plan.name, proposals[1].plan.who], [2, 'Song Book', 'who'])
  // The message about the first idea is no longer due, and its version approves nothing.
  assert.equal(await p.step(), 'none')
  await p.no('changed', 'approve', { version: 1 })
  assert.equal((await p.ok('another')).proposals[1].turnedDown.text, null)
  await empty(p)
  await empty(p)
  assert.equal((await p.read()).end.reason, 'no-idea')
})

test('before the approval the work ends a day after the start, more or another', async (t) => {
  const p = await project(t), ends = async () => {
    const from = p.clock.at
    p.clock.at = from + 24 * HOUR - 1
    assert.notEqual((await p.read()).state, 'asking')
    p.clock.at += 1
    const { end } = await p.read()
    assert.deepEqual([end.reason, end.at], ['period', new Date(from + 24 * HOUR).toISOString()])
  }
  await ends()
  await p.ok('more', { hours: 168, text: 'again' })
  await ends()
  const other = await project(t)
  await other.discuss()
  await other.propose()
  await other.ok('another')
  other.clock.at += 24 * HOUR
  assert.equal((await other.read()).end.reason, 'period')
})

test('an older record at work goes on without a proposal, and one that plans comes to one', async (t) => {
  const older = async (p) => {
    const { proposals, talk, trials, ...record } = JSON.parse(await readFile(p.file, 'utf8'))
    if (record.plan) for (const key of ['who', 'instead', 'better', 'without']) delete record.plan[key]
    await writeFile(p.file, JSON.stringify(record))
  }
  const built = await project(t)
  await built.build(1)
  await older(built)
  assert.deepEqual(await built.next(), { state: 'building', step: 'feature', id: 'f1' })
  await built.feature('landed')
  assert.equal(await built.step(), 'final-review')
  const planning = await project(t)
  await planning.discuss()
  await planning.ok('plan', plan(1))
  await older(planning)
  await planning.each('plan-review', passed)
  const { state, proposals } = await planning.ok('settle-plan', {})
  assert.deepEqual([state, proposals[0].plan.who], ['proposing', 'who'])
  await planning.approve()
  assert.equal(await planning.step(), 'foundation')
})

// ---- The language

test('a switch of the language changes only the choice, during work, a wait and a rest', async (t) => {
  for (const [first, second] of [['ko', 'en'], ['en', 'ko']]) {
    const p = await project(t, THREE, 72, first)
    assert.equal(await omakaseLanguage(await p.read(), async () => second), first)
    // Each switch is read again from the file. Every other field stays, and so does the due step.
    const turn = async (language) => {
      const { language: before, changedAt, ...rest } = await p.read(), due = await p.next()
      p.clock.at += 1000
      const result = await p.change('language', { language })
      assert.deepEqual([result.ok, result.changed], [true, true])
      const { language: after, changedAt: at, ...kept } = await p.read()
      assert.deepEqual([before, after, at], [language === first ? second : first, language, new Date(p.clock.at).toISOString()])
      assert.deepEqual(kept, rest)
      assert.deepEqual(await p.next(), due)
    }
    await p.say()
    await p.ok('advice', { text: 'larger type' })
    await turn(second)
    await p.ok('wait', { until: new Date(START + 2 * HOUR).toISOString() })
    await turn(first)
    await p.ok('stop')
    await turn(second)
    assert.equal((await p.read()).state, 'resting')
    const file = await readFile(p.file, 'utf8')
    p.clock.at += 1000
    const same = await p.change('language', { language: second })
    assert.deepEqual([same.ok, same.changed, same.record.language], [true, false, second])
    assert.equal(await readFile(p.file, 'utf8'), file)
    for (const language of ['fr', null, undefined, '']) await p.no('value', 'language', { language })
    // Another change leaves the last choice.
    assert.equal((await p.ok('go-on')).language, second)
  }
})

test('a record that ended, was taken or was put away takes no language, and a language grants nothing', async (t) => {
  const ended = async () => {
    const p = await project(t, THREE, 72, 'en')
    await p.ok('error', { detail: 'broken' })
    return p
  }
  const p = await ended()
  for (const language of ['ko', 'fr']) await p.no('state', 'language', { language })
  await p.ok('take')
  await p.no('state', 'language', { language: 'ko' })
  const other = await ended()
  await other.ok('away')
  await other.no('state', 'language', { language: 'ko' })
  // One whose period passed unseen is refused too, and one that rests goes on resting.
  const late = await project(t, THREE, 24, 'en')
  late.clock.at += 25 * HOUR
  await late.no('state', 'language', { language: 'ko' })
  const resting = await project(t, THREE, 24, 'en')
  await resting.ok('stop')
  await resting.ok('language', { language: 'ko' })
  await resting.no('state', 'publish', { ok: true })
  assert.deepEqual(await resting.next(), { state: 'resting', step: 'none' })
})

test('an older record keeps the fallback until more gives it a language', async (t) => {
  const p = await project(t), before = await readFile(p.file, 'utf8')
  assert.equal(Object.hasOwn(await p.read(), 'language'), false)
  assert.equal(await omakaseLanguage(await p.read(), async () => 'ko'), 'ko')
  assert.equal(await omakaseLanguage(null, async () => 'en'), 'en')
  // The state is told before the value.
  for (const language of ['ko', 'fr']) await p.no('state', 'language', { language })
  assert.equal(await readFile(p.file, 'utf8'), before)
  // A value that this version does not know counts as none.
  await writeFile(p.file, JSON.stringify({ ...JSON.parse(before), language: 'fr' }))
  assert.equal(await omakaseLanguage(await p.read(), async () => 'en'), 'en')
  await p.no('state', 'language', { language: 'ko' })
  await p.ok('error')
  for (const language of ['fr', null, '']) await p.no('value', 'more', { hours: 24, text: 'more', language })
  assert.equal((await p.ok('more', { hours: 24, text: 'more', language: 'ko' })).language, 'ko')
  await p.ok('language', { language: 'en' })
  await p.ok('error')
  assert.equal((await p.ok('more', { hours: 24, text: 'more' })).language, 'en')
})

test('the command takes the display language only where neither it nor the record names one', async (t) => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-omakase-')), file = path.join(runtime, 'omakase.json')
  t.after(() => rm(runtime, { recursive: true, force: true }))
  let shown = 'ko'
  const deps = { now: () => START, env: {}, catalog: async (policy) => buildCatalog({ claude: TOOLS.claude }, policy.tools), ranking: async () => null,
    session: async () => ({ root: runtime, runtime, settings: { settings: [] } }), uiLanguage: async () => shown }
  const run = (step, options) => vibeOmakase({ step, ...options }, deps), more = (options) => run('more', { hours: '24', text: 'More', ...options })
  const refused = await run('start', { hours: '24', language: 'fr' })
  assert.deepEqual([refused.ok, refused.reason], [false, 'value'])
  assert.match(refused.message, /ko.*en/)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal((await run('start', { hours: '24' })).record.language, 'ko')
  await rm(file)
  assert.equal((await run('start', { hours: '24', language: 'en' })).record.language, 'en')
  const same = await run('language', { language: 'en' })
  assert.deepEqual([same.ok, same.changed, same.next.step], [true, false, 'message'])
  assert.equal((await run('language')).reason, 'value')
  const end = () => changeOmakase(runtime, 'error', {}, { now: deps.now })
  await end()
  // The saved choice stands before the display language, and a new choice before both.
  const kept = await more()
  assert.deepEqual([kept.record.language, Object.hasOwn(kept, 'changed')], ['en', false])
  await end()
  assert.equal((await more({ language: 'ko' })).record.language, 'ko')
  await end()
  const { language, ...older } = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify(older))
  shown = 'en'
  assert.equal((await more({ language: 'fr' })).reason, 'value')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), older)
  assert.equal((await more()).record.language, 'en')
  await assert.rejects(run('stop', { language: 'ko' }), /--language/)
  assert.match(commandHelp('omakase'), /vibe omakase start.*--language ko\|en[^]*vibe omakase language --language ko\|en[^]*vibe omakase more.*--language ko\|en/)
})

// ---- The ends

test('a period that passed ends the work at every reading, also while it rests', async (t) => {
  const p = await project(t, THREE, 24)
  await p.ok('stop')
  p.clock.at = START + 25 * HOUR
  const record = await p.read(), stored = JSON.parse(await readFile(p.file, 'utf8'))
  assert.deepEqual([record.state, record.end.reason, record.end.at, record.end.during], ['asking', 'period', record.deadline, 'discussing'])
  assert.equal(stored.state, 'resting')
  assert.equal(nextOmakase(stored, p.clock.at).state, 'asking')
  await p.no('state', 'go-on')
  await p.ok('advice', { text: 'thanks' })
  assert.equal(JSON.parse(await readFile(p.file, 'utf8')).end.reason, 'period')
})

test('three features left out in a row end the work, also after one that landed', async (t) => {
  const p = await project(t)
  await p.build(5)
  await p.feature('left', 'no way')
  await p.feature('landed')
  await p.feature('left', 'no way')
  await p.feature('left', 'no way')
  assert.equal(await p.step(), 'feature')
  const { state, end } = await p.feature('left', 'no way')
  assert.deepEqual([state, end.reason, end.deployed], ['asking', 'left-in-row', false])
})

test('no landed feature ends the work, and so does a foundation that found no way', async (t) => {
  const p = await project(t)
  await p.build(2)
  await p.feature('left', 'no way')
  assert.equal((await p.feature('left', 'no way')).end.reason, 'nothing-landed')
  const other = await project(t)
  for (const _ of ROUND_ORDER) await other.say()
  await other.plan()
  await other.ok('foundation', { state: 'working' })
  const { end } = await other.ok('foundation', { state: 'left', reason: 'no tools' })
  assert.deepEqual([end.reason, end.detail], ['foundation', 'no tools'])
  // More gives it a new try.
  await other.ok('more', { hours: 24, text: 'again' })
  await other.plan()
  assert.equal(await other.step(), 'foundation')
})

test('the look is settled once before the first feature, and one that is left ends nothing', async (t) => {
  const p = await project(t)
  await p.discuss()
  await p.plan(3)
  await p.ok('foundation', { state: 'working' })
  await p.ok('foundation', { state: 'landed' })
  await p.ok('design', { state: 'working' })
  await p.no('value', 'design', { state: 'left' })
  assert.equal((await p.ok('design', { state: 'left', reason: 'no way' })).state, 'building')
  assert.deepEqual(await p.next(), { state: 'building', step: 'feature', id: 'f1' })
  // It is not counted among the features left in a row.
  await p.feature('left', 'no way')
  await p.feature('left', 'no way')
  assert.equal(await p.step(), 'feature')
  await p.feature('landed')
  // A further cycle tries one that was left again.
  await p.ok('error', {})
  await p.ok('more', { hours: 24, text: 'again' })
  await p.plan(2)
  assert.equal(await p.step(), 'design')
  await p.ok('design', { state: 'working' })
  await p.ok('design', { state: 'landed' })
  // A landed one is not repeated.
  await p.ok('error', {})
  await p.ok('more', { hours: 24, text: 'again' })
  await p.plan(2)
  assert.equal(await p.step(), 'feature')
})

test('a record of before the step of the look has it only while no feature has begun', async (t) => {
  const older = async (p) => {
    const record = JSON.parse(await readFile(p.file, 'utf8'))
    delete record.design
    await writeFile(p.file, JSON.stringify(record))
  }
  const p = await project(t)
  await p.discuss()
  await p.plan(2)
  await p.ok('foundation', { state: 'working' })
  await p.ok('foundation', { state: 'landed' })
  await older(p)
  assert.equal(await p.step(), 'design')
  await p.ok('design', { state: 'working' })
  assert.equal((await p.ok('design', { state: 'landed' })).design.state, 'landed')

  const begun = await project(t)
  await begun.build(2)
  await begun.feature('landed')
  await older(begun)
  assert.equal(await begun.step(), 'feature')
  await begun.feature('landed')
  await begun.ok('error', {})
  await begun.ok('more', { hours: 24, text: 'again' })
  await begun.plan(2)
  assert.equal(await begun.step(), 'feature')
  assert.equal((await begun.read()).design, undefined)
})

test('the look does not begin in the last part of the period, and one that works goes on', async (t) => {
  const last = START + 72 * HOUR * (1 - OMAKASE.lastPart)
  const built = async () => {
    const p = await project(t)
    await p.discuss()
    await p.plan(2)
    await p.ok('foundation', { state: 'working' })
    await p.ok('foundation', { state: 'landed' })
    return p
  }
  const late = await built()
  late.clock.at = last
  assert.equal((await late.read()).end.reason, 'nothing-landed')
  const working = await built()
  await working.ok('design', { state: 'working' })
  working.clock.at = last
  assert.equal(await working.step(), 'design')
  assert.equal((await working.ok('design', { state: 'landed' })).end.reason, 'nothing-landed')
})

test('in the last part of the period no feature starts, one that works goes on, and what landed is reviewed', async (t) => {
  const last = START + 72 * HOUR * (1 - OMAKASE.lastPart), p = await project(t)
  await p.build(3)
  await p.feature('landed')
  await p.ok('feature', { id: 'f2', state: 'working' })
  p.clock.at = last
  assert.equal((await p.next()).id, 'f2')
  await p.ok('feature', { id: 'f2', state: 'landed' })
  assert.equal(await p.step(), 'final-review')
  await p.no('not-next', 'look', { id: 'l2' })
  const other = await project(t)
  await other.build(3)
  other.clock.at = last + HOUR
  const { end } = await other.read()
  assert.deepEqual([end.reason, end.at], ['nothing-landed', new Date(last).toISOString()])
})

test('a short period keeps its last hour free, and a longer one its tenth', async (t) => {
  for (const [hours, part] of [[3, 1], [6, 1], [12, 1.2], [24, 2.4]]) {
    const built = async () => {
      const p = await project(t, THREE, hours)
      assert.equal(Date.parse((await p.read()).deadline) - START, OMAKASE.proposalHours * HOUR, `${hours}`)
      await p.build(2)
      assert.equal(Date.parse((await p.read()).deadline) - p.clock.at, hours * HOUR, `${hours}`)
      return p
    }
    const early = await built()
    const last = Date.parse((await early.read()).deadline) - part * HOUR
    early.clock.at = last - 1
    assert.equal(await early.step(), 'feature', `${hours}`)
    const late = await built()
    late.clock.at = last
    assert.equal((await late.read()).end.reason, 'nothing-landed', `${hours}`)
  }
})

test('a landed feature brings a look before the next one or the review, and one that was left out brings none', async (t) => {
  const p = await project(t)
  await p.build(3)
  await p.land()
  assert.deepEqual(await p.next(), { state: 'building', step: 'look', id: 'l1', feature: 'f1' })
  await p.no('not-next', 'feature', { id: 'f2', state: 'working' })
  await p.no('not-next', 'look', { id: 'l9' })
  const picture = (file, more) => ({ path: '/', width: 390, file, ...more })
  for (const bad of [picture('/etc/x.png'), picture('looks/l1/../x.png'), picture('looks/l2/0.png'), picture('looks/l1/0.png', { width: '390' })]) await p.no('value', 'look', { id: 'l1', pictures: [bad] })
  for (const missed of [null, '/gone', ['gone'], ['']]) await p.no('value', 'look', { id: 'l1', missed })
  const { looks: [seen] } = await p.ok('look', { id: 'l1', pictures: [picture('looks/l1/0-390.png')], missed: ['/gone?tab=2'] })
  assert.deepEqual([seen.seen, seen.feature, seen.pictures, seen.missed], [true, 'f1', [picture('looks/l1/0-390.png')], ['/gone?tab=2']])
  assert.deepEqual(await p.next(), { state: 'building', step: 'look-words', id: 'l1', feature: 'f1', missing: ['p1', 'p2', 'p3'] })
  await p.no('value', 'look-words', { id: 'l1', participant: 'p1', line: '', text: 'x' })
  await p.ok('look-words', { id: 'l1', participant: 'p1', line: 'line', text: 'text' })
  await p.no('recorded', 'look-words', { id: 'l1', participant: 'p1', line: 'line', text: 'text' })
  await p.ok('look-words', { id: 'l1', participant: 'p2', line: 'line', text: 'text' })
  await p.ok('skip', { participant: 'p3' })
  assert.deepEqual(await p.next(), { state: 'building', step: 'reshape', id: 'l1', feature: 'f1' })
  const stay = (await p.read()).features.slice(1).map(({ id, title, want }) => ({ feature: id, title, want }))
  const settled = await p.ok('reshape', { id: 'l1', features: stay })
  assert.deepEqual([settled.looks[0].state, settled.looks[0].changes, settled.decisions], ['done', [], []])
  assert.deepEqual(await p.next(), { state: 'building', step: 'feature', id: 'f2' })
  await p.feature('left', 'no way')
  assert.equal((await p.next()).id, 'f3')
  await p.land()
  assert.deepEqual([await p.step(), (await p.next()).id], ['look', 'l2'])
  const { looks } = await p.skipLook()
  assert.deepEqual([looks[1].seen, looks[1].missed, looks[1].state, await p.step()], [false, [], 'skipped', 'final-review'])
})

test('the rest of the plan changes with a decision and a reason for each change', async (t) => {
  const p = await project(t, THREE, 72, 'ko')
  await p.build(4)
  const approved = (await p.read()).proposals[0].plan, id = await p.look()
  const features = [{ feature: 'f3', title: 'F3', want: 'want' }, { feature: 'f2', title: 'Calm', want: 'softer', reason: 'too loud' },
    { feature: '', title: 'New', want: 'more', revises: '', reason: 'missed' }, { feature: '', title: 'Again', want: 'larger', revises: 'f1', reason: 'too small' }]
  const input = { id, features, dropped: [{ feature: 'f4', reason: 'nobody needs it' }], order: 'first things first', purpose: 'Calm tea', concept: 'calmer', who: undefined }
  await p.no('approved', 'reshape', { ...input, who: 'others' })
  for (const broken of [{ order: '' }, { concept: '' }, { dropped: [] }, { dropped: [{ feature: 'f4', reason: '' }] }, { purpose: ' ' }, { vision: [] }, { features: features.slice(1) },
    { features: features.map((entry) => ({ ...entry, reason: '' })) }, { features: features.map((entry) => ({ ...entry, revises: 'f2' })) }]) await p.no('reshape', 'reshape', { ...input, ...broken })
  const record = await p.ok('reshape', input), { looks: [{ changes }], decisions } = record
  assert.deepEqual(changes.map(({ kind, feature, reason }) => [kind, feature, reason]), [['concept', null, 'calmer'], ['drop', 'f4', 'nobody needs it'], ['change', 'f2', 'too loud'],
    ['add', 'f5', 'missed'], ['revisit', 'f6', 'too small'], ['reorder', 'f3', 'first things first']])
  assert.deepEqual(changes.map(({ decision }) => decisions.find((entry) => entry.id === decision).reason), changes.map(({ reason }) => reason))
  assert.ok(decisions.every(({ about, choice }) => about && choice) && /계획에서 뺌/.test(decisions[1].choice))
  assert.deepEqual(record.features.map(({ id, title, state }) => [id, title, state]), [['f1', 'F1', 'landed'], ['f4', 'F4', 'dropped'], ['f3', 'F3', 'planned'], ['f2', 'Calm', 'planned'], ['f5', 'New', 'planned'], ['f6', 'Again', 'planned']])
  assert.deepEqual([record.features[5].revises, record.product, record.plan.purpose], ['f1', { name: 'Tea Timer', purpose: 'Calm tea' }, 'Calm tea'])
  assert.deepEqual(record.proposals[0].plan, approved)
  assert.equal((await p.next()).id, 'f3')
})

test('five features are ahead at most, and no count of begun ones refuses one', async (t) => {
  const p = await project(t, THREE, 168)
  await p.build(5)
  const fresh = (count) => Array.from({ length: count }, (_, index) => ({ feature: '', title: `N${index}`, want: 'want', reason: 'better' }))
  const ahead = async () => (await p.read()).features.filter(({ state }) => state === 'planned').map(({ id, title, want }) => ({ feature: id, title, want }))
  let id = await p.look()
  await p.no('ahead', 'reshape', { id, features: [...await ahead(), ...fresh(2)] })
  await p.ok('reshape', { id, features: [...await ahead(), ...fresh(1)] })
  for (let begun = 2; begun <= 12; begun++) {
    id = await p.look()
    await p.ok('reshape', { id, features: [...await ahead(), ...fresh(1)] })
  }
  id = await p.look()
  const { state } = await p.ok('reshape', { id, features: [], dropped: (await ahead()).map(({ feature }) => ({ feature, reason: 'enough' })) })
  assert.deepEqual([state, await p.step()], ['checking', 'final-review'])
})

test('the building ends only where most of those who judged say that the product reaches the bar', async (t) => {
  // said: what each participant says. null: it is skipped. undefined: a message from before `ready`.
  const judged = async (said, count = 2) => {
    const p = await project(t)
    await p.build(count)
    await p.land()
    const { id } = await p.next()
    await p.ok('look', { id, tried: passedLook })
    for (const [index, ready] of said.entries()) {
      const participant = `p${index + 1}`, words = { id, participant, line: 'line', text: 'text' }
      if (ready === null) await p.ok('skip', { participant })
      else await p.ok('look-words', { ...words, ...(ready === undefined ? {} : { ready, gap: 'no way back ' }) })
    }
    const dropped = count > 1 ? [{ feature: 'f2', reason: 'enough' }] : []
    return { p, end: { id, features: [], dropped } }
  }
  for (const said of [[false, false, false], [true, false, false], [true, false, null], [false, undefined, undefined]]) {
    const { p, end } = await judged(said)
    await p.no('bar', 'reshape', end)
  }
  for (const said of [[true, true, false], [true, null, null], [undefined, undefined, undefined], [null, null, null]]) {
    const { p, end } = await judged(said)
    assert.equal((await p.ok('reshape', end)).state, 'checking', String(said))
  }
  const { p, end: { id } } = await judged([true, false])
  assert.deepEqual((await p.read()).looks[0].words.map(({ ready, gap }) => [ready, gap]), [[true, ''], [false, 'no way back']])
  await p.no('value', 'look-words', { id, participant: 'p3', line: 'line', text: 'text', ready: false, gap: ' ' })
  await p.no('value', 'look-words', { id, participant: 'p3', line: 'line', text: 'text', ready: false })
  // A look that fails twice leaves what is planned, and with nothing planned the review follows.
  for (const [count, step] of [[2, 'feature'], [1, 'final-review']]) {
    const refused = await judged([false, false, false], count)
    await refused.p.no('bar', 'reshape', refused.end)
    for (let time = 0; time < OMAKASE.lookFailures; time++) await refused.p.ok('look-failed', { id: refused.end.id })
    assert.equal(await refused.p.step(), step)
  }
})

test('in the last part of the period no look begins, one that has begun is finished, and an older record gets none for what had landed', async (t) => {
  const last = START + 72 * HOUR * (1 - OMAKASE.lastPart), p = await project(t)
  await p.build(2)
  const id = await p.look()
  p.clock.at = last
  assert.equal(await p.step(), 'reshape')
  await p.ok('reshape', { id, features: [{ feature: 'f2', title: 'F2', want: 'want' }] })
  assert.equal(await p.step(), 'final-review')
  const late = await project(t)
  await late.build(1)
  await late.land()
  assert.equal(await late.step(), 'look')
  late.clock.at = last
  assert.equal(await late.step(), 'final-review')
  const older = await project(t)
  await older.build(3)
  await older.land()
  const { looks, ...stored } = JSON.parse(await readFile(older.file, 'utf8'))
  await writeFile(older.file, JSON.stringify(stored))
  assert.deepEqual([looks, (await older.next()).id], [[], 'f2'])
  await older.land()
  assert.deepEqual(await older.next(), { state: 'building', step: 'look', id: 'l1', feature: 'f2' })
})

test('a finding that blocks after two repairs and a third failed publishing end the work, and an error does', async (t) => {
  const p = await project(t), reviewed = async (from, findings) => { await from.each('final-review', findings) }
  await p.build(1)
  await p.feature('landed')
  for (let repair = 0; repair < OMAKASE.repairs; repair++) { await reviewed(p, blocks); await p.ok('repair') }
  await reviewed(p, blocks)
  assert.equal((await p.read()).end.reason, 'blocked')
  const other = await project(t)
  await other.build(1)
  await other.feature('landed')
  await reviewed(other, passed)
  for (let failure = 0; failure < OMAKASE.publishFailures; failure++) await other.ok('publish', { ok: false, reason: 'no answer' })
  assert.equal((await other.read()).end.reason, 'publish')
  assert.equal((await (await project(t)).ok('error', { detail: 'broken' })).end.reason, 'error')
})

test('a publishing that ran when the work was stopped or the period passed still counts', async (t) => {
  for (const halt of [(p) => p.ok('stop'), (p) => { p.clock.at = START + 73 * HOUR }]) {
    const p = await project(t)
    await p.build(1)
    await p.feature('landed')
    await p.each('final-review', passed)
    await halt(p)
    assert.equal((await p.ok('publish', { ok: true, commit: 'abc' })).end.deployed, true)
    await p.no('state', 'publish', { ok: true, commit: 'def' })
  }
})

// ---- The command

const REPORT = Object.fromEntries(OMAKASE_REPORT.map((key) => [key, { line: `${key} line`, detail: `${key} detail` }]))

test('the report of an end is begun once and kept with that end alone', async (t) => {
  const p = await project(t)
  await p.build(1)
  await p.no('state', 'begin-report')
  await p.feature('landed')
  await p.each('final-review', passed)
  await p.ok('publish', { ok: true, commit: 'c1' })
  const { changedAt } = await p.read(), begun = await p.ok('begin-report'), of = ({ id, cycle, end }, report = REPORT) => ({ id, cycle, end, report })
  // The owner sees no change by the beginning, and nobody begins it again.
  assert.deepEqual([begun.changedAt, begun.end.reportDue, (await p.read()).end], [changedAt, undefined, begun.end])
  await p.no('recorded', 'begin-report')
  for (const report of [null, { ...REPORT, why: undefined }, { ...REPORT, why: { line: 'x', detail: ' ' } }, { ...REPORT, why: { line: 'a\nb', detail: 'x' } }]) await p.no('value', 'report', of(begun, report))
  for (const other of [{ id: 'other' }, { cycle: 2 }, { end: { ...begun.end, at: new Date(START + 1).toISOString() } }]) await p.no('not-next', 'report', { ...of(begun), ...other })
  // A message of the owner leaves it wanted.
  await p.ok('advice', { text: 'Thanks' })
  assert.deepEqual((await p.ok('report', of(begun))).end, { ...begun.end, report: REPORT })
  await p.no('recorded', 'report', of(begun))

  // A further cycle starts without one, and the late one of the cycle before counts nowhere.
  assert.equal((await p.ok('more', { hours: 24, text: 'More' })).end, null)
  await p.no('state', 'report', of(begun))
  await p.ok('error', { detail: 'broken' })
  await p.no('not-next', 'report', of(begun))
  const second = await p.ok('begin-report')
  await p.ok('take')
  await p.no('state', 'report', of(second))
})

test('no report is due without a settled product or time that is left', async (t) => {
  const early = await project(t)
  for (const _ of ROUND_ORDER) await early.say()
  await early.ok('plan', plan(1))
  await early.ok('error', {})
  await early.no('recorded', 'begin-report')
  const late = await project(t)
  await late.build(1)
  late.clock.at = START + 72 * HOUR
  assert.equal((await late.read()).end.reason, 'period')
  await late.no('recorded', 'begin-report')
  // The end came in time, and the period passed before the report did.
  const slow = await project(t)
  await slow.build(1)
  await slow.ok('error', {})
  const { id, cycle, end } = await slow.ok('begin-report')
  slow.clock.at = START + 72 * HOUR
  await slow.no('not-next', 'report', { id, cycle, end, report: REPORT })
})

test('the command starts on the tools that can run and gives the state without a screen', async (t) => {
  const { root } = await fixture(t, 0)
  const deps = { now: () => START, env: {}, catalog: async (policy) => buildCatalog({ claude: TOOLS.claude }, policy.tools), ranking: async () => null }
  const run = (step, options) => vibeOmakase({ step, targetRoot: root, ...options }, deps)
  assert.deepEqual((await run('status')).record, null)
  assert.equal((await run('stop')).reason, 'no-record')
  assert.equal((await run('start', { hours: '5' })).reason, 'value')
  const begun = await run('start', { hours: '24', direction: 'something calm' })
  assert.deepEqual([begun.ok, begun.next.step, begun.record.participants.length, begun.record.direction], [true, 'message', 3, 'something calm'])
  assert.equal((await run('start', { hours: '24' })).reason, 'exists')
  assert.equal((await run('stop')).record.state, 'resting')
  assert.deepEqual((await run('next')).next, { state: 'resting', step: 'none' })
  await assert.rejects(run('next', { text: 'x' }), /--text/)
  await assert.rejects(run('fly'), /vibe omakase start\|status/)
})

test('a session of delegated work neither approves nor turns down', async (t) => {
  const p = await project(t)
  await p.discuss()
  await p.propose()
  const run = (step, options, env = {}) => vibeOmakase({ step, ...options }, { now: p.now, env, session: async () => ({ root: p.runtime, runtime: p.runtime, settings: { settings: [] } }) })
  for (const env of [{ GUSTA_CHAT_TASK: 'T001' }, { GUSTA_VIBE_UNIT: '1' }]) {
    for (const [step, options] of [['approve', { version: '1' }], ['another', {}]]) assert.equal((await run(step, options, env)).reason, 'owner')
  }
  assert.equal((await run('talk', { text: 'Why?' })).next.step, 'answer-owner')
  assert.equal((await run('approve', { version: 'x' })).reason, 'value')
  assert.equal((await run('another', { text: 'Music' })).record.proposals[0].turnedDown.text, 'Music')
})

test('the command line takes every step of vibe omakase and the start of a proposal of it', async (t) => {
  const { root } = await fixture(t, 0), printed = []
  const { exitCode } = process
  t.after(() => { process.exitCode = exitCode })
  const run = async (...args) => {
    const write = t.mock.method(process.stdout, 'write', (text) => { printed.push(String(text)); return true })
    try { await runVibeCLI([...args, '--target', root]) } finally { write.mock.restore() }
    return JSON.parse(printed.pop())
  }
  assert.deepEqual([(await run('omakase', 'status')).record, (await run('omakase', 'stop')).reason], [null, 'no-record'])
  await plannedOmakase(path.join(root, '.git/gusta/v1'), Date.now, { language: 'en' })
  assert.equal((await run('omakase', 'start', '--hours', '24', '--direction', 'calm', '--started', new Date().toISOString())).reason, 'exists')
  assert.equal((await run('omakase', 'status', '--json')).next.step, 'foundation')
  assert.equal((await run('omakase', 'advice', '--text', 'Keep it small')).record.advice[0].text, 'Keep it small')
  assert.equal((await run('omakase', 'next')).next.step, 'foundation')
  assert.equal((await run('omakase', 'stop')).record.state, 'resting')
  assert.equal((await run('omakase', 'language', '--language', 'ko')).record.language, 'ko')
  assert.equal((await run('omakase', 'go-on')).record.state, 'building')
  assert.equal((await run('yammy', 'run-start', '--omakase', 'f1')).reason, 'not-due')
  const begun = await run('yammy', 'run-start', '--omakase', 'foundation', '--conversation', '11111111-1111-4111-8111-111111111111')
  assert.deepEqual([begun.ok, begun.run.omakase], [true, 'foundation'])
  await run('yammy', 'run-finish', '--id', begun.run.id, '--state', 'complete', '--title', 'Foundation')
  for (const step of [['status', '--json'], ['next']]) assert.equal((await run('omakase', ...step)).next.step, 'design')
  assert.equal((await run('omakase', 'more', '--hours', '24', '--text', 'More')).reason, 'state')
  assert.equal((await run('omakase', 'away')).reason, 'state')
  for (const step of [['talk', '--text', 'Why?'], ['approve', '--version', '1'], ['another', '--text', 'Music']]) assert.equal((await run('omakase', ...step)).reason, 'state')
  assert.equal((await run('omakase', 'status', '--json')).record.proposals[0].version, 1)
  assert.equal((await run('omakase', 'take')).record.state, 'taken')
  assert.match((await run('yammy', 'status', '--omakase', 'f1')).error, /--omakase/)
  assert.match(commandHelp('omakase'), /vibe omakase start[^]*vibe omakase more/)
  assert.match(commandHelp('yammy'), /run-start --omakase/)
})
