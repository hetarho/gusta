import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { builtFoundation, known, measured, questions, skipLook } from './helpers/omakase-record.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { executeAgentAdapter, providerArguments, providerEnvironment, validateAgentResult } from '../src/agent-adapter.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { SkillPackageError } from '../src/errors.mjs'
import { changeOmakase, completeReport, readOmakase, REVISION, ROUND_ORDER, tally, VOTE } from '../src/omakase.mjs'
import { reportPrompt } from '../src/omakase-report.mjs'
import { OMAKASE_GOAL } from '../src/omakase-talk.mjs'
import { orchestratorPrompt } from '../src/yammy-planner.mjs'
import { recordLimit } from '../src/provider-limits.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { vibeOmakase } from '../src/vibe.mjs'

const HOUR = 3600000, START = Date.parse('2030-01-01T00:00:00Z')
const tool = (...models) => ({ installed: true, loggedIn: true, models: models.map((model) => ({ model, efforts: ['medium', 'high'] })) })
const TOOLS = { claude: tool('opus'), codex: tool('gpt-sol'), agy: tool('neon') }
const limit = (tool, resetAt = null) => Object.assign(new SkillPackageError('limit'), { failure: { kind: 'usage-limit', tool, resetAt } })
const unreadable = () => Object.assign(new SkillPackageError('no JSON'), { format: true })
const plan = (count, more = {}) => ({ name: 'Tea Timer', purpose: 'Times tea', who: 'tea drinkers', instead: 'a watch', better: 'no guessing', without: ['sync'], vision: ['People forget their tea.'], answers: [], questions, departure: null,
  features: Array.from({ length: count }, (_, index) => ({ title: `F${index + 1}`, want: 'want' })), ...more })

const ideaCase = { known, purpose: 'p', who: 'a cook timing tea', instead: 'a clock', better: 'hands free', why: 'w' }
const ideaOf = (tool) => ({ name: `idea-of-${tool}`, ...ideaCase })
const message = (fields) => ({ line: 'l', text: 't', withdraw: [], objections: [], ideas: [], revisions: [], ranking: [], rejections: [], ...fields })

// The answer that leaves the rest of the plan of a reshape prompt as it is.
const rows = (prompt, title) => prompt.split(`## ${title}\n`)[1].split('\n\n')[0].split('\n').filter((line) => line.startsWith('- {')).map((line) => JSON.parse(line.slice(2)))
function kept(prompt) {
  const [{ purpose, vision, without }] = rows(prompt, 'The product as planned now')
  return { features: rows(prompt, 'The features').filter(({ state }) => state === 'planned').map(({ id, title, want }) => ({ feature: id, title, want, revises: '', reason: '' })), dropped: [], order: '', purpose, vision, without, concept: '' }
}
// Lands the feature `id`, with the look after it skipped so that the next step is due.
async function land(p, id) {
  for (const state of ['working', 'landed']) await p.change('feature', { id, state })
  await skipLook(p.change, `l${id.slice(1)}`)
}

// A project in its discussion with stubbed sessions. `reply({ tool, role, prompt })` may give or throw the answer of a
// session, else each one says something that fits its step. calls: what each session was started with.
async function project(t, { tools = TOOLS, isolate = async () => [], direction = null, saved = 'ko', display = 'en', reply = () => undefined } = {}) {
  const { root } = await fixture(t, 0), names = Object.keys(tools)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'push=false', `agents=${names.join(',')}`] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const runtime = path.join(root, '.git/gusta/v1'), clock = { at: START }, now = () => clock.at, calls = [], p = { root, runtime, clock, calls, reply }
  const usual = ({ tool, role, prompt }) => role === 'omakase-plan' ? plan(3, { answers: ['1', '2'].map((finding) => ({ finding, answer: 'changed' })) })
    : role === 'omakase-review' ? { findings: [{ text: `note of ${tool}`, blocking: false, objection: prompt.includes('Argue why the product will fail') }] }
    : role === 'omakase-verdict' ? { holds: [true, true], text: 'Both met' }
    : role === 'omakase-settle-trial' ? { action: 'propose', missed: '', change: '', plan: null }
      : role === 'omakase-look' ? { line: `sight of ${tool}`, text: 'I would change little.', ready: true, gap: '' } : role === 'omakase-reshape' ? kept(prompt)
      : message({ line: `line of ${tool}`, ideas: /round of ideas/.test(prompt) ? [ideaOf(tool)] : [],
        ranking: /This is the vote/.test(prompt) ? prompt.match(/the best first: (.*)\./)[1].split(', ') : [] })
  const deps = { now, env: {}, catalog: async (policy) => buildCatalog(tools, policy.tools), ranking: async () => null, isolate, language: async () => display, flags: async () => [],
    inspect: async () => ({ providers: names.map((provider) => ({ provider, compatible: true })) }),
    taste: async () => ({ vision: [], project: [], global: [{ key: 'design/calm', principle: 'Keep lists still.' }] }),
    execute: async ({ provider, model, job }) => {
      const call = { tool: provider, model, role: job.role, prompt: job.prompt, timeoutMs: job.timeoutMs }
      calls.push(call)
      return await p.reply(call) ?? usual(call)
    } }
  p.run = (step, options) => vibeOmakase({ step, targetRoot: root, ...options }, deps)
  p.read = () => readOmakase(runtime, { now })
  p.change = (step, input) => changeOmakase(runtime, step, input, { now })
  // The sessions of one `next`, and its answer.
  // Every session that decides or judges opens with the goal, before the limits.
  p.next = async () => {
    calls.length = 0
    const result = await p.run('next')
    for (const { role, prompt } of calls) {
      if (role === 'omakase-report') continue
      assert.ok(prompt.startsWith(`${OMAKASE_GOAL}\n\n`), role)
      assert.ok(prompt.indexOf('## Limits that nothing lifts') > OMAKASE_GOAL.length, role)
    }
    return result
  }
  assert.equal((await p.run('start', { hours: '72', language: saved, ...(direction ? { direction } : {}) })).ok, true)
  return p
}
// The language that each session was told to write in.
const tongues = (p) => p.calls.map(({ prompt }) => prompt.match(/in (Korean|English)(?:, for people who do not program)?,? whatever language/)[1])
const asked = (p) => p.calls.map(({ tool }) => tool).sort()

test('the round of ideas shows nobody the ideas of the others, and the later rounds hold every message before them', async (t) => {
  const p = await project(t, { direction: 'something calm' })
  const first = await p.next()
  assert.deepEqual([first.did.step, first.did.round, first.next.round, asked(p)], ['message', 1, 2, ['agy', 'claude', 'codex']])
  for (const { prompt, role, timeoutMs } of p.calls) {
    assert.deepEqual([role, timeoutMs, /idea-of|line of/.test(prompt)], ['omakase-talk', 15 * 60000, false])
    for (const part of ['"something calm"', 'design/calm: Keep lists still.', 'production quality', 'find it worth paying for', 'no value entered by the owner', 'one process', '$PORT', 'No database and no other service runs beside it', 'a database file included', 'DATA_DIR', 'accounts of its own', 'a stand-in that works without the service', 'in Korean',
      'first version of a very large product are equally welcome', 'No idea falls for its size',
      'particular person and situation', 'what they use now', 'what improves', 'to-do list', 'notepad', 'timer', 'habit tracker', 'clear difference', 'succeeded', 'failed', 'memory alone', 'uncertain facts', 'serves their aim better']) assert.ok(prompt.includes(part), part)
    assert.doesNotMatch(prompt, /`needs`|personal data of users|account at an outside service/)
  }
  assert.deepEqual(first.record.messages[0].ideas[0].known, known)
  await p.next()
  for (const { prompt } of p.calls) for (const name of ['claude', 'codex', 'agy']) assert.ok(prompt.includes(`idea-of-${name}`) && prompt.includes(`line of ${name}`))
  assert.match(p.calls[0].prompt, /every idea.*really switch/)
  const ids = Object.fromEntries(first.record.messages.map(({ ideas }) => [ideas[0].name, ideas[0].id]))
  p.reply = ({ tool }) => message({ revisions: [{ ...ideaCase, idea: ids[`idea-of-${tool}`], better: 'updated benefit' }] })
  const third = await p.next()
  assert.deepEqual([third.did.round, third.next.round], [REVISION, VOTE])
  for (const { prompt } of p.calls) {
    assert.equal(prompt.match(/"round":[12]/g).length, 6)
    assert.match(prompt, /objections.*improve your own.*borrow parts.*no new idea.*keep each name/)
    assert.match(prompt, /withdraw your own/)
    assert.doesNotMatch(prompt, /`needs`/)
  }
  p.reply = () => undefined
  const vote = await p.next()
  for (const { prompt } of p.calls) {
    assert.equal(prompt.match(/"revisions":.*updated benefit/g).length, 3)
    assert.match(prompt, /owner's taste.*by the bar.*departures.*miss it.*Neither time nor size/)
    assert.match(prompt, /would not miss.*`reason` `common`/)
    assert.doesNotMatch(prompt, /`late`/)
  }
  assert.deepEqual([vote.record.state, vote.next.step, vote.record.messages.length], ['planning', 'plan', 12])
  await p.next()
  const winner = p.calls[0].prompt.split('## The idea that won')[1].split('## The discussion')[0]
  assert.match(winner, /"who":"a cook timing tea".*"instead":"a clock".*"better":"updated benefit"/)
})

test('a step called again asks nobody whose message is recorded, and the first message is kept as it arrives', async (t) => {
  const p = await project(t)
  let seen
  p.reply = async ({ tool }) => {
    if (tool !== 'agy') return undefined
    // The other two are recorded while this one still writes.
    while ((await p.read()).messages.length < 2) await new Promise((resolve) => setTimeout(resolve, 5))
    seen = (await p.read()).messages.length
    // The owner stops the work: what this one says is not taken.
    await p.change('stop')
    return undefined
  }
  await p.next()
  assert.deepEqual([seen, (await p.read()).messages.length, (await p.read()).state], [2, 2, 'resting'])
  await p.change('go-on')
  p.reply = () => undefined
  assert.equal((await p.next()).next.round, 2)
  assert.deepEqual(asked(p), ['agy'])
})

test('the sentence for the stage and the reason of a withdrawal are cut, and only its author withdraws an idea', async (t) => {
  const p = await project(t)
  await p.next()
  const ids = Object.fromEntries((await p.read()).messages.map(({ participant, ideas }) => [participant, ideas[0].id]))
  p.reply = ({ tool }) => ({ line: 'x'.repeat(200), text: 'text', ideas: [], objections: [], ranking: [], withdraw: tool === 'claude' ? Object.values(ids).map((idea) => ({ idea, reason: 'y'.repeat(200) })) : [] })
  await p.next()
  const record = await p.read(), message = record.messages.find(({ round, participant }) => round === 2 && participant === 'p1')
  assert.deepEqual([message.line.length, message.withdraw], [90, [{ idea: ids.p1, reason: 'y'.repeat(60) }]])
  p.reply = () => undefined
  await p.next()
  await p.next()
  assert.ok(p.calls.every(({ prompt }) => !prompt.match(/the best first: (.*)\./)[1].split(', ').includes(ids.p1)))
})

test('a participant at a limit gives its seat to the next route that can run', async (t) => {
  const p = await project(t, { tools: { claude: tool('opus', 'sonnet'), codex: tool('gpt-sol') } })
  p.reply = ({ tool }) => { if (tool === 'codex') throw limit('codex', new Date(START + HOUR).toISOString()) }
  const { record, next } = await p.next()
  assert.deepEqual(p.calls.map(({ tool, model }) => `${tool}/${model}`).sort(), ['claude/opus', 'claude/sonnet', 'codex/gpt-sol'])
  assert.deepEqual(record.participants.map(({ id, tool, model, seat, out }) => [id, tool, model, seat, Boolean(out)]), [['p1', 'claude', 'opus', 1, false], ['p2', 'codex', 'gpt-sol', 2, true], ['p3', 'claude', 'sonnet', 2, false]])
  assert.deepEqual([next.round, next.missing], [2, ['p1', 'p3']])
})

test('a seat that nobody can take stays empty while two go on, and with fewer the discussion waits without a session', async (t) => {
  const p = await project(t), reset = new Date(START + 2 * HOUR).toISOString()
  p.reply = ({ tool }) => { if (tool === 'agy') throw limit('agy', new Date(START + 3 * HOUR).toISOString()) }
  assert.deepEqual((await p.next()).next, { state: 'discussing', step: 'message', discussion: 1, round: 2, missing: ['p1', 'p2'] })
  await recordLimit(p.runtime, { kind: 'usage-limit', tool: 'codex', resetAt: reset }, { now: START })
  const waits = await p.next()
  assert.deepEqual([asked(p), waits.next.step, waits.next.until], [['claude'], 'wait', reset])
  assert.equal(waits.record.waitUntil, reset)
  assert.equal((await p.next()).did, null)
  assert.deepEqual(asked(p), [])
  // It goes on by itself, and asks only the one that is missing.
  p.clock.at = Date.parse(reset)
  assert.equal((await p.next()).next.round, REVISION)
  assert.deepEqual(asked(p), ['codex'])
})

test('a session that cannot be kept to reading is not started', async (t) => {
  const p = await project(t, { isolate: async (tool) => tool === 'codex' ? null : [] })
  const { record } = await p.next()
  assert.deepEqual([asked(p), record.participants.filter(({ out }) => out).map(({ tool }) => tool)], [['agy', 'claude'], ['codex']])
  const alone = await project(t, { tools: { claude: TOOLS.claude, codex: TOOLS.codex }, isolate: async (tool) => tool === 'codex' ? null : [] })
  // No reset is known, so the usual guess stands.
  assert.equal((await alone.next()).next.until, new Date(START + HOUR / 2).toISOString())
  assert.deepEqual(asked(alone), ['claude'])
})

test('the round goes on without an answer that cannot be read while two others answered, else the next route is asked', async (t) => {
  const p = await project(t)
  p.reply = ({ tool }) => { if (tool === 'agy') throw unreadable() }
  assert.equal((await p.next()).next.round, 2)
  p.reply = () => undefined
  await p.next()
  assert.deepEqual(asked(p), ['agy', 'claude', 'codex'])
  const two = await project(t, { tools: { claude: tool('opus', 'sonnet'), codex: tool('gpt-sol') } })
  two.reply = ({ tool }) => { if (tool === 'codex') throw unreadable() }
  assert.deepEqual((await two.next()).record.participants.at(-1).model, 'sonnet')
  // With nobody left to ask the work ends at the error.
  const none = await project(t, { tools: { claude: TOOLS.claude, codex: TOOLS.codex } })
  none.reply = ({ tool }) => { if (tool === 'codex') throw unreadable() }
  assert.deepEqual([(await none.next()).record.end.reason, (await none.read()).end.detail], ['error', 'no JSON'])
})

test('an idea that wants payment or an account is taken and ranked, and a second discussion without an idea ends the work', async (t) => {
  const p = await project(t)
  p.reply = ({ tool }) => tool === 'claude' ? message({ ideas: [{ ...ideaOf(tool), purpose: 'a paid account', needs: ['payment', 'account'] }] }) : undefined
  await p.next()
  p.reply = () => undefined
  await p.next()
  await p.next()
  const { record } = await p.next()
  const wanting = record.messages.flatMap(({ ideas }) => ideas).find(({ name }) => name === 'idea-of-claude')
  assert.equal('needs' in wanting, false)
  assert.ok(p.calls.every(({ prompt }) => prompt.match(/the best first: (.*)\./)[1].includes(wanting.id)))

  const none = await project(t)
  const ids = () => none.read().then((record) => tally(record.messages, record.orchestrator).ideas.map(({ id }) => id))
  for (let discussion = 1; discussion <= 2; discussion++) {
    for (const round of ROUND_ORDER.slice(0, -1)) assert.equal((await none.next()).did.round, round)
    const all = await ids()
    none.reply = () => message({ ranking: all.slice(-3), rejections: all.map((idea) => ({ idea, reason: 'common' })) })
    await none.next()
    none.reply = () => undefined
  }
  assert.equal((await none.read()).end.reason, 'no-idea')
})

test('refusals name missing fields once, while a bad revision is silently dropped', async (t) => {
  const p = await project(t)
  p.reply = ({ tool, prompt }) => {
    if (tool === 'claude' && !prompt.includes('was refused')) return message({ ideas: [{ ...ideaOf(tool), better: ' ' }] })
  }
  const first = await p.next()
  const retry = () => {
    assert.deepEqual(asked(p), ['agy', 'claude', 'claude', 'codex'])
    return p.calls.find(({ prompt }) => prompt.includes('was refused')).prompt.split('was refused: ')[1]
  }
  assert.match(retry(), /name.*who.*instead.*better.*line.*text/)
  const idea = first.record.messages.find(({ participant }) => participant === 'p1').ideas[0].id
  p.reply = () => undefined
  await p.next()
  p.reply = ({ tool }) => tool === 'claude' ? message({ revisions: [{ ...ideaCase, idea, who: '' }] }) : undefined
  const revised = await p.next()
  assert.equal(p.calls.length, 3)
  assert.deepEqual(revised.record.messages.find((m) => m.round === REVISION && m.participant === 'p1').revisions, [])
  p.reply = ({ tool, prompt }) => {
    if (tool === 'claude' && !prompt.includes('was refused')) return message({ ranking: ['unknown'] })
  }
  await p.next()
  assert.match(retry(), /ranking.*ids/)
})

test('the next discussion explains only the participant’s own losses', async (t) => {
  const p = await project(t)
  const first = await p.next()
  const ids = Object.fromEntries(first.record.messages.map(({ participant, ideas }) => [participant, ideas[0].id]))
  p.reply = () => undefined
  await p.next()
  p.reply = ({ tool }) => tool === 'claude' ? message({ withdraw: [{ idea: ids.p1, reason: 'too similar' }] }) : undefined
  await p.next()
  p.reply = () => message({ ranking: [ids.p2], rejections: [ids.p2, ids.p3].map((idea) => ({ idea, reason: 'common' })) })
  assert.equal((await p.next()).next.discussion, 2)
  p.reply = () => undefined
  // A record from before stores what barred an idea and a rejection for its size: both are still told.
  const file = path.join(p.runtime, 'omakase.json'), stored = JSON.parse(await readFile(file, 'utf8'))
  stored.messages.flatMap(({ ideas }) => ideas).find(({ id }) => id === ids.p3).needs = ['payment']
  for (const { rejections } of stored.messages) for (const entry of rejections) if (entry.idea === ids.p2) entry.reason = 'late'
  await writeFile(file, JSON.stringify(stored))
  await p.next()
  const reasons = { claude: '"withdrawn":"too similar"', codex: '"rejected":"late"', agy: '"barred":["payment"]' }
  for (const { tool, prompt } of p.calls) {
    assert.deepEqual(prompt.match(/idea-of-\w+/g), [`idea-of-${tool}`])
    assert.ok(prompt.includes(reasons[tool]))
  }
})

const toPlan = async (p) => { for (const round of ROUND_ORDER) assert.equal((await p.next()).did.round, round) }

test('a plan of more than five features is refused and asked for once more, and the reviews settle it', async (t) => {
  const p = await project(t), counts = [6, 2]
  await toPlan(p)
  await p.run('advice', { text: 'larger type' })
  p.reply = ({ role }) => role === 'omakase-plan' ? plan(counts.shift()) : undefined
  const planned = await p.next()
  assert.deepEqual([asked(p), planned.next.step, planned.record.plan.features.length], [['claude', 'claude'], 'plan-review', 2])
  assert.match(p.calls[1].prompt, /Your last answer was refused: A plan has one to 5 features/)
  assert.ok(p.calls[0].prompt.includes('"larger type"') && p.calls[0].prompt.includes('idea-of-codex'))
  assert.match(p.calls[0].prompt, /plan the whole product and its first version[^]*`without`.*comes after the first version, named as such[^]*one to 5 features to begin with/)
  assert.ok(planned.record.advice[0].readAt)
  const prompt = p.calls[0].prompt
  assert.match(prompt, /successes.*failures.*2 or 3.*riskiest first[^]*return for past first use.*nearest measurable sign[^]*game:.*tool:.*Content:.*service:.*Other kinds/)
  assert.match(prompt, /repeatable.*fixed passing.*number or yes.no.*script.*sessions.*blind comparisons/)
  assert.match(prompt, /departure.*direction.*why.*better.*null/)
  p.reply = () => undefined
  assert.equal((await p.next()).next.step, 'settle-plan')
  assert.deepEqual([asked(p), p.calls[0].role], [['agy', 'codex'], 'omakase-review'])
  assert.match(p.calls[0].prompt, /finding blocks.*past the limits above.*below the bar.*not usable by itself.*first version that cannot be finished.*no reason to use it instead/)
  const objectors = p.calls.filter(({ prompt }) => prompt.includes('Argue why the product will fail'))
  assert.equal(objectors.length, 1)
  assert.match(objectors[0].prompt, /cause.*known case.*plan.*prove it wrong/)
  const settled = await p.next()
  assert.match(p.calls[0].prompt, /lacks a reason to switch.*change the plan/)
  assert.ok(p.calls[0].prompt.includes('note of codex') && !p.calls[0].prompt.includes('larger type'))
  assert.deepEqual([settled.record.product, settled.record.features.length, settled.record.plan.answers.length, settled.next.step], [null, 0, 2, 'trial'])
  assert.match(p.calls[0].prompt, /"objection":true[^]*evidence or a change/)
  assert.deepEqual(settled.record.plan.objection, { text: `note of ${objectors[0].tool}`, answer: 'changed' })
  await finishTrial(p)
  assert.deepEqual((await p.read()).proposals[0].changes, [])
  assert.equal((await p.run('approve', { version: '1' })).next.step, 'foundation')
  // The steps of the others are only named.
  assert.deepEqual([(await p.next()).did, p.calls.length], [null, 0])
})

async function measure(p, results = questions.map((_, i) => measured(i))) {
  const { id } = (await p.read()).trials.at(-1)
  assert.ok((await p.change('trial', { id, state: 'working' })).ok)
  assert.ok((await p.change('trial', { id, state: 'done', branch: `trial/${id}`, commit: 'abc', results })).ok)
}
async function finishTrial(p) {
  await measure(p)
  assert.equal((await p.next()).did.step, 'trial-review')
  assert.equal((await p.next()).did.step, 'settle-trial')
}
async function propose(p) {
  await toPlan(p)
  for (const step of ['plan', 'plan-review', 'settle-plan']) assert.equal((await p.next()).did.step, step)
  await finishTrial(p)
}
const proposal = (changes = {}) => {
  const { answers, questions, departure, ...parts } = plan(3, changes)
  return parts
}

test('more gives both planning sessions the approved questions and marks to keep verbatim', async (t) => {
  const p = await project(t)
  await propose(p)
  await p.change('approve', { version: 1 })
  await p.change('error')
  await p.change('more', { hours: 24, text: 'Again' })
  for (const step of ['plan', 'plan-review', 'settle-plan']) {
    assert.equal((await p.next()).did.step, step)
    if (step === 'plan-review') continue
    const { prompt } = p.calls[0]
    assert.ok(prompt.includes('## Previously approved questions'))
    assert.deepEqual(rows(prompt, 'Previously approved questions'), questions.map(({ question, mark }) => ({ question, mark })))
    assert.match(prompt, /copy .*question.*mark.*verbatim/i)
  }
  assert.equal((await p.read()).state, 'proposing')
})

test('a non-author objects and the trial waits for an answer even on retry', async (t) => {
  const p = await project(t)
  for (let i = 0; i < 3; i++) await p.next()
  const id = (await p.read()).messages.find(({ participant }) => participant === 'p2').ideas[0].id
  p.reply = () => message({ ranking: [id] })
  await p.next()
  p.reply = () => undefined
  await p.next()
  const review = await p.next()
  assert.equal(review.record.winner, id)
  assert.deepEqual(p.calls.filter(({ prompt }) => prompt.includes('Argue why')).map(({ tool }) => tool), ['agy'])
  const index = review.next.findings.findIndex(({ objection }) => objection)
  assert.ok(index >= 0)
  p.reply = () => plan(3, { answers: [{ finding: String(2 - index), answer: 'Changed' }] })
  const { record } = await p.next()
  assert.equal(record.trials.length, 0)
  assert.equal(record.proposals.length, 0)
  assert.match(p.calls[1].prompt, /was refused.*answer for every finding/)
})

test('the trial readers judge the branch and a miss permits one core change before dropping the idea', async (t) => {
  const p = await project(t)
  await toPlan(p)
  for (const step of ['plan', 'plan-review', 'settle-plan']) assert.equal((await p.next()).did.step, step)
  await measure(p, [measured(0), { ...measured(1), met: false, value: 'zero' }])
  const reviewed = await p.next()
  assert.deepEqual(asked(p), ['agy', 'codex'])
  for (const { role, prompt } of p.calls) {
    assert.equal(role, 'omakase-verdict')
    assert.match(prompt, /Fast\?.*Under ten seconds.*Two runs[^]*Worth returning\?.*Chosen twice.*zero[^]*trial\/t1.*git show abc.*[^]*one boolean.*per question/)
  }
  assert.deepEqual(reviewed.next.passed, [true, false])
  p.reply = () => ({ action: 'change', missed: 'No return', change: 'Shorten setup', plan: proposal({ better: 'Instant start' }) })
  const retry = await p.next()
  assert.deepEqual([asked(p), p.calls[0].role, retry.next.step], [['claude'], 'omakase-settle-trial', 'trial'])
  assert.match(p.calls[0].prompt, /"passed":true[^]*"passed":false[^]*Both met[^]*drop.*change.*Never answer a miss with a feature or explanatory text/)
  assert.deepEqual(retry.record.plan.questions, questions)
  assert.equal(retry.record.plan.better, 'Instant start')
  const { id } = retry.record.trials.at(-1)
  await p.change('trial', { id, state: 'working' })
  await p.change('trial', { id, state: 'left', reason: 'No build' })
  p.reply = () => undefined
  await p.next()
  assert.match(p.calls[0].prompt, /Nothing was tried.*No build/)
  p.reply = () => ({ action: 'drop', missed: '', change: '', plan: null })
  assert.equal((await p.next()).next.step, 'plan')
  assert.match(p.calls[0].prompt, /missed again.*Use drop/)
  p.reply = () => undefined
  for (const step of ['plan', 'plan-review', 'settle-plan']) assert.equal((await p.next()).did.step, step)
  await measure(p, [measured(0), { ...measured(1), met: false, value: 'zero' }])
  await p.next()
  p.reply = () => ({ action: 'drop', missed: '', change: '', plan: null })
  await p.next()
  const { record: ended } = await p.next()
  assert.deepEqual([ended.state, ended.end.reason, ended.trials.at(-1).results[1].value, ended.end.report, p.calls.length],
    ['asking', 'trials', 'zero', undefined, 0])
})

test('one answer covers the initial batch, even long after planning, and only visible differences create a version', async (t) => {
  const p = await project(t)
  await propose(p)
  p.clock.at += 100 * HOUR
  for (const text of ['Why three?', 'Please simplify.']) await p.run('talk', { text })
  const revised = proposal({ who: 'new audience', features: [{ title: 'F2', want: 'different' }, { title: 'F1', want: 'want' }], without: ['sync', 'alerts'] })
  p.reply = async () => {
    await p.run('talk', { text: 'One more question.' })
    return { text: 'Two will do.', changed: true, changesTried: true, plan: revised, changes: [{ text: 'invented' }] }
  }
  const { record, next } = await p.next()
  assert.deepEqual(p.calls.map(({ role, timeoutMs }) => [role, timeoutMs]), [['omakase-answer', 15 * 60000]])
  const { prompt } = p.calls[0]
  for (const part of ['3 days begins with approval', 'Why three?', 'Please simplify.', 't1, t2', 'Answer the question asked', 'makes the product worse',
    'breaks a limit', 'wins over the vote', 'No message', 'whole new', 'in Korean']) assert.ok(prompt.includes(part), part)
  assert.deepEqual([record.talk.at(-1).answers, record.talk.at(-1).version, next.messages], [['t1', 't2'], 2, ['t3']])
  assert.match(prompt, /results.*Two runs[^]*changesTried.*changes what was tried/)
  const [before, after] = record.proposals
  assert.deepEqual([before.beforeCore, after.beforeCore], [false, true])
  for (const key of ['questions', 'results', 'objection']) assert.deepEqual(after[key], before[key])
  const changes = after.changes
  assert.deepEqual(changes.map(({ part, kind }) => [part, kind]), [['who', 'changed'], ['features', 'changed'], ['features', 'changed'], ['features', 'gone'], ['without', 'new']])
  assert.match(changes[0].text, /new audience.*tea drinkers/)
  assert.match(changes[1].text, /F2.*different.*F2.*want/)
  assert.match(changes[3].text, /F3/)
  p.reply = () => ({ text: 'Same plan.', changed: true, changesTried: false, plan: { ...revised, vision: ['Other wording.'] } })
  const same = await p.next()
  assert.match(p.calls[0].prompt, /"version":2.*new audience[^]*One more question[^]*Two will do/)
  assert.deepEqual([same.record.proposals.length, same.record.talk.at(-1).version, same.next.step], [2, undefined, 'none'])
  await p.run('talk', { text: 'Really?' })
  p.reply = () => ({ text: 'Yes.', changed: false, changesTried: false, plan: proposal() })
  assert.equal((await p.next()).record.proposals.length, 2)
})

test('a limit passes the answer on and an incomplete revision gets one correction', async (t) => {
  const p = await project(t)
  await propose(p)
  await p.run('talk', { text: 'Rename F2' })
  p.reply = ({ tool, prompt }) => {
    if (tool === 'claude') throw limit(tool)
    const updated = proposal()
    updated.features[1].title = 'Second'
    if (!prompt.includes('was refused')) delete updated.without
    return { text: 'Renamed.', changed: true, changesTried: false, plan: updated }
  }
  const { record } = await p.next()
  assert.deepEqual([asked(p), record.orchestrator, record.talk.at(-1).by], [['claude', 'codex', 'codex'], 'p2', 'p2'])
  assert.equal(record.proposals[1].changes.length, 1)
  assert.match(record.proposals[1].changes[0].text, /Second.*F2/)
})

test('every participant knows the rejected proposals and the owner’s words during ideas and voting', async (t) => {
  const p = await project(t)
  await propose(p)
  await p.run('talk', { text: 'Too ordinary.' })
  p.reply = () => ({ text: 'Understood.', changed: false, changesTried: false, plan: null })
  await p.next()
  p.reply = () => undefined
  await p.run('another', { text: 'Try a different audience.' })
  for (const round of ROUND_ORDER) {
    await p.next()
    if (round === 1 || round === VOTE) {
      assert.equal(p.calls.length, 3)
      for (const { prompt } of p.calls) assert.match(prompt, /Tea Timer.*Too ordinary.*Understood.*Try a different audience/)
    }
  }
})

test('the seat of the orchestrator goes to the next route at a limit, also to another participant', async (t) => {
  const p = await project(t)
  await toPlan(p)
  p.reply = ({ tool }) => { if (tool === 'claude') throw limit('claude') }
  const { record, next } = await p.next()
  assert.deepEqual([asked(p), record.orchestrator, next.missing], [['claude', 'codex'], 'p2', ['p1', 'p3']])
})

test('an answer that arrives after the deadline is dropped', async (t) => {
  const p = await project(t)
  await toPlan(p)
  p.reply = () => { p.clock.at = START + 73 * HOUR }
  const { record } = await p.next()
  assert.deepEqual([record.end.reason, record.plan], ['period', null])
})

test('the review before the deployment reads the commit of the release branch, and a finding that blocks gives a repair', async (t) => {
  const p = await project(t)
  await propose(p)
  await p.run('approve', { version: '1' })
  await builtFoundation(p.change)
  for (const id of ['f1', 'f2', 'f3']) await land(p, id)
  p.reply = ({ tool }) => ({ findings: [{ text: `broken for ${tool}`, blocking: tool === 'agy' }] })
  const { next, record } = await p.next(), tip = await git(p.root, 'rev-parse', 'main')
  assert.deepEqual([asked(p), next.step, next.findings.length], [['agy', 'codex'], 'repair', 1])
  assert.ok(p.calls.every(({ prompt }) => prompt.includes(`git show ${tip}:<path>`) && prompt.includes('"F1"')))
  assert.ok(record.reviews.filter(({ kind }) => kind === 'final').every(({ commit }) => commit === tip))
  await p.change('repair')
  p.reply = () => undefined
  assert.equal((await p.next()).next.step, 'publish')
  assert.ok(p.calls[0].prompt.includes('broken for agy') && !p.calls[0].prompt.includes('broken for codex'))
})

// Up to the first landed feature.
async function landedOne(t, options) {
  const p = await project(t, options)
  await propose(p)
  await p.run('approve', { version: '1' })
  await builtFoundation(p.change)
  for (const state of ['working', 'landed']) await p.change('feature', { id: 'f1', state })
  return p
}

test('the looks give every session the pictures, what was approved and the time left, and the plan settles with the advice', async (t) => {
  const p = await landedOne(t)
  await p.change('advice', { text: 'make it larger' })
  await p.change('look', { id: 'l1', pictures: [{ path: '/', width: 390, file: 'looks/l1/0-390.png' }] })
  await mkdir(path.join(p.runtime, 'looks/l1'), { recursive: true })
  await writeFile(path.join(p.runtime, 'looks/l1/0-390.png'), 'picture')
  // agy opens no file below the Git folder and gets a copy for as long as it looks.
  let copied
  p.reply = async ({ tool, prompt }) => {
    if (tool !== 'agy') return undefined
    copied = rows(prompt, 'The product now')[0].file
    assert.deepEqual([copied.startsWith(p.root), await readFile(copied, 'utf8')], [false, 'picture'])
  }
  const words = await p.next()
  await assert.rejects(readFile(copied), { code: 'ENOENT' })
  assert.deepEqual([words.did.step, words.did.id, words.next.step, asked(p)], ['look-words', 'l1', 'reshape', ['agy', 'claude', 'codex']])
  for (const { tool, role, prompt } of p.calls) {
    assert.equal(role, 'omakase-look')
    for (const part of [tool === 'agy' ? copied : path.join(p.runtime, 'looks/l1/0-390.png'), 'tea drinkers', 'a watch', 'no guessing', '"F2"', '72 hours are left', 'the concept, the look and the features', 'on the branch main']) assert.ok(prompt.includes(part), part)
  }
  assert.equal(words.record.advice[0].readAt, null)
  let tries = 0
  p.reply = ({ prompt }) => ({ ...kept(prompt), dropped: [{ feature: 'f3', reason: tries++ ? 'not missed' : '' }], features: kept(prompt).features.slice(0, 1) })
  const { record, next } = await p.next()
  assert.deepEqual([p.calls.length, /last answer was refused/.test(p.calls[1].prompt), next.step, next.id], [2, true, 'feature', 'f2'])
  assert.ok(['make it larger', 'sight of claude', 'sight of codex'].every((part) => p.calls[0].prompt.includes(part)))
  assert.deepEqual([Boolean(record.advice[0].readAt), record.looks[0].changes.map(({ kind }) => kind), record.decisions[0].choice], [true, ['drop'], '계획에서 뺌'])
})

test('without pictures the sessions are told so, and one that fails is skipped once another has answered', async (t) => {
  const p = await landedOne(t)
  assert.deepEqual((await p.next()).did, { step: 'look', id: 'l1', feature: 'f1' })
  assert.equal(p.calls.length, 0)
  p.reply = ({ tool }) => { if (tool === 'agy') throw unreadable() }
  const { record, next } = await p.next()
  assert.ok(p.calls.every(({ prompt }) => /product was not seen.*Read its code/.test(prompt)))
  assert.deepEqual([record.looks[0].seen, record.looks[0].words.length, record.looks[0].failures, next.step], [false, 2, 0, 'reshape'])
  assert.equal(record.participants.length, 3)
})

test('a look whose sessions fail twice is skipped, and the seats and the work stay', async (t) => {
  for (const failing of ['omakase-look', 'omakase-reshape']) {
    const p = await landedOne(t)
    await p.next()
    p.reply = ({ role }) => { if (role === failing) throw unreadable() }
    if (failing === 'omakase-reshape') await p.next()
    const { record, next } = await p.next()
    assert.deepEqual([p.calls.length, record.looks[0].state, next.step, next.id], [failing === 'omakase-look' ? 6 : 2, 'skipped', 'feature', 'f2'])
    assert.deepEqual([record.orchestrator, record.participants.length], ['p1', 3])
  }
})

test('a limit during a look passes the seat of the orchestrator on', async (t) => {
  const p = await landedOne(t)
  await p.next()
  await p.next()
  p.reply = ({ tool }) => { if (tool === 'claude') throw limit('claude', new Date(START + HOUR).toISOString()) }
  const { record, next } = await p.next()
  assert.notEqual(record.orchestrator, 'p1')
  assert.deepEqual([record.looks[0].state, next.step], ['done', 'feature'])
})

test('a period below one day is told in hours, and one of a day or more in days', async (t) => {
  for (const [hours, told] of [[3, '3 hours'], [12, '12 hours'], [24, '1 day'], [168, '7 days']]) {
    const p = await project(t)
    const file = path.join(p.runtime, 'omakase.json'), record = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify({ ...record, hours }))
    await p.next()
    assert.ok(p.calls[0].prompt.includes(`The chosen period of ${told} begins with approval`), told)
  }
})

test('the planner is told the last part as it is applied', () => {
  for (const [hours, told] of [[3, '1 hour'], [6, '1 hour'], [12, '1.2 hours'], [24, '2.4 hours'], [72, '7.2 hours']]) {
    const record = { hours, deadline: new Date(START + hours * 3600000).toISOString(), product: null, features: [], decisions: [], advice: [] }
    assert.ok(orchestratorPrompt({ record, run: { omakase: 'design' }, at: START }).includes(`No feature starts in the last ${told}. `), told)
  }
})

for (const [saved, display, tongue] of [['ko', 'en', 'Korean'], ['en', 'ko', 'English']]) {
  test(`every writing step is told the saved language ${saved} under the display language ${display}`, async (t) => {
    const p = await project(t, { saved, display }), steps = []
    const next = async () => {
      const { did } = await p.next()
      steps.push(did.step)
      if (did.step !== 'final-review') for (const { prompt } of p.calls) {
        assert.match(prompt, /3 days begins with approval/)
        assert.doesNotMatch(prompt, /hours are left/)
      }
      assert.deepEqual([...new Set(tongues(p))], [tongue], did.step)
      return p.calls[0].prompt
    }
    const first = await next()
    for (const part of ['`line`, `text`', '`name`, `purpose`, `who`, `instead`, `better` and `why` of ideas and revisions', '`text` of an objection', '`reason` of a withdrawal']) assert.ok(first.includes(part), part)
    for (const wanted of ['plan', 'plan-review', 'settle-plan']) {
      while (steps.at(-1) === 'message' && (await p.read()).state === 'discussing') await next()
      const prompt = await next()
      assert.equal(steps.at(-1), wanted)
      assert.match(prompt, /owner reads and approves.*before anything beyond a bare core trial is built/)
      if (wanted !== 'plan-review') assert.match(prompt, /`who`.*`instead`.*`better`[^]*`without`.*not be built[^]*Only `vision` is always in English/)
      if (wanted !== 'plan') assert.match(prompt, /tea drinkers.*a watch.*no guessing.*sync/)
    }
    await measure(p)
    await next()
    await next()
    assert.deepEqual(steps.slice(-2), ['trial-review', 'settle-trial'])
    await p.run('approve', { version: '1' })
    await builtFoundation(p.change)
    for (const state of ['working', 'landed']) await p.change('feature', { id: 'f1', state })
    p.calls.length = 0
    assert.equal((await p.run('next')).did.step, 'look')
    for (const wanted of ['look-words', 'reshape']) {
      await p.next()
      assert.deepEqual([...new Set(tongues(p))], [tongue], wanted)
    }
    for (const id of ['f2', 'f3']) await land(p, id)
    await next()
    assert.equal(steps.at(-1), 'final-review')
  })
}

test('a switch reaches the next message and a replacement, and a message asked for again keeps its language', async (t) => {
  const p = await project(t, { tools: { claude: tool('opus', 'sonnet'), codex: tool('gpt-sol') } })
  // codex begins in Korean and meets its limit after the switch, so the one that takes its seat begins in English.
  p.reply = async ({ tool }) => {
    if (tool !== 'codex') return undefined
    await p.change('language', { language: 'en' })
    throw limit('codex')
  }
  await p.next()
  assert.deepEqual(p.calls.map(({ model }, index) => [model, tongues(p)[index]]).sort(), [['gpt-sol', 'Korean'], ['opus', 'Korean'], ['sonnet', 'English']])
  const before = (await p.read()).messages
  p.reply = () => undefined
  await p.next()
  assert.deepEqual([asked(p).length, [...new Set(tongues(p))], (await p.read()).messages.slice(0, before.length)], [2, ['English'], before])
  await p.next()
  await p.next()
  const counts = [6, 2]
  p.reply = async ({ role }) => {
    if (role !== 'omakase-plan') return undefined
    await p.change('language', { language: 'ko' })
    return plan(counts.shift())
  }
  await p.next()
  assert.deepEqual(tongues(p), ['English', 'English'])
  await p.next()
  assert.deepEqual([...new Set(tongues(p))], ['Korean'])
})

test('an older record without a language keeps the language of the display and gets none', async (t) => {
  const p = await project(t, { display: 'ko', saved: 'en' }), file = path.join(p.runtime, 'omakase.json')
  const { language, ...older } = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify(older))
  await p.next()
  assert.deepEqual([language, [...new Set(tongues(p))], 'language' in await p.read()], ['en', ['Korean'], false])
})

test('an early end is refused in words and asked again, and a second failure builds what is planned', async (t) => {
  const p = await landedOne(t)
  await p.next()
  p.reply = ({ tool }) => ({ line: 'l', text: 't', ready: false, gap: `gap of ${tool}` })
  const words = await p.next()
  for (const { prompt } of p.calls) for (const part of ['`ready`', '`gap`', 'what stands most in the way']) assert.ok(prompt.includes(part), part)
  assert.deepEqual(words.record.looks[0].words.map(({ ready, gap }) => [ready, gap.startsWith('gap of ')]), [[false, true], [false, true], [false, true]])
  p.reply = ({ prompt }) => ({ ...kept(prompt), features: [], dropped: kept(prompt).features.map(({ feature }) => ({ feature, reason: 'enough' })) })
  const { record, next } = await p.next()
  const [{ prompt }, again] = p.calls
  for (const part of ['0 of 3 who judged say that it does', 'gap of claude', 'gap of codex', 'gap of agy', 'the largest first', 'Polish that the person would not notice is no reason to go on', 'The list is not empty']) assert.ok(prompt.includes(part), part)
  assert.doesNotMatch(prompt, /No change at all|An empty list ends/)
  assert.match(again.prompt, /last answer was refused: The building cannot end yet/)
  assert.deepEqual([p.calls.length, record.looks[0].state, next.step, next.id], [4, 'skipped', 'feature', 'f2'])
})

const passedLook = { commit: 'tested', results: questions.map(() => ({ value: 'passed here', met: true })) }

test('the look and the remaining plan put a failed product trial ahead of unanimous votes', async (t) => {
  const p = await landedOne(t)
  const tried = { commit: 'slower', results: [{ value: 17, met: false }, { value: 'pending', met: null }] }
  await p.change('look', { id: 'l1', tried })
  await p.next()
  const looks = [...p.calls]
  await p.next()
  for (const { prompt } of [...looks, ...p.calls]) {
    assert.match(prompt, /slower[^]*Fast\?.*Under ten seconds.*"value":17.*"met":false[^]*Worth returning\?.*Chosen twice.*pending/)
    assert.match(prompt, /pictures, code and trial results.*Never call the product good in use/)
    assert.match(prompt, /"machine" or a comparison by sessions/)
    assert.doesNotMatch(prompt, /Two runs/)
  }
  assert.match(looks[0].prompt, /missed question first in .gap./)
  assert.match(p.calls[0].prompt, /3 of 3[^]*remedy.*first[^]*list is not empty/)
  assert.doesNotMatch(p.calls[0].prompt, /An empty list ends/)
  await p.change('error')
  const record = await p.read()
  const prompt = reportPrompt(record, 'en')
  assert.match(prompt, /did not reach the bar: 3 of 3[^]*slower[^]*"value":17/)
  assert.match(prompt, /detail.*Fast\?.*missed.*Worth returning\?.*not tried/)
  assert.match(prompt, /Claim no fun, speed or ease of use unless a result/)
  assert.match(prompt, /was not seen/)
  record.plan.questions.push({ ...questions[0], question: 'Easy?' })
  record.looks[0].tried = { reason: 'machine', results: [] }
  const unavailable = reportPrompt(record, 'en')
  assert.match(unavailable, /reached the bar: 3 of 3[^]*"machine"[^]*detail.*Fast\?.*not tried.*Worth returning\?.*not tried.*count of the others \(1\)/)
  assert.doesNotMatch(unavailable.split('## Your answer')[1], /Easy\?/)
})

test('the look, the reshape and the final review name what could not be shown, and the review gets the newest pictures', async (t) => {
  const p = await landedOne(t)
  await p.change('look', { id: 'l1', tried: passedLook, pictures: [{ path: '/', width: 390, file: 'looks/l1/0-390.png' }], missed: ['/gone'] })
  await mkdir(path.join(p.runtime, 'looks/l1'), { recursive: true })
  await writeFile(path.join(p.runtime, 'looks/l1/0-390.png'), 'picture')
  const named = () => p.calls.forEach(({ prompt }) => assert.match(prompt, /could not be shown:\n- "\/gone"/))
  await p.next()
  named()
  await p.next()
  named()
  assert.match(p.calls[0].prompt, /3 of 3 who judged say that it does[^]*No change at all[^]*An empty list ends the building/)
  // The later looks have no picture, so the review gets those of the first.
  await land(p, 'f2')
  for (const state of ['working', 'landed']) await p.change('feature', { id: 'f3', state })
  await p.change('look', { id: 'l3', tried: { ...passedLook, commit: 'newest' } })
  await p.next()
  await p.next()
  const report = reportPrompt({ ...await p.read(), end: { reason: 'period' } }, 'en')
  assert.match(report, /was seen in this cycle[^]*commit "newest"/)
  assert.doesNotMatch(report, /commit "tested"|name these questions/)
  let copied
  p.reply = async ({ tool, role, prompt }) => {
    if (role !== 'omakase-review') return undefined
    const [{ file }] = rows(prompt, 'The key screens')
    if (tool === 'agy') assert.equal(await readFile(copied = file, 'utf8'), 'picture')
    else assert.equal(file, path.join(p.runtime, 'looks/l1/0-390.png'))
    return { findings: [{ text: 'does not start', blocking: true }] }
  }
  const all = ['a key flow cannot be finished', 'the look that the spec settles is not carried through', 'a screen is plainly unfinished']
  await p.next()
  await assert.rejects(readFile(copied), { code: 'ENOENT' })
  named()
  for (const { prompt } of p.calls) {
    assert.match(prompt, /commit "newest"[^]*Fast\?.*passed here[^]*blocks when.*misses its mark.*required result is missing.*try:.*does not measure/)
    assert.doesNotMatch(prompt, /commit "tested"/)
    for (const part of [...all, 'does not start', 'a landed feature does not work', 'goes past the limits above', 'taken after the feature f1 landed']) assert.ok(prompt.includes(part), part)
    assert.doesNotMatch(prompt, /before the last repair/)
  }
  await p.change('repair')
  await p.next()
  for (const { prompt } of p.calls) assert.ok(all.every((part) => prompt.includes(part)) && prompt.includes('from before the last repair'))
  await p.change('repair')
  await p.next()
  for (const { prompt } of p.calls) {
    assert.match(prompt, /review after the last repair\. A finding now blocks only when the product does not start, a landed feature does not work, or the product goes past the limits above/)
    assert.match(prompt, /commit "newest"[^]*Report without blocking when.*misses its mark.*try:/)
    assert.ok(all.every((part) => !prompt.includes(part)))
  }
})

test('a review without any picture is told so', async (t) => {
  const p = await landedOne(t)
  await skipLook(p.change, 'l1')
  for (const id of ['f2', 'f3']) await land(p, id)
  await p.next()
  assert.ok(p.calls.length && p.calls.every(({ role, prompt }) => role === 'omakase-review' && prompt.includes('There is no picture of the product')))
})

test('the report is told how the last look judged the bar', async (t) => {
  const of = async (said) => {
    const p = await landedOne(t)
    await p.change('look', { id: 'l1', tried: passedLook })
    for (const [index, ready] of said.entries()) assert.equal((await p.change('look-words', { id: 'l1', participant: `p${index + 1}`, line: 'l', text: 't', ready, gap: `gap ${index + 1}` })).ok, true)
    await p.change('error', {})
    return reportPrompt(await p.read(), 'en').split('## The bar of production quality\n')[1].split('\n## ')[0]
  }
  assert.match(await of([true, true, false]), /The product reached the bar: 2 of 3[^]*after "F1" landed/)
  // A majority does not solve what another one named: the writer has no file to learn it from.
  assert.match(await of([true, true, false]), /still stood in the way[^]*"gap 3"/)
  assert.doesNotMatch(await of([true, true, true]), /in the way/)
  assert.match(await of([true, false, false]), /did not reach the bar: 1 of 3[^]*"gap 2"[^]*"gap 3"/)
  assert.match(await of([]), /Nobody judged/)
  const p = await built(t)
  await p.change('error', {})
  await p.next()
  assert.match(p.calls[0].prompt, /stand-in and that the real service was never tried/)
})

test('the report is told how the look was settled in this cycle, and nothing where no decision of it is on record', async (t) => {
  const p = await landedOne(t)
  await p.change('decide', { about: 'timer', choice: 'b', reason: 'a feature', step: 'f1' })
  const prompt = async () => reportPrompt({ ...await p.read(), end: { reason: 'period' } }, 'en')
  assert.doesNotMatch(await prompt(), /look of the product was settled|drawn graphics/)
  await p.change('decide', { about: 'pictures', choice: 'drawn graphics', reason: 'no allowed tool could generate any', step: 'design' })
  const told = await prompt()
  assert.deepEqual(told.split('## How the look of the product was settled\n')[1].split('\n\n')[0], '- {"about":"pictures","choice":"drawn graphics","reason":"no allowed tool could generate any"}')
  assert.match(told, /the pick was made without seeing pictures, say so/)
  const next = await p.read()
  assert.doesNotMatch(reportPrompt({ ...next, cycle: 2, end: { reason: 'period' } }, 'en'), /look of the product was settled/)
})

// ---- The report at the handover

const LEGACY_REPORT = Object.fromEntries(['what', 'why', 'value', 'appeal', 'audience'].map((key) => [key, { line: `${key} line`, detail: `${key} detail` }]))
const REPORT = { ...LEGACY_REPORT, differences: [] }
const UNSEEN_REPORT = { ...REPORT, seen: false }
// A project whose plan of two features is settled: the first landed, the second was left out. `reply` then answers for the report.
async function built(t, options) {
  const p = await project(t, options), usual = p.reply
  p.reply = ({ role }) => role === 'omakase-plan' ? plan(2, { answers: ['1', '2'].map((finding) => ({ finding, answer: 'changed' })) }) : undefined
  await propose(p)
  await p.run('approve', { version: '1' })
  await builtFoundation(p.change)
  if (options?.reshape) {
    for (const state of ['working', 'landed']) assert.equal((await p.change('feature', { id: 'f1', state })).ok, true)
    assert.equal((await p.change('look', { id: 'l1', pictures: [{ path: '/', width: 390, file: 'looks/l1/0-390.png' }] })).ok, true)
    for (const { id } of (await p.read()).participants) {
      assert.equal((await p.change('look-words', { id: 'l1', participant: id, line: 'line', text: 'text' })).ok, true)
    }
    const features = [{ feature: 'f2', title: 'F2', want: 'want' }, { title: 'F3', want: 'A short bell', reason: 'The timer needed an audible end' }]
    assert.equal((await p.change('reshape', { id: 'l1', features, needs: [] })).ok, true)
  } else {
    await land(p, 'f1')
  }
  for (const input of [{ state: 'working' }, { state: 'left', reason: 'no way was found' }]) assert.equal((await p.change('feature', { id: 'f2', ...input })).ok, true)
  if (options?.reshape) {
    for (const state of ['working', 'landed']) assert.equal((await p.change('feature', { id: 'f3', state })).ok, true)
    await skipLook(p.change, 'l2')
  }
  p.reply = options?.reply ?? (({ role }) => role === 'omakase-report' ? REPORT : usual())
  return p
}
const facts = async (p) => { const { report, ...end } = (await p.run('status')).record.end; return { report, end } }

test('a deployed product gets one report in the recorded language, and a further cycle one of its own', async (t) => {
  const p = await built(t, { saved: 'ko', display: 'en', reshape: true })
  const left = { line: 'F2 was left out.', why: 'No way was found.' }
  const added = { line: 'F3 adds a short bell.', why: 'The timer needed an audible end.' }
  const published = { ...REPORT, differences: [left, added], seen: true }
  p.reply = ({ role }) => role === 'omakase-report' ? { ...REPORT, differences: [{ ...left, features: ['F2'] }, { ...added, features: ['F3'] }] } : undefined
  await p.next()
  assert.equal((await p.change('publish', { ok: true, commit: 'c' })).ok, true)
  const before = await facts(p)
  // The marker of the core is in no answer, and reading asks nobody.
  assert.deepEqual([before.report, 'reportDue' in before.end], [undefined, false])
  const { did, next, record } = await p.next(), [{ role, tool, prompt }] = p.calls
  assert.deepEqual([did, next, p.calls.length, role, tool, record.end.report], [null, { state: 'asking', step: 'none' }, 1, 'omakase-report', 'claude', published])
  const part = (title) => prompt.split(`## ${title}`)[1].split('\n## ')[0]
  assert.match(part('The outcome'), /was deployed/)
  assert.match(part('The outcome'), /was seen in this cycle/)
  assert.deepEqual(rows(prompt, 'The version the owner approved in this cycle').map(({ version, plan }) => [version, plan.features.map(({ title }) => title)]), [[1, ['F1', 'F2']]])
  assert.deepEqual(rows(prompt, 'What landed in this cycle').map(({ title }) => title), ['F1', 'F3'])
  assert.deepEqual(rows(prompt, 'Decisions that reshaped this cycle').map(({ kind, title, reason }) => [kind, title, reason]), [['add', 'F3', 'The timer needed an audible end']])
  assert.match(part('What was planned for this cycle'), /"F2".*"left out".*no way was found/)
  assert.match(part('What does not work yet'), /note of codex[^]*note of agy|note of agy[^]*note of codex/)
  assert.match(prompt, /in Korean[^]*Invent no figure, no reaction/)
  assert.ok(prompt.includes('90 characters at most'))
  // From the file, as after a restart. It is never written again.
  assert.deepEqual(await facts(p), { report: published, end: before.end })
  await p.next()
  assert.equal(p.calls.length, 0)

  assert.equal((await p.run('more', { hours: '24', text: 'More', language: 'en' })).record.end, null)
  await p.change('error', { detail: 'broken' })
  const second = { ...REPORT, what: { line: 'second', detail: 'second' } }
  p.reply = () => second
  assert.deepEqual((await p.next()).record.end.report, { ...second, seen: false })
  assert.match(p.calls[0].prompt, /was not seen in this cycle[^]*No proposal was approved in this cycle[^]*Decisions that reshaped this cycle\n- None\./)
  // It ended while the next plan was still open: the product is the settled one, and what landed before is told apart.
  assert.match(p.calls[0].prompt, /"Tea Timer"[^]*without a deployment, because the work stopped by an error[^]*What landed in this cycle\n- Nothing\.[^]*What had landed before\n- .*"F1"[^]*in English/)
})

test('a report that cannot be taken leaves the facts and is not asked for again', async (t) => {
  const PAIR = { line: 'x', detail: 'x' }
  const difference = { line: 'x', why: 'x', features: ['F1'] }
  const cases = {
    failure: () => { throw new Error('killed') },
    unreadable: () => { throw unreadable() },
    overlong: () => ({ ...REPORT, value: { ...PAIR, detail: '😀'.repeat(91) } }),
    blank: () => ({ ...REPORT, value: { ...PAIR, line: ' ' } }),
    lines: () => ({ ...REPORT, value: { ...PAIR, line: 'a\nb' } }),
    incomplete: () => ({ ...REPORT, audience: undefined }),
    secret: () => ({ ...REPORT, value: { ...PAIR, line: '-----BEGIN PRIVATE KEY-----' } }),
    'missing differences': () => LEGACY_REPORT,
    'unknown title': () => ({ ...REPORT, differences: [{ ...difference, features: ['F1', 'Unknown'] }] }),
    'missing titles': () => ({ ...REPORT, differences: [{ line: 'x', why: 'x' }] }),
    'overlong difference': () => ({ ...REPORT, differences: [{ ...difference, why: '😀'.repeat(91) }] }),
    'multiline difference': () => ({ ...REPORT, differences: [{ ...difference, line: 'a\nb' }] }),
    'secret in a difference': () => ({ ...REPORT, differences: [{ ...difference, why: '-----BEGIN PRIVATE KEY-----' }] }),
    // Last, because the limit is recorded and holds the account from then on.
    limit: () => { throw limit('claude', new Date(START + HOUR).toISOString()) },
  }
  const p = await built(t, { tools: { claude: tool('opus', 'sonnet'), codex: tool('gpt-sol') } }), file = path.join(p.runtime, 'omakase.json')
  await p.change('error', { detail: 'broken' })
  const ended = await readFile(file, 'utf8'), { end } = await facts(p), { orchestrator, participants } = await p.read()
  // As many characters as fit, each counted once.
  const full = { ...REPORT, value: { line: '😀'.repeat(90), detail: 'x' } }
  p.reply = () => full
  assert.deepEqual((await p.next()).record.end.report, { ...full, seen: false })
  for (const [name, reply] of Object.entries(cases)) await t.test(name, async () => {
    await writeFile(file, ended)
    p.reply = reply
    const { record, next } = await p.next()
    assert.deepEqual([p.calls.length, next, record.waitUntil, record.orchestrator, record.participants, await facts(p)], [1, { state: 'asking', step: 'none' }, null, orchestrator, participants, { report: undefined, end }])
    p.reply = () => REPORT
    await p.next()
    assert.equal(p.calls.length, 0)
  })
})

test('a saved report keeps its legacy form and requires both fields of the new part', async (t) => {
  assert.deepEqual(completeReport(LEGACY_REPORT), LEGACY_REPORT)
  assert.deepEqual(completeReport(UNSEEN_REPORT), UNSEEN_REPORT)
  for (const extra of [{ seen: false }, { differences: [] }, { seen: 'false', differences: [] }, { seen: false, differences: null },
    { seen: true, differences: [{ line: 'x', why: ' ' }] }, { seen: true, differences: [{ line: 'x' }] }]) {
    assert.equal(completeReport({ ...LEGACY_REPORT, ...extra }), null)
  }
  const p = await built(t), file = path.join(p.runtime, 'omakase.json')
  await p.change('error', {})
  const { record: { id, cycle, end } } = await p.change('begin-report')
  assert.equal((await p.change('report', { id, cycle, end, report: LEGACY_REPORT })).ok, true)
  const stored = await readFile(file, 'utf8')
  assert.deepEqual((await facts(p)).report, LEGACY_REPORT)
  assert.deepEqual((await p.next()).record.end.report, LEGACY_REPORT)
  assert.equal(p.calls.length, 0)
  assert.equal(await readFile(file, 'utf8'), stored)
})

test('an answer of the owner or the end of the period while the report is written drops it', async (t) => {
  const p = await built(t), file = path.join(p.runtime, 'omakase.json')
  await p.change('error', {})
  const ended = await readFile(file, 'utf8')
  const meanwhile = { taken: () => p.change('take'), away: () => p.change('away'), planning: () => p.change('more', { hours: 24, text: 'More' }), asking: () => { p.clock.at = START + 72 * HOUR } }
  for (const [state, act] of Object.entries(meanwhile)) {
    await writeFile(file, ended)
    p.reply = async () => { await act(); return REPORT }
    await p.next()
    const record = await p.read()
    assert.deepEqual([p.calls.length, record.state, record.end?.report], [1, state, undefined])
  }
})

test('where the tool of the orchestrator cannot be kept to reading another one writes the report, and the seat stays', async (t) => {
  let bars = false
  const p = await built(t, { isolate: async (tool) => bars && tool === 'claude' ? null : [] })
  bars = true
  await p.change('error', {})
  const { record } = await p.next()
  assert.deepEqual([p.calls.map(({ tool }) => tool), record.end.report, record.orchestrator, record.participants.every(({ out }) => !out)], [['codex'], UNSEEN_REPORT, 'p1', true])
})

test('an answer that cannot be read is asked for once more in a review and never for the report', async (t) => {
  const { root } = await fixture(t, 0), bin = path.join(root, 'bin'), log = path.join(root, 'runs')
  await mkdir(bin)
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, 'x')\nconsole.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'No JSON.' }))\n`, { mode: 0o755 })
  for (const [role, runs] of [['omakase-review', 2], ['omakase-report', 1]]) {
    await writeFile(log, '')
    await assert.rejects(executeAgentAdapter({ provider: 'claude', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, log: () => {}, job: { schemaVersion: 1, role, workspace: root, prompt: 'x' } }), /structured_output/)
    assert.equal((await readFile(log, 'utf8')).length, runs, role)
  }
})

test('the reading sessions have a strict answer, the mark and the limits of the planning agent', () => {
  const talk = message({ ideas: [ideaOf('a')], ranking: ['i1'] })
  assert.deepEqual(validateAgentResult('omakase-talk', talk), talk)
  assert.throws(() => validateAgentResult('omakase-talk', { ...talk, rejections: [{ idea: 'i1', reason: 'late' }] }), /rejections/)
  assert.throws(() => validateAgentResult('omakase-plan', { ...plan(1), features: null }), /features/)
  const answer = { text: 'Here.', changed: true, changesTried: false, plan: proposal() }
  assert.deepEqual(validateAgentResult('omakase-answer', answer), answer)
  assert.equal(validateAgentResult('omakase-answer', { ...answer, changed: false }).plan, null)
  assert.throws(() => validateAgentResult('omakase-answer', { ...answer, plan: proposal({ without: undefined }) }), /plan/)
  assert.throws(() => validateAgentResult('omakase-review', { findings: [{ text: 'x', blocking: 'yes' }] }), /findings/)
  assert.throws(() => validateAgentResult('omakase-talk', { ...talk, ideas: [{ ...ideaOf('a'), known: [{ ...known[0], sure: 'maybe' }] }] }), /ideas/)
  assert.throws(() => validateAgentResult('omakase-plan', plan(1, { departure: { what: 'x' } })), /departure/)
  assert.throws(() => validateAgentResult('omakase-plan', plan(1, { questions: [{ ...questions[0], by: 'guess' }] })), /questions/)
  assert.throws(() => validateAgentResult('omakase-answer', { ...answer, changesTried: null }), /changesTried/)
  assert.throws(() => validateAgentResult('omakase-verdict', { holds: ['yes'], text: 'Yes' }), /holds/)
  assert.throws(() => validateAgentResult('omakase-settle-trial', { action: 'add', missed: '', change: '', plan: null }), /action/)
  assert.deepEqual(validateAgentResult('omakase-report', { ...REPORT, seen: true }), REPORT)
  assert.throws(() => validateAgentResult('omakase-report', LEGACY_REPORT), /differences/)
  assert.throws(() => validateAgentResult('omakase-report', { ...REPORT, differences: [{ line: 'x', why: 'x', features: [1] }] }), /differences/)
  assert.throws(() => validateAgentResult('omakase-report', { ...REPORT, why: { line: 'x' } }), /why/)
  assert.throws(() => validateAgentResult('omakase-look', { line: 'x' }), /text/)
  assert.throws(() => validateAgentResult('omakase-look', { line: 'x', text: 'x', ready: 'yes', gap: '' }), /ready/)
  assert.throws(() => validateAgentResult('omakase-look', { line: 'x', text: 'x', ready: true }), /gap/)
  assert.throws(() => validateAgentResult('omakase-reshape', { features: [] }), /dropped/)
  const files = { schema: 's.json', result: 'r.json' }
  for (const role of ['omakase-talk', 'omakase-plan', 'omakase-answer', 'omakase-review', 'omakase-verdict', 'omakase-settle-trial', 'omakase-look', 'omakase-reshape', 'omakase-report']) {
    assert.equal(providerEnvironment('codex', { PATH: '/bin' }, null, role).GUSTA_ROLE, 'planner')
    for (const provider of ['codex', 'agy']) assert.deepEqual(providerArguments(provider, role, files, null), providerArguments(provider, 'planner', files, null))
    const claude = providerArguments('claude', role, files, null, { flags: ['--strict-mcp-config'], headlessMcp: 'inherit' })
    assert.ok(claude.includes('--strict-mcp-config') && claude[claude.indexOf('--permission-mode') + 1] === 'plan')
  }
})
