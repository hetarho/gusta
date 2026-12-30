import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, execute, git } from './helpers/vibe-fixture.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { limitsFile } from '../src/provider-limits.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { YAMMY_RUN, changeYammyRun, readYammyRun, startRefusal, vibeYammyRun, workingRuns } from '../src/yammy-run.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const HOUR = 3600000
const ONE = '11111111-1111-4111-8111-111111111111', TWO = '22222222-2222-4222-8222-222222222222'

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

test('two starts at the same moment give one run, and the second is told of the first', async (t) => {
  const { run } = await project(t)
  const [a, b] = await Promise.all([run('start', { conversation: ONE }), run('start', { conversation: TWO })])
  const [won, lost] = a.ok ? [a, b] : [b, a]
  assert.equal(won.ok, true)
  assert.deepEqual([lost.ok, lost.reason, lost.run.id, lost.run.state, lost.run.conversation], [false, 'focus', won.run.id, 'working', won.run.conversation])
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
  assert.equal((await run('start', { conversation: TWO })).reason, 'focus')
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
  const [, started] = await call('run-start', '--focus', 'lists')
  assert.equal(started.run.focus, 'lists')
  const [code, second] = await call('run-start')
  assert.deepEqual([code, second.reason, second.run.id], [1, 'focus', started.run.id])
  assert.equal((await call('run-start', '--focus', 'Lists!'))[1].reason, 'same-focus')
  const [, beside] = await call('run-start', '--focus', 'colors')
  assert.equal(beside.ok, true)
  const [full, third] = await call('run-start', '--focus', 'sizes')
  assert.deepEqual([full, third.reason, third.run.id], [1, 'working', beside.run.id])
  const [, status] = await call('run-status')
  assert.deepEqual(status.working.map(({ id }) => id), [started.run.id, beside.run.id])
  assert.deepEqual([(await call('run-stop', '--reason', 'owner'))[1].reason, (await call('run-take'))[1].reason], ['no-id', 'no-id'])
  assert.match((await call('list', '--focus', 'x'))[1].error, /--focus/)
  await writeFile(file, '{')
  assert.match((await call('run-status'))[1].error, /손상/)
})

const all = (state) => [state.run, ...state.earlier]

test('a second run needs a focus of its own, a third is refused and a refused start writes nothing', async (t) => {
  const { run, file, runtime, now } = await project(t)
  const { run: first } = await run('start', { conversation: ONE, focus: 'The start screen, 검색' })
  const before = await readFile(file, 'utf8')
  const refused = async (options) => {
    const { ok, reason, run: told } = await run('start', { conversation: TWO, ...options })
    assert.equal(await readFile(file, 'utf8'), before)
    return [ok, reason, told.id]
  }
  for (const focus of [undefined, '   ', ' -!? ']) assert.deepEqual(await refused({ focus }), [false, 'focus', first.id])
  // The same words, also in another case, spacing, punctuation or Unicode form.
  for (const focus of ['The start screen, 검색', 'the START-screen 검색!', 'thestartscreen' + '검색'.normalize('NFD')]) assert.deepEqual(await refused({ focus }), [false, 'same-focus', first.id])
  const second = await run('start', { conversation: TWO, focus: 'The start screen, 정렬' })
  assert.equal(second.ok, true)
  const two = await readFile(file, 'utf8')
  const third = await run('start', { focus: 'colors' })
  assert.deepEqual([third.ok, third.reason, third.run.id], [false, 'working', second.run.id])
  assert.equal(await readFile(file, 'utf8'), two)
  const state = await readYammyRun(runtime, { now })
  assert.deepEqual(workingRuns(state).map(({ id }) => id), [first.id, second.run.id])
  assert.equal(startRefusal(state, 'colors').reason, 'working')
})

test('a working run without a focus blocks no focus', async (t) => {
  const { run } = await project(t)
  await run('start', { conversation: ONE })
  assert.equal((await run('start', { conversation: TWO, focus: 'lists' })).ok, true)
})

test('what ends one of two runs leaves the other as it was, whichever started first', async (t) => {
  const { run, call, runtime, clock, now, file } = await project(t)
  const start = clock.at
  const ends = {
    finish: (id) => run('finish', { id, state: 'complete', title: 'Login' }),
    stop: (id) => run('stop', { id, reason: 'owner' }),
    take: (id) => run('take', { id }),
    close: async (id) => { await run('finish', { id, state: 'complete' }); await run('close', { id }) },
    deadline: async () => { clock.at = start + HOUR },
  }
  for (const [name, end] of Object.entries(ends)) for (const target of [0, 1]) {
    await rm(file, { force: true })
    clock.at = start
    const runs = []
    for (const [index, conversation] of [ONE, TWO].entries()) {
      const { run: made } = await call('start', { conversation, focus: `focus ${index}`, hours: index === target ? '1' : '3' })
      await changeYammyRun(runtime, 'next', { id: made.id, text: `want ${index}` }, { now })
      runs.push(made)
    }
    const other = runs[1 - target]
    const read = async () => {
      const state = await readYammyRun(runtime, { now })
      const { state: st, deadline, talk, next, focus, landTip } = all(state).find(({ id }) => id === other.id)
      return { st, deadline, talk, next, focus, landTip, held: state.held.includes(other.conversation) }
    }
    const before = await read(), label = `${name} of run ${target}`
    assert.deepEqual([before.st, before.held, before.deadline], ['working', true, other.deadline], label)
    await end(runs[target].id)
    assert.deepEqual(await read(), before, label)
    assert.deepEqual(workingRuns(await readYammyRun(runtime, { now })).map(({ id }) => id), [other.id], label)
    // A later start cuts the ended one to its short form, and the working one stays whole.
    await call('start', { focus: 'a later one' })
    assert.deepEqual(await read(), before, label)
    assert.equal(all(await readYammyRun(runtime, { now })).find(({ id }) => id === runs[target].id).talk, undefined, label)
  }
})

test('the interval waits while any run works, also when the run that started last has ended', async (t) => {
  const { run, clock } = await project(t)
  await run('due')
  const { run: first } = await run('start', { conversation: ONE, hours: '100', focus: 'lists' })
  const { run: second } = await run('start', { conversation: TWO, focus: 'colors' })
  await run('finish', { id: second.id, state: 'complete', title: 'Colors' })
  clock.at += 7 * HOUR
  assert.equal(await why(run('due')), 'working')
  const put = await run('start', { interval: true })
  assert.deepEqual([put.ok, put.reason, put.run.id], [false, 'working', first.id])
  const status = await run('status')
  assert.deepEqual([status.run.id, status.interval.reason, status.working.map(({ id }) => id)], [second.id, 'working', [first.id]])
})

test('a stop or a take-over that names nothing is refused while two runs work, and takes the one that works', async (t) => {
  const { call, run, runtime, now, file } = await project(t)
  const { run: first } = await run('start', { conversation: ONE, focus: 'lists' })
  const { run: second } = await run('start', { conversation: TWO, focus: 'colors' })
  const before = await readFile(file, 'utf8')
  assert.deepEqual([await why(call('stop', { reason: 'owner' })), await why(call('take'))], ['no-id', 'no-id'])
  assert.equal(await readFile(file, 'utf8'), before)
  // The conversation the command runs in names a run.
  assert.equal((await call('stop', { reason: 'owner' }, { GUSTA_CONVERSATION: TWO })).run.id, second.id)
  // One works: it is the one, also beside the run that started after it.
  const taken = await call('take')
  assert.deepEqual([taken.taken, taken.run.id], [true, first.id])
  assert.deepEqual((await readYammyRun(runtime, { now })).held, [TWO])
  const { run: third } = await run('start', { focus: 'lists' })
  const { run: fourth } = await run('start', { focus: 'sizes' })
  await call('stop', { id: fourth.id, reason: 'owner' })
  assert.equal((await call('stop', { reason: 'owner' })).run.id, third.id)
  // None works: the last run, as before.
  assert.equal((await call('stop', { reason: 'owner' })).run.id, fourth.id)
})

test('a working run is never dropped by the limit on the earlier runs', async (t) => {
  const { run, runtime, now, file } = await project(t)
  const { run: first } = await run('start', { conversation: ONE, focus: 'lists' })
  await run('start', { conversation: TWO, focus: 'colors' })
  await run('stop', { reason: 'owner' })
  const state = JSON.parse(await readFile(file, 'utf8'))
  state.earlier = [...Array.from({ length: YAMMY_RUN.earlier }, (_, i) => ({ id: `r${i}`, conversation: null, state: 'empty' })), ...state.earlier]
  await writeFile(file, JSON.stringify(state))
  await run('start', { focus: 'sizes' })
  const { earlier } = await readYammyRun(runtime, { now })
  assert.deepEqual([earlier.length, earlier.at(-1).id, earlier.at(-1).deadline], [YAMMY_RUN.earlier + 1, first.id, first.deadline])
})

test('a run file written for one run is read and its working run goes on', async (t) => {
  const { run, runtime, clock, now, file } = await project(t)
  const old = { id: 'old', conversation: ONE, startedAt: new Date(clock.at).toISOString(), deadline: new Date(clock.at + 2 * HOUR).toISOString(), hours: 2, level: 'design', focus: null,
    state: 'working', reason: null, detail: null, endedAt: null, title: null, closed: false, takenAt: null, refused: false, landTip: null, works: [], next: null, talk: [{ by: 'planner', text: 'want' }] }
  await mkdir(runtime, { recursive: true })
  await writeFile(file, JSON.stringify({ schemaVersion: 1, run: old, earlier: [{ id: 'past', conversation: null, state: 'empty' }], held: [ONE], topics: [], picks: [], refused: [], emptyTip: null, interval: null }))
  assert.deepEqual((await run('status')).working, [old])
  assert.equal((await run('start', { conversation: TWO, focus: 'lists' })).ok, true)
  const finished = await run('finish', { id: 'old', state: 'complete', title: 'Login' })
  assert.deepEqual([finished.ok, finished.run.state, finished.run.talk], [true, 'complete', old.talk])
  assert.equal((await readYammyRun(runtime, { now })).run.state, 'working')
})
