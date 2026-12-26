import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { claudeLine } from './helpers/fake-coordinator.mjs'
import { fixture, commit } from './helpers/work-fixture.mjs'
import { vibeSettings } from '../src/settings.mjs'
import { editorChat } from '../src/editor-chat.mjs'

// A session that writes two pieces of one text at once and then nothing, until the release file is there.
async function quietChat(t) {
  const { root, temporary } = await fixture(t)
  const saved = { XDG_STATE_HOME: process.env.XDG_STATE_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
  process.env.XDG_STATE_HOME = path.join(temporary, 'state')
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  await vibeSettings({ root, set: ['session-push=false', 'coord-push=false', 'orchestrator=off'] })
  await commit(root)
  const bin = path.join(temporary, 'quiet-bin'), release = path.join(bin, 'release')
  await mkdir(bin)
  await writeFile(path.join(bin, 'claude'), `#!${process.execPath}
if (process.argv.includes('--help') || process.argv.includes('--version')) process.exit(0)
const fs = require('node:fs')
void ${claudeLine}
const send = event => console.log(JSON.stringify(event))
for (const text of ['One', ' two']) send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(release)})) return
  send({ type: 'result', subtype: 'success', session_id: 'example-session', result: 'One two' })
  process.exit(0)
}, 20)
`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT']) delete env[key]
  // The clock stands still, so every text after the first comes inside the limit.
  const timers = [], cleared = []
  const clock = { now: () => 1000, setTimeout: (run, ms) => { const timer = { run, ms, unref() { timer.unrefed = true } }; timers.push(timer); return timer },
    clearTimeout: timer => { if (timer) cleared.push(timer) } }
  const events = []
  const session = await editorChat({ targetRoot: root, env, provider: 'claude', access: 'acceptEdits', whole: true, emit: event => events.push(event), deps: { clock } })
  t.after(() => session.dispose())
  const until = async found => {
    for (let attempt = 0; !found(); attempt++) {
      assert.ok(attempt < 400, 'the event never arrived')
      await delay(25)
    }
  }
  const texts = () => events.filter(event => event.type === 'progress').map(event => event.text)
  const turn = session.receive({ type: 'send', text: 'write' })
  // The first piece is sent at once and the second is held.
  await until(() => timers.length === 1 && texts().includes('One'))
  return { session, events, timers, cleared, texts, turn, until, finish: () => writeFile(release, '') }
}

test('text inside the update limit is sent when the limit has passed, with no further event', async t => {
  const { timers, texts, turn, finish } = await quietChat(t)
  assert.ok(!texts().includes('One two'))
  assert.deepEqual(timers.map(({ ms, unrefed }) => [ms, unrefed]), [[75, true]])
  const before = texts().length
  timers[0].run()
  assert.deepEqual(texts().slice(before), ['One two'])
  // One frame per limit: the window that ended asked for no second timer.
  assert.equal(timers.length, 1)
  await finish()
  await turn
})

test('no progress frame follows the answer of a turn', async t => {
  const { events, timers, cleared, turn, finish } = await quietChat(t)
  await finish()
  await turn
  assert.ok(cleared.includes(timers[0]))
  const count = events.length
  assert.ok(events.some(event => event.type === 'answer' && !event.error))
  timers[0].run()
  assert.equal(events.length, count)
})

test('no progress frame follows a stop or the end of the chat', async t => {
  const stopped = await quietChat(t)
  await stopped.session.receive({ type: 'interrupt' })
  assert.ok(stopped.cleared.includes(stopped.timers[0]))
  const frames = () => stopped.events.filter(event => event.type === 'progress').length, before = frames()
  stopped.timers[0].run()
  await stopped.turn
  stopped.timers[0].run()
  assert.equal(frames(), before)

  const closed = await quietChat(t)
  closed.session.dispose()
  assert.ok(closed.cleared.includes(closed.timers[0]))
  const count = closed.events.length
  closed.timers[0].run()
  await closed.turn
  assert.equal(closed.events.length, count)
})
