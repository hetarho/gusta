import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { rightsCLI } from '../src/hyper-rights-cli.mjs'

const route = CONTRACT.localRoutes.rights

async function run(args, answer) {
  const calls = []
  let out = ''
  await rightsCLI('rights', args, { callLocal: async (path, body) => { calls.push([path, body]); return answer }, write: text => { out += text } })
  return { calls, out }
}

test('done and fail settle the request with their text', async () => {
  const done = await run(['done', 'r1', '--result', 'Installed ffmpeg.'], { state: 'done' })
  assert.deepEqual(done.calls, [[route, { id: 'r1', ok: true, text: 'Installed ffmpeg.' }]])
  assert.match(done.out, /r1: done/)
  const failed = await run(['fail', 'r1', '--reason', 'No space.'], { state: 'failed' })
  assert.deepEqual(failed.calls, [[route, { id: 'r1', ok: false, text: 'No space.' }]])
  assert.match(failed.out, /r1: failed/)
})

test('list shows the open requests, each on one line', async () => {
  const requests = [{ id: 'r1', state: 'allowed', project: 'a', name: 'shop', kind: 'other', reason: 'one\nr2  allowed' }]
  const { calls, out } = await run(['list'], { requests })
  assert.deepEqual(calls, [[route, undefined]])
  assert.equal(out, 'r1  allowed  shop  other  "one\\nr2  allowed"\n')
  assert.deepEqual(JSON.parse((await run(['list', '--json'], { requests })).out), requests)
  assert.equal((await run(['list'], { requests: [] })).out, 'No open rights requests.\n')
})

test('a wrong command calls nothing', async () => {
  const wrong = [[], ['allow', 'r1'], ['toString'], ['list', 'x'], ['done'], ['done', 'r1'], ['done', 'r1', '--result', ' '], ['done', 'r1', '--reason', 'x'], ['fail', 'r1', '--result', 'x'], ['done', 'r1', 'r2', '--result', 'x'], ['done', '--result', 'x']]
  for (const args of wrong) await assert.rejects(rightsCLI('rights', args, { callLocal: () => assert.fail('called') }), /gusta hyper rights list/, args.join(' '))
})
