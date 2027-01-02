import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { builtFoundation, plannedOmakase, questions, skipLook } from './helpers/omakase-record.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { executeAgentAdapter, plannerFlags, secondTryMs, providerArguments, providerEnvironment, validateAgentResult } from '../src/agent-adapter.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { SkillPackageError } from '../src/errors.mjs'
import { readOmakase } from '../src/omakase.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { YAMMY_TALK, orchestratorPrompt, plannerPrompt } from '../src/yammy-planner.mjs'
import { OMAKASE_GOAL, OMAKASE_PRODUCT_RULES } from '../src/omakase.mjs'
import { changeYammyRun, readYammyRun, vibeYammyRun } from '../src/yammy-run.mjs'

const TOOL = { installed: true, loggedIn: true, models: [{ model: 'one', efforts: ['medium', 'high'] }] }
const NO_PICK = { kind: '', slug: '', option: '' }
const say = (text, pick = null) => ({ action: 'say', text, pick, reason: 'next step' })
const limit = (tool, models = {}) => Object.assign(new SkillPackageError('limit'), { failure: { kind: 'usage-limit', tool, ...models } })

// A project with a working run, an injected clock and a planning agent that gives `answers` in order (a function is called,
// an Error is thrown). calls: what each session was started with.
async function project(t, answers, { agents = 'codex', efforts = '-', probes = {}, isolate = async () => [], display = 'en', begin = () => ({ focus: 'the start screen' }) } = {}) {
  const { root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'push=false', `agents=${agents}`, `agents-efforts=${efforts}`, 'yammy-level=ux'] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const runtime = path.join(root, '.git/gusta/v1'), clock = { at: Date.parse('2030-01-01T00:00:00Z') }, calls = []
  const deps = { ranking: async () => null, language: async () => display, now: () => clock.at, env: {}, catalog: async (policy) => buildCatalog(Object.fromEntries(policy.tools.map((tool) => [tool, probes[tool] ?? TOOL])), policy.tools), isolate,
    inspect: async () => ({ providers: agents.split(',').map((provider) => ({ provider, compatible: true })) }), flags: async () => [],
    taste: async () => ({ vision: ['VISION-1 [o] Owners compare proposals.'], project: [{ key: 'design/calm', principle: 'Keep lists still.' }], global: [] }),
    execute: async (call) => {
      calls.push(call)
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return typeof answer === 'function' ? answer(call) : answer
    } }
  const call = (step, options = {}) => vibeYammyRun({ step: `run-${step}`, targetRoot: root, ...options }, deps)
  const { run } = await call('start', await begin({ root, runtime, now: deps.now }))
  const answer = async (text) => { const file = path.join(runtime, 'answer.txt'); await writeFile(file, text); return file }
  const next = async (text) => call('next', { id: run.id, ...(text ? { file: await answer(text) } : {}) })
  return { root, runtime, clock, calls, answers, call, next, id: run.id, read: async () => (await readYammyRun(runtime, { now: deps.now })).run }
}

function checkShowcaseJudgment(prompt, decision) {
  const judgment = prompt.split('## How you judge')[1].split('## ')[0]
  assert.ok(judgment.includes(`open the latest pictures named by the coordinator before you ${decision}`))
  assert.match(judgment, /neither files nor a reason, ask it once for the pictures, then go on/)
  assert.match(judgment, /cannot open a file, say so and why/)
  assert.match(judgment, /You start no browser/)
}

test('the prompt holds the purpose, the principles, the scope, the focus, the time, the refused proposals and the last answer', () => {
  const at = Date.parse('2030-01-01T00:00:00Z'), long = 'x'.repeat(YAMMY_TALK.maxBytes + 500)
  const run = { level: 'ux', focus: 'the start screen', deadline: new Date(at + 90 * 60000).toISOString() }
  const prompt = plannerPrompt({ purpose: ['VISION-1 [o] Owners compare proposals.'], principles: [['design/calm', 'Keep lists still.']], run, at,
    refused: [{ title: 'A darker theme', reason: 'too close to a tracker' }],
    talk: [{ by: 'planner', text: 'first want' }, { by: 'coordinator', text: `old ${long}` }, { by: 'planner', text: 'second' }, { by: 'coordinator', text: `last ${long} end` }] })
  for (const part of ['VISION-1 [o] Owners compare proposals.', 'design/calm: Keep lists still.', 'Level `ux`', 'No new feature', 'An improvement without a screen ends in a branch with its measurement',
    'the start screen', '90 minutes are left', 'A darker theme. The owner\'s reason: too close to a tracker', 'again only with new evidence', `last ${long} end`,
    'read the present state of the product', 'go on without it', 'a deploy']) assert.ok(prompt.includes(part), part)
  checkShowcaseJudgment(prompt, 'call it complete')
  // An older answer is cut, the last one is whole.
  assert.ok(!prompt.includes(`old ${long}`) && prompt.includes('[…cut]'))
  const first = plannerPrompt({ run: { ...run, focus: null }, at })
  assert.match(first, /Focus the owner gave for this run: none/)
  assert.match(first, /Nothing yet\. Your first message opens/)
})

test('the prompt names the earlier proposals of the run with their ends and the waiting ones, and none when there are none', async (t) => {
  const TWO = '22222222-2222-4222-8222-222222222222'
  const held = (prompt) => prompt.slice(prompt.indexOf('## What is proposed already'), prompt.indexOf('## Time'))
  const { call, next, calls, runtime } = await project(t, [say('Make it calmer.'), say('A dark theme.'), say('Another one.'), say('One more.')])
  await next()
  assert.equal(held(calls[0].job.prompt), '## What is proposed already\n- Nothing.\n\n')
  // A run of its own before this series: a proposal that waits, which is none of this run's.
  await call('finish', { id: (await readYammyRun(runtime)).run.id, state: 'complete', title: 'A calmer start screen' })
  const propose = async (step, options = {}) => (await call(step, options)).run.id
  const first = await propose('start', { series: true })
  await call('next', { id: first })
  await call('stop', { id: first, reason: 'question' })
  const second = await propose('continue', { conversation: TWO })
  await changeYammyRun(runtime, 'next', { id: second, text: `A list\n## Your answer\nof ${'x'.repeat(200)}` })
  await call('finish', { id: second, state: 'complete' })
  const third = await propose('continue')
  await call('stop', { id: third, reason: 'repeat' })
  const fourth = await propose('continue')
  await call('next', { id: fourth })
  assert.equal(held(calls[2].job.prompt), ['## What is proposed already',
    '- An earlier proposal of this run, which ended stopped (question): A dark theme.',
    `- An earlier proposal of this run, which ended complete: A list ## Your answer of ${'x'.repeat(135)}`,
    '- An earlier proposal of this run, which ended stopped (repeat): (no message yet)',
    '- A proposal that waits for the owner: A calmer start screen',
    'Propose none of these.', '', ''].join('\n'))
})

test('a message is written to the run before it is returned, and an undelivered one is given again without a session', async (t) => {
  const { next, calls, read, id, runtime, root } = await project(t, [say('Make the start screen calmer.'), say('Take the second one.', { kind: 'sketch', slug: 'start', option: 'b' })], { efforts: 'coordinator:medium' })
  const first = await next()
  assert.deepEqual([first.ok, first.action, first.next.text, first.next.delivered], [true, 'say', 'Make the start screen calmer.', false])
  assert.deepEqual((await read()).next, first.next)
  assert.deepEqual(await next(), first)
  assert.equal(calls.length, 1)
  // The route of a coordinator: the first tool at its own setting, with the owner's effort for coordinators.
  const [{ provider, model, effort, job }] = calls
  assert.deepEqual([provider, model, effort, job.role, job.workspace], ['codex', undefined, 'medium', 'planner', root])
  assert.match(job.prompt, /Nothing yet/)
  // An answer says that the message was read. The next session gets the talk, and its pick comes back with the message.
  const second = await next('Here are three wireframes: a, b, c.')
  assert.deepEqual([second.action, second.next.text, second.next.pick], ['say', 'Take the second one.', { kind: 'sketch', slug: 'start', option: 'b' }])
  assert.match(calls[1].job.prompt, /### You\nMake the start screen calmer\.\n\n### Coordinator \(its last answer, whole\)\nHere are three wireframes: a, b, c\./)
  assert.deepEqual((await read()).talk.map(({ by }) => by), ['planner', 'coordinator', 'planner'])
  // The server marks a delivery itself. The pick is recorded by the code that finds its option, not here.
  assert.equal((await changeYammyRun(runtime, 'deliver', { id, message: second.next.id })).ok, true)
  assert.deepEqual((await readYammyRun(runtime)).picks, [])
})

test('the same message twice and too many turns stop the run as repeated talk', async (t) => {
  const twice = await project(t, [say('Make it calmer.'), say('  Make it calmer. ')])
  await twice.next()
  const repeated = await twice.next('Done.')
  assert.deepEqual([repeated.action, repeated.reason, repeated.run.state, repeated.run.reason], ['stop', 'repeat', 'stopped', 'repeat'])
  assert.equal((await twice.next()).reason, 'ended')

  const long = await project(t, Array.from({ length: YAMMY_TALK.maxTurns }, (_, index) => say(`message ${index}`)))
  for (let index = 0; index < YAMMY_TALK.maxTurns; index++) assert.equal((await long.next(index ? 'ok' : '')).action, 'say')
  const stopped = await long.next('ok')
  assert.deepEqual([stopped.action, stopped.reason, long.calls.length], ['stop', 'repeat', YAMMY_TALK.maxTurns])
  assert.match(stopped.detail, /longer than 40 messages/)
})

test('complete, nothing worth proposing and a question to the owner end the run', async (t) => {
  const done = await project(t, [{ action: 'complete', text: 'A calmer start screen', pick: null, reason: 'it works' }])
  const complete = await done.next()
  assert.deepEqual([complete.action, complete.text, complete.run.state, complete.run.title], ['complete', 'A calmer start screen', 'complete', 'A calmer start screen'])
  const none = await project(t, [{ action: 'empty', text: 'Nothing is worth proposing now.', pick: null, reason: 'all good' }])
  const empty = await none.next()
  assert.deepEqual([empty.action, empty.text, empty.run.state], ['empty', 'Nothing is worth proposing now.', 'empty'])
  // What the planning agent may not approve: it goes on without (a message) or the run ends with the question.
  const asked = await project(t, [say('Go on without publishing it.'), { action: 'ask', text: 'May this be published at a public address?', pick: null, reason: 'only the owner can' }])
  assert.equal((await asked.next()).next.text, 'Go on without publishing it.')
  const question = await asked.next('I need your approval to publish.')
  assert.deepEqual([question.action, question.text, question.reason, question.run.state, question.run.reason, question.run.detail],
    ['ask', 'May this be published at a public address?', 'question', 'stopped', 'question', 'May this be published at a public address?'])
})

test('a usage limit moves to the next tool by the limits record and stops the run only when none is left', async (t) => {
  const moved = await project(t, [limit('codex'), say('Make it calmer.')], { agents: 'codex,claude' })
  assert.equal((await moved.next()).action, 'say')
  assert.deepEqual(moved.calls.map(({ provider }) => provider), ['codex', 'claude'])
  const { entries } = JSON.parse(await readFile(path.join(moved.runtime, 'limits.json'), 'utf8'))
  assert.deepEqual(entries.map(({ tool, reason }) => [tool, reason]), [['codex', 'usage-limit']])
  const none = await project(t, [limit('codex'), limit('claude')], { agents: 'codex,claude' })
  const stopped = await none.next()
  assert.deepEqual([stopped.action, stopped.reason, stopped.run.reason, none.calls.length], ['stop', 'usage-limit', 'usage-limit', 2])
})

test('a limit on one model family leaves the other models of the account', async (t) => {
  const claude = { installed: true, loggedIn: true, models: ['sonnet', 'opus'].map((model) => ({ model, efforts: ['medium', 'high'] })) }
  const scoped = await project(t, [limit('claude', { family: 'opus' }), say('Make it calmer.')], { agents: 'claude', probes: { claude } })
  assert.equal((await scoped.next()).action, 'say')
  assert.deepEqual(scoped.calls.map(({ provider, model }) => [provider, model]), [['claude', undefined], ['claude', 'sonnet']])
  // A limit that names models which the route it came from does not run holds the account: the same session never starts twice.
  const other = await project(t, [limit('claude', { families: ['opus'] })], { agents: 'claude', probes: { claude } })
  assert.deepEqual([(await other.next()).reason, other.calls.length], ['usage-limit', 1])
})

test('a tool whose models could not be read runs at its own setting', async (t) => {
  const unread = await project(t, [say('Make it calmer.')], { probes: { codex: { installed: true, loggedIn: true, models: [], error: 'help-unparsed' } } })
  assert.equal((await unread.next()).action, 'say')
  assert.deepEqual(unread.calls.map(({ provider, model }) => [provider, model]), [['codex', undefined]])
})

test('the time limit of the run comes before what a session ends with, and no session starts after it', async (t) => {
  const MINUTE = 60000
  const late = (answer) => async (clock, deadline) => { clock.at = deadline + 1; if (answer instanceof Error) throw answer; return answer }
  const ending = async (answer, options) => {
    const made = await project(t, [], options), deadline = Date.parse((await made.read()).deadline)
    return { ...made, deadline, push: (...list) => made.answers.push(...list.map((entry) => typeof entry === 'function' ? () => entry(made.clock, deadline) : entry)) }
  }
  // A question that arrives after the time limit never reaches the owner.
  const asked = await ending()
  asked.push(late({ action: 'ask', text: 'May this be published?', pick: null, reason: 'r' }))
  const question = await asked.next()
  assert.deepEqual([question.action, question.reason, question.text, question.run.reason], ['stop', 'time-limit', undefined, 'time-limit'])
  // An error after it is the time limit too.
  const broken = await ending()
  broken.push(late(new Error('spawn failed')))
  assert.deepEqual([(await broken.next()).reason, (await broken.read()).reason], ['time-limit', 'time-limit'])
  // The next account or tool gets what is left of the run, and nothing starts after the limit.
  const moved = await ending(null, { agents: 'codex,claude' })
  moved.clock.at = moved.deadline - 10 * MINUTE
  moved.push(async (clock) => { clock.at += 4 * MINUTE; throw limit('codex') }, say('Finish with what works.'))
  assert.equal((await moved.next()).action, 'say')
  assert.deepEqual(moved.calls.map(({ job }) => job.timeoutMs), [10 * MINUTE, 6 * MINUTE])
  const over = await ending(null, { agents: 'codex,claude' })
  over.push(late(limit('codex')), say('Too late.'))
  const stopped = await over.next()
  assert.deepEqual([stopped.action, stopped.reason, over.calls.length], ['stop', 'time-limit', 1])
  // The check of the tool takes time too: the session gets what is left after it, and none starts when the limit passed
  // during it.
  const waits = (ms) => ({ isolate: async () => { waits.clock.at += ms; return [] } })
  const checked = await ending(null, waits(4 * MINUTE))
  waits.clock = checked.clock
  checked.clock.at = checked.deadline - 10 * MINUTE
  checked.push(say('Go on.'))
  assert.equal((await checked.next()).action, 'say')
  assert.deepEqual(checked.calls.map(({ job }) => job.timeoutMs), [6 * MINUTE])
  const passed = await ending(null, waits(2 * MINUTE))
  waits.clock = passed.clock
  passed.clock.at = passed.deadline - MINUTE
  passed.push(say('Too late.'))
  const cut = await passed.next()
  assert.deepEqual([cut.action, cut.reason, passed.calls.length], ['stop', 'time-limit', 0])
})

test('a tool that cannot keep the session to reading is passed over', async (t) => {
  const asked = []
  const kept = await project(t, [say('Make it calmer.')], { agents: 'codex,claude', isolate: async (tool) => { asked.push(tool); return tool === 'codex' ? null : ['--kept'] } })
  assert.equal((await kept.next()).action, 'say')
  assert.deepEqual([asked, kept.calls.map(({ provider, flags }) => [provider, flags])], [['codex', 'claude'], [['claude', ['--kept']]]])
  const none = await project(t, [], { isolate: async () => null })
  assert.deepEqual([(await none.next()).reason, none.calls.length], ['usage-limit', 0])
})

test('an answer that could not be read, and any other failure, stop the run with the reason', async (t) => {
  const malformed = await project(t, [Object.assign(new SkillPackageError('text is empty'), { format: true })])
  const stopped = await malformed.next()
  assert.deepEqual([stopped.action, stopped.reason, stopped.run.reason], ['stop', 'error', 'error'])
  assert.match(stopped.detail, /could not be read twice: text is empty/)
  const broken = await project(t, [new Error('spawn failed')])
  assert.deepEqual([(await broken.next()).reason, (await broken.read()).detail], ['error', 'spawn failed'])
})

test('the owner\'s take-over during a session drops its message, and a wrong call is refused', async (t) => {
  const taken = await project(t, [async () => { await taken.call('take', { id: taken.id }); return say('Too late.') }])
  const { call, id } = taken, dropped = await taken.next()
  assert.deepEqual([dropped.ok, dropped.reason, (await taken.read()).next], [false, 'ended', null])
  assert.equal((await call('next', { id: 'no-such-run' })).reason, 'no-run')
  await assert.rejects(call('next', {}), /--id/)
  await assert.rejects(call('next', { id, focus: 'x' }), /--focus/)
})

test('the answer of the planning agent has a strict form', () => {
  const valid = (value) => validateAgentResult('planner', value)
  assert.deepEqual(valid({ action: 'say', text: 'Go on.', pick: NO_PICK, reason: 'r' }), { action: 'say', text: 'Go on.', pick: null, reason: 'r' })
  assert.deepEqual(valid({ action: 'say', text: 'b', pick: { kind: 'showcase', slug: 's', option: 'b' }, reason: '' }).pick, { kind: 'showcase', slug: 's', option: 'b' })
  for (const wrong of [{ action: 'go', text: 'x', pick: NO_PICK, reason: '' }, { action: 'say', text: ' ', pick: NO_PICK, reason: '' }, { action: 'say', text: 'x', reason: '' },
    { action: 'complete', text: 'x', pick: { kind: 'sketch', slug: 's', option: 'a' }, reason: '' }, { action: 'say', text: 'x', pick: { kind: 'sketch', slug: 's', option: '' }, reason: '' }]) {
    assert.throws(() => valid(wrong), SkillPackageError)
  }
})

test('the session reads and cannot write on every tool', () => {
  const files = { schema: 's.json', result: 'r.json' }
  const claude = providerArguments('claude', 'planner', files, null, { flags: ['--strict-mcp-config'], headlessMcp: 'inherit' })
  const value = (name) => claude[claude.indexOf(name) + 1]
  assert.deepEqual([value('--permission-mode'), value('--permission-prompts'), value('--tools')], ['plan', 'none', 'Bash,Read,Glob,Grep'])
  assert.equal(value('--allowedTools'), 'Read,Glob,Grep,Bash(git diff *),Bash(git show *),Bash(git log *),Bash(git status *),Bash(git ls-files *)')
  assert.ok(claude.includes('--strict-mcp-config'))
  // Codex: its sandbox, no tool that reaches outside and no MCP server. The shell and the pictures stay for reading.
  const off = ['-c', 'mcp_servers={"notes"={enabled=false}}']
  const codex = providerArguments('codex', 'planner', files, null, { flags: off })
  assert.equal(codex[codex.indexOf('--sandbox') + 1], 'read-only')
  const set = codex.filter((value, index) => codex[index - 1] === '-c')
  for (const value of ['web_search="disabled"', 'features.apps=false', 'features.plugins=false', 'features.multi_agent=false', 'features.browser_use=false', off[1]]) assert.ok(set.includes(value), value)
  assert.ok(!set.some((value) => /shell_tool|view_image/.test(value)))
  assert.ok(!providerArguments('codex', 'reviewer', files, null, { flags: off }).includes(off[1]))
  const agy = providerArguments('agy', 'planner', files, null)
  assert.equal(agy[agy.indexOf('--mode') + 1], 'plan')
  assert.throws(() => providerArguments('claude', 'planner', files, null, { permissionMode: 'bypass' }), /permission mode/)
})

test('the gusta CLI refuses every command of the planning agent\'s session', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-planner-cli-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(providerEnvironment('codex', { PATH: '/bin' }, null, 'planner').GUSTA_ROLE, 'planner')
  assert.equal(providerEnvironment('codex', { PATH: '/bin' }, null, 'scout').GUSTA_ROLE, undefined)
  const cli = new URL('../bin/gusta.mjs', import.meta.url).pathname
  for (const args of [['vibe', 'status'], ['taste', 'list'], ['--version']]) {
    const refused = await promisify(execFile)(process.execPath, [cli, ...args], { cwd: root, env: { ...process.env, GUSTA_ROLE: 'planner' } }).catch((error) => error)
    assert.deepEqual([refused.code, /runs no gusta command/.test(refused.stderr), refused.stdout], [1, true, ''], args.join(' '))
  }
  // Codex: a server that would stay, or a CLI that cannot be asked, keeps the planning agent off the tool.
  const stub = (body) => writeFile(path.join(root, 'codex'), `#!${process.execPath}\n${body}`, { mode: 0o755 })
  const env = { ...process.env, PATH: root }
  // The stub answers `mcp list` with one server and runs the command of `sandbox` as `mode` says: refused (the write
  // fails), open (the command runs unsandboxed) or down (the sandbox does not start).
  const codex = (listed, mode) => stub(`const args=process.argv.slice(2),at=args.indexOf('sandbox')
if(at<0){const off=args.some(a=>a.startsWith('mcp_servers='));console.log(JSON.stringify(${listed}))}
else if('${mode}'==='down')process.exit(1)
else if('${mode}'==='refused')process.exit(require('node:child_process').spawnSync(args[at+2],['-e','process.exit(0)']).status)
else process.exit(require('node:child_process').spawnSync(args[at+2],args.slice(at+3)).status)`)
  const switched = `[{name:'notes',enabled:!off}]`, off = ['-c', 'mcp_servers={"notes"={enabled=false}}']
  await codex(switched, 'refused')
  assert.deepEqual(await plannerFlags('codex', { env, cwd: root }), off)
  await codex(`[{name:'notes',enabled:true}]`, 'refused')
  assert.equal(await plannerFlags('codex', { env, cwd: root }), null)
  // The mark is one the session's shell can drop, so Codex runs the planning agent only where its sandbox starts and
  // refuses a write.
  for (const mode of ['down', 'open']) {
    await codex(switched, mode)
    assert.equal(await plannerFlags('codex', { env, cwd: root }), null, mode)
  }
  await stub(`process.exit(2)`)
  assert.equal(await plannerFlags('codex', { env, cwd: root }), null)
  assert.deepEqual(await plannerFlags('claude', { env, cwd: root }), [])
  // agy: a server or a plugin that is switched on keeps the planning agent off the tool.
  const agy = (mcp) => writeFile(path.join(root, 'agy'), `#!${process.execPath}\nconsole.log(process.argv[2]==='mcp'?${JSON.stringify(mcp)}:'No plugins installed.')`, { mode: 0o755 })
  await agy('No MCP servers configured.')
  assert.deepEqual(await plannerFlags('agy', { env, cwd: root }), [])
  await agy('NAME STATE\nnotes stdio disabled')
  assert.deepEqual(await plannerFlags('agy', { env, cwd: root }), [])
  await agy('NAME STATE\nnotes stdio enabled')
  assert.equal(await plannerFlags('agy', { env, cwd: root }), null)
})

test('the second try of a session never takes more than what is left of its time', () => {
  const MINUTE = 60000
  // A corrected answer: ten minutes at most. A session sent back to its work: the time of the first try.
  assert.deepEqual([secondTryMs(false, 30 * MINUTE), secondTryMs(false, undefined), secondTryMs(true, 30 * MINUTE), secondTryMs(true, undefined)], [10 * MINUTE, 10 * MINUTE, 30 * MINUTE, undefined])
  // The planning agent, also after agy ended its run at a command: the rest of its time bounds both.
  assert.deepEqual([secondTryMs(true, 15 * MINUTE, 2 * MINUTE), secondTryMs(false, 15 * MINUTE, 2 * MINUTE), secondTryMs(false, 15 * MINUTE, 12 * MINUTE)], [2 * MINUTE, 2 * MINUTE, 10 * MINUTE])
})

test('a malformed answer goes back to the same session once with the error and then fails as a format error', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-planner-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const body = (second) => `const fs=require('node:fs');let text='';process.stdin.on('data',c=>text+=c);process.stdin.on('end',()=>{const args=process.argv.slice(2);fs.appendFileSync('calls.jsonl',JSON.stringify({args,text})+'\\n');const resumed=args.includes('--resume');console.log(JSON.stringify({type:'result',is_error:false,structured_output:resumed?${second}:{action:'say',text:'',pick:{kind:'',slug:'',option:''},reason:''}}))})`
  const run = async (second) => {
    await rm(path.join(root, 'calls.jsonl'), { force: true })
    await writeFile(path.join(root, 'claude'), `#!${process.execPath}\n${body(second)}`, { mode: 0o755 })
    const outcome = await executeAgentAdapter({ provider: 'claude', job: { schemaVersion: 1, role: 'planner', workspace: root, prompt: 'The talk so far' }, env: { ...process.env, PATH: root }, log: () => {} }).catch((error) => error)
    return { outcome, calls: (await readFile(path.join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)) }
  }
  const repaired = await run(`{action:'say',text:'Go on.',pick:{kind:'',slug:'',option:''},reason:'r'}`)
  assert.deepEqual([repaired.outcome.action, repaired.outcome.text, repaired.outcome.pick, repaired.calls.length], ['say', 'Go on.', null, 2])
  assert.match(repaired.calls[0].text, /run no gusta command[\s\S]*The talk so far/)
  assert.match(repaired.calls[1].text, /The host rejected your final JSON: text is empty/)
  const failed = await run('null')
  assert.deepEqual([failed.outcome instanceof SkillPackageError, failed.outcome.format, failed.calls.length], [true, true, 2])
})

// ---- The orchestrator of an omakase project in this seat (ARCH-59)

const step = (action, text, more = {}) => ({ action, text, pick: null, reason: 'it serves the want', decisions: [], ...more })
const PROBES = { claude: { installed: true, loggedIn: true, models: [{ model: 'opus', efforts: ['high'] }] }, codex: { installed: true, loggedIn: true, models: [{ model: 'gpt-sol', efforts: ['high'] }] } }
// A working proposal of the omakase project for `on`: the first feature, else the foundation or the look.
async function omakase(t, answers, { on = 'f1', prepare = async () => {}, saved, ...options } = {}) {
  let change
  const made = await project(t, answers, { agents: 'claude,codex', probes: PROBES, ...options, begin: async ({ runtime, now }) => {
    change = await plannedOmakase(runtime, now, { language: saved })
    if (on === 'design') for (const state of ['working', 'landed']) await change('foundation', { state })
    else if (on !== 'foundation') await builtFoundation(change)
    await prepare(change)
    return { omakase: on }
  } })
  const land = async (files, message = 'work') => {
    for (const [file, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(made.root, file)), { recursive: true }); await writeFile(path.join(made.root, file), text) }
    await git(made.root, 'add', '.')
    await git(made.root, 'commit', '-qm', message)
    return git(made.root, 'rev-parse', 'HEAD')
  }
  return { ...made, change, land, record: () => readOmakase(made.runtime, { now: () => made.clock.at }) }
}

test('the orchestrator is told its feature, the plan, its decisions and the unread advice, and an answer marks the advice as read', async (t) => {
  const p = await omakase(t, [step('say', 'I want a timer.', { decisions: [{ about: 'sound', choice: 'a soft bell', reason: 'calm' }] }), step('say', 'Take the second.', { pick: { kind: 'sketch', slug: 'timer', option: 'b' } })],
    { prepare: async (change) => { await change('decide', { about: 'layout', choice: 'one column', reason: 'reads well' }); await change('advice', { text: 'larger type' }) } })
  assert.equal((await p.next()).next.text, 'I want a timer.')
  const { job } = p.calls[0]
  assert.equal(job.role, 'omakase-seat')
  assert.match(job.prompt, /latest pictures named by the coordinator before you pick a variant[\s\S]*You start no browser/)
  for (const part of ['This one feature of the plan and no other: {"title":"Title 1","want":"want 1"}', '"title":"Title 2"', '"choice":"one column"', '"larger type"', 'is final', 'You adopt a proposal',
    'You never approve a rights request', 'a remote repository', 'an environment value', 'a matter of personal data or security', 'design/calm']) assert.ok(job.prompt.includes(part), part)
  assert.doesNotMatch(job.prompt, /`(ask|empty)`/)
  assert.ok((await p.record()).advice[0].readAt)
  await p.next('Here are two wireframes: a and b.')
  assert.doesNotMatch(p.calls[1].job.prompt, /larger type/)
  // A pick stands among the decisions with its reason.
  assert.deepEqual((await p.record()).decisions.map(({ about, choice, reason }) => [about, choice, reason]),
    [['layout', 'one column', 'reads well'], ['sound', 'a soft bell', 'calm'], ['timer', 'b', 'it serves the want']])
  // The report finds the decisions of a step by it.
  assert.deepEqual((await p.record()).decisions.map(({ step, cycle }) => [step, cycle]), [[undefined, undefined], ['f1', 1], ['f1', 1]])
})

test('complete needs a new commit on the land branch and every task of it done, and the refusal is told in the next prompt', async (t) => {
  const p = await omakase(t, [step('complete', 'A timer'), step('say', 'Land it.')])
  assert.deepEqual([(await p.next()).next.text, p.calls.length], ['Land it.', 2])
  assert.doesNotMatch(p.calls[0].job.prompt, /last answer was refused/)
  assert.match(p.calls[1].job.prompt, /You called this complete, but the land branch has no new commit since this proposal began/)
  await p.land({ 'spec/tasks/T900.timer.md': 'open' })
  p.answers.push(step('complete', 'A timer'), step('say', 'Finish the task.'))
  await p.next('It is planned.')
  assert.match(p.calls[3].job.prompt, /still open on the land branch: T900/)
  await rm(path.join(p.root, 'spec/tasks/T900.timer.md'))
  const tip = await p.land({ 'spec/tasks/done/T900.timer.md': 'done', 'timer.txt': 'x' })
  p.answers.push(step('complete', 'A timer'))
  const done = await p.next('It has landed.')
  assert.deepEqual([done.action, done.run.state, done.run.title], ['complete', 'complete', 'A timer'])
  const [first] = (await p.record()).features
  assert.deepEqual([first.state, first.commit, first.proposal], ['landed', tip, p.id])
})

test('leave, a question and repeated talk leave the feature out with the reason, and the foundation ends the work', async (t) => {
  const left = await omakase(t, [step('leave', 'No way without a payment.')])
  const { action, text, run } = await left.next()
  assert.deepEqual([action, text, run.reason], ['leave', 'No way without a payment.', 'leave'])
  assert.deepEqual((await left.record()).features.map(({ state, reason }) => [state, reason]), [['left', 'No way without a payment.'], ['planned', null]])
  const asked = await omakase(t, [step('ask', 'May I buy this?')])
  assert.equal((await asked.next()).action, 'leave')
  assert.equal((await asked.record()).features[0].reason, 'May I buy this?')
  // A result that is called complete again and again without landing is repeated talk.
  const early = await omakase(t, Array.from({ length: YAMMY_TALK.early }, () => step('complete', 'A timer')))
  assert.deepEqual([(await early.next()).reason, (await early.record()).features[0].state], ['repeat', 'left'])
  const foundation = await omakase(t, [step('leave', 'It cannot start.')], { on: 'foundation' })
  await foundation.next()
  assert.match(foundation.calls[0].job.prompt, /spec\/ssot\/VISION\.md from the plan: .*People forget their tea[\s\S]*push and deploy stay off/)
  assert.deepEqual([(await foundation.record()).state, (await foundation.record()).end.reason], ['asking', 'foundation'])
})

test('the step of the look asks for the looks, the pick by pictures and the landing, and leaving it ends nothing', async (t) => {
  const p = await omakase(t, [step('leave', 'Nothing can be drawn.')], { on: 'design' })
  await p.next()
  const { prompt } = p.calls[0].job
  for (const part of ['at least three complete looks', 'no wireframe round before it', 'the same key screens', 'differ at first glance', 'real colours, type, words and pictures',
    'a phone and of a desktop', 'Pictures are generated', 'a session whose tool can generate them', '`--prefer`', 'Where no allowed tool can, the looks use drawn graphics',
    'never pick from the code alone', 'design domain', 'tokens', 'reference screens', 'have both landed', 'The features follow without it.']) assert.ok(prompt.includes(part), part)
  const record = await p.record()
  assert.deepEqual([record.state, record.design.state, record.design.reason, record.features.map(({ state }) => state)], ['building', 'left', 'Nothing can be drawn.', ['planned', 'planned']])
})

test('the trial seat gives only the frozen questions to a worker and keeps completion off land', () => {
  const plan = { name: 'Timer', purpose: 'Time a pause', who: 'A reader on a break', questions }
  const trial = { id: 't1', plan, attempt: 1, questions: [0, 1] }
  const record = { trials: [trial], features: [], advice: [], plan: { questions: [] }, hours: 24 }
  const prompt = (early = null) => orchestratorPrompt({ record, run: { omakase: 'trial' }, early, language: 'ko', at: 0 })
  const first = prompt()
  assert.ok(first.startsWith(`${OMAKASE_GOAL}\n\nHere build only the core`))
  for (const part of [plan.name, plan.purpose, plan.who, JSON.stringify(questions), 'one delegated worker', 'first commit',
    'run-trial --handoff', 'switch to trial/t1 in its own vibe workfolder', 'switch back to the conversation branch',
    'No ARCH, SSOT or tasks', 'No look, extra features, accounts or stored data', 'marks unchanged', 'repeatable script without a browser',
    'read-only sessions compare unnamed A and B blind', 'Nothing lands', 'trial/t1', 'trial.json', 'value', 'met', 'how and limits',
    '127.0.0.1 at $PORT', 'leave: end this try', 'Korean']) assert.ok(first.includes(part), part)
  assert.doesNotMatch(first, /Last miss|adopt|deployment|next feature|No feature starts|work has landed|DATA_DIR/)
  const miss = { missed: 'Too many steps', change: 'Start immediately' }
  record.trials = [{ ...trial, ...miss }, { ...trial, id: 't2', attempt: 2, questions: [1] }]
  const retry = prompt('trial.json on trial/t2 is missing')
  for (const part of [JSON.stringify(miss), JSON.stringify([questions[1]]), 'trial.json on trial/t2 is missing', 'correct the branch or file']) assert.ok(retry.includes(part), part)
  assert.ok(!retry.includes(questions[0].mark))
  assert.doesNotMatch(retry, /land the work|trial\/t1/)
})

test('every seat of an omakase proposal opens with the goal and follows what the product may have', () => {
  const record = { product: { name: 'Tea' }, features: [{ id: 'f1', title: 'Timer', want: 'a timer', state: 'planned' }], decisions: [], advice: [], plan: { vision: [], without: ['Shared rooms, coming later'] }, hours: 72, deadline: new Date(36000000).toISOString() }
  const seats = Object.fromEntries(['foundation', 'design', 'f1', 'repair', 'release'].map((omakase) => [omakase, orchestratorPrompt({ record, run: { omakase }, at: 0 })]))
  for (const [seat, prompt] of Object.entries(seats)) {
    assert.ok(prompt.startsWith(`${OMAKASE_GOAL}\n\n`), seat)
    for (const part of [OMAKASE_PRODUCT_RULES, 'a real payment, an account at a service', 'an environment value', 'beyond what the product may have', 'are yours to decide',
      'a rule against extras, never against the finish', 'ask the coordinator to have that picture taken again', 'asked for it before', 'what the coordinator reports to have seen', 'Say in `reason` what you picked by']) assert.ok(prompt.includes(part), `${seat}: ${part}`)
  }
  const parts = {
    foundation: ['the whole product as planned', 'Shared rooms, coming later', 'DATA_DIR names', '`- build:`', '`- serve:`', '`- look:`', '`- pages:`', 'at most 12', 'queries allowed',
      'directly under the `look:` command', 'must not exist in the published product', 'refused under `serve:`'],
    f1: ['settled tokens', 'pictures generated', 'empty, loading, failed and full', '`look:` and `pages:`', 'example data of `look:`'],
    release: ['`--values`', '`"needed": false`', 'A needed value is still refused'],
  }
  for (const [seat, wanted] of Object.entries(parts)) for (const part of wanted) assert.ok(seats[seat].includes(part), `${seat}: ${part}`)
  const ordinary = plannerPrompt({ run: { level: 'ux', deadline: record.deadline }, at: 0 })
  assert.ok(!ordinary.includes(OMAKASE_GOAL) && !ordinary.includes('taken again'))
  checkShowcaseJudgment(ordinary, 'call it complete')
})

test('at a limit the seat goes to the next route and the record with it, and with none left the proposal waits', async (t) => {
  const p = await omakase(t, [limit('claude'), step('say', 'I want a timer.')])
  assert.equal((await p.next()).action, 'say')
  assert.deepEqual([p.calls.map(({ provider }) => provider), (await p.record()).orchestrator], [['claude', 'codex'], 'p2'])
  p.answers.push(limit('codex'))
  const waits = await p.next('Two wireframes.')
  assert.deepEqual([waits.ok, waits.action, waits.until, waits.run.state], [true, 'wait', new Date(p.clock.at + 30 * 60000).toISOString(), 'working'])
  assert.equal((await p.record()).waitUntil, waits.until)
  p.clock.at = Date.parse(waits.until)
  p.answers.push(step('say', 'Take the first.'))
  assert.equal((await p.next()).next.text, 'Take the first.')
})

test('a release and a repair are told what they are for, and their ends count as no feature', async (t) => {
  const finish = async (change) => {
    for (const number of [1, 2]) {
      for (const state of ['working', 'landed']) await change('feature', { id: `f${number}`, state })
      await skipLook(change, `l${number}`)
    }
  }
  const review = (blocking) => async (change) => { await finish(change); await change('final-review', { participant: 'p2', findings: [{ text: 'It does not start.', blocking }] }) }
  const release = await omakase(t, [step('complete', 'Asked for the publishing')], { on: 'release', prepare: review(false) })
  assert.equal((await release.next()).action, 'complete')
  assert.match(release.calls[0].job.prompt, /gusta web live publish[\s\S]*runs with no environment value/)
  assert.deepEqual([(await release.record()).state, (await release.record()).publishFailures], ['publishing', 0])
  const repair = await omakase(t, [step('leave', 'No way.')], { on: 'repair', prepare: review(true) })
  await repair.next()
  assert.match(repair.calls[0].job.prompt, /"It does not start\."/)
  const { state, repairs, features } = await repair.record()
  assert.deepEqual([state, repairs, features.map((feature) => feature.state)], ['checking', 1, ['landed', 'landed']])
})

const tongues = (p) => p.calls.map(({ job }) => job.prompt.match(/of every decision in (Korean|English), whatever language/)[1])
const KOREAN = /[가-힣]/

test('the orchestrator writes in the saved language, also the reason of a feature it leaves out, and has the vision written in English', async (t) => {
  for (const [saved, display, tongue] of [['ko', 'en', 'Korean'], ['en', 'ko', 'English'], [undefined, 'ko', 'Korean']]) {
    const p = await omakase(t, [step('leave', 'No way.')], { on: 'foundation', saved, display })
    await p.next()
    assert.deepEqual([tongues(p), (await p.record()).language], [[tongue], saved])
    assert.match(p.calls[0].job.prompt, /write its prose in English from `vision`/)
    assert.match(p.calls[0].job.prompt, /Write `text`, `reason` and the `about`, `choice` and `reason` of every decision/)
  }
})

test('a switch reaches the next turn of the orchestrator, also after an early completion and in another seat', async (t) => {
  let p
  const to = (language, answer) => async () => { await p.change('language', { language }); if (answer instanceof Error) throw answer; return answer }
  p = await omakase(t, [to('en', step('complete', 'A timer')), to('ko', limit('claude')), step('say', 'Land it.')], { saved: 'ko' })
  await p.next()
  assert.deepEqual([tongues(p), p.calls.map(({ provider }) => provider)], [['Korean', 'English', 'Korean'], ['claude', 'claude', 'codex']])
  // A message that was not delivered is given again as it is.
  await p.change('language', { language: 'en' })
  assert.deepEqual([(await p.next()).next.text, p.calls.length], ['Land it.', 3])
})

test('the reasons that the server gives for a feature left out are in the saved language', async (t) => {
  for (const [saved, display] of [['ko', 'en'], ['en', 'ko']]) {
    const reason = async (p, stopped) => {
      const { reason } = (await p.record()).features[0]
      assert.deepEqual([stopped.reason, stopped.detail, KOREAN.test(reason)], ['repeat', reason, saved === 'ko'])
      return reason
    }
    const twice = await omakase(t, [step('say', 'Go on.'), step('say', 'Go on.')], { saved, display })
    await twice.next()
    await reason(twice, await twice.next('Yes.'))
    const early = () => Array.from({ length: YAMMY_TALK.early }, () => step('complete', 'A timer'))
    const none = await omakase(t, early(), { saved, display })
    assert.doesNotMatch(await reason(none, await none.next()), saved === 'ko' ? /[a-z]/ : KOREAN)
    const open = await omakase(t, early(), { saved, display })
    await open.land({ 'spec/tasks/T900.timer.md': 'open' })
    assert.match(await reason(open, await open.next()), /T900/)
    const long = await omakase(t, Array.from({ length: YAMMY_TALK.maxTurns }, (_, index) => step('say', `message ${index}`)), { saved, display })
    let last = await long.next()
    for (let turn = 0; turn < YAMMY_TALK.maxTurns; turn++) last = await long.next('Go on.')
    assert.match(await reason(long, last), new RegExp(YAMMY_TALK.maxTurns))
  }
})

test('the answer of the orchestrator has a strict form', () => {
  const answer = { action: 'say', text: 'Go on.', pick: NO_PICK, reason: 'r', decisions: [] }
  assert.deepEqual(validateAgentResult('omakase-seat', answer), { ...answer, pick: null })
  assert.throws(() => validateAgentResult('omakase-seat', { ...answer, action: 'empty' }), /say\|complete\|leave/)
  assert.throws(() => validateAgentResult('omakase-seat', { ...answer, decisions: [{ about: 'x' }] }), /decisions/)
  assert.throws(() => validateAgentResult('planner', { ...answer, action: 'leave' }), /say\|complete\|empty\|ask/)
})
