import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createChat } from '../src/chat.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { workStatus, workBoard, configureWork } from '../src/work-groups.mjs'
import { workRunStatus, stopWorkRun } from '../src/work-runner.mjs'
import { fixture, laneFixture, commit, git, providerStubs } from './helpers/work-fixture.mjs'

async function checks(setup) {
  await vibeSettings({ root: setup.root, set: ['session-push=false', 'coord-push=false', 'push=false', 'land=target', 'version=off', 'agents=?'] })
  const arch = path.join(setup.root, 'spec/ssot/ARCH.md')
  const text = await readFile(arch, 'utf8')
  await writeFile(arch, text.replace('runtime: node', 'verification\n  - task: `node --version`\n  - batch: `node -v`'))
  const head = await commit(setup.root)
  await git(setup.root, 'branch', 'target', head)
  return head
}

test('delegation closes over lanes and prerequisites and asks again before starting any workers', async t => {
  const setup = await laneFixture(t, [['T001', '-', '-'], ['T002', 'T001', 'pair'], ['T003', '-', 'pair'], ['T004', '-', '-']])
  const { root, temporary } = setup
  const head = await checks(setup)
  const log = path.join(temporary, 'calls')
  const env = await providerStubs(setup, `fs.appendFileSync(${JSON.stringify(log)}, 'unexpected call'); process.exit(1)`)
  let language = 'en'
  const chat = createChat({ root, env, language: () => language, inlinePreview: false })
  await chat.turn('/delegate T003 --with codex:builder claude:review')
  assert.equal(chat.proposal.action, 'start')
  const { work, preview } = chat.proposal
  assert.match(preview, /Included prerequisites and lane tasks  T001, T002/)
  assert.match(preview, /review every submission/)
  assert.ok(preview.includes(head))
  assert.doesNotMatch(preview, /T004/)
  assert.deepEqual((await workStatus(setup)).groups, [])
  language = 'ko'
  assert.match(await chat.turn('/approve'), /Created/)
  assert.equal(chat.proposal.action, 'run')
  assert.match(chat.proposal.preview, /백그라운드 실행/)
  assert.match(chat.proposal.preview, /worker #1  codex · builder/)
  assert.match(chat.proposal.preview, /reviewer #1  claude · review/)
  const { group } = await workBoard({ targetRoot: root, work })
  assert.equal(group.review, 'all')
  assert.deepEqual(group.taskScope, ['T001', 'T002', 'T003'])
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  await configureWork({ targetRoot: root, work, verify: ['node -v'] })
  await assert.rejects(chat.turn('/approve'), /변경/)
  assert.equal(chat.pending, false)
  assert.equal((await workRunStatus({ targetRoot: root, work })).state, 'none')
  await assert.rejects(chat.turn('/delegate T001'), new RegExp('/monitor ' + work))
  await assert.rejects(readFile(log), { code: 'ENOENT' })
})

test('a structured coordinator can request setup but cannot dispatch on the first approval', async t => {
  const setup = await fixture(t)
  const { root } = setup
  await checks(setup)
  let calls = 0
  const env = { ...process.env, OPENROUTER_API_KEY: 'sensitive-example', OPENROUTER_MODEL: 'sample/standard' }
  const chat = createChat({ root, provider: 'openrouter', env, fetch: async (url, { body }) => {
    calls++
    const parsed = JSON.parse(body)
    assert.match(parsed.messages[0].content, /For implementation choose delegate/)
    const proposal = { action: 'delegate', tasks: ['T003'], providers: [], reviewer: '', work: '', message: 'Review this scope.', question: '', context: [] }
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(proposal) } }] })
  } })
  assert.match(await chat.turn('Implement the last task'), /T001.*\n[\s\S]*T003/)
  const { work } = chat.proposal
  const result = await chat.turn('/approve')
  assert.ok(result.includes('Created ' + work))
  assert.match(result, /No workers started.*\nChoose agents/)
  assert.equal(chat.pending, false)
  assert.equal(calls, 1)
  assert.equal((await workRunStatus({ targetRoot: root, work })).state, 'none')
  assert.match(await chat.turn('/status ' + work), /Final verification · not run/)
})

test('CLI coordinator proposals reach independent review, correction, prerequisite handoff and final checks', async t => {
  const setup = await fixture(t)
  const { root, temporary } = setup
  const head = await checks(setup)
  const log = path.join(temporary, 'calls')
  const env = await providerStubs(setup, `
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({role: job.role, id: job.taskId, correction: !!job.correction, handoffs: job.handoffs})+'\\n')
if (job.role==='worker') {
  const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'))
  const task=fs.readFileSync(file,'utf8').replace('- [ ]','- [v]').split('## result')[0]
  fs.writeFileSync(file,task+'## result\\n- outcome: '+(job.correction?'corrected':'implemented')+'\\n- at: -\\n- verified: fixture\\n- limits: offline only\\n')
  fs.writeFileSync(job.taskId+'.txt',job.correction?'corrected':'implemented')
  fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({outcome:'completed',summary:'edits ready'}))
  console.log(JSON.stringify({type:'thread.started'}))
} else {
  const fix=job.taskId==='T001' && fs.readFileSync('T001.txt','utf8')!=='corrected'
  console.log(JSON.stringify({type:'result',is_error:false,structured_output:{verdict:fix?'changes_requested':'approved',summary:fix?'fix edge case':'reviewed',findings:fix?[{priority:'P2',where:'T001.txt:1',message:'handle edge case'}]:[]}}))
}`)
  const chat = createChat({ root, env, provider: 'claude', coordinator: { ask: async () =>
    'Review the requested tasks.\nGUSTA_ACTION /delegate T003 --with codex claude' } })
  const preview = await chat.turn('Implement the last task with Codex. Ask Claude to review.')
  assert.doesNotMatch(preview, /T002/)
  const { work } = chat.proposal
  const target = { targetRoot: root, work }
  assert.match(await chat.turn('/approve'), /worker #1  codex[\s\S]*reviewer #1  claude/)
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  assert.match(await chat.turn('/approve'), /Started/)
  try {
    const deadline = Date.now() + 60000
    let current
    while (Date.now() < deadline) {
      current = await workRunStatus(target)
      if (current.result) break
      await delay(100)
    }
    assert.equal(current?.result?.outcome, 'completed', JSON.stringify(current))
    const records = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
    assert.deepEqual(records.map(r => r.role + ' ' + r.id), ['worker T001', 'reviewer T001', 'worker T001', 'reviewer T001', 'worker T003', 'reviewer T003'])
    assert.ok(records[2].correction)
    const [note] = records[4].handoffs
    assert.deepEqual([note.id, note.outcome, note.limits, note.review], ['T001', 'corrected', 'offline only', 'approved'])
    assert.match(await chat.turn('/status ' + work), /Final verification · passed/)
    assert.equal((await git(root, 'rev-parse', 'HEAD')).stdout.trim(), head)
  } finally {
    if ((await workRunStatus(target)).running) await stopWorkRun(target)
  }
})
