import assert from 'node:assert/strict'
import test from 'node:test'
import { FIRST_RUN_STEPS } from '../src/hyper-first-run.mjs'
import { INSTALL, PREPARE_INSTRUCTION, prepare } from '../src/hyper-prepare.mjs'

// Stands in for the Chat engine: plays `frames` during the one turn.
function chat(frames, played = () => {}) {
  const opened = [], received = []
  let disposed = 0
  const editorChat = async options => {
    opened.push(options)
    return {
      dispose() { disposed++ },
      async receive(message) { received.push(message); for (const frame of frames) options.emit(frame); played() },
    }
  }
  return { editorChat, opened, received, disposed: () => disposed }
}
const progress = (activity, text = 'sudo apt-get install -y git --secret-argument') => ({ type: 'progress', text, activity })
const work = [{ type: 'start', text: '…' }, progress('thinking'), progress('running'), progress('running'), progress('thinking'), progress('web'), progress('answering'),
  { type: 'plan', snapshot: { plan: { steps: ['Install Git', 'Check again'], completed: 0 } } }, { type: 'plan', snapshot: { plan: { steps: ['Install Git', 'Check again'], completed: 1 } } },
  { type: 'answer', text: 'Installed \x1b[31mGit\x1b[0m.\nNothing is missing.', error: false }]

test('one session of the signed-in tool gets the instruction and the missing ids', async () => {
  const engine = chat(work), lines = [], env = { PATH: '/bin' }
  const result = await prepare({ root: '/srv/gusta', tool: 'codex', missing: ['git', 'agent-agy'], emit: line => lines.push(line), deps: { ...engine, env, language: 'en' } })
  assert.equal(engine.opened.length, 1)
  const { emit, ...options } = engine.opened[0]
  assert.deepEqual(options, { targetRoot: '/srv/gusta', env, language: 'en', instructions: PREPARE_INSTRUCTION, provider: 'codex', lobby: true, access: 'bypass' })
  assert.equal(engine.received.length, 1)
  assert.deepEqual(engine.received[0], { type: 'send', text: `Install these requirements on this server:\n- git\n- agent-agy: ${INSTALL.agy}\nReport in English.` })
  // One line per step, without the command or the text of the agent.
  assert.deepEqual(lines, ['Running a command', 'Checking the web', 'Install Git', 'Check again'])
  assert.deepEqual(result, { ok: true, report: 'Installed Git.\nNothing is missing.' })
  assert.equal(engine.disposed(), 1)
})

test('a turn that fails or ends without an answer says so, and the session is closed', async () => {
  for (const [frames, expected] of [[[{ type: 'answer', text: 'limit', error: true }], { ok: false, report: 'limit' }], [[], { ok: false, report: '' }]]) {
    const engine = chat(frames)
    assert.deepEqual(await prepare({ root: '/srv/gusta', tool: 'claude', missing: ['git'], emit() {}, deps: { ...engine, env: {}, language: 'ko' } }), expected)
    assert.equal(engine.disposed(), 1)
  }
})

test('the instruction forbids owner-only steps and writing a credential', () => {
  const never = PREPARE_INSTRUCTION.split('Never do any of these:')[1]
  assert.match(never, /owner-only step: signing in to an agent tool or a Git host, joining or approving the private network/)
  assert.match(never, /Writing a credential[^\n]*not to the root folder, a project folder, the spec, a report/)
  assert.match(PREPARE_INSTRUCTION, /sudo -n/)
  assert.match(PREPARE_INSTRUCTION, /- git-client: [^\n]*gh, from the system package[^\n]*official package source[^\n]*Install it only\. The owner signs in later\./)
  assert.match(PREPARE_INSTRUCTION, /\/opt\/gusta-hyper\/bin\/gusta hyper doctor --json/)
})

test('the step starts a session only for something missing, and only the check ends it', async () => {
  const step = FIRST_RUN_STEPS.find(({ id }) => id === 'prepare')
  const row = (id, status) => ({ id, status, next: `Install ${id}.` })
  const run = async (before, after) => {
    let rows = before
    const engine = chat(work, () => { rows = after }), shown = []
    const context = { t: english => english, deps: { editorChat: engine.editorChat }, root: '/srv/gusta', env: {}, language: 'en', tool: 'claude', moreTools: [], inspect: async () => rows, show: text => shown.push(text) }
    return { result: await step.run(context), sessions: engine.opened.length, shown }
  }
  const missing = [row('node', 'ready'), row('git', 'missing'), row('containers', 'missing')], done = [row('git', 'ready'), row('private-network', 'owner-only')]
  assert.deepEqual(await run(done, done), { result: { state: 'done' }, sessions: 0, shown: [] })
  const prepared = await run(missing, done)
  assert.deepEqual([prepared.result.state, prepared.sessions], ['done', 1])
  assert.deepEqual(prepared.shown, ['claude installs: git, containers', '  · Running a command', '  · Checking the web', '  · Install Git', '  · Check again'])
  // The agent said that nothing is missing. The check decides.
  const { result } = await run(missing, [row('containers', 'missing')])
  assert.equal(result.state, 'failed')
  assert.match(result.text, /missing: containers — Install containers\./)
  // The Git host client is the agent's to install, and a turn that leaves it missing does not stop the run.
  const client = await run([row('git-client', 'missing')], [row('git-client', 'missing')])
  assert.deepEqual([client.sessions, client.shown[0], client.result.state], [1, 'claude installs: git-client', 'done'])
  assert.match(client.result.text, /missing: git-client — Install git-client\./)
})
