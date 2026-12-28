import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startWork, claimWork, submitWork, integrateWork, finishWork, inspectWork } from '../src/work-groups.mjs'
import { closeLandedGroup } from '../src/prune.mjs'
import { openSessionWorkspace } from '../src/integration-run.mjs'
import { git, commit, checks, fixture, implement, approve } from './helpers/work-fixture.mjs'

test('a session whose group finished and landed gets its checkout back for a loop while it lives', async (t) => {
  const setup = await fixture(t)
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: trunk\n- version: off\n')
  await commit(setup.root)
  const session = await openSessionWorkspace({ targetRoot: setup.root, kind: 'start', tag: 'live0001' })
  const group = await startWork({ targetRoot: session.root, name: 'session', workspace: 'current', tasks: 'T001' })
  assert.equal(group.ownerSession.tag, 'live0001')
  assert.equal(await closeLandedGroup({ targetRoot: session.root }), null, 'a group that has not finished stays')

  const attempt = await claimWork({ ...setup, work: group.id, task: 'T001' })
  await implement(attempt)
  await submitWork({ ...setup, attempt: attempt.id, verify: checks })
  await approve(setup, attempt)
  await integrateWork({ ...setup, attempt: attempt.id, verify: checks })
  const finished = await finishWork({ ...setup, work: group.id })
  assert.equal(finished.integration.reason, 'owning-session-working')
  assert.equal(await closeLandedGroup({ targetRoot: session.root }), null, 'a finish that is not on the land branch stays')
  assert.equal((await inspectWork({ targetRoot: session.root })).mode, 'group')

  await git(setup.root, 'merge', '-q', '--ff-only', finished.ready.commit)
  assert.equal(await closeLandedGroup({ targetRoot: setup.root }), null, 'another checkout closes nothing')
  assert.equal(await closeLandedGroup({ targetRoot: session.root }), 'session')
  assert.equal((await inspectWork({ targetRoot: session.root })).mode, 'single')
  assert.equal(await closeLandedGroup({ targetRoot: session.root }), null)
})
