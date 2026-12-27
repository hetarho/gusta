import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, readFile, readdir, mkdir, rm } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, execute, git, archiveTask } from './helpers/vibe-fixture.mjs'
import { vibeSettings, parseSettings, readSettings, globalSettingsFile } from '../src/settings.mjs'
import { policyFromSettings, policyStamp } from '../src/agent-policy.mjs'
import { vibeYammy } from '../src/vibe-yammy.mjs'
import { vibePush, vibeDeploy, vibeStatus, vibeBeat } from '../src/vibe.mjs'
import { reserveTaskIds, vibePlanPush, vibePlanSync } from '../src/vibe-plan.mjs'
import { vibeIntegration, openSessionWorkspace } from '../src/integration-run.mjs'
import { openIntegration } from '../src/integration-gate.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { fixture as workFixture } from './helpers/work-fixture.mjs'
import { startWork } from '../src/work-groups.mjs'
import { workRun } from '../src/work-runner.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
async function project(t, { remote = true, level = 'design' } = {}) {
  const { root, temporary } = await fixture(t, 0)
  const origin = path.join(temporary, 'bare.git')
  await vibeSettings({ targetRoot: root, set: ['land=main', 'deploy=release', 'agents=codex', 'version=off', 'yammy-hours=1.5', 'yammy-level=' + level] })
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'settings')
  await git(root, 'branch', 'release')
  const base = await git(root, 'rev-parse', 'HEAD')
  if (remote) {
    await execute('git', ['init', '-q', '--bare', '-b', 'main', origin])
    await git(root, 'remote', 'add', 'origin', origin)
    await git(root, 'push', '-q', 'origin', 'main', 'release')
  }
  const run = (step, options = {}, injected) => vibeYammy({ tag: 'run01', step, targetRoot: root, ...options }, injected)
  const review = async (item, name, data = {}) => {
    await writeFile(path.join(item.targetRoot, name), name)
    await git(item.targetRoot, 'add', '.')
    await git(item.targetRoot, 'commit', '-qm', 'candidate')
    const head = await git(item.targetRoot, 'rev-parse', 'HEAD')
    const file = path.join(temporary, name + '.json')
    await writeFile(file, JSON.stringify({ head, title: name, evidence: 'measured', checks: 'fast check', author: 'writer', reviewer: 'checker', passed: true, verdict: 'approved', level: 'performance', ...data }))
    return file
  }
  return { root, temporary, origin, base, run, review }
}

test('Yammy preferences and a one-run override freeze a single budget across restarts and rounds', async (t) => {
  for (const value of ['0', '-1', 'Infinity', '2h', 'true', '?']) assert.equal(parseSettings('# SETTINGS\n- yammy-hours: ' + value).errors.length, 1)
  assert.equal(parseSettings('# SETTINGS\n- yammy-level: any').errors.length, 1)
  const { run, root } = await project(t, { remote: false })
  let time = Date.now()
  const clock = { now: () => time }
  const first = await run('open', {}, clock)
  assert.deepEqual([first.hours, first.remainingMs, first.level], [1.5, 5400000, 'design'])
  time += 3600000
  const again = await run('open', { hours: 8 }, clock)
  assert.deepEqual([again.targetRoot, again.deadline, again.remainingMs], [first.targetRoot, first.deadline, 1800000])
  const next = await run('next', { reason: 'no evidence' }, clock)
  assert.equal(next.base, first.base)
  assert.equal(next.deadline, first.deadline)
  time += 1800000
  assert.equal((await run('status', {}, clock)).canStart, false)
  await assert.rejects(run('next', { reason: 'skip' }, clock), /마감/)
  assert.equal((await run('close')).closed, true)
  await assert.rejects(run('open', { hours: '-1' }), /양수/)
  const override = await run('open', { tag: 'run02', hours: '0.5' }, clock)
  assert.equal(override.remainingMs, 1800000)
  assert.match(await readFile(path.join(root, 'spec/SETTINGS.md'), 'utf8'), /yammy-hours: 1.5/)
})

test('isolated drafts do not join the common gate, publish planning or move release, even with push enabled', async (t) => {
  const { root, run, base, origin } = await project(t)
  await vibeSettings({ targetRoot: root, set: ['push=true', 'plan=-'] })
  await git(root, 'commit', '-qam', 'publish land')
  await git(root, 'push', '-q', 'origin', 'main')
  await vibeBeat({ targetRoot: root, tag: 'other01', mode: 'pair' })
  const { targetRoot } = await run('open')
  await vibeBeat({ targetRoot, tag: 'run01', mode: 'pair' })
  const status = await vibeStatus({ targetRoot: root })
  assert.ok(!status.others.some((entry) => entry.tag === 'run01'))
  assert.ok(!status.integration?.participants?.some((entry) => entry.tag === 'run01'))
  assert.equal((await vibePlanSync({ targetRoot })).reason, 'yammy-isolated')
  const reserved = await reserveTaskIds({ targetRoot, tag: 'run01' })
  assert.ok(reserved.published && reserved.ids.length === 1)
  for (const action of [vibePlanPush, vibePush, vibeDeploy]) await assert.rejects(action({ targetRoot }), /Yammy/)
  for (const step of ['ready', 'finish']) await assert.rejects(vibeIntegration({ step, targetRoot, tag: 'run01' }), /Yammy/)
  assert.equal(await git(origin, 'rev-parse', 'release'), base)
  assert.equal(await git(origin, 'rev-parse', 'main'), await git(root, 'rev-parse', 'HEAD'))
})

test('scope, independent approval, a clean tree and the reviewed commit are required before saving', async (t) => {
  const { run, review } = await project(t, { remote: false, level: 'performance' })
  const first = await run('open')
  const file = await review(first, 'change')
  const input = JSON.parse(await readFile(file, 'utf8'))
  for (const [change, message] of [[{ level: 'ux' }, /범위/], [{ reviewer: 'writer' }, /독립/], [{ passed: false }, /통과/], [{ head: 'f'.repeat(40) }, /HEAD/]]) {
    await writeFile(file, JSON.stringify({ ...input, ...change }))
    await assert.rejects(run('save', { file }), message)
  }
  await writeFile(file, JSON.stringify(input))
  const result = await run('save', { file })
  assert.equal(result.sessionBranch.reason, 'no-remote')
  assert.equal((await run('save')).saved, result.saved)
  await writeFile(path.join(first.targetRoot, 'dirty'), 'keep')
  await assert.rejects(run('save', { file }), /미완료/)
  assert.equal((await run('close')).incomplete, false)
  await assert.rejects(run('next'), /마감/)
})

test('an explicit scope holds for one run only, limits its reviews and survives a reopen', async (t) => {
  const { root, run, review } = await project(t, { remote: false, level: 'performance' })
  const global = globalSettingsFile()
  const files = () => Promise.all([path.join(root, 'spec/SETTINGS.md'), global].map((file) => readFile(file, 'utf8').catch(() => null)))
  const before = await files()
  const narrow = await run('open', { level: 'design' })
  assert.equal(narrow.level, 'design')
  assert.equal((await run('status')).level, 'design')
  await assert.rejects(run('save', { file: await review(narrow, 'flow', { level: 'ux' }) }), /범위/)
  await run('save', { file: await review(narrow, 'visual', { level: 'design' }) })
  assert.equal((await run('open', { level: 'product' })).level, 'design')
  assert.equal((await run('open')).level, 'design')
  assert.equal((await run('next')).level, 'design')
  await run('close')
  assert.deepEqual(await files(), before)

  await vibeSettings({ targetRoot: root, set: ['yammy-level=performance'] })
  assert.equal((await run('open', { tag: 'run02' })).level, 'performance')
  await vibeSettings({ targetRoot: root, set: ['yammy-level=product'] })
  assert.equal((await run('open', { tag: 'run03', level: 'quality' })).level, 'quality')

  const allowed = /performance\|quality\|design\|ux\|product/
  for (const level of ['any', '', 'UX']) await assert.rejects(run('open', { tag: 'run04', level }), allowed)
  for (const step of ['status', 'next', 'save', 'close', 'list']) await assert.rejects(run(step, { level: 'ux' }), allowed)
  await assert.rejects(run('status', { tag: 'run04' }), /기록이 없습니다/)
  const typed = await execute(process.execPath, [cli, 'vibe', 'yammy', 'open', '--tag', 'run05', '--level', 'ux'], { cwd: root })
  assert.equal(JSON.parse(typed.stdout).level, 'ux')
})

test('a fresh clone selects exactly one reviewed change and explicit verification gates land and deploy', async (t) => {
  const { root, temporary, origin, base, run, review } = await project(t)
  await writeFile(path.join(root, 'local.txt'), 'untouched')
  const first = await run('open')
  const saved1 = await run('save', { file: await review(first, 'fast.txt') })
  assert.equal(saved1.sessionBranch.pushed, true)
  const second = await run('next')
  assert.equal(await git(second.targetRoot, 'rev-parse', 'HEAD'), base)
  const saved2 = await run('save', { file: await review(second, 'pretty.txt', { level: 'design' }) })
  await run('close')
  assert.equal(await git(origin, 'rev-parse', second.branch), saved2.saved)
  assert.equal(await git(origin, 'rev-parse', 'main'), base)
  assert.equal(await git(origin, 'rev-parse', 'release'), base)
  const other = path.join(temporary, 'other')
  await execute('git', ['clone', '-q', origin, other])
  await git(other, 'branch', 'release', 'origin/release')
  await git(other, 'config', 'user.name', 'Test')
  await git(other, 'config', 'user.email', 'test@example.com')
  const call = async (...args) => JSON.parse((await execute(process.execPath, [cli, 'vibe', 'yammy', ...args, '--json'], { cwd: other })).stdout)
  const listed = await call('list')
  assert.deepEqual(listed.candidates.map((item) => item.commit), [saved1.saved, saved2.saved])
  await assert.rejects(run('pick'), /전체 SHA/)
  await assert.rejects(run('pick', { commit: [base] }), /선택한 SHA/)
  const picked = await call('pick', '--tag', 'run01', '--commit', saved2.saved)
  assert.equal(await git(other, 'rev-parse', 'main'), base)
  assert.equal(await git(picked.targetRoot, 'diff', '--name-only', base), 'pretty.txt')
  assert.equal(await git(picked.targetRoot, 'log', '--format=%P', '-1'), base)
  assert.equal(await readFile(path.join(root, 'local.txt'), 'utf8'), 'untouched')
  const finish = await vibeIntegration({ step: 'finish', targetRoot: picked.targetRoot, tag: picked.tag, noPush: true, verify: ['node --version'] })
  assert.ok(finish.ok && finish.verified, JSON.stringify([finish.reason, finish.error]))
  assert.equal(await git(other, 'rev-parse', 'release'), base)
  const approved = { targetRoot: other, verifiedCommit: finish.landed, diffBase: base }
  await assert.rejects(vibeDeploy({ ...approved, verifiedCommit: base }), /배포 범위/)
  await assert.rejects(vibeDeploy({ ...approved, diffBase: saved1.saved }), /배포 범위/)
  assert.ok((await vibeDeploy(approved)).ok)
  // The move of the release branch records its release in the same step (ARCH-37).
  assert.equal(await git(other, 'diff', '--name-only', base, 'release'), 'pretty.txt\nspec/RELEASES.md')
  assert.equal(await git(origin, 'rev-parse', 'main'), base)
})

// Another session works beside the run and has merged work that land does not hold yet.
async function besideAnother(t) {
  const value = await project(t)
  const { root, origin } = value
  const other = await openSessionWorkspace({ targetRoot: root, tag: 'other01' })
  await writeFile(path.join(other.targetRoot, 'other.txt'), 'other')
  await git(other.targetRoot, 'add', '.')
  await git(other.targetRoot, 'commit', '-qm', 'other work')
  const merged = await vibeIntegration({ step: 'merge', targetRoot: other.targetRoot, tag: 'other01' })
  assert.ok(merged.ok, JSON.stringify(merged))
  const integration = () => git(origin, 'rev-parse', 'main-next')
  const sessions = async () => Object.values((await (await openIntegration(await vibeSession({ targetRoot: root }))).read()).state.participants).map(({ tag }) => tag).sort()
  const finish = (session, more = {}) => vibeIntegration({ step: 'finish', targetRoot: session.targetRoot, tag: session.tag, noPush: true, verify: ['node --version'], ...more })
  const files = async (cwd, ref) => (await git(cwd, 'ls-tree', '--name-only', ref)).split('\n').filter((name) => name.endsWith('.txt'))
  return { ...value, other, integration, sessions, finish, files }
}

test('an unpicked run starts from land and leaves the integration branch and its sessions alone', async (t) => {
  const { base, run, review, integration, sessions } = await besideAnother(t)
  const before = [await integration(), await sessions()]
  const first = await run('open')
  assert.equal(first.base, base)
  assert.equal(await git(first.targetRoot, 'rev-parse', 'HEAD'), base)
  await run('save', { file: await review(first, 'fast.txt') })
  const second = await run('next')
  assert.equal(await git(second.targetRoot, 'rev-parse', 'HEAD'), base)
  await run('status')
  await run('list')
  await run('close')
  assert.deepEqual([await integration(), await sessions()], before)
})

test('a picked candidate is built on land, joins the integration branch and lands with the next closing', async (t) => {
  const { root, base, run, review, other, integration, finish, files } = await besideAnother(t)
  const item = await run('open')
  const saved = await run('save', { file: await review(item, 'picked.txt') })
  const picked = await run('pick', { commit: [saved.saved] })
  assert.equal(await git(picked.targetRoot, 'log', '--format=%P', '-1'), base)
  const joined = await finish(picked)
  assert.ok(joined.ok, JSON.stringify(joined))
  assert.deepEqual(joined.working.map(({ tag }) => tag), ['other01'])
  assert.deepEqual(await files(root, await integration()), ['other.txt', 'picked.txt'])
  assert.equal(await git(root, 'rev-parse', 'main'), base)
  const closed = await finish(other)
  assert.ok(closed.ok && closed.verified, JSON.stringify(closed))
  assert.deepEqual(await files(root, 'main'), ['other.txt', 'picked.txt'])
})

test('--now lands a pick at once while another session works', async (t) => {
  const { root, run, review, finish, files } = await besideAnother(t)
  const item = await run('open')
  const saved = await run('save', { file: await review(item, 'picked.txt') })
  const picked = await run('pick', { commit: [saved.saved] })
  const landed = await finish(picked, { closeNow: true })
  assert.ok(landed.ok && landed.verified, JSON.stringify(landed))
  assert.deepEqual(await files(root, 'main'), ['other.txt', 'picked.txt'])
})

test('a selected Yammy candidate lands one waiting release entry without a task: the handed text, or the subject of its commit', async (t) => {
  const { root, run, review, finish } = await besideAnother(t)
  const waiting = async (commit) => (await git(root, 'show', commit + ':spec/RELEASES.md')).split('## waiting\n')[1]
  const select = async (step, file) => {
    const saved = await run('save', { file: await review(await run(step), file) })
    return run('pick', { commit: [saved.saved] })
  }
  const first = await select('open', 'picked.txt')
  const noted = await vibeIntegration({ step: 'note', targetRoot: first.targetRoot, commit: first.head, text: '목록이 빨라졌다' })
  assert.deepEqual(noted.value.code, [{ commit: first.head, text: '목록이 빨라졌다' }])
  const landed = await finish(first, { closeNow: true })
  assert.ok(landed.ok && landed.verified, JSON.stringify(landed))
  assert.match(await waiting(landed.landed), /^- - 목록이 빨라졌다$/m)
  assert.equal((await waiting(landed.landed)).split('\n').filter((line) => line.startsWith('- - ')).length, 1)
  const second = await select('next', 'again.txt')
  await vibeIntegration({ step: 'note', targetRoot: second.targetRoot, commit: second.head })
  const again = await finish(second, { closeNow: true })
  assert.ok(again.ok && again.verified, JSON.stringify(again))
  assert.match(await waiting(again.landed), /^- - 목록이 빨라졌다\n(.*\n)*- - yammy: again\.txt$/m)
})

test('two selected Yammy candidates land one waiting release entry each, by the commit each became', async (t) => {
  const { root, run, review, finish } = await besideAnother(t)
  const one = await run('save', { file: await review(await run('open'), 'one.txt') })
  const two = await run('save', { file: await review(await run('next'), 'two.txt') })
  const picked = await run('pick', { commit: [one.saved, two.saved] })
  assert.deepEqual(picked.picked.map(({ candidate }) => candidate), [one.saved, two.saved])
  assert.deepEqual([await git(picked.targetRoot, 'rev-parse', picked.head + '^'), picked.picked[1].commit], [picked.picked[0].commit, picked.head])
  await vibeIntegration({ step: 'note', targetRoot: picked.targetRoot, commit: picked.picked[0].commit, text: '첫 후보의 글' })
  const noted = await vibeIntegration({ step: 'note', targetRoot: picked.targetRoot, commit: picked.picked[1].commit })
  assert.deepEqual(noted.value.code.map(({ commit }) => commit), picked.picked.map(({ commit }) => commit))
  const landed = await finish(picked, { closeNow: true })
  assert.ok(landed.ok && landed.verified, JSON.stringify(landed))
  const waiting = (await git(root, 'show', landed.landed + ':spec/RELEASES.md')).split('## waiting\n')[1]
  assert.deepEqual(waiting.split('\n').filter((line) => line.startsWith('- - ')), ['- - 첫 후보의 글', '- - yammy: two.txt'])
})

test('a Yammy group stays isolated through worker, review and finish and keeps the final checks for selection', async (t) => {
  const { laneFixture, laneAdapter } = await import('./helpers/work-fixture.mjs')
  const { startWork, configureWork } = await import('../src/work-groups.mjs')
  const { runWork } = await import('../src/work-runner.mjs')
  const setup = await laneFixture(t, [['T001', '-', '-']])
  const branch = await git(setup.root, 'branch', '--show-current')
  await vibeSettings({ targetRoot: setup.root, set: ['land=' + branch, 'agents=codex'] })
  await git(setup.root, 'add', '.')
  await git(setup.root, 'commit', '-qm', 'settings')
  const run = (step, options = {}) => vibeYammy({ step, targetRoot: setup.root, tag: 'group01', ...options })
  const open = await run('open')
  const targetRoot = open.targetRoot
  const options = { targetRoot, name: 'trial', workspace: 'current', tasks: 'T001', push: '-', review: 'all', verify: ['node --version'], groupVerify: ['node --version'] }
  await assert.rejects(startWork({ ...options, review: 'risky' }), /Yammy/)
  await startWork(options)
  await assert.rejects(configureWork({ targetRoot, work: 'trial', push: 'other' }), /Yammy/)
  const log = path.join(setup.temporary, 'worker.log')
  const adapter = await laneAdapter(setup, log)
  const result = await runWork({ targetRoot, work: 'trial', ...adapter, pollMs: 10 })
  assert.equal(result.outcome, 'completed', JSON.stringify(result.failures))
  assert.equal(result.yammyDeadline, open.deadline)
  assert.equal(result.finish.verified, false)
  assert.equal((await git(setup.root, 'rev-parse', 'HEAD')), open.base)
  const file = path.join(setup.temporary, 'review.json')
  await writeFile(file, JSON.stringify({ head: await git(targetRoot, 'rev-parse', 'HEAD'), title: 'faster', evidence: 'measured', checks: 'passed', author: 'worker', reviewer: 'reviewer', level: 'performance', verdict: 'approved', passed: true }))
  const saved = await run('save', { file })
  assert.equal(saved.sessionBranch.reason, 'no-remote')
  await assert.rejects(runWork({ targetRoot, work: 'trial', ...adapter }), /Yammy/)
  const picked = await run('pick', { commit: [saved.saved] })
  assert.deepEqual(picked.verificationCommands, ['node --version'])
})

test('a selection can contain multiple independent commits but cannot reuse an obsolete receipt', async (t) => {
  const { run, review, root, base } = await project(t, { remote: false })
  const a = await run('open')
  const one = await run('save', { file: await review(a, 'one') })
  const b = await run('next')
  const two = await run('save', { file: await review(b, 'two') })
  const picked = await run('pick', { commit: [one.saved, two.saved] })
  assert.equal(await git(picked.targetRoot, 'diff', '--name-only', base), 'one\ntwo')
  assert.equal(await git(root, 'rev-parse', 'main'), base)
  await git(a.targetRoot, 'commit', '--allow-empty', '-qm', 'unreviewed follow-up')
  await assert.rejects(run('pick', { commit: [one.saved] }), /선택한 SHA/)
})

test('a selection keeps a task that land archived after the candidate archived', async (t) => {
  const { run, review, root } = await project(t, { remote: false })
  await writeFile(path.join(root, 'spec/tasks/T001.example.md'), '# T001 Example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:-\n\n## goal\nFix example.\n\n## acceptance\n- [ ] Works.\n\n## impl notes\n- -\n\n## result\n')
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(state, (await readFile(state, 'utf8')).replace('## next', '| T001 | example | ARCH | - | todo |\n\n## next'))
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'plan a task')
  const item = await run('open')
  const open = path.join(item.targetRoot, 'spec/tasks/T001.example.md')
  await writeFile(open, (await readFile(open, 'utf8')).replace('## impl notes\n- -\n', '## impl notes\n- -\n- measured by a candidate\n'))
  const saved = await run('save', { file: await review(item, 'one') })
  assert.ok(await archiveTask(root, 'T001'))
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'finish the task')
  const archived = await git(root, 'show', 'HEAD:spec/tasks/done/T001.example.md')
  const picked = await run('pick', { commit: [saved.saved] })
  assert.equal(await git(picked.targetRoot, 'show', 'HEAD:spec/tasks/done/T001.example.md'), archived)
  assert.deepEqual((await git(picked.targetRoot, 'ls-tree', '-r', '--name-only', 'HEAD', 'spec/tasks')).split('\n'), ['spec/tasks/done/T001.example.md'])
  assert.doesNotMatch(await git(picked.targetRoot, 'show', 'HEAD:spec/STATE.md'), /^\| T001 \|/m)
})

test('a selection that really conflicts with land stops without a session workspace', async (t) => {
  const { run, review, root } = await project(t, { remote: false })
  const item = await run('open')
  const saved = await run('save', { file: await review(item, 'one') })
  await writeFile(path.join(root, 'one'), 'land')
  await git(root, 'add', '.'); await git(root, 'commit', '-qm', 'land writes the same file')
  const before = [await git(root, 'rev-parse', 'HEAD'), await git(root, 'worktree', 'list')]
  await assert.rejects(run('pick', { commit: [saved.saved] }), /선택한 변경이 충돌합니다/)
  assert.deepEqual([await git(root, 'rev-parse', 'HEAD'), await git(root, 'worktree', 'list')], before)
})

test('a rejected Yammy publication stays incomplete until the exact saved commit is retried', async (t) => {
  const { run, review, root, origin, temporary } = await project(t)
  const a = await run('open')
  const { mkdir } = await import('node:fs/promises')
  const hooks = path.join(temporary, 'hooks')
  await mkdir(hooks)
  await writeFile(path.join(hooks, 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await git(root, 'config', 'core.hooksPath', hooks)
  const result = await run('save', { file: await review(a, 'one') })
  assert.deepEqual([result.ok, result.sessionBranch.reason], [false, 'push-failed'])
  assert.deepEqual((await run('list')).candidates, [])
  await assert.rejects(run('pick', { commit: [result.saved] }), /선택한 SHA/)
  await assert.rejects(run('next'), /원격 보존/)
  assert.equal((await run('close')).ok, false)
  await vibeSettings({ root, set: ['session-push=false'] })
  assert.deepEqual((await run('list')).candidates, [])
  await vibeSettings({ root, set: ['session-push=true'] })
  await git(root, 'config', 'core.hooksPath', '/dev/null')
  assert.equal((await run('save')).sessionBranch.pushed, true)
  assert.equal(await git(origin, 'rev-parse', a.branch), result.saved)
  assert.equal((await run('list')).candidates[0].commit, result.saved)
  assert.equal((await run('close')).incomplete, false)
})

test('Yammy work scout/run follow the policy stamp of the current settings and refuse pins', async (t) => {
  const { root } = await project(t, { remote: false })
  const stamp = async () => policyStamp(policyFromSettings((await readSettings({ root })).settings))
  const env = { ...process.env, GUSTA_YAMMY_ACCESS: 'acceptEdits', GUSTA_YAMMY_AGENTS: await stamp() }
  const work = (args) => execute(process.execPath, [cli, 'work', ...args, '--target', root], { env })
    .then(({ stdout }) => stdout, (error) => error.stderr + error.stdout)
  const refused = /agents 정책을 확인하고 Yammy를 다시 시작/
  // Past the guard each command stops on its own missing input.
  const missing = [['scout'], ['run']]
  for (const args of missing) assert.doesNotMatch(await work(args), /Yammy/)
  for (const pin of [['--model', 'x'], ['--provider', 'codex'], ['--providers', 'codex']]) assert.match(await work(['scout', ...pin]), /지정 없이 다시 실행/)
  assert.match(await work(['run', '--adapter', 'x.json']), /지정 없이 다시 실행/)
  await vibeSettings({ targetRoot: root, set: ['agents=claude'] })
  for (const args of missing) assert.match(await work(args), refused)
  env.GUSTA_YAMMY_AGENTS = await stamp()
  for (const args of missing) assert.doesNotMatch(await work(args), /Yammy/)
})

test('a headless scout receives only the remaining wall time, and cannot start after the deadline', async (t) => {
  const { workScout } = await import('../src/work-scout.mjs')
  const { run, temporary } = await project(t, { remote: false })
  const open = await run('open')
  const promptFile = path.join(temporary, 'prompt')
  await writeFile(promptFile, 'Inspect one area')
  let time = Date.parse(open.deadline) - 4000, budget
  const deps = { now: () => time, flags: async () => [], inspect: async () => ({ autoProvider: 'codex', providers: [{ provider: 'codex', compatible: true }] }),
    execute: async ({ job }) => { budget = job.timeoutMs; return { summary: 'none', proposals: [] } } }
  const options = { targetRoot: open.targetRoot, promptFile, provider: 'codex' }
  await workScout(options, deps)
  assert.equal(budget, 4000)
  time += 4000
  await assert.rejects(workScout(options, deps), /Yammy/)
})

test('a failed workspace preparation blocks Yammy dispatch even after a restart', async (t) => {
  const { root, run } = await project(t, { remote: false })
  const file = path.join(root, 'spec/ssot/ARCH.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('  - task,', '  - prepare: `node -e "process.exit(4)"`.\n  - task,'))
  await git(root, 'commit', '-qam', 'broken prepare')
  const first = await run('open')
  assert.equal(first.prepare.ok, false)
  for (const view of [first, await run('status'), await run('open')]) {
    assert.equal(view.ok, false)
    assert.equal(view.canStart, false)
    assert.equal(view.reason, 'prepare-failed')
  }
  const { vibeSession } = await import('../src/vibe-session.mjs')
  const { yammyDeadline } = await import('../src/yammy-policy.mjs')
  const { runtime } = await vibeSession({ targetRoot: first.targetRoot })
  await assert.rejects(yammyDeadline(runtime, first.branch), /Yammy/)
})

test('intentional local Yammy saves survive settings changes without resurrecting a deleted remote choice', async (t) => {
  const { root, run, review, origin } = await project(t)
  const first = await run('open')
  await vibeSettings({ root, set: ['session-push=false'] })
  const one = await run('save', { file: await review(first, 'local') })
  assert.equal(one.sessionBranch.reason, 'push-disabled')
  assert.equal(one.canStart, true)
  const second = await run('next')
  await vibeSettings({ root, set: ['session-push=true'] })
  const two = await run('save', { file: await review(second, 'shared') })
  assert.ok(two.sessionBranch.pushed)
  assert.equal((await run('close')).incomplete, false)
  assert.deepEqual((await run('list')).candidates.map(({ commit, remote }) => [commit, remote]), [[one.saved, null], [two.saved, 'origin']])
  assert.equal(await git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/' + first.branch), '')
  await git(root, 'push', '-q', 'origin', '--delete', second.branch)
  assert.deepEqual((await run('list')).candidates.map(({ commit }) => commit), [one.saved])
  assert.deepEqual((await run('pick', { commit: [one.saved] })).selected, [one.saved])
})

test('a run started with uploads disabled stays local after enabling them', async (t) => {
  const { root, run, review } = await project(t)
  await vibeSettings({ root, set: ['session-push=false'] })
  const item = await run('open')
  const saved = await run('save', { file: await review(item, 'local') })
  assert.equal((await run('close')).incomplete, false)
  await vibeSettings({ root, set: ['session-push=true'] })
  assert.deepEqual((await run('list')).candidates.map(({ commit, remote }) => [commit, remote]), [[saved.saved, null]])
})

test('a Chat turn learns which Yammy run it opened, and nothing is written outside a turn', async (t) => {
  const { run, root, temporary } = await project(t, { remote: false })
  const turn = path.join(temporary, 'gusta-turn-yammy')
  await mkdir(turn)
  await run('open', {}, { env: {} })
  await run('status', {}, { env: { GUSTA_CHAT_PROGRESS: turn } })
  assert.deepEqual(await readdir(turn), [])
  const written = async () => JSON.parse(await readFile(path.join(turn, 'yammy.json'), 'utf8'))
  await run('open', {}, { env: { GUSTA_CHAT_PROGRESS: turn } })
  assert.deepEqual([await readdir(turn), await written()], [['yammy.json'], { tag: 'run01' }])
  // The CLI reads its own environment, and a later open replaces the file.
  await execute(process.execPath, [cli, 'vibe', 'yammy', 'open', '--tag', 'run02'], { cwd: root, env: { ...process.env, GUSTA_CHAT_PROGRESS: turn } })
  assert.deepEqual([await readdir(turn), await written()], [['yammy.json'], { tag: 'run02' }])
  await run('close')
  await rm(path.join(turn, 'yammy.json'))
  assert.equal((await run('open', {}, { env: { GUSTA_CHAT_PROGRESS: turn } })).closed, true)
  assert.deepEqual(await readdir(turn), [])
})

const alive = (pid) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

test('a detached work run adds its name to the turn that started it', async (t) => {
  const setup = await workFixture(t)
  const turn = path.join(setup.temporary, 'gusta-turn-detach')
  await mkdir(turn)
  const adapter = path.join(setup.temporary, 'adapter.json')
  await writeFile(adapter, JSON.stringify({ command: process.execPath, args: ['-e', 'process.exit(1)'], timeoutMs: 12000, maxDispatches: 1 }))
  const group = await startWork({ ...setup, name: 'sample', tasks: 'T001', workers: 1 })
  const detach = async (env) => {
    const options = { ...setup, work: group.id, adapter, verify: ['node --version'], env }
    const host = await workRun({ ...options, detach: true })
    assert.equal(host.detached, true)
    for (let i = 0; (await workRun({ ...setup, work: group.id, status: true })).state !== 'stopped'; i++) {
      assert.ok(i < 400, 'the detached run did not stop')
      await wait(50)
    }
    // The host still publishes after it records the stop; the fixture is removed once it has exited.
    for (let i = 0; alive(host.pid); i++) {
      assert.ok(i < 400, 'the detached host did not exit')
      await wait(50)
    }
  }
  const outside = { ...process.env }
  delete outside.GUSTA_CHAT_PROGRESS
  await detach(outside)
  assert.deepEqual(await readdir(turn), [])
  await detach({ ...outside, GUSTA_CHAT_PROGRESS: turn })
  assert.deepEqual(JSON.parse(await readFile(path.join(turn, 'runs.json'), 'utf8')), { works: ['sample'] })
})
