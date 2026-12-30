import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fixture, configure, git, execute, runEnd } from './helpers/vibe-fixture.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { vibePrune } from '../src/prune.mjs'
import { loopCommand } from '../src/loop-control.mjs'
import { vibeSession } from '../src/vibe.mjs'
import { publishSessionBranch, retrySessionPush } from '../src/session-publish.mjs'
import { portable, publishLoopCopy, fetchLoopCopy, sawCopy, dropLoopCopy } from '../src/loop-remote.mjs'
import { said } from './helpers/inbox.mjs'

// Whenever a loop session stops, what another device needs to go on is on the remote: the work branch
// after every unit, the uncommitted work of unfinished units and the ladder beside it — never land.
// A project that publishes: land `delivery` on a bare remote, the checkout on a work branch of its own.
async function project(t, count = 2, settings = '- push: true\n') {
  const value = await fixture(t, count), { root, temporary } = value, remote = path.join(temporary, 'origin.git')
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n${settings}- coord: session-ledger\n`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node --version`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  await execute('git', ['init', '--bare', '-q', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'delivery', 'feature-work')
  return { ...value, remote }
}
const remoteRefs = async (remote, prefix) => Object.fromEntries((await git(remote, 'for-each-ref', '--format=%(refname) %(objectname)', prefix)).split('\n').filter(Boolean).map((line) => line.split(' ')))
const remoteHead = async (remote, branch) => (await remoteRefs(remote, `refs/heads/${branch}`))[`refs/heads/${branch}`] ?? null
const record = async (remote, tag) => JSON.parse(await git(remote, 'show', `refs/gusta/loops/${tag}:record.json`))
// A unit that finishes its task the way gusta-implement-task leaves it.
const complete = async (options, job) => {
  const id = job.brief.taskId, source = options.targetRoot
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
  const file = path.join(source, 'spec/tasks', `${id}.example.md`)
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: implemented\n- at: -\n- verified: affected check\n- limits: -\n'))
  await writeFile(path.join(source, `${id}.txt`), 'done')
  await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'done' })
  await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} complete`)
  return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '' } }
}
// A unit cut at its limit: one commit of its own and work it never committed.
const cut = async (options) => {
  await writeFile(path.join(options.targetRoot, 'partial.txt'), 'committed half\n')
  await git(options.targetRoot, 'add', '.'); await git(options.targetRoot, 'commit', '-qm', 'partial work')
  await writeFile(path.join(options.targetRoot, 'half.txt'), 'uncommitted half\n')
  return { exitCode: 1, stopped: 'unit-timeout', result: null }
}
const base = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, ci: async (options) => ({ ok: true, outcome: 'success', commit: options.commit, ms: 1 }) }
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// A pushed landing sends nothing more: the work copy is the submitted branch, and the landed commit holds it.
const assertCopiedAsLanded = async (remote, result) => {
  const { landed } = result.integration, copied = await remoteHead(remote, result.sessionWorkspace.branch)
  assert.equal(await git(result.sessionWorkspace.root, 'rev-parse', 'HEAD'), landed)
  assert.equal(await git(result.sessionWorkspace.root, 'rev-list', '--count', `${landed}..${copied}`), '0')
}

test('the work branch reaches the remote after every unit by default, with no extra gate and no land push before the close', async (t) => {
  const { root, remote } = await project(t)
  const land = await remoteHead(remote, 'delivery'), seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'each0001', provider: 'codex', maxUnits: 2 }, { ...base, execute: async (options, job) => {
    const branch = await git(options.targetRoot, 'symbolic-ref', '--short', 'HEAD')
    seen.push({ head: await git(options.targetRoot, 'rev-parse', 'HEAD'), remote: await remoteHead(remote, branch), land: await remoteHead(remote, 'delivery') })
    return complete(options, job)
  } })
  assert.equal(result.ok, true, JSON.stringify([result.reason, result.error]))
  // When the second unit starts, the remote already holds the first unit's commits and the host's report.
  assert.deepEqual([seen.length, seen[0].remote, seen[1].remote, seen[1].land], [2, null, seen[1].head, land])
  const log = await events(result)
  assert.equal(log.filter((entry) => entry.type === 'session-branch-pushed' && entry.at === 'unit').length, 2)
  // The copy is no submission: the shared gate ran once, at the close.
  assert.equal(log.filter((entry) => entry.type === 'shared-integration').length, 1)
  assert.equal(result.appliedConfig.pushEachUnit, true)
  assert.deepEqual([result.sessionBranch.pushed, result.sessionBranch.record.pushed], [true, true])
  assert.equal((await record(remote, 'each0001')).branch, result.sessionWorkspace.branch)
  // The default is not repeated in a rerun line; the opt-out is.
  assert.equal(loopCommand({ tag: 'each0001' }), 'vibe loop --tag each0001 --json')
  assert.match(loopCommand({ tag: 'each0001', pushEachUnit: false }), /--no-push-each-unit/)
})

test('--no-push-each-unit leaves the copy to the moment the run stops; with session-push off the result says it stayed here', async (t) => {
  const { root, remote } = await project(t)
  const seen = []
  const result = await vibeLoop({ targetRoot: root, tag: 'late0001', provider: 'codex', maxUnits: 2, pushEachUnit: false }, { ...base, execute: async (options, job) => {
    seen.push(await remoteHead(remote, await git(options.targetRoot, 'symbolic-ref', '--short', 'HEAD')))
    return complete(options, job)
  } })
  assert.deepEqual(seen, [null, null])
  assert.equal((await events(result)).filter((entry) => entry.type === 'session-branch-pushed' && entry.at === 'unit').length, 0)
  await assertCopiedAsLanded(remote, result)
  assert.equal(result.appliedConfig.pushEachUnit, false)

  // A run stopped by its owner with work copies off: nothing leaves, and that is no failure of the run.
  const off = await project(t, 2, '- session-push: false\n')
  const local = await vibeLoop({ targetRoot: off.root, tag: 'here0001', provider: 'codex', maxUnits: 2 }, { ...base, ci: () => assert.fail('no land push'), execute: async (options, job) => {
    const done = await complete(options, job)
    await vibeLoop({ targetRoot: options.targetRoot, tag: 'here0001', stop: true })
    await pause(1150)
    return done
  } })
  assert.deepEqual([local.reason, local.operationalErrors], ['stop-file', []])
  assert.deepEqual([local.sessionBranch.pushed, local.sessionBranch.reason], [false, 'push-disabled'])
  assert.equal(await remoteHead(off.remote, local.sessionWorkspace.branch), null)
  assert.deepEqual(await remoteRefs(off.remote, 'refs/gusta/'), {})
})

test('a session cut on one device goes on from that point on another: branch, kept snapshot and ladder come from the remote', async (t) => {
  const { root, remote, temporary } = await project(t, 1)
  const tag = 'move0001'
  // Device A: its only unit is cut with a commit and uncommitted work, and the run stops at its unit budget.
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: async (options) => {
    await git(options.targetRoot, 'update-ref', `refs/gusta/units/${tag}/manual-leak`, 'HEAD')
    return cut(options)
  } })
  const state = JSON.parse(await readFile(first.manifest, 'utf8')), snapshot = state.recovery.snapshot
  assert.deepEqual([state.recovery.reason, state.recovery.taskId, snapshot.files], ['interrupted', 'T001', ['half.txt']])
  // The remote holds the branch, the snapshot under its own name and the ladder; the -leak ref stays on the device.
  assert.deepEqual([first.sessionBranch.pushed, first.sessionBranch.record.pushed, first.sessionBranch.record.snapshots], [true, true, 1])
  await assertCopiedAsLanded(remote, first)
  assert.deepEqual(await remoteRefs(remote, 'refs/gusta/units/'), { [snapshot.ref]: snapshot.commit })
  const sent = await record(remote, tag)
  assert.deepEqual([sent.branch, sent.priorityTask, sent.recovery.taskId, sent.recovery.snapshot.ref, sent.recovery.cuts], [first.sessionWorkspace.branch, state.priorityTask, 'T001', snapshot.ref, 1])

  // Device B: another clone of the same remote, the same tag.
  const b = path.join(temporary, 'device-b')
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  // A session that still shows life on another host is not taken over, and the refusal says where it runs.
  const alive = async () => ({ doc: { active: [{ tag, host: 'other-device', at: new Date().toISOString(), doing: 'T001' }], inbox: [], requests: [], log: [], unlanded: [] } })
  await assert.rejects(vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1 }, { ...base, view: alive, execute: () => assert.fail('no unit') }), /other-device에서 실행 중입니다/)
  const jobs = []
  const second = await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: async (options, job) => {
    const source = options.targetRoot
    jobs.push({ task: job.brief.taskId, recovery: job.recovery, partial: await readFile(path.join(source, 'partial.txt'), 'utf8').catch(() => null), clean: await git(source, 'status', '--porcelain') === '' })
    await git(source, 'checkout', job.recovery.snapshot.commit, '--', 'half.txt')
    return complete(options, job)
  } })
  assert.equal(second.ok, true, JSON.stringify([second.reason, second.error, second.operationalErrors]))
  // Its first unit is the continuation of the cut one: A's commit is in the tree, A's snapshot is at hand.
  assert.deepEqual(jobs.map((job) => [job.task, job.recovery.reason, job.recovery.taskId, job.recovery.snapshot.ref, job.recovery.snapshot.commit, job.partial, job.clean]),
    [['T001', 'interrupted', 'T001', snapshot.ref, snapshot.commit, 'committed half\n', true]])
  assert.deepEqual([second.continued.branch, second.continued.snapshots], [first.sessionWorkspace.branch, 1])
  assert.ok((await events(second)).some((entry) => entry.type === 'session-continued' && entry.recovery === 'interrupted'))
  // Each run's record tells what that run did: B's holds its own unit, and neither wrote a report.
  assert.deepEqual([first, second].map(({ report }) => report), [null, null])
  assert.deepEqual([(await runEnd(first)).record, (await runEnd(second)).record].map(({ dispatches }) => dispatches.map(({ task, outcome }) => `${task} ${outcome}`)), [['T001 cut (unit-timeout)'], ['T001 completed']])
  // The finished task's snapshot is gone from the remote, the record names B's branch and nothing waits.
  const after = await record(remote, tag)
  assert.deepEqual([after.branch, after.recovery, await remoteRefs(remote, 'refs/gusta/units/')], [second.sessionWorkspace.branch, null, {}])
  assert.equal(await git(remote, 'show', 'delivery:half.txt'), 'uncommitted half')

  // Device A again: the record on the remote is B's now, so its next run starts from B's work.
  const third = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: () => assert.fail('nothing is left to do') })
  assert.equal(third.continued.branch, second.sessionWorkspace.branch)
  assert.equal(await git(third.sessionWorkspace.root, 'show', 'HEAD:T001.txt'), 'done')
})

test('a session that goes on from another device copy keeps a task finished there archived', async (t) => {
  const { root, remote, temporary } = await project(t, 1)
  const tag = 'kept0001'
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: cut })
  // This device's branch moves on too, with the task still open and changed.
  const mine = first.sessionWorkspace.root, open = path.join(mine, 'spec/tasks/T001.example.md')
  await writeFile(open, (await readFile(open, 'utf8')).replace('## impl notes\n- -\n', '## impl notes\n- -\n- carried again\n'))
  await git(mine, 'commit', '-qm', 'carry the open task again', '--', 'spec/tasks/T001.example.md')
  const b = path.join(temporary, 'device-b')
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  const second = await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: complete })
  assert.equal(second.ok, true, JSON.stringify([second.reason, second.error, second.operationalErrors]))
  const archived = await git(second.sessionWorkspace.root, 'show', 'HEAD:spec/tasks/done/T001.example.md')
  const third = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: () => assert.fail('nothing is left to do') })
  assert.equal(third.continued?.branch, second.sessionWorkspace.branch, JSON.stringify([third.reason, third.error]))
  const here = third.sessionWorkspace.root
  assert.equal(await git(here, 'show', 'HEAD:spec/tasks/done/T001.example.md'), archived)
  assert.deepEqual((await git(here, 'ls-tree', '-r', '--name-only', 'HEAD', 'spec/tasks')).split('\n'), ['spec/tasks/done/T001.example.md'])
})

test('a copy from another device that really conflicts is refused and the branch stays as it was', async (t) => {
  const { root, remote, temporary } = await project(t, 1)
  const tag = 'clash001'
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: cut })
  const mine = first.sessionWorkspace.root
  await writeFile(path.join(mine, 'partial.txt'), 'this device\n')
  await git(mine, 'commit', '-qm', 'this device goes its own way', '--', 'partial.txt')
  const head = await git(mine, 'rev-parse', 'HEAD')
  const b = path.join(temporary, 'device-b')
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: async (options, job) => {
    await writeFile(path.join(options.targetRoot, 'partial.txt'), 'the other device\n')
    return complete(options, job)
  } })
  await assert.rejects(vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: () => assert.fail('no unit') }),
    (error) => /충돌해 합치지 못했습니다/.test(error.message) && error.details.includes('partial.txt'))
  assert.deepEqual([await git(mine, 'rev-parse', 'HEAD'), await git(mine, 'status', '--porcelain')], [head, ''])
})

test('a copy whose new task took a number this device gave to another task is refused as a number collision', async (t) => {
  const { root, remote, temporary } = await project(t, 1)
  const tag = 'number01'
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: cut })
  const mine = first.sessionWorkspace.root
  const plan = async (dir, name) => {
    const file = `spec/tasks/T900.${name}.md`
    await writeFile(path.join(dir, file), (await readFile(path.join(root, 'spec/tasks/T001.example.md'), 'utf8')).replaceAll('T001', 'T900'))
    await git(dir, 'add', file); await git(dir, 'commit', '-qm', `plan ${name}`)
  }
  await plan(mine, 'here')
  const head = await git(mine, 'rev-parse', 'HEAD')
  const b = path.join(temporary, 'device-b')
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: async (options, job) => { await plan(options.targetRoot, 'there'); return complete(options, job) } })
  await assert.rejects(vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: () => assert.fail('no unit') }), (error) => {
    assert.match(error.message, /태스크 ID 충돌: 같은 번호의 서로 다른 태스크.*다시 채번/)
    assert.deepEqual([...error.details].sort(), ['spec/tasks/T900.here.md', 'spec/tasks/T900.there.md'])
    return true
  })
  assert.deepEqual([await git(mine, 'rev-parse', 'HEAD'), await git(mine, 'status', '--porcelain')], [head, ''])
})

test('a host whose session another device went on with stops after its unit and overwrites nothing', async (t) => {
  const { root, remote } = await project(t)
  const tag = 'gone0001', land = await remoteHead(remote, 'delivery')
  let foreign = null, units = 0
  const result = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 2 }, { ...base, ci: () => assert.fail('no land push'), execute: async (options, job) => {
    units++
    // While this unit runs, another device publishes its record of the session.
    foreign = await git(root, 'commit-tree', `${await git(root, 'rev-parse', 'HEAD^{tree}')}`, '-m', 'another device')
    await git(root, 'push', '-q', 'origin', `${foreign}:refs/gusta/loops/${tag}`)
    return complete(options, job)
  } })
  assert.deepEqual([result.reason, units], ['session-moved', 1])
  assert.equal(result.continuation.kind, 'user')
  assert.match(result.continuation.next, /another device went on with the session/)
  // Its committed work is on its own branch; the other device's record and land are untouched.
  assert.deepEqual([result.sessionBranch.pushed, result.sessionBranch.record.pushed, result.sessionBranch.record.reason], [true, false, 'remote-ahead'])
  assert.equal(await remoteHead(remote, result.sessionWorkspace.branch), await git(result.sessionWorkspace.root, 'rev-parse', 'HEAD'))
  assert.deepEqual(await remoteRefs(remote, 'refs/gusta/loops/'), { [`refs/gusta/loops/${tag}`]: foreign })
  assert.equal(await remoteHead(remote, 'delivery'), land)
  const end = await runEnd(result)
  assert.equal(end.record.reason, 'session-moved'); assert.match(end.summary.hint, /^다른 기기가 같은 tag의 작업을 이어 갔습니다/)
  // A record this version cannot read is neither taken over nor replaced: the next start says so before any unit.
  await assert.rejects(vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: () => assert.fail('no unit') }), /기록을 이 버전이 읽지 못합니다/)
  assert.deepEqual(await remoteRefs(remote, 'refs/gusta/loops/'), { [`refs/gusta/loops/${tag}`]: foreign })
})

test('recover-metadata after a lost host puts the committed work on the remote and says so', async (t) => {
  const { root, remote, temporary } = await project(t, 1)
  const tag = 'lost0001', helper = path.join(temporary, 'host.mjs')
  // A real host process whose unit commits and then never returns.
  await writeFile(helper, `import { vibeLoop } from ${JSON.stringify(new URL('../src/vibe-loop.mjs', import.meta.url).href)}
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
await vibeLoop(${JSON.stringify({ targetRoot: root, tag, provider: 'codex', maxUnits: 2 })}, { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, execute: async (options) => {
  writeFileSync(path.join(options.targetRoot, 'work.txt'), 'work\\n')
  execFileSync('git', ['-C', options.targetRoot, 'add', '.']); execFileSync('git', ['-C', options.targetRoot, 'commit', '-qm', 'unit work'])
  writeFileSync(${JSON.stringify(path.join(temporary, 'committed'))}, '')
  return new Promise(() => {})
} })
`)
  const child = spawn(process.execPath, [helper], { stdio: 'ignore' })
  t.after(() => { try { child.kill('SIGKILL') } catch {} })
  const manifest = path.join(root, '.git/gusta/v1/loops', tag, 'loop.json'), read = async () => JSON.parse(await readFile(manifest, 'utf8').catch(() => 'null'))
  let state = null
  for (let n = 0; n < 1200; n++) { state = await read(); if (state?.status === 'unit' && await readFile(path.join(temporary, 'committed'), 'utf8').then(() => true, () => false)) break; await pause(25) }
  assert.equal(state?.status, 'unit')
  const session = state.cwd, branch = await git(session, 'symbolic-ref', '--short', 'HEAD')
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL'); await exited
  for (let n = 0; n < 400; n++) { state = await read(); if (!state.running) break; await pause(25) }
  assert.deepEqual([state.running, state.reason], [false, 'host-lost'])
  // The host died before any copy left: the remote knows nothing of the session.
  assert.equal(await remoteHead(remote, branch), null)
  const recovered = await vibeLoop({ targetRoot: session, tag, recoverMetadata: true })
  assert.deepEqual([recovered.recovered, recovered.implementationRestarted, recovered.sessionBranch.pushed, recovered.sessionBranch.record.pushed], [true, false, true, true])
  const head = await git(session, 'rev-parse', 'HEAD')
  assert.deepEqual([recovered.sessionBranch.head, await remoteHead(remote, branch)], [head, head])
  assert.equal(await git(remote, 'show', `${branch}:work.txt`), 'work')
  assert.equal(await git(remote, 'ls-tree', '-r', '--name-only', branch, 'spec/reports'), '')
  assert.equal((await read()).sessionBranch.pushed, true)
  assert.equal((await record(remote, tag)).branch, branch)
})

// Another device with a fresh clone finishes T001 and reviews it: what the reviewer was given, and the clone.
async function reviewElsewhere({ remote, temporary }, tag) {
  const b = path.join(temporary, 'device-b'), jobs = []
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  const second = await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1, review: 'all' }, { ...base, execute: async (options, job) => {
    if (job.role !== 'reviewer') return complete(options, job)
    jobs.push({ first: (job.ranges?.[0] ?? { base: job.baseCommit }).base, files: (await Promise.all((job.ranges ?? [{ base: job.baseCommit, head: job.commit }]).map(({ base: from, head }) => git(b, 'diff', '--name-only', from, head, '--', '*.txt')))).join('\n').split('\n').sort() })
    return { exitCode: 0, result: { verdict: 'approved', summary: 'read', findings: [] } }
  } })
  assert.equal(second.ok, true, JSON.stringify([second.reason, second.error, second.operationalErrors]))
  return { jobs, clone: b, reviews: JSON.parse(await readFile(second.manifest, 'utf8')).reviews }
}

const resend = [
  ['session publish', (root, tag) => retrySessionPush({ targetRoot: root, tag })],
  ['recover-metadata', (root, tag) => vibeLoop({ targetRoot: root, tag, recoverMetadata: true })],
]
for (const [way, send] of resend) test(`a copy sent by ${way} after a failed upload lets another device review every unit of the task`, async (t) => {
  // Without a pushed landing the closing commit is the one the retry names.
  const { root, remote, temporary } = await project(t, 1, '- push: false\n'), tag = 'parts001'
  let start
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, publishCopy: async () => ({ pushed: false, reason: 'push-failed', error: 'remote unavailable' }),
    execute: async (options) => { start = await git(options.targetRoot, 'rev-parse', 'HEAD'); return cut(options) } })
  assert.equal(first.sessionBranch.record.reason, 'push-failed')
  assert.deepEqual(await remoteRefs(remote, 'refs/gusta/loops/'), {})
  assert.equal((await send(first.sessionWorkspace.root, tag)).sessionBranch.record.pushed, true)
  const state = JSON.parse(await readFile(first.manifest, 'utf8')), sent = await record(remote, tag)
  assert.equal(state.taskParts.T001.parts[0].base, start)
  assert.deepEqual([sent.taskParts, sent.checkGates], [state.taskParts, state.checkGates])
  // What the owner chose to run goes along on every way too.
  assert.deepEqual((({ kind, openTasks }) => [kind, openTasks])(portable({ tag, kind: 'code', openTasks: ['T001'] }, 'feature-work')), ['code', ['T001']])

  const { jobs } = await reviewElsewhere({ remote, temporary }, tag)
  assert.deepEqual(jobs, [{ first: start, files: ['T001.txt', 'partial.txt'] }])
})

// The first unit's second commit is amended before any copy leaves: the remote never gets it.
for (const [way, send] of [['the closing', null], ...resend]) test(`a copy sent by ${way} keeps the commits before an amended one in the review of another device`, async (t) => {
  const { root, remote, temporary } = await project(t, 1, '- push: false\n'), tag = 'amend001'
  const put = async (cwd, file) => { await writeFile(path.join(cwd, file), file); await git(cwd, 'add', '.'); await git(cwd, 'commit', '-qm', file); return git(cwd, 'rev-parse', 'HEAD') }
  let start, kept, dropped
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 2, pushEachUnit: false }, { ...base, ...(send ? { publishCopy: async () => ({ pushed: false, reason: 'push-failed', error: 'remote unavailable' }) } : {}),
    execute: async ({ targetRoot: cwd }) => {
      if (!start) { start = await git(cwd, 'rev-parse', 'HEAD'); kept = await put(cwd, 'first.txt'); dropped = await put(cwd, 'second.txt') }
      else await git(cwd, 'commit', '-q', '--amend', '-m', 'rewritten')
      return { exitCode: 0, result: { kind: 'task', id: 'T001', outcome: 'continue', pushed: false, next: 'finish' } }
    } })
  const sent = send ? (await send(first.sessionWorkspace.root, tag)).sessionBranch : first.sessionBranch
  assert.equal(sent.record?.pushed, true, JSON.stringify([first.reason, first.error, sent]))

  const { jobs, clone, reviews } = await reviewElsewhere({ remote, temporary }, tag)
  await assert.rejects(git(clone, 'cat-file', '-e', `${dropped}^{commit}`))
  assert.deepEqual(jobs, [{ first: start, files: ['T001.txt', 'first.txt', 'second.txt'] }])
  assert.deepEqual(reviews.map(({ lost }) => lost), [[{ base: kept, head: dropped }]])
})

// A unit closed T001 with a failed task check, and the host was cut before it looked at that close. The restart either
// signalled the host, or took it away: then a metadata recovery sends the copy.
const failedRun = { tier: 'task', command: 'npm test', ok: false, exitCode: 1, failedNames: ['adds'], ms: 1 }
const back = { bootedAt: () => Date.now() + 60000 }
for (const way of ['signal', 'recover-metadata']) test(`another device settles a close that a restart cut, with its failed check, before the open review; sent by ${way}`, async (t) => {
  const { root, remote, temporary } = await project(t, 2), tag = 'close001', land = await remoteHead(remote, 'delivery')
  let left
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', review: 'all' }, { ...base, ...(way === 'signal' ? {} : { publishSession: async () => ({ pushed: false, reason: 'push-failed' }) }), execute: async (options, job, directory, { dispatch }) => {
    left = await readFile(path.join(directory, 'loop.json'), 'utf8')
    await complete(options, job)
    const run = { ...failedRun, commit: await git(options.targetRoot, 'rev-parse', 'HEAD') }
    await writeFile(path.join(directory, `${dispatch}.checks.jsonl`), `${JSON.stringify(run)}\n`)
    process.listeners('SIGTERM').at(-1)('SIGTERM')
    return { exitCode: 1, stopped: 'signal', signal: 'SIGTERM', result: null, checks: { last: [run] } }
  } })
  if (way !== 'signal') {
    await writeFile(first.manifest, JSON.stringify({ ...JSON.parse(left), supervisor: null }))
    const sent = await vibeLoop({ targetRoot: first.sessionWorkspace.root, tag, recoverMetadata: true }, back)
    assert.equal(sent.sessionBranch.record.pushed, true, JSON.stringify(sent))
  }
  const b = path.join(temporary, 'device-b'), seen = []
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  const second = await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1, review: 'all' }, { ...base,
    compare: async ({ runs }) => { seen.push(['compare', ...runs.map(({ command }) => command)]); return { added: [{ command: 'npm test', test: 'adds' }], older: [], notCompared: [] } },
    execute: async (options, job) => { seen.push([job.role, job.taskId ?? job.brief.taskId, job.recovery?.reason])
      return job.role === 'reviewer' ? { exitCode: 0, result: { verdict: 'approved', summary: 'read', findings: [] } } : { exitCode: 1, stopped: null, result: null }
    } })
  // The closing tries the open review after the settlement. Its approval does not free the merge.
  assert.deepEqual(seen.slice(0, 2), [['compare', 'npm test'], ['unit', 'T001', 'interrupted']], JSON.stringify([second.reason, second.error]))
  assert.equal(await remoteHead(remote, 'delivery'), land, 'nothing merged')
  const after = await record(remote, tag)
  assert.deepEqual([after.cutClose, after.openUnit, after.checkGates.T001.broken.failures.includes('adds')], [undefined, undefined, true])
})

test('a start that failed after it took a copy over finds the cut close again', async (t) => {
  const { root, remote, temporary } = await project(t, 2), tag = 'again001'
  await vibeLoop({ targetRoot: root, tag, provider: 'codex', review: 'all' }, { ...base, execute: async (options, job) => {
    await complete(options, job)
    process.listeners('SIGTERM').at(-1)('SIGTERM')
    return { exitCode: 1, stopped: 'signal', signal: 'SIGTERM', result: null }
  } })
  const b = path.join(temporary, 'device-b'), jobs = []
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  const run = (deps) => vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1, review: 'all' }, { ...base, execute: async (options, job) => {
    jobs.push([job.role, job.taskId ?? job.brief.taskId])
    return job.role === 'reviewer' ? { exitCode: 0, result: { verdict: 'approved', summary: 'read', findings: [] } } : complete(options, job)
  }, ...deps })
  // The record of this device cannot be written, so the copy must still count as not seen.
  await run({ fault: async (step) => { if (step === 'manifest-write') throw new Error('disk full') } }).catch(() => {})
  assert.deepEqual(jobs, [])
  await run({ monitor: async () => { throw new Error('no supervisor') } })
  assert.deepEqual(jobs, [])
  await run({})
  assert.deepEqual(jobs, [['reviewer', 'T001'], ['unit', 'T002'], ['reviewer', 'T002']])
})

test('a unit that a restart cut here is settled before the work of another device comes in', async (t) => {
  const { root, remote, temporary } = await project(t, 1), tag = 'both0001', lock = (cwd) => git(cwd, 'rev-parse', '--absolute-git-dir').then((dir) => path.join(dir, 'gusta-vibe-loop.lock'))
  let units = 0, left, held, checked = []
  const first = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 2 }, { ...base, publishSession: async (context) => units > 1 ? { pushed: false, reason: 'push-failed' } : publishSessionBranch(context), execute: async (options, job, directory) => {
    if (++units === 1) return cut(options)
    left = await readFile(path.join(directory, 'loop.json'), 'utf8'); held = await readFile(await lock(options.targetRoot), 'utf8')
    await writeFile(path.join(options.targetRoot, 'more.txt'), 'more\n'); await git(options.targetRoot, 'add', '.'); await git(options.targetRoot, 'commit', '-qm', 'more work')
    await writeFile(path.join(options.targetRoot, 'late.txt'), 'not committed\n')
    await writeFile(path.join(directory, 'STOP'), 'stop\n')
    return { exitCode: 1, stopped: 'stop-file', result: null }
  } })
  const here = first.sessionWorkspace.root
  await rm(path.join(path.dirname(first.manifest), 'STOP'))
  await writeFile(await lock(here), held); await writeFile(first.manifest, JSON.stringify({ ...JSON.parse(left), supervisor: null }))
  const b = path.join(temporary, 'device-b')
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  const second = await vibeLoop({ targetRoot: b, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: complete })
  assert.equal(second.ok, true, JSON.stringify([second.reason, second.error]))

  const start = JSON.parse(left).openUnit.start, run = (deps = {}) => vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, ...back, ...deps, execute: () => assert.fail('no unit') })
  const secrets = async () => ({ names: ['API_KEY'], env: {}, redact: (text) => text, scrub: (value) => value, redactFile: async () => {}, exceeded: async () => [], files: async () => [], commits: async (from, to) => { checked.push([from, await git(here, 'log', '-1', '--format=%s', to)]); return [] } })
  const settled = await run({ secrets })
  assert.deepEqual([settled.reason, settled.continued, checked[0]], ['session-moved', undefined, [start, 'more work']], settled.error)
  assert.deepEqual([settled.recovery.snapshot.files, await git(here, 'status', '--porcelain')], [['late.txt'], ''])
  const joined = await run()
  assert.equal(joined.continued.branch, second.sessionWorkspace.branch, joined.error)
  assert.equal(await git(here, 'show', 'HEAD:T001.txt'), 'done')
})

test('prune removes a landed session\'s snapshots and record here and on the remote, never a -leak ref or one the inbox still names', async (t) => {
  const { root, remote } = await project(t, 1)
  const tag = 'tidy0001'
  const result = await vibeLoop({ targetRoot: root, tag, provider: 'codex', maxUnits: 1 }, { ...base, execute: async (options) => {
    await git(options.targetRoot, 'update-ref', `refs/gusta/units/${tag}/manual-leak`, 'HEAD')
    return cut(options)
  } })
  const session = result.sessionWorkspace.root, branch = result.sessionWorkspace.branch
  const [kept] = Object.keys(await remoteRefs(remote, 'refs/gusta/units/'))
  assert.match(kept, new RegExp(`^refs/gusta/units/${tag}/`))
  // The session's commits are in land on the remote: its checkout and branch can go.
  await git(root, 'push', '-q', 'origin', `${await git(session, 'rev-parse', 'HEAD')}:refs/heads/delivery`)
  await vibeInbox({ targetRoot: root, step: 'add', tag, kind: 'parked', ref: ['T001'], ...said(`last attempt kept at ${kept}`) })
  const held = await vibePrune({ targetRoot: root })
  assert.ok(held.pruned.includes(branch), JSON.stringify(held))
  assert.ok(held.kept.some((entry) => entry.ref === kept), JSON.stringify(held.kept))
  assert.deepEqual(Object.keys(await remoteRefs(remote, 'refs/gusta/')).sort(), [`refs/gusta/loops/${tag}`, kept].sort())
  // Once the owner has decided, the next sweep finds the session by its record and removes the rest.
  const line = (await vibeInbox({ targetRoot: root, step: 'list' })).inbox.find((entry) => entry.kind === 'parked' && entry.text.includes(kept))
  await vibeInbox({ targetRoot: root, step: 'resolve', tag, id: [line.id], log: 'T001 decided' })
  const swept = await vibePrune({ targetRoot: root })
  assert.ok(swept.pruned.includes(kept) && swept.pruned.includes(`origin/${kept}`) && swept.pruned.includes(`origin/refs/gusta/loops/${tag}`), JSON.stringify(swept))
  assert.deepEqual(await remoteRefs(remote, 'refs/gusta/'), {})
  assert.equal(await git(root, 'for-each-ref', '--format=%(refname)', 'refs/gusta/units/', 'refs/gusta/loops/'), `refs/gusta/units/${tag}/manual-leak`)
})

test('the record is replaced only over the one a device last saw; a swept name is free again', async (t) => {
  const { root, remote, temporary } = await project(t, 1)
  const b = path.join(temporary, 'device-b')
  await execute('git', ['clone', '-q', '-b', 'feature-work', remote, b]); await configure(b, temporary)
  const here = await vibeSession({ targetRoot: root }), there = await vibeSession({ targetRoot: b })
  const tag = 'lease001', ladder = (task) => portable({ tag, priorityTask: task }, 'feature-work'), name = `refs/gusta/loops/${tag}`
  const first = await publishLoopCopy(here, { tag, record: ladder('T001') })
  assert.equal(first.pushed, true, JSON.stringify(first))
  // With nothing changed since, the next call makes no network call and answers the same.
  assert.equal(await publishLoopCopy({ ...here, remote: 'no-such-remote' }, { tag, record: ladder('T001'), last: first }), first)
  // A device that never saw the record does not replace it.
  const blind = await publishLoopCopy(there, { tag, record: ladder('T002') })
  assert.deepEqual([blind.pushed, blind.reason, blind.next], [false, 'remote-ahead', `vibe loop --tag ${tag}`])
  // Once it has taken the copy it goes on, and the first device is the one behind.
  const found = await fetchLoopCopy(there, tag)
  assert.deepEqual([found.record.priorityTask, found.record.branch, found.tip], ['T001', 'feature-work', await git(remote, 'rev-parse', 'feature-work')])
  await sawCopy(there, tag, found.state)
  assert.equal(await fetchLoopCopy(there, tag), null)
  const second = await publishLoopCopy(there, { tag, record: ladder('T002') })
  assert.equal(second.pushed, true, JSON.stringify(second))
  const stale = await publishLoopCopy(here, { tag, record: ladder('T003'), last: first })
  assert.deepEqual([stale.pushed, stale.reason, (await remoteRefs(remote, name))[name]], [false, 'remote-ahead', second.state])
  // The first device sweeping its finished session leaves the other's copy on the remote.
  const swept = await dropLoopCopy(here, tag)
  assert.deepEqual([swept.pruned, swept.kept.map((entry) => entry.ref), (await remoteRefs(remote, name))[name]], [[], [`origin/${name}`], second.state])
  // A record a sweep removed from the remote leaves the name free for the device that still works on it.
  await git(remote, 'update-ref', '-d', name)
  const again = await publishLoopCopy(there, { tag, record: ladder('T004') })
  assert.equal(again.pushed, true, JSON.stringify(again))
  assert.equal((await record(remote, tag)).priorityTask, 'T004')
  assert.deepEqual([(await dropLoopCopy(there, tag)).pruned, await remoteRefs(remote, 'refs/gusta/')], [[`origin/${name}`], {}])
})
