import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { fixture, commit, checkFile, providerStubs, execute, cli } from './helpers/work-fixture.mjs'
import { startWork, workBoard } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { vibeSettings } from '../src/settings.mjs'

// Exercise the real adapter subprocess and runner. Only the network is replaced.
const simulated = String.raw`
import fs from 'node:fs'
globalThis.fetch = async (url, options) => {
  if (url !== 'https://openrouter.ai/api/v1/chat/completions') throw Error('url')
  const body = JSON.parse(options.body)
  const role = body.response_format.json_schema.name
  const data = JSON.parse(body.messages[1].content)
  const record = { role, model: body.model, paths: data.files?.map(item => item.path), diff: data.diff, brief: data.brief, task: data.files?.find(f => f.path.startsWith('spec/tasks/'))?.content }
  fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify(record)+'\n')
  let result
  if (role === 'gusta_worker') {
    const task = data.files.find(item => item.path.startsWith('spec/tasks/'))
    const content = task.content.replace('- [ ]','- [v]').split('## result')[0]+'## result\n- outcome: implemented\n- at: -\n- verified: pending host\n- limits: -\n'
    result = { outcome: 'completed', summary: 'done', decision: { question: '', options: [], recommendation: '' }, agentChecks: [],
      files: [{path:task.path,content},{path:data.taskId === 'T002' ? 'two.txt' : 'one.txt',content:'added\n'}] }
  } else if (role === 'gusta_reviewer') {
    result = { verdict: 'approved', summary: 'reviewed', findings: [] }
  } else result = { summary: 'scouted', proposals: [] }
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] })
}
`

async function setup(t) {
  const f = await fixture(t)
  const module = path.join(f.temporary, 'transport.mjs')
  const log = path.join(f.temporary, 'requests')
  await writeFile(module, simulated)
  const env = { ...process.env, OPENROUTER_API_KEY: 'fake-agent-credential', OPENROUTER_MODEL: 'fixture/worker', TEST_CALLS: log, NODE_OPTIONS: '--import=' + pathToFileURL(module).href }
  const calls = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  return { ...f, log, calls, env }
}

test('remote worker and reviewer use the existing claim, commit, independent review and verification gates', async t => {
  const f = await setup(t)
  const file = path.join(f.root, 'spec/tasks/T001.first.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:- | touches:one.txt shared.txt'))
  await vibeSettings({ root: f.root, set: ['agents=codex', 'session-push=false'] })
  await commit(f.root)
  const group = await startWork({ ...f, name: 'remote', tasks: 'T001', workers: 1, review: 'all' })
  const options = { targetRoot: f.root, work: group.id, provider: 'openrouter', reviewerProvider: 'openrouter', reviewerModel: 'fixture/review',
    verify: [checkFile('one.txt')], maxTaskRuns: 1, maxDispatches: 3, env: f.env }
  const preview = await runWork({ ...options, dryRun: true })
  assert.deepEqual(preview.slots.map(s => [s.role, s.model]), [['worker', 'fixture/worker'], ['reviewer', 'fixture/review']])
  assert.ok(!JSON.stringify(preview).includes(f.env.OPENROUTER_API_KEY))
  await assert.rejects(readFile(f.log), { code: 'ENOENT' })
  const result = await runWork(options)
  assert.deepEqual(result.failures, [])
  assert.equal(result.outcome, 'completed')
  assert.equal(result.dispatched, 2)
  assert.equal(await readFile(path.join(group.path, 'one.txt'), 'utf8'), 'added\n')
  assert.ok((await workBoard(options)).doneIds.includes('T001'))
  const calls = await f.calls()
  assert.deepEqual(calls.map(c => [c.role, c.model]), [['gusta_worker', 'fixture/worker'], ['gusta_reviewer', 'fixture/review']])
  assert.deepEqual(calls[0].paths, ['spec/tasks/T001.first.md', 'one.txt', 'shared.txt'])
  assert.match(calls[1].diff, /\+added/)
  assert.match(calls[1].brief, /ARCH-1/)
  assert.ok(!JSON.stringify(result).includes(f.env.OPENROUTER_API_KEY))
})

test('CLI scouts use the exact HEAD file and a dry run sends nothing', async t => {
  const f = await setup(t)
  await writeFile(path.join(f.root, 'shared.txt'), 'private changes')
  const prompt = path.join(f.temporary, 'question')
  await writeFile(prompt, 'Find improvements')
  const args = [cli, 'work', 'scout', '--prompt-file', prompt, '--target', f.root, '--providers', 'openrouter,openrouter', '--parallel', '1', '--context', 'shared.txt', '--openrouter-model', 'fixture/scout', '--json']
  const run = async extra => JSON.parse((await execute(process.execPath, [...args, ...extra], { env: f.env })).stdout)
  const plan = await run(['--dry-run'])
  assert.equal(plan.modelRequests, 0)
  assert.deepEqual(plan.context, ['shared.txt'])
  await assert.rejects(readFile(f.log), { code: 'ENOENT' })
  const result = await run([])
  assert.deepEqual(result.slots.map(s => s.summary), ['scouted', 'scouted'])
  assert.deepEqual((await f.calls()).map(c => [c.model, c.paths]), Array(2).fill(['fixture/scout', ['shared.txt']]))
})

test('a mixed group keeps CLI workers isolated from the API key and uses the pinned API reviewer', async t => {
  const f = await setup(t)
  const stubs = await providerStubs(f, String.raw`
if (process.env.OPENROUTER_API_KEY) throw Error('unexpected key')
const file='spec/tasks/T001.first.md'
fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('- [ ]','- [v]')+'- outcome: implemented\n- at: -\n- verified: pending\n- limits: -\n')
fs.writeFileSync('one.txt','added\n')
fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({outcome:'completed',summary:'edits ready'}))
console.log(JSON.stringify({type:'thread.started'}))
`)
  const group = await startWork({ ...f, name: 'mixed', tasks: 'T001', workers: 3, review: 'all' })
  const options = { targetRoot: f.root, work: group.id, providers: 'codex,claude', reviewerProvider: 'openrouter', openrouterModel: 'fixture/review',
    verify: [checkFile('one.txt')], maxTaskRuns: 1, maxDispatches: 3, env: { ...f.env, PATH: stubs.PATH } }
  const preview = await runWork({ ...options, dryRun: true })
  assert.deepEqual(preview.slots.map(slot => slot.provider), ['codex', 'claude', 'codex', 'openrouter'])
  const result = await runWork(options)
  assert.deepEqual(result.failures, [])
  assert.equal(result.outcome, 'completed')
  assert.deepEqual((await f.calls()).map(c => c.role), ['gusta_reviewer'])
})

test('a remote worker gets only the active task, and host verification stays private', async t => {
  const f = await setup(t)
  for (const [name, output] of [['T001.first', 'one.txt'], ['T002.second', 'two.txt']]) {
    const file = path.join(f.root, 'spec/tasks/' + name + '.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:- | lane:feature | touches:' + output))
  }
  await commit(f.root)
  const group = await startWork({ targetRoot: f.root, name: 'scoped', tasks: 'T001 T002', workers: 1, review: 'all',
    verify: ['node -e "void 0 /* local-check-only */"'] })
  const result = await runWork({ targetRoot: f.root, work: group.id, provider: 'openrouter', maxDispatches: 3, env: f.env })
  assert.equal(result.outcome, 'completed', JSON.stringify(result.failures))
  const [first, second, review] = await f.calls()
  assert.match(first.task, /implement T001/)
  assert.match(second.task, /implement T002/)
  assert.doesNotMatch(first.brief, /implement T001/)
  assert.doesNotMatch(second.brief, /implement T002/)
  assert.doesNotMatch(first.brief, /implement T002/)
  assert.doesNotMatch(second.brief, /implement T001/)
  assert.doesNotMatch(first.brief + second.brief, /local-check-only/)
  assert.match(review.brief, /implement T001/)
  assert.match(review.brief, /implement T002/)
})

test('a work verification command does not inherit the coordinator’s OpenRouter key', async t => {
  const f = await setup(t)
  const file = path.join(f.root, 'spec/tasks/T001.first.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:- | touches:one.txt'))
  await commit(f.root)
  const group = await startWork({ targetRoot: f.root, name: 'checks', tasks: 'T001', workers: 1, review: 'all',
    verify: ['node -e "if (process.env.OPENROUTER_API_KEY) process.exit(1)"'] })
  const args = [cli, 'work', 'run', '--work', group.id, '--provider', 'openrouter', '--max-dispatches', '2', '--json']
  const run = await execute(process.execPath, args, { env: f.env, cwd: f.root }).catch(error => error)
  const result = JSON.parse(run.stdout)
  assert.equal(result.outcome, 'completed', JSON.stringify(result.failures))
})
