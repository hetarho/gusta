import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { archiveTask, fixture, git } from './vibe-fixture.mjs'
import { openIntegration } from '../../src/integration-gate.mjs'
import { vibeSession } from '../../src/vibe.mjs'

const hex = (seed, length) => createHash('sha256').update(seed).digest('hex').slice(0, length)
const uuid = (seed) => hex(seed, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
const AT = '2026-01-02T03:04:05.678Z', LATER = '2099-01-02T03:04:05.678Z'

// A repository whose shared integration record holds `count` made-up participants, `history` closed gates and
// a gate that waits for one observation. The commands of a session run in it one after another (runs).
export async function recordFixture(t, { count, history }) {
  const { root, temporary } = await fixture(t, 1)
  await git(root, 'branch', 'delivery'); await git(root, 'switch', '-qc', 'feature-work')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: delivery\n- push: false\n- coord: session-ledger\n')
  await archiveTask(root, 'T001')
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'finish the example')
  const head = await git(root, 'rev-parse', 'HEAD'), token = uuid('gate')
  const members = Array.from({ length: count }, (_, index) => ({ id: hex(`participant ${index}`, 24), owner: uuid(`owner ${index}`), tag: hex(`tag ${index}`, 8), kind: 'implementation', publication: 'merge', host: 'example-01', device: 'example-01',
    branch: `gusta/session-${hex(`branch ${index}`, 20)}`, head, land: 'delivery', status: 'paused', at: AT, agentChecks: [], verificationCommands: [], reason: 'merged' }))
  const cohort = (entries) => entries.map(({ id, tag, host, device, branch, publication }) => ({ id, tag, host, device, branch, head, agentChecks: [], verificationCommands: [], publication }))
  const check = { command: `node --test ${'example '.repeat(14)}`, schemaVersion: 1, ok: true, exitCode: 0, cached: false, timedOut: false, ms: 123456, scope: { TIER: 'batch', DIFF_BASE: head, TASK: '', TASKS: '' }, stage: 'batch', commit: head, tree: head,
    log: `/example/${'log/'.repeat(18)}`, tail: Array.from({ length: 24 }, (_, index) => `line ${index} of an example check output ......`), failedTests: [] }
  const gate = (seed, entries) => ({ token: seed, owner: entries[0].tag, ownerId: entries[0].id, via: 'merge', land: 'delivery', base: head, at: AT, deadline: LATER, executor: { host: 'example-01', pid: 1 }, signal: AT, cohort: cohort(entries),
    candidate: head, checks: [check], agentChecks: [], rounds: [{ candidate: head, checks: [check], at: AT }], path: `/example/${'path/'.repeat(16)}`, branch: `integration/${seed}` })
  const view = { id: 'view-flow', scenario: 'Open the view', steps: ['Open candidate view'], expected: 'The view renders', status: 'not-run', reason: 'No computer-use tool in this worker', stage: 'integration', required: true, owner: 'host', replaces: [], observed: '', evidence: [], candidate: null }
  const store = await openIntegration(await vibeSession({ targetRoot: root }))
  const seeded = await store.transaction((state) => {
    for (const entry of members) state.participants[entry.id] = entry
    state.history = Array.from({ length: history }, (_, index) => ({ ...gate(uuid(`history ${index}`), members.slice(0, 1)), phase: 'landed', landed: head }))
    // The last participant stays outside the gate, so that it can be withdrawn.
    state.gate = { ...gate(token, members.slice(0, -1)), phase: 'waiting-agent', agentChecks: [view] }
  })
  if (!seeded.ok) throw new Error(JSON.stringify(seeded))
  const file = path.join(temporary, 'accept.json')
  await writeFile(file, JSON.stringify({ token, candidate: head, checks: [{ ...view, candidate: head, status: 'pass', observed: 'The view rendered', evidence: ['view.png'], reason: '' }] }))
  const bytes = Buffer.byteLength(JSON.stringify((await store.read()).state))
  return { root, store, token, head, bytes, participant: members.at(-1).id, runs: [
    ['note --task', { step: 'note', task: 'T001', text: 'The list opens faster' }],
    ['note --commit', { step: 'note', commit: head, text: 'The list opens faster' }],
    ['ready', { step: 'ready', tag: 'example1' }],
    ['close', { step: 'close', tag: 'example1' }],
    ['withdraw', { step: 'withdraw', participant: members.at(-1).id }],
    ['accept', { step: 'accept', file }],
  ] }
}
