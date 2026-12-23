import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm, readFile, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { addAccount } from '../src/accounts.mjs'
import { executeAgentAdapter, providerArguments, providerEnvironment } from '../src/agent-adapter.mjs'
import { agyArguments, parseAgyModels, READ_COMMANDS } from '../src/agy.mjs'
import { agentCatalog } from '../src/agent-catalog.mjs'
import { classifyFailure } from '../src/provider-limits.mjs'
import { usageCollector } from '../src/usage-measurement.mjs'

// A fake agy: AGY_SCENARIO picks the answer; every call is appended to calls.jsonl.
async function fakeAgy(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-agy-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'agy'), `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const log = entry => fs.appendFileSync(${JSON.stringify(path.join(root, 'calls.jsonl'))}, JSON.stringify(entry) + '\\n')
const storage = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE
if (args.includes('conversations')) { log({ args, storage }); process.exit(0) }
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const resumed = args.includes('--conversation')
log({ args, storage, input, cwd: process.cwd(), keys: Object.keys(process.env).filter(k => /API_KEY|ADC|CREDENTIALS|AGY_MARK/.test(k)) })
const id = resumed ? args[args.indexOf('--conversation') + 1] : 'conv-1'
const say = (event, body) => console.log(JSON.stringify({ event, [event]: body }))
say('init', { cwd: process.cwd(), tools: [], permission_mode: 'request-review' })
say('step_update', { conversation_id: id, step_index: 0, state: 'DONE', step_type: 'user_input' })
const usage = { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 300, total_tokens: 120 }
const answer = JSON.parse(process.env.AGY_ANSWER)
const scenario = process.env.AGY_SCENARIO
if (scenario === 'error') {
  say('result', { conversation_id: '', status: 'ERROR', response: '', error: 'Wait until quota resets', usage })
  process.stderr.write('error: Wait until quota resets\\n')
  process.exit(1)
}
if (scenario === 'deny' && !resumed) say('result', { conversation_id: id, status: 'SUCCESS', response: 'inspecting', usage, denied_actions: [{ action: 'command', display_name: 'Bash' }] })
else say('result', { conversation_id: id, status: 'SUCCESS', response: JSON.stringify(answer), structured_output: answer, usage })
`, { mode: 0o755 })
  const calls = async () => (await readFile(path.join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  const env = (scenario, answer) => ({ ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}`, AGY_SCENARIO: scenario, AGY_ANSWER: JSON.stringify(answer),
    GEMINI_API_KEY: 'unused', GOOGLE_API_KEY: 'unused', AGY_ADC_AUTH: 'true', AGY_MARK: 'kept' })
  return { root, calls, env }
}
const review = { verdict: 'approved', summary: 'reviewed', findings: [] }
const job = (workspace, role) => ({ schemaVersion: 1, role, workspace, attempt: 'attempt-test', taskId: 'T001', baseCommit: 'a', commit: 'b' })
const flag = (args, key) => args[args.indexOf(key) + 1]

test('agy flags: writers edit in its sandbox or bypass it, readers run plan mode with read commands only, never with slash commands disabled', () => {
  const files = { schema: '/tmp/schema.json' }
  const edit = providerArguments('agy', 'worker', files, 'gemini-4-neon', { effort: 'ultra' })
  assert.deepEqual(edit.slice(0, 7), ['--no-server', '--input-format', 'stream-json', '--output-format', 'stream-json', '--json-schema', '/tmp/schema.json'])
  assert.equal(flag(edit, '--mode'), 'accept-edits')
  assert.ok(edit.includes('--sandbox'))
  assert.deepEqual(JSON.parse(flag(edit, '--settings')), { toolPermission: 'proceed-in-sandbox', allowNonWorkspaceAccess: false })
  assert.deepEqual([flag(edit, '--model'), flag(edit, '--effort')], ['gemini-4-neon', 'max'])
  const bypass = providerArguments('agy', 'unit', files, null, { permissionMode: 'bypass' })
  assert.ok(bypass.includes('--dangerously-skip-permissions'))
  assert.ok(!bypass.includes('--mode'))
  for (const role of ['reviewer', 'scout']) {
    const read = providerArguments('agy', role, files, null, {})
    assert.equal(flag(read, '--mode'), 'plan')
    assert.deepEqual(JSON.parse(flag(read, '--settings')).permissions.allow, READ_COMMANDS.map(command => `command(${command})`))
  }
  for (const args of [edit, bypass, agyArguments({ access: 'plan' })]) assert.ok(!args.includes('--disable-slash-commands'))
  assert.deepEqual(agyArguments({ resume: 'conv-9' }).slice(-2), ['--conversation', 'conv-9'])
  const env = providerEnvironment('agy', { PATH: '/bin', GOOGLE_API_KEY: 'k', GEMINI_API_KEY: 'k', GOOGLE_APPLICATION_CREDENTIALS: 'f', AGY_ADC_AUTH: '1', OTHER: 'x' })
  assert.deepEqual(env, { PATH: '/bin', OTHER: 'x' })
})

test('an agy worker streams NDJSON in, remembers the conversation at once, keeps it and returns the structured answer', async (t) => {
  const fixture = await fakeAgy(t)
  const sessionFile = path.join(fixture.root, 'session')
  const result = await executeAgentAdapter({ provider: 'agy', model: 'gemini-4-neon', job: { ...job(fixture.root, 'worker'), sessionFile },
    env: fixture.env('ok', { outcome: 'completed', summary: 'done', decision: { question: '', options: [], recommendation: '' } }), log: () => {} })
  assert.deepEqual([result.outcome, result.summary, result.session], ['completed', 'done', 'conv-1'])
  assert.equal(await readFile(sessionFile, 'utf8'), 'conv-1')
  const calls = await fixture.calls()
  assert.equal(calls.length, 1, 'a worker conversation stays for a later resume')
  assert.equal(calls[0].input.event, 'user')
  assert.match(calls[0].input.message.content, /Implement the assigned task/)
  assert.deepEqual(calls[0].keys, ['AGY_MARK'])
  assert.equal(calls[0].cwd, fixture.root)
})

test('a denied command ends an agy run without its answer: the same conversation is asked once to finish, then cleaned', async (t) => {
  const fixture = await fakeAgy(t)
  let log = ''
  const result = await executeAgentAdapter({ provider: 'agy', job: job(fixture.root, 'reviewer'), env: fixture.env('deny', review), log: text => { log += text } })
  assert.equal(result.verdict, 'approved')
  assert.match(result.repaired, /허용되지 않은 명령/)
  const [first, second, clean] = await fixture.calls()
  assert.match(first.input.message.content, /Shell commands allowed in this session: git status/)
  assert.equal(flag(second.args, '--conversation'), 'conv-1')
  assert.match(second.input.message.content, /not allowed in this session and ended your run/)
  assert.deepEqual(clean.args, ['conversations', 'clean', '-y', 'conv-1'])
  assert.match(log, /sending the same session back/)
})

test('a labeled agy account runs, continues and cleans its conversation under its own profile', async (t) => {
  const fixture = await fakeAgy(t)
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = fixture.root
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  })
  const { dir } = await addAccount('agy', 'team')
  const env = fixture.env('deny', review)
  delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE
  await executeAgentAdapter({ provider: 'agy', account: 'team', job: job(fixture.root, 'reviewer'), env, log: () => {} })
  const calls = await fixture.calls()
  assert.equal(calls.length, 3)
  for (const call of calls) assert.deepEqual([call.args[0], call.storage], [`--gemini_dir=${dir}`, '1'])
  assert.deepEqual(calls[2].args.slice(1), ['conversations', 'clean', '-y', 'conv-1'])
})

test('an agy failure is classified from its result error, and a scout returns usage in the shared shape', async (t) => {
  const fixture = await fakeAgy(t)
  await assert.rejects(executeAgentAdapter({ provider: 'agy', job: { schemaVersion: 1, role: 'scout', workspace: fixture.root, prompt: 'look' }, env: fixture.env('error', {}), log: () => {} }),
    (error) => error.failure?.kind === 'usage-limit' && error.failure.tool === 'agy')
  const scout = await executeAgentAdapter({ provider: 'agy', job: { schemaVersion: 1, role: 'scout', workspace: fixture.root, prompt: 'look' }, env: fixture.env('ok', { summary: 'nothing', proposals: [] }), log: () => {} })
  assert.deepEqual(scout.usage, { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 0 })
  assert.equal(classifyFailure({ tool: 'agy', events: [{ event: 'result', result: { status: 'ERROR', error: 'not signed in' } }] }).kind, 'auth')
})

test('agy usage covers the conversation; models split their effort suffix; the catalog reads login by exit code only', async () => {
  const collector = usageCollector('agy', 'gemini-4-neon')
  collector.push(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 30 } } }) + '\n')
  const done = collector.finish({ ok: true })
  assert.deepEqual([done.tokens.input, done.tokens.cacheRead, done.tokens.processedInput, done.source, done.status, done.tokenScope], [10, 30, 40, 'result.usage', 'complete', 'session-cumulative'])
  assert.deepEqual(parseAgyModels('Fetching...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-low\tGemini Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\n'), [
    { model: 'gemini-4-neon', efforts: ['high', 'low'], context: null },
    { model: 'gemini-pro-orchestrator', efforts: [], context: null },
    { model: 'claude-opus-5-5', efforts: ['medium'], context: null },
  ])
  const answers = { '--version': { code: 0, stdout: '1.6.1\n', stderr: '' }, models: { code: 0, stdout: 'claude-opus-5-5-high\tClaude Opus 5.5 (High)\ngemini-4-neon-low\tGemini Neon (Low)\n', stderr: '' }, 'login --status': { code: 0, stdout: 'Signed in as someone\n', stderr: '' } }
  const call = async (command, args) => command === 'agy' ? answers[args.join(' ')] : { missing: true, code: null, stdout: '', stderr: '' }
  const catalog = await agentCatalog({}, { call, agents: 'agy' })
  const agy = catalog.tools.find(tool => tool.tool === 'agy')
  assert.deepEqual([agy.installed, agy.loggedIn, agy.status, agy.auth], [true, true, 'ok', undefined])
  assert.ok(catalog.options.some(option => option.tool === 'agy' && option.model === 'claude-opus-5-5' && option.effort === 'high' && option.score === 9))
  assert.ok(catalog.options.some(option => option.tool === 'agy' && option.model === 'gemini-4-neon' && option.effort === 'low' && option.score === 7 && option.known === undefined))
  assert.equal(catalog.permission.modes.agy.bypass, '--dangerously-skip-permissions')
})

test('agy Gemini families carry tiers and the paired Orchestrator has none', async () => {
  const { familyTier } = await import('../src/agent-catalog.mjs')
  assert.deepEqual(['gemini-4-carbon', 'gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen'].map(model => familyTier('agy', model).tier), [4, 3, 1, 1])
  assert.deepEqual(['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon'].map(model => familyTier('agy', model).known), [false, false])
  assert.equal(familyTier('agy', 'claude-opus-5-5').tier, 3)
})
