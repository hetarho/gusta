import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { changeOmakase, nextOmakase, omakaseFile, planObjector, readOmakase, tally, vibeOmakase } from '../src/omakase.mjs'
import { answers, known, measured, objection, PARTICIPANTS, passTrial, questions } from './helpers/omakase-record.mjs'

const idea = { name: 'A', who: 'People in a hurry', instead: 'Manual entry', better: 'Fewer steps', known }
const departure = { what: 'One screen', why: 'Faster', better: 'No setup' }
const plan = { name: 'A', purpose: 'Save time', features: [{ title: 'Start', want: 'Begin immediately' }], questions, departure }
const change = { action: 'change', missed: 'Too slow', change: 'Cache in memory', plan: { ...plan, purpose: 'Start instantly' } }
const yes = [true, true]

async function project(t) {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'gusta-trial-'))
  t.after(() => rm(runtime, { recursive: true, force: true }))
  const clock = { at: Date.UTC(2026, 0, 1) }, now = () => clock.at
  const read = () => readOmakase(runtime, { now }), next = async () => nextOmakase(await read(), now())
  const ok = async (step, input) => {
    const result = await changeOmakase(runtime, step, input, { now })
    assert.equal(result.ok, true, `${step}: ${result.reason}`)
    return result.record
  }
  const refused = async (step, input) => {
    const before = await read()
    assert.equal((await changeOmakase(runtime, step, input, { now })).ok, false, step)
    assert.deepEqual(await read(), before)
  }
  const discuss = async () => {
    while ((await next()).step === 'message') {
      const { round, discussion, missing: [participant] } = await next()
      const ids = (await read()).messages.filter((m) => m.discussion === discussion).flatMap((m) => m.ideas.map((i) => i.id))
      await ok('message', { participant, discussion, round, text: 'Reason', line: 'Idea', ideas: [idea],
        revisions: [{ ...idea, idea: ids[0], known: [] }], ranking: [ids[1], ids[2], ids[0]] })
    }
  }
  const review = async (input = plan) => {
    await ok('plan', input)
    const objector = planObjector(await read())
    for (const participant of (await next()).missing) {
      await ok('plan-review', { participant, findings: participant === objector ? [objection] : [] })
    }
    return ok('settle-plan', { answers })
  }
  const run = async (results = questions.map((_, index) => measured(index))) => {
    const { id } = await next()
    await ok('trial', { id, state: 'working' })
    return ok('trial', results ? { id, state: 'done', branch: `trial/${id}`, commit: 'abc', results } : { id, state: 'left', reason: 'No result' })
  }
  const judge = async (...votes) => {
    const { id, missing } = await next()
    for (const [i, participant] of missing.entries()) {
      if (votes[i]) await ok('trial-review', { participant, id, holds: votes[i], text: 'Checked' })
      else await ok('skip', { participant })
    }
    return (await next()).passed
  }
  await ok('start', { hours: 24, participants: [...PARTICIPANTS, { tool: 'agy' }] })
  return { read, next, ok, refused, discuss, review, run, judge, clock, now, runtime }
}

test('ideas need both cases, plans need bounded questions and the designated objection needs its numbered answer', async (t) => {
  const p = await project(t)
  for (const cases of [undefined, known.slice(1), known.slice(0, 1), [known[0], { ...known[1], why: ' ' }]]) {
    await p.refused('message', { participant: 'p1', round: 1, text: 'A', line: 'A', ideas: [{ ...idea, known: cases }] })
  }
  await p.discuss()
  const record = await p.read()
  assert.deepEqual(tally(record.messages, record.orchestrator).ideas[0].known, known)
  assert.equal(record.winner, 'i2')
  assert.equal(planObjector(record), 'p3')
  for (const list of [undefined, questions.slice(1), [...questions, ...questions],
    ...[{ question: '' }, { trial: 'x\ny' }, { mark: 'm'.repeat(301) }, { by: 'guess' }].map((bad) => [{ ...questions[0], ...bad }, questions[1]])]) {
    await p.refused('plan', { ...plan, questions: list })
  }
  await p.ok('plan', plan)
  await p.ok('plan-review', { participant: 'p2', findings: [{ text: 'Other' }] })
  await p.refused('plan-review', { participant: 'p3', findings: [] })
  await p.ok('plan-review', { participant: 'p3', findings: [objection] })
  await p.refused('settle-plan', { answers })
  await p.refused('settle-plan', { answers: [{ finding: '2', answer: ' ' }] })
  await p.ok('settle-plan', { answers: [{ ...answers[0], finding: '2' }] })
  assert.deepEqual(await p.next(), { state: 'planning', step: 'trial', id: 't1' })
})

test('measurement and a strict majority are both necessary, with one retry, then the next ranked idea and its own review', async (t) => {
  const p = await project(t)
  await p.discuss()
  await p.review()
  await p.run([{ ...measured(0), met: false }, measured(1)])
  assert.deepEqual(await p.next(), { state: 'planning', step: 'trial-review', id: 't1', missing: ['p2', 'p3'] })
  await p.refused('trial-review', { id: 't1', participant: 'p2', holds: [true], text: 'Yes' })
  assert.deepEqual(await p.judge(yes, [true, false]), [false, false])
  await p.refused('settle-trial', { action: 'propose' })
  for (const patch of [{ features: [...plan.features, ...plan.features] }, { questions: [...questions].reverse() },
    { questions: [{ ...questions[0], mark: 'Any' }, questions[1]] }]) {
    await p.refused('settle-trial', { ...change, plan: { ...plan, ...patch } })
  }
  await p.refused('settle-trial', { ...change, missed: '' })
  await p.ok('settle-trial', change)
  assert.equal((await p.next()).step, 'trial')
  await p.run(null)
  assert.deepEqual(await p.judge(yes, yes), [false, false])
  await p.refused('settle-trial', change)
  const second = await p.ok('settle-trial', { action: 'drop' })
  assert.deepEqual([second.winner, second.plan, second.trials[1].results.map((r) => r.met)], ['i3', null, [null, null]])
  await p.review()
  await p.run()
  assert.deepEqual(await p.judge(), [false, false])
  const end = await p.ok('settle-trial', { action: 'drop' })
  assert.deepEqual([end.state, end.end.reason, end.proposals.length], ['asking', 'trials', 0])
  assert.deepEqual(end.trials.map(({ idea, attempt, outcome }) => [idea, attempt, outcome]),
    [['i2', 1, 'changed'], ['i2', 2, 'dropped'], ['i3', 1, 'dropped']])
  assert.equal(end.trials[0].change, change.change)
})

test('a single speaker can pass a trial and the proposal keeps its evidence across changes and another discussion', async (t) => {
  const p = await project(t)
  await p.discuss()
  await p.review()
  await p.run()
  assert.deepEqual(await p.judge(yes), yes)
  const { proposals: [first] } = await p.ok('settle-trial', { action: 'propose' })
  assert.deepEqual(first.objection, { text: objection.text, answer: answers[0].answer })
  assert.deepEqual(first.departure, departure)
  assert.deepEqual(first.questions, questions)
  assert.deepEqual(first.results, [measured(0), measured(1)])
  for (const changesTried of [true, false]) {
    const { talk } = await p.ok('talk', { text: 'Change' })
    const revised = await p.ok('answer-owner', { text: 'Done', answered: [talk.at(-1).id], changesTried,
      changes: [{ part: 'core', kind: 'changed', text: 'Faster' }], plan: { ...first.plan, questions: [], departure: null, objection: null, results: [] } })
    const last = revised.proposals.at(-1)
    for (const key of ['questions', 'results', 'objection', 'departure']) assert.deepEqual(last[key], first[key])
    assert.equal(last.beforeCore, true)
    assert.equal(revised.proposals[0].beforeCore, false)
  }
  const status = await vibeOmakase({ step: 'status' }, { now: p.now, session: async () => p })
  assert.ok(JSON.stringify(status).indexOf('"results"') < JSON.stringify(status).indexOf('"plan"'))
  await p.ok('another')
  await p.discuss()
  const again = await p.review()
  assert.deepEqual([again.trials.at(-1).attempt, again.trials.at(-1).discussion], [1, 2])
})

test('Stop, limits and a new reader keep one attempt, bad results write nothing and the original deadline wins', async (t) => {
  const p = await project(t)
  await p.discuss()
  await p.review()
  const working = { id: 't1', state: 'working' }
  const { deadline } = await p.ok('trial', working)
  await p.ok('stop')
  await p.ok('go-on')
  await p.ok('wait', { until: deadline })
  assert.equal((await p.next()).step, 'wait')
  await p.ok('wait')
  await p.ok('trial', working)
  for (const bad of [{ question: 1 }, { value: 'x'.repeat(121) }, { met: 1 }, { how: 'a\nb' }, { limits: 'x'.repeat(301) }]) {
    await p.refused('trial', { id: 't1', state: 'done', branch: 'trial/t1', commit: 'abc', results: [{ ...measured(0), ...bad }, measured(1)] })
  }
  await p.run()
  await p.ok('replace', { participant: 'p2', by: { tool: 'other' } })
  assert.deepEqual((await p.next()).missing, ['p3', 'p4'])
  p.clock.at = Date.parse(deadline)
  const ended = await p.read()
  assert.deepEqual([ended.end.reason, ended.trials.length, ended.trials[0].results.length], ['period', 1, 2])
})

test('more tries just new and missed marks, matching earlier results by question across a reorder', async (t) => {
  const p = await project(t)
  await p.discuss()
  await passTrial(p.ok, await p.review())
  await p.ok('approve', { version: 1 })
  const ended = await p.ok('error')
  ended.looks.push({ feature: 'f1', tried: { results: [{ question: 0, met: false }, { question: 1, met: true }] } })
  await writeFile(omakaseFile(p.runtime), JSON.stringify(ended))
  await p.ok('more', { hours: 24, text: 'Again' })
  const later = await p.review({ ...plan, questions: [questions[1], questions[0], { ...questions[0], question: 'Easy?' }] })
  assert.deepEqual(later.trials.at(-1).questions, [1, 2])
  const proposal = (await passTrial(p.ok, later)).proposals.at(-1)
  assert.deepEqual(proposal.results.map((r) => r.question), [0, 1, 2])
  assert.equal(proposal.results[0].met, true)
  await p.ok('approve', { version: 2 })
  await p.ok('error')
  await p.ok('more', { hours: 24, text: 'Again' })
  assert.equal((await p.review(proposal.plan)).state, 'proposing')
})

test('a waiting proposal from before trials goes on without them', async (t) => {
  const p = await project(t)
  await p.discuss()
  const old = await passTrial(p.ok, await p.review())
  delete old.trials
  delete old.plan.questions
  delete old.proposals[0].questions
  await writeFile(omakaseFile(p.runtime), JSON.stringify(old))
  await p.ok('approve', { version: 1 })
  await p.ok('error')
  await p.ok('more', { hours: 24, text: 'Again' })
  const next = await p.review({ ...plan, questions: undefined })
  assert.equal(next.state, 'proposing')
  assert.equal(next.trials, undefined)
})
