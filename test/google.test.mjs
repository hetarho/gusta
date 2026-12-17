import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { googleStatus } from '../src/google.mjs'
import { executeAgentAdapter } from '../src/agent-adapter.mjs'
import { startWork } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'
import { fixture, commit, checkFile, execute, cli } from './helpers/work-fixture.mjs'
import { fakeGoogle } from './helpers/google-fixture.mjs'

test('Google scout reuses the signed-in CLI with stdin, no API or ADC credentials and no project cwd', async t => {
  const f = await fixture(t)
  const { env, log, calls } = await fakeGoogle(f.temporary, "reply({ summary: 'found', proposals: [] })")
  const status = await googleStatus(env)
  assert.equal(status.authentication, 'signed-in')
  const prompt = path.join(f.temporary, 'question')
  await writeFile(prompt, 'sample question')
  const args = [cli, 'work', 'scout', '--target', f.root, '--prompt-file', prompt, '--context', 'shared.txt', '--provider', 'google', '--google-model', 'fixture-model', '--json']
  const run = async extra => JSON.parse((await execute(process.execPath, [...args, ...extra], { env })).stdout)
  const dry = await run(['--dry-run'])
  assert.equal(dry.modelRequests, 0)
  assert.equal(dry.google.compatible, true)
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  const result = await run([])
  assert.deepEqual(result.usage, { input: 39, output: 14, cacheRead: 4, cacheWrite: 0 })
  assert.equal(result.provider, 'google')
  const [call] = await calls()
  assert.deepEqual(call.credentials, [])
  assert.deepEqual(call.data, { question: 'sample question', files: [{ path: 'shared.txt', content: 'base\n' }] })
  assert.equal(call.input, 'user')
  assert.ok(call.args.includes('--sandbox') && call.args.includes('plan') && call.args.includes('fixture-model'))
  assert.ok(!JSON.stringify(call.args).includes('sample question'))
  assert.ok(!call.cwd.startsWith(f.root))
  await writeFile(log + '.logout', '')
  await assert.rejects(run([]), e => JSON.parse(e.stdout).error.includes('로그인'))
  assert.equal((await calls()).length, 1)
})

test('Google failures are classified without forwarding provider output', async t => {
  const f = await fixture(t)
  const { env } = await fakeGoogle(f.temporary, "console.error('authentication required SECRET_DIAGNOSTIC'); process.exit(1)")
  await assert.rejects(executeAgentAdapter({ env, provider: 'google', job: { role: 'scout', workspace: f.root, prompt: 'inspect' } }),
    e => e.failure?.kind === 'auth' && e.failure.tool === 'google' && !JSON.stringify(e).includes('SECRET_DIAGNOSTIC'))
})

test('Google distinguishes rejected response formats and model IDs without printing provider diagnostics', async t => {
  const f = await fixture(t)
  const { env } = await fakeGoogle(f.temporary, `
console.error((data.question === 'schema' ? 'INVALID_ARGUMENT: function_declarations.parameters.enum cannot be empty' : 'model not found') + ' PRIVATE_ERROR')
process.exit(3)`)
  for (const [prompt, hint] of [['schema', '응답 형식'], ['model', 'agy models']]) {
    await assert.rejects(executeAgentAdapter({ env, provider: 'google', job: { role: 'scout', workspace: f.root, prompt } }),
      e => e.message.includes(hint) && !e.message.includes('PRIVATE_ERROR'))
  }
})

test('a Google worker returns proposals and a fresh Google reviewer receives the committed diff', async t => {
  const f = await fixture(t)
  const file = path.join(f.root, 'spec/tasks/T001.first.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:- | touches:one.txt'))
  await commit(f.root)
  const { env, calls } = await fakeGoogle(f.temporary, String.raw`
if (data.diff) reply({ verdict:'approved', summary:'reviewed', findings:[] })
else {
  const task = data.files.find(f=>f.path.startsWith('spec/tasks/'))
  const content = task.content.replace('- [ ]','- [v]')+'- outcome: implemented\n- at: -\n- verified: pending host\n- limits: -\n'
  reply({ outcome:'completed', summary:'done', agentChecks:[], decision:{ question:'', options:[], recommendation:'' },
    files:[{path:task.path,content},{path:'one.txt',content:'added\n'}] })
}`)
  const group = await startWork({ ...f, name: 'sample', tasks: 'T001', workers: 1, review: 'all' })
  const result = await runWork({ targetRoot: f.root, work: group.id, provider: 'google', env,
    reviewerModel: 'review-model', verify: [checkFile('one.txt')], maxTaskRuns: 1, maxDispatches: 2 })
  assert.deepEqual(result.failures, [])
  assert.equal(result.outcome, 'completed')
  const [worker, review] = await calls()
  assert.equal(worker.data.taskId, 'T001')
  assert.notEqual(worker.cwd, review.cwd)
  assert.ok(review.args.includes('review-model'))
  assert.match(review.data.diff, /\+added/)
})
