import assert from 'node:assert/strict'
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { vibeBeat, vibeClaim, vibeStatus } from '../src/vibe.mjs'
import { applyEvent } from '../src/coord-doc.mjs'
import { coordFor, hostName } from '../src/vibe-coord.mjs'
import { vibeSession } from '../src/vibe-session.mjs'
import { archiveTask, execute, fixture, git } from './helpers/vibe-fixture.mjs'

const GONE = 2 ** 30
const ago = (minutes) => new Date(Date.now() - minutes * 60000)
const old = { coord: { now: () => ago(180) } }
const runs = (root) => path.join(root, '.git/gusta/v1/loops')
async function record(root, tag, state) {
  await mkdir(path.join(runs(root), tag), { recursive: true })
  await writeFile(path.join(runs(root), tag, 'loop.json'), JSON.stringify({ schemaVersion: 1, runId: `run-${tag}`, tag, cwd: root, host: os.hostname(), pid: process.pid,
    startedAt: ago(5).toISOString(), heartbeatAt: new Date().toISOString(), running: false, status: 'completed', sessionWorkspace: { branch: `session-${tag}` }, ...state }))
}
const ended = (reason, more) => ({ reason, endedAt: ago(1).toISOString(), ...more })
const unfinished = async (root, options = {}) => (await vibeStatus({ targetRoot: root, fetch: false, ...options })).unfinished
const names = (rows) => rows.map((row) => `${row.tag}:${row.source}`)

test('a run record without a clean end is an unfinished session, and an open report is not', async (t) => {
  const { root } = await fixture(t, 1)
  await mkdir(path.join(root, 'spec/reports'), { recursive: true })
  await writeFile(path.join(root, 'spec/reports/261101-open1.md'), '# REPORT 261101-open1\n> mode:autopilot | host:h | from:- | to:- | push:-\n')
  assert.deepEqual(await unfinished(root), [])
  await record(root, 'done1', ended('scope-done')); await record(root, 'live1', { running: true })
  await record(root, 'other1', { running: true, host: 'another-machine', pid: GONE })
  assert.deepEqual(await unfinished(root), [])
  await record(root, 'lost1', { running: true, pid: GONE, cwd: path.join(root, 'elsewhere') })
  await record(root, 'hours1', ended('max-hours', { sessionWorkspace: null, sessionBranch: { branch: 'own' } }))
  await record(root, 'failed1', ended('scope-done', { status: 'failed', sessionWorkspace: null }))
  await mkdir(path.join(runs(root), 'broken')); await writeFile(path.join(runs(root), 'broken/loop.json'), '{')
  const status = await vibeStatus({ targetRoot: root, fetch: false })
  assert.deepEqual(status.unfinished, [{ tag: 'failed1', branch: null, host: hostName(), source: 'run' }, { tag: 'hours1', branch: 'own', host: hostName(), source: 'run' }, { tag: 'lost1', branch: 'session-lost1', host: hostName(), source: 'run' }])
  assert.equal('openReports' in status, false)
  for (const section of ['route', 'summary']) assert.equal('unfinished' in await vibeStatus({ targetRoot: root, fetch: false, section }), false)
})

test('a quiet session with an open claim or unlanded work is unfinished with its host, and a live one is not', async (t) => {
  const { root } = await fixture(t, 3, { apart: true })
  const claim = (tag, task, host, injected) => vibeClaim({ targetRoot: root, tag, task, host, mode: 'autopilot' }, injected)
  await claim('quiet1', 'T001', 'far', old); await claim('quiet2', 'T002', 'far', old); await claim('live1', 'T003', 'near')
  const row = (tag, host = 'far') => ({ tag, branch: 'main', host, source: 'coord' })
  assert.deepEqual(await unfinished(root), [row('quiet1'), row('quiet2')])
  // The session that asks is at work, whatever its row says.
  assert.deepEqual(await unfinished(root, { tag: 'quiet1' }), [row('quiet2')])
  // A task finished since holds nobody. Finished work that never landed does, also without a session row; the tag of a
  // work group is no session.
  await archiveTask(root, 'T002')
  const coord = await coordFor(await vibeSession({ targetRoot: root }))
  const finished = (tag, task) => coord.store.update((text) => applyEvent(text, { type: 'task-done', tag, task, branch: 'work-copy', commit: '0123456789ab', now: `${ago(120).toISOString().slice(0, 16)}Z` }), { message: `test ${tag}` })
  await finished('ended1', 'T007'); await finished('work', 'T008'); await finished('live1', 'T009')
  assert.deepEqual(await unfinished(root), [{ tag: 'ended1', branch: 'work-copy', host: null, source: 'coord' }, row('quiet1')])
})

test('a tag has one row: its run record before its session row, and none once another host works on under it', async (t) => {
  const { root } = await fixture(t, 2)
  await record(root, 'both1', { running: true, pid: GONE }); await record(root, 'moved1', ended('signal')); await record(root, 'again1', ended('signal'))
  await vibeClaim({ targetRoot: root, tag: 'both1', task: 'T001', host: 'far', mode: 'autopilot' }, old)
  await vibeBeat({ targetRoot: root, tag: 'moved1', host: 'far', mode: 'autopilot' })
  await vibeBeat({ targetRoot: root, tag: 'again1', mode: 'autopilot' })
  assert.deepEqual(names(await unfinished(root)), ['again1:run', 'both1:run'])
  // A session that resumes sees the dead run of its own tag.
  assert.deepEqual(names(await unfinished(root, { tag: 'again1' })), ['again1:run', 'both1:run'])
})

test('status --section progress reads lanes from the task files, live claims and fresh attempts, and prints that alone', async (t) => {
  const { root } = await fixture(t, 5, { apart: true })
  const lanes = { T001: 'a', T002: 'a', T003: 'b', T004: 'c' }
  for (const [id, lane] of Object.entries(lanes)) {
    const file = path.join(root, `spec/tasks/${id}.example.md`)
    await writeFile(file, `---\ngusta-kind: task\n---\n# ${id} Example\n> st:todo | ssot:ARCH-1 | base:ARCH@1 | dep:- | touches:src/${id}.js | lane:${lane}\n\n## result\n`)
  }
  await archiveTask(root, 'T001'); await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'lanes')
  const own = 'own1'
  await vibeClaim({ targetRoot: root, tag: own, task: 'T002', mode: 'pair' }); await vibeClaim({ targetRoot: root, tag: 'quiet1', task: 'T003', mode: 'autopilot', host: 'far' }, old)
  const attempt = (id, taskId, lane, at) => ({ id, group: 'g', taskId, lane, status: 'doing', heartbeatAt: at.toISOString() })
  const store = (attempts) => writeFile(path.join(root, '.git/gusta/v1/state.json'), JSON.stringify({ schemaVersion: 1, groups: {}, attempts, history: [] }))
  await store({ stale: attempt('stale', 'T003', 'b', ago(180)), fresh: attempt('fresh', 'T004', 'c', ago(1)) })
  const { stdout } = await execute(process.execPath, [new URL('../bin/gusta.mjs', import.meta.url).pathname, 'vibe', 'status', '--section', 'progress', '--no-fetch', '--tag', own, '--target', root])
  const progress = JSON.parse(stdout), full = await vibeStatus({ targetRoot: root, fetch: false })
  assert.deepEqual(Object.keys(progress), ['remaining', 'free', 'ready', 'lanes', 'reservations'])
  // T002 is own1's, T003 is quiet1's claim gone stale, T004 is a fresh attempt's.
  const shown = (reading) => reading.lanes.map(({ lane, tasks }) => [lane, tasks.map(({ id, state }) => `${id} ${state}`)])
  assert.deepEqual(shown(progress), [['b', ['T003 ready']], [null, ['T005 ready']]])
  assert.deepEqual([progress.remaining, progress.free, progress.ready, progress.reservations], [full.counts.remaining, 2, 2, []])
  await vibeClaim({ targetRoot: root, tag: own, tasks: 'T005' })
  const after = await vibeStatus({ targetRoot: root, fetch: false, section: 'progress' })
  assert.deepEqual([shown(after), after.reservations], [[['b', ['T003 ready']]], [{ tag: own, reserved: 1, finished: 0 }]])
  await vibeClaim({ targetRoot: root, tag: own, release: true })
  // Records that cannot be read leave their part out.
  await writeFile(path.join(root, '.git/gusta/v1/state.json'), '{')
  assert.deepEqual(shown(await vibeStatus({ targetRoot: root, fetch: false, section: 'progress' })), [['b', ['T003 ready']], ['c', ['T004 ready']], [null, ['T005 ready']]])
  // A Markdown entry whose target cannot be read as a file still has its STATE row.
  const unreadable = path.join(root, 'spec/tasks/T003.example.md')
  await rename(unreadable, path.join(root, 'unreadable.md'))
  await symlink('.', unreadable, 'dir')
  const partial = await vibeStatus({ targetRoot: root, fetch: false, section: 'progress' })
  assert.equal(partial.remaining, progress.remaining)
  assert.deepEqual(partial.lanes.map(({ lane, tasks }) => [lane, tasks.map(({ id }) => id)]), [
    ['c', ['T004']], [null, ['T003', 'T005']]
  ])
})
