import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, execute, git } from './helpers/vibe-fixture.mjs'
import { builtFoundation, measured, PARTICIPANTS, plannedOmakase, questions } from './helpers/omakase-record.mjs'
import { vibeWorkFolder } from '../src/work-folder.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { changeOmakase, omakaseFile, readOmakase } from '../src/omakase.mjs'
import { planTrial, trialFile } from '../src/omakase-trial.mjs'
import { limitsFile } from '../src/provider-limits.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { YAMMY_RUN, changeYammyRun, openWork, proposalsOf, readYammyRun, renderOutcomes, startRefusal, vibeYammyRun, workingRuns } from '../src/yammy-run.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const HOUR = 3600000
const ONE = '11111111-1111-4111-8111-111111111111', TWO = '22222222-2222-4222-8222-222222222222'
const conversationOf = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`

const CODEX = { installed: true, loggedIn: true, models: [{ model: 'gpt-sol', efforts: ['medium', 'high'] }, { model: 'gpt-terra', efforts: ['medium', 'high'] }] }
const CLAUDE = { installed: true, loggedIn: true, models: [{ model: 'opus', efforts: ['medium', 'high'] }] }

// A project with an injected clock and tools. The caller of every step has no conversation unless `env` names one, and
// `finish` and `stop` name the last run unless they name another one.
async function project(t, interval = '6h') {
  const { root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'push=false', 'agents=codex', 'yammy-hours=2', 'yammy-level=design', `yammy-interval=${interval}`] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const runtime = path.join(root, '.git/gusta/v1'), clock = { at: Date.parse('2030-01-01T00:00:00Z') }
  const now = () => clock.at, tools = { codex: CODEX }, catalog = async (policy) => buildCatalog(tools, policy.tools)
  const call = (step, options = {}, env = {}) => vibeYammyRun({ step: `run-${step}`, targetRoot: root, ...options }, { now, env, catalog })
  const last = async () => (await readYammyRun(runtime, { now })).run?.id
  const run = async (step, options = {}, env = {}) => call(step, ['finish', 'stop'].includes(step) ? { id: await last(), ...options } : options, env)
  const inner = async (step, input) => changeYammyRun(runtime, step, { id: await last(), ...input }, { now })
  return { root, runtime, clock, now, tools, call, run, inner, file: path.join(runtime, 'yammy-run.json') }
}
const why = async (due) => (await due).reason

// A file as the version before wrote it, with its runs the newest first: no series and no number.
const oldRun = (clock, id, conversation, fields = {}) => ({ id, conversation, startedAt: new Date(clock.at).toISOString(), deadline: new Date(clock.at + 2 * HOUR).toISOString(), hours: 2, level: 'design', focus: null,
  state: 'working', reason: null, detail: null, endedAt: null, title: null, closed: false, takenAt: null, refused: false, landTip: null, works: [], next: null, talk: [{ by: 'planner', text: `want of ${id}` }], ...fields })
async function oldFile({ runtime, file }, [run, ...earlier]) {
  await mkdir(runtime, { recursive: true })
  const held = [run, ...earlier].filter((entry) => entry.state === 'working').map((entry) => entry.conversation)
  await writeFile(file, JSON.stringify({ schemaVersion: 1, run, earlier, held, topics: [], picks: [], refused: [], emptyTip: null, interval: null }))
}

test('two starts at the same moment give one run, and the second is told of the first', async (t) => {
  const { run } = await project(t)
  const [a, b] = await Promise.all([run('start', { conversation: ONE }), run('start', { conversation: TWO })])
  const [won, lost] = a.ok ? [a, b] : [b, a]
  assert.equal(won.ok, true)
  assert.deepEqual([lost.ok, lost.reason, lost.run.id, lost.run.state, lost.run.conversation], [false, 'working', won.run.id, 'working', won.run.conversation])
  assert.deepEqual([won.run.hours, won.run.level, Date.parse(won.run.deadline) - Date.parse(won.run.startedAt)], [2, 'design', 2 * HOUR])
})

test('a complete run is stopped only while its request to the owner is written, as the server says', async (t) => {
  const { run, inner, now, runtime } = await project(t), state = async () => (await readYammyRun(runtime, { now })).run.state
  await run('start', { conversation: ONE })
  await run('finish', { state: 'complete', title: 'Login' })
  assert.equal((await run('stop', { reason: 'owner' })).reason, 'ended', 'a proposal that waits is no working run')
  assert.equal((await inner('stop', { reason: 'owner', asking: true })).ok, true)
  assert.equal(await state(), 'stopped')
  // The last message of a complete run is not noted for one that was stopped meanwhile.
  assert.equal((await inner('note', { told: true, state: 'complete' })).reason, 'ended')
  await run('start', { conversation: TWO })
  await run('finish', { state: 'complete', title: 'Login' })
  // The request goes out from here on, so a Stop is too late.
  assert.equal((await inner('note', { settled: true, state: 'complete' })).ok, true)
  assert.equal((await inner('stop', { reason: 'owner', asking: true })).reason, 'ended')
  assert.equal((await inner('note', { told: true, state: 'complete' })).ok, true)
  assert.equal((await inner('stop', { reason: 'owner', asking: true })).reason, 'ended')
  assert.equal(await state(), 'complete')
})

test('the options of one run go before the settings', async (t) => {
  const { run } = await project(t)
  const { run: made } = await run('start', { hours: '0.5', level: 'ux', focus: ' the start screen ' }, { GUSTA_WEB_CONVERSATION: ONE })
  assert.deepEqual([made.hours, made.level, made.focus, made.conversation], [0.5, 'ux', 'the start screen', ONE])
  await assert.rejects(run('start', { hours: '0' }), /--hours/)
  await assert.rejects(run('start', { level: 'any' }), /--level/)
  await assert.rejects(run('status', { focus: 'x' }), /--focus/)
})

test('the interval counts from the moment it was set or the last start, and missed runs become one', async (t) => {
  const { root, run, clock } = await project(t)
  const start = clock.at
  assert.deepEqual(await run('due'), { schemaVersion: 1, ok: true, due: false, reason: 'early', dueAt: new Date(start + 6 * HOUR).toISOString() })
  clock.at = start + 6 * HOUR - 1
  assert.equal((await run('start', { interval: true })).reason, 'early')
  clock.at = start + 20 * HOUR
  assert.equal((await run('due')).due, true)
  const first = await run('start', { interval: true })
  assert.equal(first.ok, true)
  assert.equal((await run('stop', { reason: 'error' })).ok, true)
  assert.equal((await run('due')).dueAt, new Date(clock.at + 6 * HOUR).toISOString())
  assert.equal((await run('start', { interval: true })).reason, 'early')
  // Another value counts from the first reading that saw it, and so does the old one when it comes back.
  clock.at += 10 * HOUR
  await vibeSettings({ targetRoot: root, set: ['yammy-interval=1h'] })
  assert.deepEqual([await why(run('due')), await why(run('due'))], ['early', 'early'])
  clock.at += HOUR
  assert.equal(await why(run('due')), 'due')
  await vibeSettings({ targetRoot: root, set: ['yammy-interval=off'] })
  assert.equal(await why(run('due')), 'off')
  assert.equal((await run('start', { interval: true })).reason, 'off')
  await vibeSettings({ targetRoot: root, set: ['yammy-interval=1h'] })
  assert.equal(await why(run('due')), 'early')
})

test('a project without an interval gets no file from a reading', async (t) => {
  const { run, file } = await project(t, 'off')
  assert.equal(await why(run('due')), 'off')
  assert.deepEqual([(await run('status')).run, (await run('take', { conversation: ONE })).taken], [null, false])
  await assert.rejects(access(file))
})

test('a run at the interval is left out while a run works, a proposal waits, no quota is left or nothing changed', async (t) => {
  const { root, runtime, run, clock } = await project(t)
  await run('due')
  await run('start', { conversation: ONE, hours: '100' })
  clock.at += 7 * HOUR
  assert.equal(await why(run('due')), 'working')
  await run('finish', { conversation: ONE, state: 'complete' })
  assert.equal(await why(run('due')), 'proposal')
  const put = await run('start', { interval: true })
  assert.deepEqual([put.ok, put.reason, put.run.conversation, put.run.state], [false, 'proposal', ONE, 'complete'])
  assert.equal((await run('status')).interval.reason, 'proposal')
  assert.equal((await run('close', { conversation: ONE })).run.state, 'complete')
  assert.equal(await why(run('due')), 'due')

  await run('start', { interval: true, conversation: TWO })
  await run('finish', { conversation: TWO, state: 'empty' })
  clock.at += 7 * HOUR
  assert.equal(await why(run('due')), 'unchanged')
  await git(root, 'commit', '-q', '--allow-empty', '-m', 'change')
  assert.equal(await why(run('due')), 'due')

  const limit = (extra) => writeFile(limitsFile(runtime), JSON.stringify({ schemaVersion: 1, entries: [{ tool: 'codex', account: 'default', reason: 'usage-limit', resetAt: new Date(clock.at + HOUR).toISOString(), ...extra }] }))
  await mkdir(runtime, { recursive: true })
  await limit()
  assert.equal(await why(run('due')), 'quota')
  await limit({ tool: 'claude' })
  assert.equal(await why(run('due')), 'due')
  await limit({ family: 'sol' })
  assert.equal(await why(run('due')), 'due')
  await limit()
  clock.at += HOUR
  assert.equal(await why(run('due')), 'due')
})

test('the owner starts beside a waiting proposal, which goes on waiting', async (t) => {
  const { run, clock } = await project(t)
  await run('due')
  await run('start', { conversation: ONE })
  assert.equal((await run('start', { conversation: TWO })).reason, 'working')
  await run('finish', { state: 'complete', title: 'A calmer list' })
  assert.equal((await run('start', { conversation: ONE })).reason, 'held')
  assert.equal((await run('start', { conversation: TWO })).ok, true)
  await run('stop', { reason: 'owner' })
  clock.at += 7 * HOUR
  assert.deepEqual([await why(run('due')), (await run('status')).proposals.map((entry) => entry.conversation)], ['proposal', [ONE]])
  await run('take', { conversation: ONE })
  assert.equal(await why(run('due')), 'due')
})

test('a take-over ends a run once and for all', async (t) => {
  const { run, inner, now, runtime } = await project(t)
  const { run: { id } } = await run('start', { conversation: ONE })
  const { next } = await inner('next', { id, text: 'Look at the list first.' })
  assert.deepEqual((await inner('next', { id, text: 'another' })).next, next)
  const taken = await run('take', { conversation: ONE })
  assert.deepEqual([taken.taken, taken.run.state, taken.run.next], [true, 'taken', null])
  const later = [inner('deliver', { id, message: next.id }), inner('next', { id, text: 'more' }), inner('work', { id, work: 'w1' }), run('finish', { id, state: 'complete' }), run('stop', { id, reason: 'error' })]
  assert.deepEqual(await Promise.all(later.map(why)), Array(5).fill('ended'))
  assert.deepEqual((await readYammyRun(runtime, { now })).held, [])
  // A late call of the taken conversation never reaches the run after it.
  const second = await run('start', { conversation: TWO })
  assert.equal((await run('finish', { id, state: 'complete' }, { GUSTA_CONVERSATION: ONE })).reason, 'ended')
  assert.deepEqual([(await run('take', { conversation: ONE })).taken, (await run('status')).run.state], [false, 'working'])
  assert.equal((await run('status')).run.id, second.run.id)
})

test('a late call of an earlier run never reaches the next run of the same conversation', async (t) => {
  const { call, run, runtime, now } = await project(t)
  const { run: { id } } = await run('start', { conversation: ONE })
  await run('take', { conversation: ONE })
  const { run: next } = await run('start', { conversation: ONE })
  const state = () => readYammyRun(runtime, { now })
  assert.equal((await run('finish', { id, state: 'complete' })).reason, 'ended')
  // The planning agent and the code around it name their run. The conversation alone would mean the next one.
  assert.equal((await call('finish', { conversation: ONE, state: 'complete' })).reason, 'no-id')
  assert.equal((await call('stop', { conversation: ONE, reason: 'error' })).reason, 'no-id')
  for (const step of ['next', 'deliver', 'work']) assert.equal((await changeYammyRun(runtime, step, { conversation: ONE }, { now })).reason, 'no-id')
  // A take-over given again for the earlier run, or for one that is not on record, leaves the conversation held.
  assert.deepEqual([(await run('take', { id })).taken, (await state()).held], [false, [ONE]])
  assert.equal((await run('take', { id: 'gone' }, { GUSTA_CONVERSATION: ONE })).reason, 'no-run')
  assert.deepEqual([(await state()).held, (await state()).run.id, (await state()).run.state], [[ONE], next.id, 'working'])
  // The owner needs no id.
  assert.equal((await call('stop', { conversation: ONE, reason: 'owner' })).run.id, next.id)
  await run('take', { conversation: ONE })
  assert.deepEqual((await state()).held, [])
})

test('a run gives its work runs to a late stop after the next run started', async (t) => {
  const { run, inner, clock } = await project(t)
  const { run: made } = await run('start', { conversation: ONE })
  await inner('work', { work: 'w1' })
  clock.at = Date.parse(made.deadline)
  await run('start', { conversation: TWO })
  const stopped = await run('stop', { id: made.id, reason: 'time-limit' })
  assert.deepEqual([stopped.ok, stopped.run.id, stopped.run.reason, stopped.run.works], [true, made.id, 'time-limit', ['w1']])
  assert.equal((await run('status')).run.state, 'working')
})

test('quota counts the accounts routing could use, and the tools are asked only while a limit holds or a run would start', async (t) => {
  const { root, runtime, clock, tools, run, now } = await project(t)
  await vibeSettings({ targetRoot: root, set: ['agents=claude,codex'] })
  const refusing = async () => { throw new Error('no limit holds and no run would start: the tools are not asked') }
  assert.equal((await vibeYammyRun({ step: 'run-due', targetRoot: root }, { now, env: {}, catalog: refusing })).reason, 'early')
  clock.at += 7 * HOUR
  assert.equal(await why(run('due')), 'due')
  const limits = (...entries) => writeFile(limitsFile(runtime), JSON.stringify({ schemaVersion: 1, entries: entries.map((entry) => ({ account: 'default', reason: 'usage-limit', resetAt: new Date(clock.at + HOUR).toISOString(), ...entry })) }))
  await limits({ tool: 'codex' })
  // Claude is allowed and not installed, then signed out, then ready.
  assert.equal(await why(run('due')), 'quota')
  assert.equal((await run('start', { interval: true })).reason, 'quota')
  tools.claude = { ...CLAUDE, loggedIn: false }
  assert.equal(await why(run('due')), 'quota')
  tools.claude = CLAUDE
  assert.equal(await why(run('due')), 'due')
  await limits({ tool: 'codex' }, { tool: 'claude' })
  assert.equal(await why(run('due')), 'quota')
  // Another account of a tool counts while it is signed in.
  tools.codex = { ...CODEX, accounts: [{ label: 'default', loggedIn: true }, { label: 'work', loggedIn: false }] }
  assert.equal(await why(run('due')), 'quota')
  tools.codex.accounts[1].loggedIn = true
  assert.equal(await why(run('due')), 'due')
})

test('no run starts at the interval while no allowed account can run, with or without a limit on record', async (t) => {
  const { runtime, clock, tools, run } = await project(t)
  await run('due')
  clock.at += 7 * HOUR
  const limit = () => writeFile(limitsFile(runtime), JSON.stringify({ schemaVersion: 1, entries: [{ tool: 'codex', account: 'default', reason: 'usage-limit', resetAt: new Date(clock.at + HOUR).toISOString() }] }))
  const heldBack = async () => {
    assert.equal(await why(run('due')), 'quota')
    const start = await run('start', { interval: true })
    assert.deepEqual([start.ok, start.reason], [false, 'quota'])
    assert.equal((await run('status')).run, null)
  }
  // Claude runs and is not allowed.
  tools.claude = CLAUDE
  tools.codex = { ...CODEX, loggedIn: false, accounts: [{ label: 'default', loggedIn: false }] }
  await heldBack()
  await limit()
  await heldBack()
  tools.codex = { installed: false }
  await heldBack()
  // The limit has passed and the account is signed in again: the run that was put off starts.
  clock.at += 2 * HOUR
  await heldBack()
  tools.codex = CODEX
  assert.equal((await run('start', { interval: true })).ok, true)
})

test('a message is delivered once', async (t) => {
  const { run, inner } = await project(t)
  await run('start')
  const { next } = await inner('next', { text: 'first' })
  assert.equal((await inner('deliver', { message: next.id })).ok, true)
  assert.equal(await why(inner('deliver', { message: next.id })), 'no-message')
  assert.notEqual((await inner('next', { text: 'second' })).next.id, next.id)
})

test('a run past its deadline reads as stopped by the time limit', async (t) => {
  const { run, clock, file, inner } = await project(t)
  const { run: made } = await run('start', { conversation: ONE })
  await inner('work', { work: 'w1' })
  clock.at = Date.parse(made.deadline)
  const { run: read } = await run('status')
  assert.deepEqual([read.state, read.reason, read.endedAt], ['stopped', 'time-limit', made.deadline])
  assert.equal(JSON.parse(await readFile(file, 'utf8')).run.state, 'working')
  assert.equal((await run('finish', { state: 'complete' })).reason, 'ended')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).run.reason, 'time-limit')
  // The caller that stops late still learns which work runs to stop.
  const stopped = await run('stop', { reason: 'owner' })
  assert.deepEqual([stopped.ok, stopped.run.reason, stopped.run.works], [true, 'time-limit', ['w1']])
  assert.equal((await run('start', { conversation: TWO })).ok, true)
})

test('refused proposals carry over in short, and the owner alone refuses', async (t) => {
  const { run, runtime, now, file } = await project(t)
  await run('start', { conversation: ONE })
  assert.equal((await run('refuse', { reason: 'no' })).reason, 'no-proposal')
  await run('finish', { state: 'complete', title: 'T'.repeat(300) })
  assert.equal((await run('refuse', { reason: 'no' }, { GUSTA_CONVERSATION: ONE })).reason, 'held')
  await run('take', {}, { GUSTA_CONVERSATION: ONE })
  await run('refuse', { reason: 'Too  loud' }, { GUSTA_CONVERSATION: ONE })
  await run('refuse', { reason: 'again' }, { GUSTA_CONVERSATION: ONE })
  await run('start', { conversation: TWO })
  const { refused } = await readYammyRun(runtime, { now })
  assert.deepEqual(refused.map(({ title, reason }) => [title.length, reason]), [[160, 'Too loud']])
  // The newest ones stay, and so do the last ended runs.
  const state = JSON.parse(await readFile(file, 'utf8'))
  state.refused = Array.from({ length: YAMMY_RUN.refused }, (_, i) => ({ run: `r${i}`, title: `p${i}`, reason: 'no', at: state.run.startedAt }))
  state.earlier = Array.from({ length: YAMMY_RUN.earlier }, (_, i) => ({ id: `r${i}`, conversation: null, state: 'empty' }))
  await writeFile(file, JSON.stringify(state))
  await run('finish', { state: 'complete', title: 'last' })
  await run('refuse', { reason: 'no' })
  await run('start')
  const last = await readYammyRun(runtime, { now })
  assert.deepEqual([last.refused.length, last.refused[0].title, last.refused.at(-1).title, last.earlier.length], [YAMMY_RUN.refused, 'p1', 'last', YAMMY_RUN.earlier])
})

test('a record that cannot be read refuses, and the command answers in JSON', async (t) => {
  const { root, file } = await project(t)
  const call = (...args) => execute(process.execPath, [cli, 'vibe', 'yammy', ...args, '--target', root], { encoding: 'utf8' }).then(({ stdout }) => [0, JSON.parse(stdout)], (error) => [error.code, JSON.parse(error.stdout)])
  const [, started] = await call('run-start', '--series', '--focus', 'lists', '--conversation', ONE)
  assert.deepEqual([started.run.focus, started.run.number, started.run.series, started.series.state], ['lists', 1, started.series.id, 'working'])
  const [code, second] = await call('run-start', '--focus', 'colors')
  assert.deepEqual([code, second.reason, second.run.id], [1, 'working', started.run.id])
  assert.deepEqual((await call('run-continue', '--conversation', TWO))[1].reason, 'working')
  await call('run-stop', '--reason', 'owner')
  const [, next] = await call('run-continue', '--conversation', TWO)
  assert.deepEqual([next.run.number, next.series.id], [2, started.series.id])
  assert.match((await call('run-stop', '--reason', 'error', '--all'))[1].error, /--all/)
  const [, all] = await call('run-stop', '--reason', 'owner', '--all')
  assert.deepEqual([all.run.id, all.series.state, all.series.reason], [next.run.id, 'ended', 'owner'])
  const [, status] = await call('run-status')
  assert.deepEqual([status.series.state, status.series.proposals.map(({ number, state, reason }) => [number, state, reason])], ['ended', [[1, 'stopped', 'owner'], [2, 'stopped', 'owner']]])
  assert.match((await call('list', '--focus', 'x'))[1].error, /--focus/)
  assert.match((await call('list', '--series'))[1].error, /--series/)
  await writeFile(file, '{')
  assert.match((await call('run-status'))[1].error, /손상/)
})

test('a series makes one proposal after another under one deadline, scope and focus', async (t) => {
  const { run, inner, clock, runtime, now } = await project(t)
  const start = await run('start', { series: true, conversation: ONE, focus: 'lists', level: 'ux', hours: '3' })
  const { series, run: first } = start
  assert.deepEqual([first.series, first.number, series.state, series.deadline, series.startedAt, series.focus], [series.id, 1, 'working', first.deadline, first.startedAt, 'lists'])
  await inner('next', { id: first.id, text: `  A  calmer list. ${'x'.repeat(200)}` })
  // While a proposal works, also in the conversation it holds.
  assert.deepEqual([await why(run('continue', { conversation: TWO })), await why(run('continue', { conversation: ONE }))], ['working', 'working'])
  await run('finish', { state: 'complete', title: 'A calmer list' })
  assert.equal(await why(run('continue', { conversation: ONE })), 'held')
  clock.at += HOUR
  // The conversation of the caller, as run-start takes it.
  const next = await run('continue', {}, { GUSTA_CONVERSATION: TWO })
  assert.deepEqual([next.ok, next.series, next.run.conversation, next.run.number, next.run.series, next.run.talk], [true, series, TWO, 2, series.id, []])
  assert.deepEqual([next.run.deadline, next.run.hours, next.run.level, next.run.focus], [first.deadline, 3, 'ux', 'lists'])
  assert.notEqual(next.run.id, first.id)
  const status = await run('status')
  assert.deepEqual(status.series, { ...series, proposals: proposalsOf(await readYammyRun(runtime, { now })) })
  assert.deepEqual(status.series.proposals, [
    { id: first.id, conversation: ONE, number: 1, title: 'A calmer list', want: `A calmer list. ${'x'.repeat(145)}`, state: 'complete', reason: null, takenAt: null, closed: false, refused: false },
    { id: next.run.id, conversation: TWO, number: 2, title: null, want: null, state: 'working', reason: null, takenAt: null, closed: false, refused: false }])
  // The waiting proposal goes on waiting, and its owner still takes it over.
  assert.deepEqual([status.proposals.map(({ id }) => id), status.held], [[first.id], [ONE, TWO]])
  assert.equal((await run('take', { conversation: ONE })).run.takenAt !== null, true)
  assert.equal((await run('status')).run.state, 'working')
})

test('a run without --series ends with its first proposal', async (t) => {
  const { run, runtime, now } = await project(t)
  const { run: made, series } = await run('start', { conversation: ONE })
  assert.deepEqual([series, made.series, made.number], [null, null, 1])
  assert.equal(await why(run('continue', { conversation: TWO })), 'no-run')
  await run('finish', { state: 'complete', title: 'Login' })
  assert.equal(await why(run('continue', { conversation: TWO })), 'no-run')
  assert.deepEqual([(await run('status')).series, proposalsOf(await readYammyRun(runtime, { now }))], [null, []])
  // A run with a series before it is gone too.
  await run('start', { series: true, conversation: TWO })
  await run('stop', { reason: 'owner', all: true })
  assert.equal((await run('start')).series, null)
  assert.equal((await run('status')).series, null)
})

test('the run goes on or ends by the way its proposal ended', async (t) => {
  const { run, clock, file, runtime, now } = await project(t)
  const start = clock.at
  const stop = (reason) => () => run('stop', { reason })
  const ways = {
    complete: [() => run('finish', { state: 'complete', title: 'Login' }), null],
    owner: [stop('owner'), null],
    taken: [() => run('take', { conversation: ONE }), null],
    question: [stop('question'), null],
    repeat: [stop('repeat'), null],
    empty: [() => run('finish', { state: 'empty' }), { reason: null }],
    'usage-limit': [stop('usage-limit'), { reason: 'usage-limit' }],
    error: [stop('error'), { reason: 'error' }],
    'time-limit': [stop('time-limit'), { reason: 'time-limit' }],
    deadline: [async () => { clock.at = start + 2 * HOUR }, { reason: 'time-limit' }],
    all: [() => run('stop', { reason: 'owner', all: true }), { reason: 'owner' }],
  }
  for (const [name, [end, ended]] of Object.entries(ways)) {
    await rm(file, { force: true })
    clock.at = start
    await run('start', { series: true, conversation: ONE })
    await end()
    const { series } = await readYammyRun(runtime, { now })
    assert.deepEqual([series.state, series.reason], ended ? ['ended', ended.reason] : ['working', null], name)
    const next = await run('continue', { conversation: TWO })
    assert.deepEqual([next.ok, next.reason, next.series.id], ended ? [false, 'ended', series.id] : [true, undefined, series.id], name)
  }
  // A deadline that passes between two proposals ends the run too, in every reading.
  await rm(file, { force: true })
  clock.at = start
  const { series } = await run('start', { series: true, conversation: ONE })
  await run('stop', { reason: 'owner' })
  clock.at = Date.parse(series.deadline)
  const read = (await run('status')).series
  assert.deepEqual([read.state, read.reason, read.endedAt], ['ended', 'time-limit', series.deadline])
  assert.equal(JSON.parse(await readFile(file, 'utf8')).series.state, 'working')
  assert.equal(await why(run('continue', { conversation: TWO })), 'ended')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).series.reason, 'time-limit')
})

test('a next proposal needs 20 minutes, and three in a row that ended by a question or repeated talk end the run', async (t) => {
  const { run, clock, file } = await project(t)
  const start = clock.at
  const fresh = async () => {
    await rm(file, { force: true })
    clock.at = start
    await run('start', { series: true, conversation: conversationOf(0) })
  }
  await fresh()
  await run('stop', { reason: 'owner' })
  clock.at = start + 2 * HOUR - YAMMY_RUN.nextMs
  assert.equal((await run('continue', { conversation: TWO })).ok, true)
  await fresh()
  await run('stop', { reason: 'owner' })
  clock.at = start + 2 * HOUR - YAMMY_RUN.nextMs + 1
  const late = await run('continue', { conversation: TWO })
  assert.deepEqual([late.ok, late.reason, late.series.state, late.series.reason, late.run.number], [false, 'late', 'ended', 'late', 1])
  assert.deepEqual([await why(run('continue', { conversation: TWO })), (await run('status')).run.number], ['ended', 1])

  // `reasons`: how each proposal ends, one after another. The last continue answers.
  const row = async (...reasons) => {
    await fresh()
    let answer
    for (const [index, reason] of reasons.entries()) {
      if (reason === 'complete') await run('finish', { state: 'complete', title: `p${index}` })
      else await run('stop', { reason })
      answer = await run('continue', { conversation: conversationOf(index + 1) })
    }
    return [answer.ok, answer.reason, answer.series.reason]
  }
  assert.deepEqual(await row('question', 'repeat', 'question'), [false, 'stuck', 'stuck'])
  for (const between of ['complete', 'owner']) assert.deepEqual(await row('question', between, 'repeat', 'question'), [true, undefined, null], between)
  assert.deepEqual(await row('owner', 'repeat', 'repeat', 'repeat'), [false, 'stuck', 'stuck'])
  // Too little time comes before the three in a row.
  await fresh()
  for (const index of [1, 2]) {
    await run('stop', { reason: 'question' })
    await run('continue', { conversation: conversationOf(index) })
  }
  await run('stop', { reason: 'question' })
  clock.at = start + 2 * HOUR - 1
  assert.equal(await why(run('continue', { conversation: TWO })), 'late')
})

test('a start is refused while a run works, also between two proposals, whatever the focus, and writes nothing', async (t) => {
  const { run, file, runtime, now } = await project(t)
  const { run: first } = await run('start', { series: true, conversation: ONE, focus: 'lists' })
  const refused = async (label, told) => {
    const before = await readFile(file, 'utf8')
    for (const options of [{}, { focus: 'lists' }, { focus: 'colors' }, { series: true }, { focus: 'colors', series: true }]) {
      const { ok, reason, run: named } = await run('start', { conversation: TWO, ...options })
      assert.deepEqual([ok, reason, named.id, named.conversation], [false, 'working', told.id, told.conversation], label)
    }
    assert.equal(await readFile(file, 'utf8'), before, label)
    assert.equal(startRefusal(await readYammyRun(runtime, { now })).run.id, told.id, label)
  }
  await refused('a proposal works', first)
  await run('finish', { state: 'complete', title: 'Login' })
  await refused('between two proposals', first)
  const { run: second } = await run('continue', { conversation: conversationOf(2) })
  await refused('the second works', second)
  await run('finish', { state: 'empty' })
  assert.equal(startRefusal(await readYammyRun(runtime, { now })), null)
  assert.equal((await run('start', { conversation: TWO })).ok, true)
})

test('--all stops the whole run, and waiting and taken proposals stay as they were', async (t) => {
  const { run, inner, runtime, now, file } = await project(t)
  const state = () => readYammyRun(runtime, { now })
  const all = (options = {}) => run('stop', { reason: 'owner', all: true, ...options })
  assert.equal(await why(all()), 'no-run')
  await assert.rejects(run('stop', { reason: 'error', all: true }), /--all/)
  // With a proposal that works: it is stopped and given back for its work runs.
  await run('start', { series: true, conversation: ONE })
  await run('finish', { state: 'complete', title: 'Login' })
  await run('continue', { conversation: TWO })
  await run('take', { conversation: TWO })
  await run('continue', { conversation: conversationOf(3) })
  await inner('work', { work: 'w1' })
  const stopped = await all()
  assert.deepEqual([stopped.ok, stopped.run.state, stopped.run.reason, stopped.run.works, stopped.series.state, stopped.series.reason], [true, 'stopped', 'owner', ['w1'], 'ended', 'owner'])
  const ended = async () => proposalsOf(await state()).map((proposal) => [proposal.state, Boolean(proposal.takenAt)])
  assert.deepEqual(await ended(), [['complete', false], ['taken', true], ['stopped', false]])
  assert.deepEqual((await run('status')).proposals.map(({ title }) => title), ['Login'])
  // Again, for a run that has ended.
  const before = await readFile(file, 'utf8'), again = await all()
  assert.deepEqual([again.ok, again.run, again.series.reason], [true, null, 'owner'])
  assert.equal(await readFile(file, 'utf8'), before)
  // Between two proposals.
  await run('start', { series: true, conversation: conversationOf(4) })
  await run('finish', { state: 'complete', title: 'Search' })
  const between = await all()
  assert.deepEqual([between.ok, between.run, between.series.state, between.series.reason], [true, null, 'ended', 'owner'])
  assert.deepEqual(await ended(), [['complete', false]])
  // The server says that a request to the owner is still written: it ends too, a settled one goes out.
  for (const [settled, expected] of [[false, 'stopped'], [true, 'complete']]) {
    await run('start', { series: true, conversation: conversationOf(settled ? 6 : 5) })
    const { run: made } = await run('finish', { state: 'complete', title: 'Sort' })
    if (settled) await inner('note', { id: made.id, settled: true, state: 'complete' })
    const asked = await changeYammyRun(runtime, 'stop', { all: true, asking: true, reason: 'owner' }, { now })
    assert.deepEqual([asked.run?.id ?? null, (await state()).run.state, asked.series.state], [settled ? null : made.id, expected, 'ended'])
  }
  // Without a series it stops the one working run.
  await run('start', { conversation: conversationOf(7) })
  const single = await all()
  assert.deepEqual([single.run.state, single.run.reason, single.series], ['stopped', 'owner', null])
  assert.equal(await why(all()), 'no-run')
})

test('the interval counts from the start of the run and is left out between two proposals', async (t) => {
  const { run, clock } = await project(t)
  await run('due')
  const start = clock.at
  const { series } = await run('start', { series: true, conversation: ONE, hours: '100' })
  clock.at = start + 7 * HOUR
  assert.equal(await why(run('due')), 'working')
  await run('stop', { reason: 'owner' })
  assert.deepEqual([(await run('due')).reason, (await run('due')).dueAt], ['working', new Date(start + 6 * HOUR).toISOString()])
  const put = await run('start', { interval: true })
  assert.deepEqual([put.ok, put.reason, put.run.conversation], [false, 'working', ONE])
  await run('continue', { conversation: TWO })
  assert.equal(await why(run('due')), 'working')
  await run('stop', { reason: 'owner', all: true })
  assert.equal(await why(run('due')), 'due')
  assert.equal(series.startedAt, new Date(start).toISOString())
  // The last proposal started later than the run did, and the interval counts from the run.
  assert.equal((await run('due')).dueAt, new Date(start + 6 * HOUR).toISOString())
})

test('the limit on the earlier proposals never drops one of the working run', async (t) => {
  const { run, inner, runtime, now } = await project(t)
  await run('start', { series: true, conversation: conversationOf(0), hours: '100' })
  await inner('next', { text: 'first want' })
  const count = YAMMY_RUN.earlier + 3
  for (let index = 1; index < count; index++) {
    await run('stop', { reason: 'owner' })
    assert.equal((await run('continue', { conversation: conversationOf(index) })).ok, true)
  }
  const state = await readYammyRun(runtime, { now }), proposals = proposalsOf(state)
  assert.deepEqual([proposals.map(({ number }) => number), proposals[0].want], [Array.from({ length: count }, (_, index) => index + 1), 'first want'])
  // The next run cuts them to the limit.
  await run('stop', { reason: 'owner', all: true })
  await run('start', { conversation: TWO })
  assert.equal((await readYammyRun(runtime, { now })).earlier.length, YAMMY_RUN.earlier)
})

const everyRun = (state) => [state.run, ...state.earlier]

test('two working runs of the version before are read, each ends alone and no start is accepted until both have ended', async (t) => {
  const context = await project(t)
  const { run, call, runtime, clock, now, file } = context
  const start = clock.at
  const ends = {
    finish: (id) => run('finish', { id, state: 'complete', title: 'Login' }),
    stop: (id) => run('stop', { id, reason: 'owner' }),
    take: (id) => run('take', { id }),
    close: async (id) => { await run('finish', { id, state: 'complete' }); await run('close', { id }) },
    deadline: async () => { clock.at = start + HOUR },
  }
  for (const [name, end] of Object.entries(ends)) for (const target of [0, 1]) {
    clock.at = start
    const runs = ['old-0', 'old-1'].map((id, index) => oldRun(clock, id, [ONE, TWO][index], index === target ? { deadline: new Date(start + HOUR).toISOString() } : {}))
    await oldFile(context, [runs[1], runs[0]])
    const other = runs[1 - target]
    const read = async () => {
      const state = await readYammyRun(runtime, { now })
      const { state: st, deadline, talk, next, focus, landTip } = everyRun(state).find(({ id }) => id === other.id)
      return { st, deadline, talk, next, focus, landTip, held: state.held.includes(other.conversation) }
    }
    const before = await read(), label = `${name} of run ${target}`
    assert.deepEqual([before.st, before.held, before.deadline, (await run('status')).series], ['working', true, other.deadline, null], label)
    assert.equal(await why(call('start', { focus: 'colors' })), 'working', label)
    await end(runs[target].id)
    assert.deepEqual(await read(), before, label)
    assert.deepEqual(workingRuns(await readYammyRun(runtime, { now })).map(({ id }) => id), [other.id], label)
    assert.equal(await why(call('start', { series: true })), 'working', label)
    await call('stop', { id: other.id, reason: 'owner' })
    assert.equal((await call('start', { conversation: conversationOf(1) })).ok, true, label)
    // The ended ones are cut to their short form, which keeps what the planning agent wanted.
    const ended = everyRun(await readYammyRun(runtime, { now })).filter(({ id }) => id.startsWith('old-'))
    assert.deepEqual(ended.map(({ talk, want }) => [talk, want]).sort(), [[undefined, 'want of old-0'], [undefined, 'want of old-1']], label)
    await rm(file, { force: true })
  }
})

test('a run file of the version before with one working run goes on', async (t) => {
  const context = await project(t)
  const { run, runtime, clock, now } = context
  const old = oldRun(clock, 'old', ONE)
  await oldFile(context, [old, { id: 'past', conversation: null, state: 'empty' }])
  assert.deepEqual((await run('status')).working, [old])
  assert.equal(await why(run('start', { conversation: TWO, focus: 'lists' })), 'working')
  const finished = await run('finish', { id: 'old', state: 'complete', title: 'Login' })
  assert.deepEqual([finished.ok, finished.run.state, finished.run.talk], [true, 'complete', old.talk])
  assert.equal((await run('start', { conversation: TWO })).ok, true)
  assert.equal((await readYammyRun(runtime, { now })).run.state, 'working')
})

test('the interval waits while any run of the version before works, also when the one that started last has ended', async (t) => {
  const context = await project(t)
  const { run, clock } = context
  await oldFile(context, [oldRun(clock, 'second', TWO, { state: 'complete', title: 'Colors' }), oldRun(clock, 'first', ONE, { deadline: new Date(clock.at + 100 * HOUR).toISOString() })])
  await run('due')
  clock.at += 7 * HOUR
  assert.equal(await why(run('due')), 'working')
  const put = await run('start', { interval: true })
  assert.deepEqual([put.ok, put.reason, put.run.id], [false, 'working', 'first'])
  const status = await run('status')
  assert.deepEqual([status.run.id, status.interval.reason, status.working.map(({ id }) => id)], ['second', 'working', ['first']])
})

test('a stop or a take-over that names nothing is refused while two runs of the version before work, and takes the one that works', async (t) => {
  const context = await project(t)
  const { call, run, runtime, clock, now, file } = context
  await oldFile(context, [oldRun(clock, 'second', TWO), oldRun(clock, 'first', ONE)])
  const before = await readFile(file, 'utf8')
  assert.deepEqual([await why(call('stop', { reason: 'owner' })), await why(call('take')), await why(call('stop', { reason: 'owner', all: true }))], ['no-id', 'no-id', 'no-id'])
  assert.equal(await readFile(file, 'utf8'), before)
  // The conversation the command runs in names a run.
  assert.equal((await call('stop', { reason: 'owner' }, { GUSTA_CONVERSATION: TWO })).run.id, 'second')
  // One works: it is the one, also beside the run that started after it.
  const taken = await call('take')
  assert.deepEqual([taken.taken, taken.run.id], [true, 'first'])
  assert.deepEqual((await readYammyRun(runtime, { now })).held, [TWO])
  // None works: the last run, as before.
  assert.equal((await call('stop', { reason: 'owner' })).run.id, 'second')
  await run('start', { conversation: conversationOf(1) })
  assert.equal((await call('stop', { reason: 'owner', all: true })).run.conversation, conversationOf(1))
})

test('a working run of the version before is never dropped by the limit on the earlier runs', async (t) => {
  const context = await project(t)
  const { run, runtime, clock, now } = context
  const fillers = Array.from({ length: YAMMY_RUN.earlier }, (_, i) => ({ id: `r${i}`, conversation: null, state: 'empty' }))
  const first = oldRun(clock, 'first', ONE)
  await oldFile(context, [oldRun(clock, 'second', TWO, { state: 'stopped', reason: 'owner' }), ...fillers, first])
  await run('finish', { id: 'first', state: 'complete', title: 'Login' })
  assert.equal((await run('start', { conversation: conversationOf(1) })).ok, true)
  const { earlier } = await readYammyRun(runtime, { now })
  assert.deepEqual([earlier.length, earlier.at(-1).id, earlier.at(-1).state], [YAMMY_RUN.earlier + 1, 'first', 'complete'])
})

const resultLine = { value: '2', met: true, how: 'Two runs', limits: 'Small sample' }
const trialReport = { results: [resultLine, { ...resultLine, met: null }], run: 'node repeat.mjs', open: 'node serve.mjs --host 127.0.0.1 --port $PORT' }

test('trial.json binds strict plain results to the places tried, including a later comparison alone', () => {
  const trial = { questions: [0, 1], plan: { questions } }
  for (const patch of [{ extra: true }, { run: null }, { run: 'a\nb' }, { open: 'x'.repeat(301) }, { results: [resultLine] },
    ...[{ met: 'yes' }, { question: 0 }, { value: 'x'.repeat(121) }, { how: '' }, { limits: 'a\tb' }].map((bad) => ({ results: [resultLine, { ...resultLine, ...bad }] }))]) {
    assert.ok(trialFile(trial, { ...trialReport, ...patch }).error)
  }
  const comparison = { ...trial, questions: [1] }, file = { results: [resultLine], run: null, open: null }
  assert.deepEqual(trialFile(comparison, file), { results: [measured(1)], open: null })
  assert.ok(trialFile(comparison, { ...file, run: 'command' }).error)
})

async function trying(t, bareCore = false) {
  const context = await project(t), { runtime, now, run, root } = context
  if (bareCore) {
    context.clock.at = Date.now() // The handoff also goes through the CLI with its own clock.
    await git(root, 'switch', '--orphan', 'seed')
    await git(root, 'commit', '--allow-empty', '-qm', 'first')
  }
  const { record } = await changeOmakase(runtime, 'start', { hours: 3, participants: PARTICIPANTS }, { now })
  Object.assign(record, { state: 'planning', plan: { questions }, winner: 'i1' })
  planTrial(record)
  await writeFile(omakaseFile(runtime), JSON.stringify(record))
  const trial = async () => (await readOmakase(runtime, { now })).trials.at(-1)
  const started = await run('start', { omakase: 'trial', conversation: ONE })
  assert.equal(started.ok, true)
  assert.equal(started.run.deadline, record.deadline)
  assert.equal((await trial()).state, 'working')
  return { ...context, trial, started: started.run }
}

test('run-trial delegates once from the first commit without ARCH or tasks and leaves land untouched', async (t) => {
  const context = await trying(t, true)
  const { root, now, tools, started, run, trial } = context
  const base = await git(root, 'rev-parse', 'HEAD')
  const calls = []
  const build = (conversation) => vibeYammyRun({ step: 'run-trial', targetRoot: root }, {
    now, env: { GUSTA_WEB_CONVERSATION: conversation },
    inspect: async () => ({ autoProvider: 'codex', providers: [{ provider: 'codex', compatible: true }] }),
    catalog: () => buildCatalog(tools, ['codex']), flags: async () => [],
    execute: async ({ job, provider }) => {
      calls.push(provider)
      assert.notEqual(job.workspace, root)
      assert.equal(await git(job.workspace, 'branch', '--show-current'), 'trial/t1')
      assert.equal(await git(job.workspace, 'rev-parse', 'HEAD'), base)
      assert.equal(await git(job.workspace, 'ls-files', 'spec/ssot', 'spec/tasks'), '')
      assert.ok(job.prompt.includes(JSON.stringify(questions)))
      await writeFile(path.join(job.workspace, 'core.mjs'), 'export const core = true')
      return { outcome: 'completed', summary: 'core', view: 'core.mjs' }
    },
  })
  assert.equal((await build(TWO)).ok, false)
  const result = await build(ONE)
  assert.equal(result.ok, true)
  await assert.rejects(build(ONE), /이미 커밋/)
  assert.deepEqual(calls, ['codex'])
  assert.equal(await git(root, 'rev-parse', 'seed'), base)
  assert.equal(await git(root, 'rev-parse', 'trial/t1^'), base)
  assert.equal(await git(root, 'show', 'trial/t1:core.mjs'), 'export const core = true')
  assert.equal(await git(result.worktree, 'status', '--porcelain'), '')
  const prompt = await readFile(result.promptPath, 'utf8')
  assert.match(prompt, /bare core/)
  assert.doesNotMatch(prompt, /vibe check --tier task|A\/B comparison/)
  const env = { GUSTA_WEB_CONVERSATION: ONE }
  const { folder, branch } = await vibeWorkFolder({ targetRoot: root, env }, { check: { refused: null } })
  assert.notEqual(folder, result.worktree)
  await assert.rejects(git(folder, 'switch', result.branch))
  assert.match((await openWork(context, started)).open, /trial.json/)
  const handoff = () => run('trial', { handoff: true }, env)
  assert.equal((await run('trial', { handoff: true }, { GUSTA_WEB_CONVERSATION: TWO })).ok, false)
  const pending = path.join(result.worktree, 'pending')
  await writeFile(pending, 'unfinished')
  await assert.rejects(handoff())
  assert.equal(await readFile(pending, 'utf8'), 'unfinished')
  await rm(pending)
  const { stdout } = await execute(process.execPath, [cli, 'vibe', 'yammy', 'run-trial', '--handoff', '--json', '--target', root],
    { env: { ...process.env, ...env } })
  const released = JSON.parse(stdout)
  assert.equal(released.branch, result.branch)
  await git(folder, 'switch', released.branch)
  assert.equal(released.commit, result.commit)
  assert.equal(await git(folder, 'rev-parse', 'HEAD'), result.commit)
  await assert.rejects(build(ONE), /이미 커밋/)
  assert.equal((await handoff()).commit, result.commit)
  await writeFile(path.join(folder, 'repeat.mjs'), "import { core } from './core.mjs'; console.log(core)")
  assert.equal((await execute(process.execPath, ['repeat.mjs'], { cwd: folder })).stdout.trim(), 'true')
  await writeFile(path.join(folder, 'trial.json'), JSON.stringify({ ...trialReport, open: null }))
  await git(folder, 'add', 'trial.json', 'repeat.mjs')
  await git(folder, 'commit', '-qm', 'measurements')
  const tip = await git(folder, 'rev-parse', 'HEAD')
  await git(folder, 'switch', branch)
  assert.equal((await openWork(context, started)).open, null)
  assert.equal((await run('finish', { state: 'complete' })).ok, true)
  assert.equal((await trial()).commit, tip)
  assert.equal(await git(folder, 'rev-parse', 'HEAD'), base)
  assert.equal(await git(root, 'rev-parse', 'seed'), base)
  assert.deepEqual(calls, ['codex'])
})

test('only an unlanded trial tip supplies the results, even for direct completion', async (t) => {
  const context = await trying(t), { root, run, started, trial, inner } = context
  const check = () => openWork(context, started)
  assert.match((await check()).open, /trial\/t1.*missing/)
  assert.equal((await run('finish', { state: 'complete' })).ok, false)
  await git(root, 'switch', '-qc', 'trial/t1')
  await git(root, 'commit', '--allow-empty', '-qm', 'core')
  assert.match((await check()).open, /trial.json/)
  const file = path.join(root, 'trial.json')
  await writeFile(file, JSON.stringify({ ...trialReport, results: [] }))
  await git(root, 'add', 'trial.json')
  await git(root, 'commit', '-qm', 'incomplete')
  await writeFile(file, JSON.stringify(trialReport))
  assert.match((await check()).open, /2 results/)
  assert.equal((await trial()).state, 'working')
  await git(root, 'commit', '-qam', 'results')
  const tip = await git(root, 'rev-parse', 'HEAD')
  await git(root, 'switch', '-q', 'main')
  assert.equal((await check()).open, null)
  const finished = await inner('finish', { state: 'complete', commit: 'ignored' })
  assert.equal(finished.run.commit, tip)
  const saved = await trial()
  assert.deepEqual([saved.state, saved.branch, saved.commit, saved.open, saved.results],
    ['done', 'trial/t1', tip, trialReport.open, [measured(0), { ...measured(1), met: null }]])
  const status = await run('status')
  assert.deepEqual([status.proposals, status.run.settled, status.series.state], [[], true, 'ended'])
  assert.equal((await run('start', { omakase: 'trial' })).reason, 'not-due')
})

test('a tip already in land history is refused and repeated failure leaves the trial untried', async (t) => {
  const { root, run, trial } = await trying(t)
  await git(root, 'branch', 'trial/t1')
  await git(root, 'commit', '--allow-empty', '-qm', 'later')
  const refused = await run('finish', { state: 'complete' })
  assert.match(refused.message, /already on the land branch/)
  await run('stop', { reason: 'repeat', detail: refused.message })
  const saved = await trial()
  assert.deepEqual([saved.state, saved.reason, saved.results.map((r) => r.met)], ['left', refused.message, [null, null]])
})

test('owner stop and take leave a trial available to resume, leave records the reason', async (t) => {
  const { run, trial } = await trying(t), working = await trial()
  await run('stop', { reason: 'owner' })
  assert.deepEqual(await trial(), working)
  await run('start', { omakase: 'trial', conversation: TWO })
  await run('take', { conversation: TWO })
  assert.deepEqual(await trial(), working)
  await run('start', { omakase: 'trial' })
  await run('stop', { reason: 'leave', detail: 'No measurement' })
  assert.equal((await trial()).reason, 'No measurement')
})

test('an omakase project starts no run but the step that is due, one at a time and until its own deadline', async (t) => {
  const { run, runtime, now, clock, file } = await project(t)
  const change = await plannedOmakase(runtime, now), record = () => readOmakase(runtime, { now })
  clock.at += 7 * HOUR
  assert.deepEqual(await run('due'), { schemaVersion: 1, ok: true, due: false, reason: 'omakase', dueAt: null })
  for (const options of [{}, { series: true }, { interval: true }]) assert.equal((await run('start', options)).reason, 'omakase')
  assert.equal((await run('start', { omakase: 'f1' })).reason, 'not-due')
  assert.equal(await readFile(file, 'utf8').then(JSON.parse).then(({ run }) => run, () => null), null)
  await assert.rejects(run('start', { omakase: 'foundation', hours: '2' }), /--omakase/)
  const { run: made, series } = await run('start', { omakase: 'foundation', conversation: ONE })
  assert.deepEqual([made.omakase, series.omakase, made.deadline, (await record()).foundation.proposal], ['foundation', 'foundation', (await record()).deadline, made.id])
  assert.equal((await run('start', { omakase: 'foundation', conversation: TWO })).reason, 'working')
  // Its end ends the series, and the next step comes from the record.
  const ended = await run('finish', { state: 'complete', title: 'Foundation' })
  assert.deepEqual([ended.ok, (await record()).foundation.state, (await run('status')).series.state], [true, 'landed', 'ended'])
  assert.equal((await run('continue', { conversation: TWO })).reason, 'omakase')
  // The look of the product is settled before the first feature.
  for (const omakase of ['f1', 'foundation']) assert.equal((await run('start', { omakase })).reason, 'not-due')
  const look = await run('start', { omakase: 'design', conversation: TWO })
  assert.deepEqual([look.run.omakase, (await record()).design.proposal, (await record()).design.state], ['design', look.run.id, 'working'])
  // One that is left ends nothing: the first feature is due.
  await run('stop', { reason: 'leave', detail: 'no way' })
  assert.deepEqual([(await record()).state, (await record()).design.state, (await record()).design.reason], ['building', 'left', 'no way'])
  assert.equal((await run('start', { omakase: 'f2' })).reason, 'not-due')
  assert.equal((await run('start', { omakase: 'f1' })).ok, true)
  // The owner's Stop leaves the feature as it is, and Go on starts it again.
  await change('stop')
  await run('stop', { all: true, reason: 'owner' })
  assert.equal((await run('start', { omakase: 'f1' })).reason, 'not-due')
  await change('go-on')
  assert.equal((await run('start', { omakase: 'f1' })).ok, true)
  await run('stop', { reason: 'repeat' })
  assert.deepEqual((await record()).features.map(({ state, reason }) => [state, reason]), [['left', 'repeat'], ['planned', null]])
  // Once the owner has taken the project over, a run starts as in any other.
  await change('take')
  assert.equal((await run('start', { omakase: 'f2' })).reason, 'not-due')
  assert.equal((await run('start')).ok, true)
})

test('a limit on every account keeps an omakase proposal until it can go on, and an error ends the work', async (t) => {
  const { run, runtime, now, clock } = await project(t), record = () => readOmakase(runtime, { now })
  await builtFoundation(await plannedOmakase(runtime, now))
  await run('start', { omakase: 'f1', conversation: ONE })
  const resetAt = new Date(clock.at + 2 * HOUR).toISOString()
  await writeFile(limitsFile(runtime), JSON.stringify({ schemaVersion: 1, entries: [{ tool: 'codex', account: 'default', reason: 'usage-limit', at: new Date(clock.at).toISOString(), since: new Date(clock.at).toISOString(), resetAt, source: 'reported', hits: 1 }], usage: {} }))
  for (const options of [{}, { all: true }]) {
    // As the server stops a run that no account can go on with.
    const waits = await changeYammyRun(runtime, 'stop', { ...(options.all ? options : { id: (await readYammyRun(runtime, { now })).run.id }), reason: 'usage-limit' }, { now })
    assert.deepEqual([waits.ok, waits.run.state, waits.until, (await record()).waitUntil, (await record()).features[0].state], [true, 'working', resetAt, resetAt, 'working'])
  }
  await run('stop', { reason: 'error', detail: 'broken' })
  assert.deepEqual([(await record()).state, (await record()).end.reason, (await record()).end.detail], ['asking', 'error', 'broken'])
  // An ordinary run ends at its limit.
  const other = await project(t)
  await other.run('start')
  assert.deepEqual([(await other.run('stop', { reason: 'usage-limit' })).run.state, (await changeOmakase(other.runtime, 'stop', {}, { now })).reason], ['stopped', 'no-record'])
})

const outcomes = async (call) => (await call('outcomes'))
const row = ({ title, outcome, level }) => [title, outcome, level]

test('each ended proposal keeps its outcome, and the later of adoption and refusal wins', async (t) => {
  const { run, call, clock, runtime, now, file } = await project(t), owner = { GUSTA_CONVERSATION: ONE }
  const start = clock.at
  await run('start', { conversation: ONE })
  assert.deepEqual((await outcomes(call)).proposals, [], 'a working proposal is not listed')
  assert.equal((await run('adopt', {}, owner)).reason, 'no-proposal')
  clock.at += 10 * 60000
  await run('finish', { state: 'complete', title: 'Login' })
  assert.deepEqual((await outcomes(call)).proposals.map(row), [['Login', 'waiting', 'design']])
  assert.equal((await run('adopt', {}, owner)).reason, 'held')
  assert.equal((await run('adopt', { conversation: ONE })).reason, 'held', "the proposal's own conversation")
  clock.at += 5 * 60000
  await run('take', {}, owner)
  assert.deepEqual((await outcomes(call)).proposals.map((entry) => [entry.outcome, entry.startedAt, entry.endedAt, entry.answeredAt]),
    [['undecided', new Date(start).toISOString(), new Date(start + 10 * 60000).toISOString(), new Date(start + 15 * 60000).toISOString()]])
  assert.equal((await run('adopt', {}, owner)).ok, true)
  assert.equal((await outcomes(call)).counts.adopted, 1)
  const refused = async () => (await readYammyRun(runtime, { now })).refused.length
  await run('refuse', { reason: 'no' }, owner)
  assert.deepEqual([(await outcomes(call)).counts.refused, await refused()], [1, 1])
  await run('adopt', { changed: true }, owner)
  await run('close', {}, owner)
  const { counts, proposals } = await outcomes(call)
  assert.deepEqual([counts.changed, counts.adopted, counts.refused, await refused()], [1, 0, 0, 0])
  assert.equal(JSON.stringify(proposals).includes('want'), false)
  assert.match(renderOutcomes({ counts, proposals }), /Login \| design \| complete \| changed \| 작업 10m \| 첫 글 5m\n1건: .*changed 1/)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).schemaVersion, 1)
})

test('a proposal that ended before the request counts as not asked, also one taken over while it worked', async (t) => {
  const { run, call, clock } = await project(t)
  await run('start', { conversation: ONE })
  await run('stop', { reason: 'error' })
  clock.at += 1000
  await run('start', { conversation: TWO })
  await run('take', {}, { GUSTA_CONVERSATION: TWO })
  const { proposals, counts } = await outcomes(call)
  assert.deepEqual(proposals.map(({ outcome }) => outcome), ['notAsked', 'notAsked'])
  assert.deepEqual([counts.unknown, counts.waiting, counts.undecided], [0, 0, 0])
  assert.match(renderOutcomes({ proposals, counts }), /- \| design \| stopped \(error\) \| notAsked \| 작업 0s \| 첫 글 -/)
})

test('a proposal without a conversation is adopted only after the owner has written', async (t) => {
  const { run, call } = await project(t)
  await run('start')
  await run('finish', { state: 'complete', title: 'Login' })
  const { run: { id } } = await call('status')
  assert.equal((await run('adopt', { id })).reason, 'held')
  assert.equal((await outcomes(call)).counts.waiting, 1)
  await run('take', { id })
  assert.equal((await run('adopt', { id })).ok, true)
  assert.equal((await outcomes(call)).counts.adopted, 1)
})

test('proposals of the version before are read, the taken ones as unknown until the owner decides', async (t) => {
  const { run, call, clock, runtime, file } = await project(t)
  const at = new Date(clock.at).toISOString(), done = { state: 'complete', endedAt: at }
  await oldFile({ runtime, file }, [oldRun(clock, 'taken', ONE, { ...done, takenAt: at }), oldRun(clock, 'refused', null, { ...done, takenAt: at, refused: true }),
    oldRun(clock, 'closed', null, { ...done, closed: true }), oldRun(clock, 'waiting', TWO, done)])
  const read = async () => Object.fromEntries((await outcomes(call)).proposals.map((entry) => [entry.run, entry.outcome]))
  assert.deepEqual(await read(), { taken: 'unknown', refused: 'refused', closed: 'closed', waiting: 'waiting' })
  await run('take', { id: 'taken' })
  await run('close', { id: 'taken' })
  assert.equal((await read()).taken, 'unknown')
  assert.equal((await run('adopt', { id: 'taken' })).ok, true)
  await run('take', { id: 'waiting' })
  assert.deepEqual(await read(), { taken: 'adopted', refused: 'refused', closed: 'closed', waiting: 'undecided' })
})

test('ended proposals stay countable up to the limit, and a waiting one leaves last', async (t) => {
  const { run, call, clock, runtime, now, file } = await project(t)
  await run('start', { conversation: conversationOf(1) })
  await run('finish', { state: 'complete', title: 'first' })
  for (let number = 2; number <= YAMMY_RUN.earlier + 3; number++) {
    clock.at += 1000
    await run('start', { conversation: conversationOf(number) })
    await run('finish', { state: 'empty' })
  }
  assert.equal((await outcomes(call)).proposals.length, YAMMY_RUN.earlier + 3)
  const state = JSON.parse(await readFile(file, 'utf8'))
  const filler = state.outcomes[0]
  state.outcomes = [...Array.from({ length: YAMMY_RUN.outcomes - state.outcomes.length }, (_, i) => ({ ...filler, run: `r${i}` })), ...state.outcomes]
  await writeFile(file, JSON.stringify(state))
  clock.at += 1000
  await run('start', { conversation: TWO })
  await run('finish', { state: 'empty' })
  const kept = (await readYammyRun(runtime, { now })).outcomes
  assert.deepEqual([kept.length, kept.some(({ title }) => title === 'first')], [YAMMY_RUN.outcomes, true])
})

test('an omakase proposal is neither adopted by the owner nor listed', async (t) => {
  const { run, call, runtime, clock, file } = await project(t)
  await oldFile({ runtime, file }, [oldRun(clock, 'made', null, { state: 'complete', omakase: 'foundation' })])
  assert.equal((await run('adopt', { id: 'made' })).reason, 'orchestrated')
  assert.deepEqual((await outcomes(call)).proposals, [])
})

// The working proposal of `kind` of an omakase project in conversation ONE, with the tasks T001 and T002 committed on the
// plan branch, which is main here.
async function omakaseProposal(t, kind = 'f1') {
  const context = await project(t), { root, runtime, now, clock } = context
  for (const id of ['T001', 'T002']) await writeFile(path.join(root, `spec/tasks/${id}.example.md`), `# ${id} Example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/\n\n## goal\nExample.\n`)
  await git(root, 'add', 'spec')
  await git(root, 'commit', '-qm', 'tasks')
  const change = await plannedOmakase(runtime, now)
  await oldFile(context, [oldRun(clock, 'made', ONE, { omakase: kind })])
  const build = (tasks = 'T001,T002', env = { GUSTA_WEB_CONVERSATION: ONE }) => context.call('build', { tasks }, env)
  const edit = async (file, from, to) => writeFile(path.join(root, file), (await readFile(path.join(root, file), 'utf8')).replace(from, to))
  const commit = async () => { await git(root, 'add', '-A', 'spec'); await git(root, 'commit', '-qm', 'change') }
  return { ...context, change, build, edit, commit }
}
const TASK = 'spec/tasks/T001.example.md'
// A refusal says why and to build here, and changes nothing.
async function refused({ file }, answer, reason) {
  const before = await readFile(file, 'utf8')
  const result = await answer()
  assert.deepEqual([result.ok, result.reason], [false, reason])
  assert.match(result.message, /이 세션에서 그대로 만드세요/)
  assert.equal(await readFile(file, 'utf8'), before)
}

test('each kind of omakase proposal with tasks records once that a new session builds them', async (t) => {
  for (const kind of ['foundation', 'design', 'f1', 'repair']) {
    const { build, runtime, now, clock } = await omakaseProposal(t, kind)
    const answer = await build(' T001, T002,T001')
    assert.deepEqual([answer.ok, answer.run.build], [true, { at: new Date(clock.at).toISOString(), tasks: ['T001', 'T002'], id: 'made/build', sent: false }], kind)
    assert.match(answer.message, /턴을 지금 끝내세요/)
    assert.doesNotMatch(answer.message, /\n/)
    assert.deepEqual((await readYammyRun(runtime, { now })).run.build, answer.run.build)
  }
})

test('the server marks the build message as sent once, also told again after the end of the run', async (t) => {
  const { build, runtime, now, run, file } = await omakaseProposal(t)
  const built = (id = 'made') => changeYammyRun(runtime, 'built', { id }, { now })
  assert.deepEqual([(await built()).reason, (await built('none')).reason, (await built(null)).reason], ['no-message', 'no-run', 'no-run'])
  await build()
  const early = await build()
  assert.deepEqual([early.ok, early.reason], [false, 'cut'])
  assert.match(early.message, /아직 시작하지 않았습니다.*이 턴을 끝내세요/)
  assert.equal((await built()).run.build.sent, true)
  const before = await readFile(file, 'utf8')
  assert.equal((await built()).ok, true)
  assert.equal(await readFile(file, 'utf8'), before)
  await refused({ file }, build, 'built')
  await run('stop', { reason: 'error' })
  assert.equal((await built()).ok, true)
  await refused({ file }, build, 'no-working')
})

test('the build message of a run that is over before it was sent is not marked', async (t) => {
  const { build, runtime, now, run } = await omakaseProposal(t)
  await build()
  await run('stop', { reason: 'error' })
  assert.equal((await changeYammyRun(runtime, 'built', { id: 'made' }, { now })).reason, 'ended')
})

test('a building is cut only for the working omakase proposal of the conversation, and not for a release', async (t) => {
  const context = await omakaseProposal(t), { build, clock, change } = context
  await refused(context, () => build('T001', {}), 'no-working')
  await refused(context, () => build('T001', { GUSTA_WEB_CONVERSATION: TWO }), 'no-working')
  for (const [fields, reason] of [[{}, 'not-omakase'], [{ omakase: 'release' }, 'release'], [{ omakase: 'f1', state: 'complete' }, 'no-working']]) {
    await oldFile(context, [oldRun(clock, 'made', ONE, fields)])
    await refused(context, build, reason)
  }
  // The project no longer works.
  await oldFile(context, [oldRun(clock, 'made', ONE, { omakase: 'f1' })])
  await change('stop')
  await refused(context, build, 'no-working')
})

test('a building is cut only when another session finds its tasks and their decisions on the plan branch', async (t) => {
  const context = await omakaseProposal(t), { root, build, edit, commit } = context
  await refused(context, () => build('T001,T003'), 'unpublished')
  // An edit that is not committed, of the task and of the decisions it cites.
  for (const file of [TASK, 'spec/ssot/ARCH.md']) {
    const text = await readFile(path.join(root, file), 'utf8')
    await writeFile(path.join(root, file), `${text}\nmore\n`)
    await refused(context, build, 'differs')
    await writeFile(path.join(root, file), text)
  }
  await rm(path.join(root, TASK))
  await refused(context, build, 'differs')
  await git(root, 'checkout', '-q', '--', TASK)
  await writeFile(path.join(root, 'spec/tasks/T001.other.md'), '# T001 Other\n')
  await refused(context, build, 'duplicate')
  await rm(path.join(root, 'spec/tasks/T001.other.md'))
  // Started here without a commit, then on the plan branch too.
  await edit(TASK, 'st:todo', 'st:doing@300101.ab')
  await refused(context, build, 'started')
  await commit()
  await refused(context, build, 'started')
  await edit(TASK, 'st:doing@300101.ab', 'st:done@300101')
  await commit()
  await refused(context, build, 'started')
  await git(root, 'mv', TASK, 'spec/tasks/done/T001.example.md')
  await commit()
  await refused(context, build, 'started')
  // A blocked task is allowed, and a domain that no named task cites may differ.
  await edit('spec/tasks/T002.example.md', 'st:todo', 'st:blocked@300101')
  await commit()
  await writeFile(path.join(root, 'spec/ssot/OTHER.md'), '# OTHER\n')
  assert.equal((await build('T002')).ok, true)
})

test('with a remote the plan branch is the one fetched from it, and a project without one is refused', async (t) => {
  const context = await omakaseProposal(t), { root, build, edit, commit } = context
  const remote = path.join(root, '..', 'remote.git')
  await execute('git', ['init', '-q', '--bare', remote])
  await git(root, 'remote', 'add', 'origin', remote)
  await refused(context, build, 'unfetched')
  await git(root, 'push', '-q', 'origin', 'main')
  // The local plan branch is ahead of the remote one.
  await edit(TASK, 'Example.', 'Changed.')
  await commit()
  await refused(context, build, 'differs')
  await vibeSettings({ targetRoot: root, set: ['plan=-'] })
  await refused(context, build, 'no-plan')
  await vibeSettings({ targetRoot: root, set: ['plan=main'] })
  await git(root, 'add', 'spec')
  await git(root, 'commit', '-qm', 'plan')
  await git(root, 'push', '-q', 'origin', 'main')
  assert.equal((await build()).ok, true)
})

test('the command takes the task ids and the conversation it runs in', async (t) => {
  const { root, file } = await omakaseProposal(t)
  const command = (...args) => execute(process.execPath, [cli, 'vibe', 'yammy', 'run-build', '--target', root, ...args], { env: { ...process.env, GUSTA_WEB_CONVERSATION: ONE } })
  const before = await readFile(file, 'utf8')
  for (const args of [[], ['--tasks', ''], ['--tasks', 'T001,,T002'], ['--tasks', 'T1'], ['--tasks', 'T001 T002']]) {
    await assert.rejects(command(...args), (error) => /--tasks/.test(JSON.parse(error.stdout).error), args.join(' '))
  }
  assert.equal(await readFile(file, 'utf8'), before)
  const answer = JSON.parse((await command('--tasks', 'T001,T002')).stdout)
  assert.deepEqual([answer.ok, answer.run.build.tasks], [true, ['T001', 'T002']])
})
