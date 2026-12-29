import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { cacheOf } from '../src/prompt-cache.mjs'
import { cliCoordinator } from '../src/tui-coordinator.mjs'

const wrote = (hour, short) => ({ cache_creation: { ephemeral_1h_input_tokens: hour, ephemeral_5m_input_tokens: short } })
const least = { minutes: 30, least: true }

test('the lifetime of a prompt cache follows the table of WEB-65', () => {
  const last = { at: 1, minutes: 60 }
  for (const [name, input, expected] of [
    ['one hour', { tool: 'claude', usage: wrote(9, 0) }, { minutes: 60 }],
    ['five minutes', { tool: 'claude', usage: wrote(0, 9), last }, { minutes: 5 }],
    ['both', { tool: 'claude', usage: wrote(9, 9) }, { minutes: 5 }],
    ['neither, after a known turn', { tool: 'claude', usage: wrote(0, 0), last }, { minutes: 60 }],
    ['neither', { tool: 'claude', usage: wrote(0, 0) }, null],
    ['no classes', { tool: 'claude', usage: { cache_creation_input_tokens: 9 }, last }, null],
    ['no usage', { tool: 'claude', last }, null],
    ...['gpt-5.6', 'gpt-5.6-sol', 'gpt-5.10', 'gpt-6', 'gpt-10.1-codex'].map(model => [model, { tool: 'codex', model }, least]),
    ...['gpt-5', 'gpt-5.5', 'gpt-5-codex', 'gpt-4.9', 'gpt-4o', 'o3', 'my-gpt-6', undefined].map(model => [String(model), { tool: 'codex', model }, null]),
    ['agy', { tool: 'agy', model: 'gpt-6', usage: wrote(9, 0), last }, null],
  ]) assert.deepEqual(cacheOf({ at: 7, ...input }), expected && { at: 7, ...expected }, name)
})

// Plays one process for each turn: `events` are what it writes, `code` how it ends. Gives what `onCache` heard.
async function player(t, provider) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-prompt-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let events, code, heard, time = 0
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
    child.stdin.resume()
    setImmediate(() => {
      for (const event of events) child.stdout.write(JSON.stringify(event) + '\n')
      child.stdout.end()
      child.stderr.end()
      child.emit('close', code)
    })
    return child
  }
  const coordinator = cliCoordinator({ root, provider, instructions: 'Role.', language: 'en', env: { PATH: process.env.PATH }, spawn, progress() {},
    now: () => new Date(++time * 1000).toISOString(), onCache: cache => heard.push(cache) })
  return { coordinator, async turn(given, end = 0) {
    [events, code, heard] = [given, end, []]
    const asked = coordinator.ask('go', undefined, new AbortController().signal)
    if (end) await assert.rejects(asked)
    else await asked
    return heard.map(cache => cache && cache.minutes)
  }, last: () => heard.at(-1) }
}
const response = (usage, model = 'model-a', more = {}) => ({ type: 'assistant', message: { model, content: [], usage }, ...more })
const result = { type: 'result', subtype: 'success', session_id: 's1', result: 'ok', usage: wrote(0, 9) }

test('Claude: each response of the turn counts, not those of a subagent, the totals or an error of the client', async t => {
  const { turn, last } = await player(t, 'claude')
  assert.deepEqual(await turn([response(wrote(9, 0)), response(wrote(0, 0)), response(wrote(0, 9), 'model-a', { parent_tool_use_id: 'tool' }),
    response(wrote(0, 0), '<synthetic>'), result]), [60, 60])
  const { at } = last()
  assert.deepEqual(await turn([response(wrote(0, 0)), result]), [60])
  assert.ok(last().at > at, 'the time is that of the last response')
  assert.deepEqual(await turn([response(wrote(0, 9))], 1), [5], 'a failed turn tells it too')
})

test('Claude: a turn that wrote nothing knows the lifetime of its own session and model alone', async t => {
  const { coordinator, turn } = await player(t, 'claude')
  await turn([response(wrote(9, 0)), result])
  assert.deepEqual(await turn([response(wrote(0, 0), 'model-b'), result]), [null])
  assert.deepEqual(await turn([response(wrote(0, 0)), result]), [60])
  coordinator.resume('s2')
  assert.deepEqual(await turn([response(wrote(0, 0)), result]), [null])
  await turn([response(wrote(9, 0)), result])
  coordinator.clear()
  assert.deepEqual(await turn([response(wrote(0, 0)), result]), [null])
})

test('Codex: the model says the lifetime, counted from the end of the turn or else its last message', async t => {
  const { coordinator, turn, last } = await player(t, 'codex')
  const begun = [{ type: 'thread.started', thread_id: 's1' }, { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }]
  assert.deepEqual(await turn([...begun, { type: 'turn.completed' }]), [null, null], 'the own setting names no model')
  coordinator.use('gpt-5.6-sol')
  assert.deepEqual(await turn([...begun, { type: 'turn.completed' }]), [30, 30])
  assert.equal(last().least, true)
  assert.deepEqual(await turn(begun, 1), [30])
  coordinator.use('gpt-5.5')
  assert.deepEqual(await turn([...begun, { type: 'turn.completed' }]), [null, null])
})
