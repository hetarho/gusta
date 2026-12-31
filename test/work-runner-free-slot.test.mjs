import test from 'node:test'
import assert from 'node:assert/strict'
import { assignWorkerAttempt, waitForSlot } from '../src/work-runner.mjs'

function fixture() {
  const state = { groups: { g: { taskScope: ['T001', 'T002'] } }, attempts: {
    sibling: { id: 'sibling', group: 'g', status: 'doing' },
    retry: { id: 'retry', group: 'g', status: 'blocked' }
  } }
  const live = structuredClone(state), wake = new AbortController()
  const ticks = []
  const options = {
    group: 'g', state, head: 'base', jobs: new Map([['one', { role: 'worker', attempt: 'sibling' }]]),
    workers: 2, holdPollMs: 40, signal: wake.signal,
    read: async () => live, tip: async () => 'base',
    delay: async ms => { ticks.push(ms); assert.ok(ticks.length <= 2) }
  }
  return { options, live, ticks, wake }
}

for (const change of ['retry', 'plan and scope', 'plan', 'scope']) {
  test(`free worker wakes on the first look after a changed ${change}`, async () => {
    const { options, live, ticks } = fixture()
    let head = options.head
    options.tip = async () => head
    const waiting = waitForSlot(options)
    if (change === 'retry') live.attempts.retry.status = 'doing'
    if (change.includes('plan')) head = 'next'
    if (change.includes('scope')) live.groups.g.taskScope.push('T003')
    await waiting
    assert.deepEqual(ticks, [options.holdPollMs])
  })
}

test('a heartbeat alone leaves the scheduler asleep until a later change', async () => {
  const { options, live, ticks } = fixture()
  live.attempts.sibling.heartbeatAt = 'later'
  options.tip = async () => ticks.length === 2 ? 'next' : 'base'
  await waitForSlot(options)
  assert.deepEqual(ticks, [40, 40])
})

test('with all workers busy only a job ending wakes the scheduler', async () => {
  const { options, wake, ticks } = fixture()
  let ended = false
  const waiting = waitForSlot({ ...options, workers: 1, watching: true, read: assert.fail, tip: assert.fail })
    .then(() => { ended = true })
  await Promise.resolve()
  assert.equal(ended, false)
  wake.abort()
  await waiting
  assert.deepEqual(ticks, [])
})

test('a retry moves to slot 2 on the first look while slot 1 runs its replacement', async () => {
  const { options, live, ticks } = fixture()
  const run = { id: '00000000-0000-4000-8000-000000000001' }
  const original = `${run.id}/worker-1`, owner = `${run.id}/worker-2`
  for (const state of [options.state, live]) {
    state.attempts.retry.owner = original
    state.attempts.sibling.owner = original
  }
  options.jobs.get('one').slot = 1
  const waiting = waitForSlot(options)
  live.attempts.retry.status = 'doing'
  await waiting
  const assigned = await assignWorkerAttempt({ entries: Object.values(live.attempts), jobs: options.jobs,
    waiting: new Map(), run, owner, update: change => change(live) })
  assert.deepEqual(ticks, [options.holdPollMs])
  assert.equal(assigned?.id, 'retry')
  assert.equal(live.attempts.retry.owner, owner)
  assert.equal(live.attempts.sibling.owner, original)
})
