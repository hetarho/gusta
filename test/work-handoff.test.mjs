import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ready, checks, commit } from './helpers/work-fixture.mjs'
import { claimWork, integrateWork, workBrief } from '../src/work-groups.mjs'
import { readRuntime, runtimeRoot } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { workerHandoffs } from '../src/work-handoff.mjs'

test('a worker inherits only integrated direct predecessor result fields from this group at its pinned commit', async t => {
  const setup = await ready(t)
  const { group, attempt, root } = setup
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  await integrateWork({ ...setup, attempt: attempt.id, verify: checks })
  const next = await claimWork({ ...setup, work: group.id, task: 'T003' })
  const brief = await workBrief({ ...setup, attempt: next.id })
  const state = await readRuntime(runtime)
  const predecessor = state.attempts[attempt.id]
  predecessor.directive = { note: 'should not leak' }
  predecessor.dispatch = { log: 'should not leak' }
  predecessor.workerRoute = { tool: 'codex' }
  const options = { root, state, brief }
  const notes = await workerHandoffs(options)
  assert.deepEqual(notes, [{ id: 'T001', commit: predecessor.integratedCommit, file: 'spec/tasks/done/T001.first.md',
    worker: 'codex', review: 'approved', checks: 1, outcome: 'implemented', limits: '-' }])
  assert.doesNotMatch(JSON.stringify(notes), /should not leak|accessSync/)
  const secret = { ...process.env, OPENAI_API_KEY: 'implemented' }
  assert.deepEqual(await workerHandoffs({ ...options, env: secret }), [])
  assert.deepEqual(await workerHandoffs({ ...options, brief: { ...brief, group: 'another' } }), [])
  assert.deepEqual(await workerHandoffs({ ...options, brief: { ...brief, taskId: 'T002' } }), [])
  const file = path.join(group.path, notes[0].file)
  await writeFile(file, (await readFile(file, 'utf8')).replace('outcome: implemented', 'outcome: changed'))
  const later = await commit(group.path, 'edit the archive')
  assert.deepEqual(await workerHandoffs({ ...options, brief: { ...brief, commit: later } }), [])
  assert.deepEqual(await workerHandoffs(options), notes)
  predecessor.status = 'approved'
  assert.deepEqual(await workerHandoffs(options), [])
})
