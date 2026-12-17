import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createChat } from '../src/chat.mjs'
import { fakeCoordinator } from './helpers/fake-coordinator.mjs'
import { fixture } from './helpers/work-fixture.mjs'

async function participants(t) {
  const { root, temporary } = await fixture(t)
  const { env, calls } = await fakeCoordinator(temporary, 'claude')
  await fakeCoordinator(temporary, 'codex')
  const turns = []
  const chat = createChat({ language: 'ko', root, env, provider: 'claude', coordinator: { clear() {}, async ask(text, shared) {
    turns.push({ text, shared })
    return 'summary'
  } } })
  return { root, temporary, env, calls, chat, turns }
}

test('peer review is opt-in and sends each reviewer only the other excerpt, never the full conversation', async t => {
  const { chat, calls, turns } = await participants(t)
  await assert.rejects(chat.turn('/crosscheck'), /먼저/)
  await chat.turn('private user turn')
  await chat.turn('/scout claude,codex check assumptions')
  await chat.turn('/approve')
  assert.equal((await calls()).length, 2)
  assert.ok(chat.nextRound.check)
  assert.equal(chat.nextRound.retry, 0)
  await assert.rejects(chat.turn('/retry'), /실패한 탐색이 없/)
  const preview = await chat.turn('/crosscheck')
  assert.match(preview, /#1 claude.*←  #2/)
  assert.match(preview, /#2 codex.*←  #1/)
  assert.match(preview, /claude report/)
  assert.match(preview, /codex report/)
  await chat.turn('/cancel')
  assert.equal((await calls()).length, 2)
  await chat.turn('/crosscheck')
  const checked = await chat.turn('/approve')
  assert.match(checked, /교차 검토/)
  const requests = (await calls()).slice(2)
  assert.equal(requests.length, 2)
  for (const { args, prompt } of requests) {
    const claude = args.includes('--print')
    assert.match(prompt, /check assumptions/)
    assert.match(prompt, claude ? /codex report/ : /claude report/)
    assert.doesNotMatch(prompt, claude ? /claude report/ : /codex report/)
    assert.doesNotMatch(prompt, /private user turn|private log|private event/)
  }
  assert.equal(turns.length, 1)
  assert.equal(chat.nextRound, undefined)
  await chat.turn('/share compare')
  assert.equal(turns[1].shared, checked)
  await assert.rejects(chat.turn('/approve'), /승인할/)
})

test('a failed peer is retried in its original slot without charging the successful peer again', async t => {
  const { chat, calls, temporary } = await participants(t)
  const binary = path.join(temporary, 'bin/codex')
  const original = await readFile(binary, 'utf8')
  await writeFile(binary, original.replace("console.error('private log')", "process.exit(1)"))
  await chat.turn('/scout claude,codex compare')
  const first = await chat.turn('/approve')
  assert.match(first, /claude report/)
  assert.match(first, /실패/)
  assert.deepEqual(chat.nextRound, { retry: 1, check: false })
  await assert.rejects(chat.turn('/crosscheck'), /두 개/)
  await writeFile(binary, original)
  assert.match(await chat.turn('/retry'), /#2 codex/)
  assert.equal((await calls()).length, 2)
  const second = await chat.turn('/approve')
  assert.match(second, /#1 claude.*claude report[\s\S]*#2 codex.*codex report/)
  assert.equal((await calls()).length, 3)
  assert.ok((await calls()).at(-1).args.includes('--output-last-message'))
  assert.deepEqual(chat.nextRound, { retry: 0, check: true })
  await chat.turn('/clear')
  await assert.rejects(chat.turn('/retry'), /먼저/)
  await assert.rejects(chat.turn('/crosscheck'), /먼저/)
})

test('agent credentials are blocked even for a CLI-only peer review', async t => {
  const { chat, calls, env, temporary } = await participants(t)
  env.OPENAI_API_KEY = 'hidden-value-for-tests'
  await assert.rejects(chat.turn('/scout codex ' + env.OPENAI_API_KEY), /비밀/)
  const binary = path.join(temporary, 'bin/codex')
  await writeFile(binary, (await readFile(binary, 'utf8')).replace('codex report', env.OPENAI_API_KEY))
  await chat.turn('/scout claude,codex ordinary question')
  const result = await chat.turn('/approve')
  assert.doesNotMatch(result, /hidden-value-for-tests/)
  assert.match(result, /비밀 값/)
  await assert.rejects(chat.turn('/crosscheck'), /두 개/)
  await assert.rejects(chat.turn(env.OPENAI_API_KEY), /비밀/)
  assert.equal((await calls()).length, 2)
})
