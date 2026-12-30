import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { executeAgentAdapter, plannerFlags, secondTryMs, providerArguments, providerEnvironment, validateAgentResult } from '../src/agent-adapter.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { SkillPackageError } from '../src/errors.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { YAMMY_TALK, plannerPrompt } from '../src/yammy-planner.mjs'
import { changeYammyRun, readYammyRun, vibeYammyRun } from '../src/yammy-run.mjs'

const TOOL = { installed: true, loggedIn: true, models: [{ model: 'one', efforts: ['medium', 'high'] }] }
const NO_PICK = { kind: '', slug: '', option: '' }
const say = (text, pick = null) => ({ action: 'say', text, pick, reason: 'next step' })
const limit = (tool, models = {}) => Object.assign(new SkillPackageError('limit'), { failure: { kind: 'usage-limit', tool, ...models } })

// A project with a working run, an injected clock and a planning agent that gives `answers` in order (a function is called,
// an Error is thrown). calls: what each session was started with.
async function project(t, answers, { agents = 'codex', efforts = '-', probes = {}, isolate = async () => [] } = {}) {
  const { root } = await fixture(t, 0)
  await vibeSettings({ targetRoot: root, set: ['land=main', 'push=false', `agents=${agents}`, `agents-efforts=${efforts}`, 'yammy-level=ux'] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  const runtime = path.join(root, '.git/gusta/v1'), clock = { at: Date.parse('2030-01-01T00:00:00Z') }, calls = []
  const deps = { now: () => clock.at, env: {}, catalog: async (policy) => buildCatalog(Object.fromEntries(policy.tools.map((tool) => [tool, probes[tool] ?? TOOL])), policy.tools), isolate,
    inspect: async () => ({ providers: agents.split(',').map((provider) => ({ provider, compatible: true })) }), flags: async () => [],
    taste: async () => ({ vision: ['VISION-1 [o] Owners compare proposals.'], project: [{ key: 'design/calm', principle: 'Keep lists still.' }], global: [] }),
    execute: async (call) => {
      calls.push(call)
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return typeof answer === 'function' ? answer(call) : answer
    } }
  const call = (step, options = {}) => vibeYammyRun({ step: `run-${step}`, targetRoot: root, ...options }, deps)
  const { run } = await call('start', { focus: 'the start screen' })
  const answer = async (text) => { const file = path.join(runtime, 'answer.txt'); await writeFile(file, text); return file }
  const next = async (text) => call('next', { id: run.id, ...(text ? { file: await answer(text) } : {}) })
  return { root, runtime, clock, calls, answers, call, next, id: run.id, read: async () => (await readYammyRun(runtime, { now: deps.now })).run }
}

test('the prompt holds the purpose, the principles, the scope, the focus, the time, the refused proposals and the last answer', () => {
  const at = Date.parse('2030-01-01T00:00:00Z'), long = 'x'.repeat(YAMMY_TALK.maxBytes + 500)
  const run = { level: 'ux', focus: 'the start screen', deadline: new Date(at + 90 * 60000).toISOString() }
  const prompt = plannerPrompt({ purpose: ['VISION-1 [o] Owners compare proposals.'], principles: [['design/calm', 'Keep lists still.']], run, at,
    refused: [{ title: 'A darker theme', reason: 'too close to a tracker' }],
    talk: [{ by: 'planner', text: 'first want' }, { by: 'coordinator', text: `old ${long}` }, { by: 'planner', text: 'second' }, { by: 'coordinator', text: `last ${long} end` }] })
  for (const part of ['VISION-1 [o] Owners compare proposals.', 'design/calm: Keep lists still.', 'Level `ux`', 'No new feature', 'An improvement without a screen ends in a branch with its measurement',
    'the start screen', '90 minutes are left', 'A darker theme. The owner\'s reason: too close to a tracker', 'again only with new evidence', `last ${long} end`,
    'read the present state of the product', 'go on without it', 'a deploy', 'You start no browser']) assert.ok(prompt.includes(part), part)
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
