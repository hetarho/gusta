import test from 'node:test'
import assert from 'node:assert/strict'
import { composer } from './helpers/webview-composer.mjs'
import host from '../vscode/chat/host.cjs'
import * as protocol from '../src/chat-frames.mjs'

const plan = { steps: ['Inspect', 'Implement', 'Review', 'Verify'], completed: 3 }
const work = { total: 5, completed: 3, running: 1, review: 1, blocked: 0 }
const check = { tier: 'batch', index: 1, total: 2, bytes: 2048, elapsed: 2700000, quiet: 40000 }

test('host retains only the active plan through view rebuilds, never in messages', async () => {
  const posted = []
  let receive
  const folder = { name: 'Project', uri: { scheme: 'file', fsPath: '/project' } }
  const vscode = { workspace: { workspaceFolders: [folder], isTrusted: true } }
  const chat = host.chatController({ vscode, protocol, post: event => posted.push(structuredClone(event)), refresh() {},
    connect(options) {
      receive = options.receive
      receive({ type: 'ready', provider: 'codex', name: folder.name })
      return { send() {}, dispose() {} }
    },
  })
  await chat.receive({ type: 'ready' })
  receive({ type: 'start', text: 'test', speaker: 'codex' })
  receive({ type: 'plan', snapshot: { plan: { ...plan, log: 'private' }, check, work, input: 'private' } })
  assert.deepEqual(posted.at(-1).snapshot, { plan, work, check, setting: null, delegated: [] })
  receive({ type: 'progress', text: 'ongoing', activity: 'running' })
  chat.render()
  assert.deepEqual(posted.at(-1).snapshot, { plan, work, check, setting: null, delegated: [] })
  assert.ok(posted.at(-1).updateAge >= 0)
  receive({ type: 'answer', text: 'done' })
  receive({ type: 'plan', snapshot: { plan } })
  assert.equal(posted.at(-1).snapshot, null)
  assert.doesNotMatch(JSON.stringify(posted.at(-1).messages), /Implement/)
  receive({ type: 'start', text: 'again' })
  assert.equal(posted.at(-1).snapshot, null)
  receive({ type: 'plan', snapshot: { plan } })
  receive({ type: 'fatal', text: 'offline' })
  assert.equal(posted.at(-1).snapshot, null)
  chat.dispose()
})

test('a silent turn reports its last update, then shows the real step count and independent check activity', () => {
  const { $, render, post, tick, ticking } = composer()
  render({ active: true, elapsed: 2700000, updateAge: 2400000 })
  assert.equal($('#turnPlan').hidden, true)
  assert.match($('#turnQuiet').textContent, /Last update 40m/)
  post({ type: 'progress', activity: 'running', text: 'update' })
  post({ type: 'plan', snapshot: { plan, work, check } })
  assert.equal($('#turnQuiet').hidden, true)
  assert.equal($('#waiting .partial').textContent, 'update')
  assert.equal($('#planBar').value, 3)
  assert.equal($('#planBar').max, 4)
  assert.equal($('#planPercent').textContent, '75%')
  assert.equal($('#planCurrent').textContent, 'Verify')
  assert.match($('#planList').textContent, /✓  Review\n▶  Verify/)
  assert.match($('#planWork').textContent, /Integrated 3\/5.*Running 1.*In review 1/)
  assert.match($('#planCheck').textContent, /Final check 1\/2 · 45m 0s · Output 2 KiB · last output 40s ago/)
  post({ type: 'plan', generation: 0, snapshot: {} })
  tick()
  assert.equal($('#planPercent').textContent, '75%')
  post({ type: 'plan', snapshot: { work } })
  assert.equal($('#planSteps').hidden, true)
  assert.equal($('#planPercent').textContent, '60%')
  assert.equal($('#planCheck').hidden, true)
  post({ type: 'plan', snapshot: { check } })
  assert.equal($('#planCounts').hidden, true)
  assert.equal($('#planCheck').hidden, false)
  render({ active: false })
  post({ type: 'plan', snapshot: { plan } })
  assert.equal($('#turnPlan').hidden, true)
  assert.equal($('#planList').textContent, '')
  assert.equal(ticking(), false)
})
