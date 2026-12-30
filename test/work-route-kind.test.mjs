import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { inspectWork, startWork } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { recordUsage } from '../src/provider-limits.mjs'
import { readRuntime, runtimeRoot } from '../src/work-runtime.mjs'
import { workScout } from '../src/work-scout.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { answers, run } from './helpers/task-check-group.mjs'
import { cli, commit, execute, laneFixture } from './helpers/work-fixture.mjs'

// Codex leads in code and Claude in every other kind.
const scoresFor = (first, second) => ({ [first]: 90, [second]: 60 })
const RANKING = { ...Object.fromEntries(['plan', 'write', 'screen', 'review', 'search'].map((kind) => [kind, scoresFor('opus@5.6', 'sol@5.6')])), code: scoresFor('sol@5.6', 'opus@5.6') }
const models = (...names) => ({ installed: true, loggedIn: true, models: names.map((model) => ({ model, efforts: ['low', 'medium', 'high'], context: null })) })
const both = async () => buildCatalog({ claude: models('sonnet', 'opus'), codex: models('terra', 'sol') }, ['claude', 'codex'])
const ranking = async () => RANKING
const listed = /plan, write, code, screen, review, search/

// A group over `specs` whose tasks hold these fields beside their lane. older: tasks whose last check failed.
async function group(t, specs, fields, { agents = 'claude,codex', older = [] } = {}) {
  const setup = await laneFixture(t, specs), log = path.join(setup.temporary, 'jobs.jsonl')
  for (const [id, text] of Object.entries(fields)) {
    const file = path.join(setup.root, `spec/tasks/${id}.lane.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace(/lane:(\S+)/, `lane:$1 | ${text}`))
  }
  if (agents) await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents: ${agents}\n`)
  await commit(setup.root, 'plan')
  const script = path.join(setup.temporary, 'adapter.mjs'), adapter = path.join(setup.temporary, 'adapter.json')
  await writeFile(log, '')
  await writeFile(script, `import fs from 'node:fs'; import {execFileSync} from 'node:child_process';
let input=''; for await(const chunk of process.stdin) input+=chunk;
const job=JSON.parse(input);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({role:job.role,task:job.taskId,route:job.route})+'\\n');
if(job.role==='worker') {
 const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
 fs.writeFileSync(file, fs.readFileSync(file,'utf8').replace('- [ ]','- [v]').trimEnd()+'\\n- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
 fs.writeFileSync(job.taskId+'.txt','done');
 execFileSync('git',['add','.']);execFileSync('git',['commit','-m','implement '+job.taskId]);
 if(${JSON.stringify(older)}.includes(job.taskId)) fs.appendFileSync(process.env.GUSTA_CHECK_LOG, ${JSON.stringify(JSON.stringify(run(false, 'adds')) + '\n')});
 process.stdout.write(JSON.stringify({outcome:'completed',summary:'done'}));
} else process.stdout.write(JSON.stringify({verdict:'approved',summary:'reviewed',findings:[]}));`)
  await writeFile(adapter, JSON.stringify({ command: process.execPath, args: [script] }))
  const made = await startWork({ ...setup, name: 'kinds', review: 'all' })
  const options = { ...setup, work: made.id, adapter, verify: ['node -e "0"'], pollMs: 20 }
  const jobs = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).sort((a, b) => a.task.localeCompare(b.task) || b.role.localeCompare(a.role))
  return { setup, made, options, jobs }
}

test('a worker of a group takes the kind of its task, else code, its reviewer stays review, and the preview and the result name kind and scores', async (t) => {
  const { setup, options, jobs } = await group(t, [['T001', '-', 'one'], ['T002', '-', 'two'], ['T003', 'T001', 'three']], { T001: 'kind:write', T003: 'kind:search' })
  const deps = { catalog: both, ranking }
  const dry = await runWork({ ...options, dryRun: true }, deps)
  // T003 waits for T001, so its route is not known yet.
  assert.deepEqual(dry.routing.map(({ task, kind, run: on }) => [task, kind, on?.split('@')[0]]), [['T001', 'write', 'claude/opus'], ['T002', 'code', 'codex/sol']])
  assert.deepEqual(dry.routing[1].scores.map(({ tool, parts }) => [tool, parts.performance]), [['codex', 90], ['claude', 60]])
  const result = await runWork(options, deps)
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const seen = await jobs()
  assert.deepEqual(seen.filter(({ role }) => role === 'worker').map(({ task, route }) => [task, route.tool, route.kind]), [['T001', 'claude', 'write'], ['T002', 'codex', 'code'], ['T003', 'claude', 'search']])
  assert.deepEqual(seen.filter(({ role }) => role === 'reviewer').map(({ route }) => route.kind), ['review', 'review', 'review'])
  const told = result.routing.find(({ task, role }) => task === 'T002' && role === 'worker')
  assert.deepEqual([told.kind, told.scores[0].tool], ['code', 'codex'])
  // The records of the group keep the kind of each route and none of the scores.
  const state = await readRuntime(runtimeRoot(await inspectWorkspace(setup)))
  assert.deepEqual(Object.values(state.attempts).map(({ taskId, workerRoute }) => [taskId, workerRoute.kind]).sort(), [['T001', 'write'], ['T002', 'code'], ['T003', 'search']])
  assert.doesNotMatch(JSON.stringify(state), /"scores"/)
})

test('a task with a run: is scored for a command adapter under the default policy too, and a pinned tool shows no score', async (t) => {
  const { options } = await group(t, [['T001', '-', 'one'], ['T002', '-', 'two']], { T001: 'run:claude/opus@high' }, { agents: null })
  const { routing: [planned, bare] } = await runWork({ ...options, dryRun: true }, { catalog: both, ranking })
  assert.deepEqual([planned.run, planned.scores.filter(({ parts }) => parts).map(({ tool }) => tool)], ['codex/sol@high', ['codex', 'claude']])
  assert.equal(bare.scores, undefined)
  const pinned = path.join(options.temporary, 'pinned.json')
  await writeFile(pinned, JSON.stringify({ workers: [{ provider: 'claude' }] }))
  const providers = path.join(options.temporary, 'bin')
  await mkdir(providers)
  await writeFile(path.join(providers, 'claude'), `#!${process.execPath}\nconsole.log(process.argv.includes('--version') ? 'claude test' : '--print --output-format --json-schema --permission-mode --allowedTools --tools --permission-prompts')\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: `${providers}${path.delimiter}${process.env.PATH}` }
  const { routing } = await runWork({ ...options, adapter: pinned, env, dryRun: true }, { catalog: both, ranking })
  assert.deepEqual(routing.map(({ run: on, scores }) => [on.split('/')[0], scores]), [['claude', undefined], ['claude', undefined]])
})

test('an attempt whose task holds a wrong kind is blocked with the kinds and the group goes on', async (t) => {
  const { setup, options, jobs } = await group(t, [['T001', '-', 'one'], ['T002', '-', 'two']], { T001: 'kind:orchestrate' })
  const deps = { catalog: both, ranking }
  const { routing: [refused, other] } = await runWork({ ...options, dryRun: true }, deps)
  assert.deepEqual([refused.task, refused.run, other.run.split('/')[0]], ['T001', null, 'codex'])
  assert.match(refused.error, listed)
  await runWork(options, deps)
  const attempts = Object.fromEntries((await inspectWork(setup)).attempts.map((entry) => [entry.taskId, entry]))
  // The spec gate of an integration refuses the wrong word too, so the other task waits there with its work approved.
  assert.deepEqual([attempts.T001.status, attempts.T002.status], ['blocked', 'approved'])
  assert.match(attempts.T001.reason, /^T001: .*kind:orchestrate/)
  assert.match(attempts.T001.reason, listed)
  assert.deepEqual((await jobs()).map(({ task, role }) => [task, role]), [['T002', 'worker'], ['T002', 'reviewer']])
})

test('the repair task that a group writes keeps the kind of the task it comes from, and none when that has none', async (t) => {
  for (const [field, kind] of [['kind:write', / \| kind:write$/m], [null, null]]) {
    const { made, options } = await group(t, [['T001', '-', 'one']], field ? { T001: field } : {}, { older: ['T001'] })
    await runWork({ ...options, maxDispatches: 1 }, { catalog: both, ranking, compare: async (asked) => answers.older(asked) })
    const folder = path.join(made.path, 'spec/tasks'), [name] = (await readdir(folder)).filter((file) => file.includes('older-failure'))
    const text = await readFile(path.join(folder, name), 'utf8')
    if (kind) assert.match(text, kind)
    else assert.doesNotMatch(text, /\| kind:/)
  }
})

test('work scout --kind wins over search, stays on the repeat, and a wrong one is refused before a session with the kinds', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'one']]), calls = []
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n')
  const deps = { inspect: async () => ({ providers: ['claude', 'codex'].map((provider) => ({ provider, compatible: true })) }), catalog: both, flags: async () => [],
    ranking: async () => { calls.push('ranking'); return RANKING }, execute: async ({ provider }) => { calls.push(provider); if (calls.length === 2) throw new Error('nothing'); return { summary: 'found', proposals: [] } } }
  const scout = (options) => workScout({ targetRoot: setup.root, prompt: 'Inspect', ...options }, deps)
  const closed = { ...deps, inspect: () => assert.fail('no tool is looked at') }
  for (const kind of ['orchestrate', 'coding', '']) await assert.rejects(workScout({ targetRoot: setup.root, prompt: 'Inspect', kind }, closed), listed)
  for (const pin of [{ provider: 'claude' }, { providers: 'claude,codex' }, { model: 'opus' }]) await assert.rejects(workScout({ targetRoot: setup.root, prompt: 'Inspect', kind: 'code', ...pin }, closed), /--kind는 --(provider|providers|model)과 함께/)
  // The ranking of this file holds the models one class above the balanced one a scout starts at.
  const preview = async (options) => { const { slots: [slot] } = await scout({ dryRun: true, difficulty: 'hard', ...options }); return [slot.kind, slot.provider, slot.scores[0].tool] }
  assert.deepEqual([await preview({}), await preview({ kind: 'code' })], [['search', 'claude', 'claude'], ['code', 'codex', 'codex']])
  calls.length = 0
  const answer = await scout({ kind: 'code', difficulty: 'hard' })
  // The ranking is read once, and the repeat after a failure has the same kind.
  assert.deepEqual([calls, answer.kind, answer.provider, answer.earlier.provider], [['ranking', 'codex', 'claude'], 'code', 'claude', 'codex'])
})

test('the command line takes --kind for work scout alone', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', 'one']]), prompt = path.join(setup.temporary, 'prompt')
  await writeFile(prompt, 'Inspect')
  const call = (...args) => execute(process.execPath, [cli, 'work', ...args, '--target', setup.root, '--json'], { env: process.env }).then(() => assert.fail('refused'), ({ stdout }) => JSON.parse(stdout).error)
  const [orchestrate, pinned, group] = await Promise.all([call('scout', '--prompt-file', prompt, '--kind', 'orchestrate'), call('scout', '--prompt-file', prompt, '--kind', 'code', '--model', 'opus'), call('run', '--work', 'x', '--kind', 'code')])
  assert.match(orchestrate, listed)
  assert.match(pinned, /--kind는 --model과 함께/)
  assert.match(group, /지원하지 않는 옵션: --kind/)
})

test('a full five-hour window takes a tool out for a worker, a reviewer and a scout', async (t) => {
  const { setup, options, jobs } = await group(t, [['T001', '-', 'one']], { T001: 'kind:write' })
  const runtime = runtimeRoot(await inspectWorkspace(setup)), hour = 3600000, reset = (hours) => new Date(Date.now() + hours * hour).toISOString()
  await recordUsage(runtime, { tool: 'claude', percent: 20, resetAt: reset(100), windows: [{ spanMs: 5 * hour, percent: 95, resetAt: reset(2) }, { spanMs: 168 * hour, percent: 20, resetAt: reset(100) }] })
  const dropped = ({ scores }) => scores.find(({ tool }) => tool === 'claude').reasons
  const result = await runWork(options, { catalog: both, ranking })
  assert.deepEqual((await jobs()).map(({ role, route }) => [role, route.tool]), [['worker', 'codex'], ['reviewer', 'codex']])
  assert.deepEqual(result.routing.map(dropped), [['five-hour-full'], ['five-hour-full']])
  const { slots: [slot] } = await workScout({ targetRoot: setup.root, prompt: 'Inspect', difficulty: 'hard', dryRun: true }, { catalog: both, ranking, flags: async () => [], inspect: async () => ({ providers: ['claude', 'codex'].map((provider) => ({ provider, compatible: true })) }) })
  assert.deepEqual([slot.provider, dropped(slot)], ['codex', ['five-hour-full']])
})
