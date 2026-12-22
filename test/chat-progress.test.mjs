import assert from 'node:assert/strict'
import test from 'node:test'
import { access, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './helpers/work-fixture.mjs'
import { fakeAgy } from './helpers/agy-fixture.mjs'
import { watchTurn, turnReporter } from '../src/chat-progress.mjs'
import { turnProgress } from '../src/chat-frames.mjs'
import { editorChat } from '../src/editor-chat.mjs'

async function watch(t, root) {
  const events = [], controller = new AbortController()
  const tracker = await watchTurn({ root, env: { OPENAI_API_KEY: 'test-private-credential-123' },
    signal: controller.signal, notify: event => events.push(event), interval: 60000 })
  t.after(() => tracker.close())
  const file = path.join(tracker.directory, 'plan.json')
  return { ...tracker, file, events, controller, env: { GUSTA_CHAT_PROGRESS: tracker.directory } }
}

test('file plans are bounded, validated, deduplicated and isolated even in the same project', async t => {
  const { root } = await fixture(t)
  const a = await watch(t, root), b = await watch(t, root)
  const plan = { steps: ['범위 확인', '테스트'], completed: 1 }
  const update = async value => { await writeFile(a.file, value); await a.refresh() }
  await update(JSON.stringify({ ...plan, log: 'private' }))
  await update(JSON.stringify(plan))
  await b.refresh()
  assert.deepEqual(b.events, [])
  await update('{"steps":')
  await update(' '.repeat(8193) + JSON.stringify({ ...plan, completed: 2 }))
  for (const invalid of [{ completed: -1 }, { completed: 0.1 }, { completed: 3 }, { steps: [] },
    { steps: ['a'.repeat(101)] }, { steps: ['test-private-credential-123'] }, { steps: ['bad\u202e'] }]) {
    await update(JSON.stringify({ ...plan, ...invalid }))
  }
  await unlink(a.file)
  await writeFile(b.file, JSON.stringify({ ...plan, completed: 0 }))
  await symlink(b.file, a.file)
  await a.refresh()
  assert.deepEqual(a.events, [{ plan, work: null, check: null }])
  a.controller.abort()
  await unlink(a.file)
  await update(JSON.stringify({ ...plan, completed: 2 }))
  assert.equal(a.events.length, 1)
  await a.close()
  await assert.rejects(access(a.directory), { code: 'ENOENT' })
  assert.equal(turnReporter('work', a.env), undefined)
})

test('the wire projection drops invalid counts and unrelated data', () => {
  const work = { total: 3, completed: 1, running: 1, review: 1, blocked: 0 }
  const check = { tier: 'batch', index: 2, total: 4, bytes: 12, elapsed: 1000, quiet: 20 }
  assert.deepEqual(turnProgress({ work: { ...work, command: 'private' }, check: { ...check, log: 'private' } }), { work, check, plan: null })
  assert.deepEqual(turnProgress({ work: { ...work, total: 1 }, check: { ...check, tier: 'private' } }), turnProgress())
})

test('a coordinator can update the view from a file before its first answer, with no extra model request', async t => {
  const { root, temporary } = await fixture(t)
  const output = path.join(temporary, 'folders')
  const { env, calls } = await fakeAgy(temporary, `
const dir = process.env.GUSTA_CHAT_PROGRESS
if (!dir) reply('read-only')
else {
  fs.appendFileSync(${JSON.stringify(output)}, dir + '\\n')
  const file = require('path').join(dir, 'plan.json')
  const save = completed => fs.writeFileSync(file, JSON.stringify({ steps: ['Inspect', 'Verify'], completed }))
  save(0)
  const timer = setInterval(() => {
    if (fs.existsSync(file + '.seen')) {
      clearInterval(timer)
      save(1)
      reply('done')
    }
  }, 50)
  setTimeout(() => process.exit(1), 15000).unref()
}`)
  const events = []
  const setup = { targetRoot: root, env, provider: 'agy', conversation: 'new', emit: event => events.push(event) }
  const session = await editorChat({ ...setup, access: 'acceptEdits' })
  t.after(() => session.dispose())
  const turn = session.receive({ type: 'send', text: 'test' })
  for (let i = 0; !events.some(e => e.type === 'plan') && i < 200; i++) await wait(50)
  assert.equal(events.at(-1).snapshot.plan.completed, 0)
  const folder = (await readFile(output, 'utf8')).trim()
  await writeFile(path.join(folder, 'plan.json.seen'), '')
  await turn
  assert.equal(events.at(-1).text, 'done')
  assert.equal(events.findLast(e => e.type === 'plan').snapshot.plan.completed, 1)
  assert.equal(JSON.stringify(events).includes(folder), false)
  await assert.rejects(access(folder), { code: 'ENOENT' })
  const requests = await calls()
  assert.equal(requests.length, 1)
  assert.match(requests[0].prompt, /GUSTA_CHAT_PROGRESS\/plan.json/)
  const readOnly = await editorChat({ ...setup, access: 'plan' })
  t.after(() => readOnly.dispose())
  await readOnly.receive({ type: 'send', text: 'test' })
  assert.equal(events.at(-1).text, 'read-only')
  assert.doesNotMatch((await calls()).at(-1).prompt, /GUSTA_CHAT_PROGRESS/)
})
