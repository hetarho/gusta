import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assembleBrief, commitSource } from '../src/spec-context.mjs'
import test from 'node:test'
import { executeAgentAdapter } from '../src/agent-adapter.mjs'
import { createChat } from '../src/chat.mjs'
import { localAction } from '../src/chat-actions.mjs'
import { ollamaModels } from '../src/ollama.mjs'
import { AGENT_TOOLS, ollamaModel } from '../src/providers.mjs'
import { builtInAdapter } from '../src/work-providers.mjs'
import { workScout } from '../src/work-scout.mjs'
import { commit, fixture } from './helpers/work-fixture.mjs'

const origin = 'http://127.0.0.1:11434/api/'
const model = 'sample:8b'
const env = { OLLAMA_HOST: 'https://unused.invalid', OLLAMA_API_KEY: 'private-token', GUSTA_OLLAMA_MODEL: model }
const local = { details: { format: 'gguf' }, capabilities: ['completion'] }
const envelope = (answer, more) => Response.json({ done: true, done_reason: 'stop',
  message: { role: 'assistant', content: JSON.stringify(answer) }, ...more })

test('Ollama uses the project loopback daemon and only explicitly selected local models', async t => {
  const { root } = await fixture(t)
  assert.deepEqual(AGENT_TOOLS, ['claude', 'codex'])
  for (const id of [undefined, 'x:cloud', 'a/b-cloud:latest', '--option', 'only:one:tag', '../name', 'a,other', 'private-token']) {
    assert.throws(() => ollamaModel({ env: { OLLAMA_API_KEY: env.OLLAMA_API_KEY } }, id))
  }
  assert.equal(ollamaModel({ env }, 'ns/name'), 'ns/name:latest')
  const calls = []
  const fetch = async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.ok(url.startsWith(origin))
    assert.doesNotMatch(JSON.stringify(options), /unused.invalid|private-token|Authorization/)
    calls.push(url.slice(origin.length))
    if (url.endsWith('/tags')) return Response.json({ models: [
      { name: model, size: 42 }, { name: 'x:cloud', size: 42 }, { name: 'alias', size: 1, remote_model: 'hidden' }, { name: '--flag', size: 1 },
    ] })
    if (url.endsWith('/show')) return Response.json(local)
    const body = JSON.parse(options.body)
    assert.equal(body.stream, false)
    assert.equal(body.model, model)
    assert.ok(body.format.required.includes('action'))
    assert.equal(body.tools, undefined)
    const example = JSON.parse(body.messages[0].content.match(/use (\{.*"action":"answer".*\})\./)[1])
    assert.deepEqual(Object.keys(example), body.format.required)
    assert.deepEqual(example.providers, [])
    return envelope({ action: 'answer', message: 'ok', work: '', providers: [], reviewer: '', question: '', tasks: [], context: [] })
  }
  assert.deepEqual(await ollamaModels({ fetch }), [model])
  const chat = createChat({ root, provider: 'ollama', env, fetch })
  assert.equal(await chat.turn('test'), 'ok')
  const cmd = localAction('/scout ollama:sample:8b test')
  const preview = await workScout({ targetRoot: root, env, fetch, providers: cmd.providers.join(','), models: cmd.models, prompt: cmd.question, dryRun: true })
  assert.equal(preview.modelRequests, 0)
  assert.equal(preview.slots[0].model, model)
  assert.deepEqual(calls, ['tags', 'show', 'chat', 'show'])
  const mixed = { workers: [{ provider: 'ollama', model }, { provider: 'ollama', model: 'second' }] }
  const plan = await builtInAdapter({ ...mixed, fetch, env: {} })
  assert.deepEqual(plan.workers.map(s => s.model), [model, 'second:latest'])
  assert.equal(plan.roles.reviewer.model, model)
  assert.deepEqual(calls.slice(4), ['show', 'show'])
})

test('cloud aliases, missing models and incompatible models fail before any question or file is sent', async t => {
  const { root } = await fixture(t)
  const job = { role: 'scout', workspace: root, prompt: 'private question' }
  for (const info of [{ ...local, remote_host: 'cloud' }, { ...local, remote_model: 'cloud' }, { ...local, capabilities: ['embedding'] }, null]) {
    let sent = 0
    const fetch = async (url, init) => {
      if (url !== origin + 'show' || init.body !== JSON.stringify({ model })) sent++
      return info ? Response.json(info) : new Response('private-error', { status: 404 })
    }
    await assert.rejects(executeAgentAdapter({ provider: 'ollama', env, fetch, job }), e => e.message.startsWith('Ollama') && !/private/.test(e.message))
    assert.equal(sent, 0)
  }
})

test('Ollama rejects invalid structured answers and cancels without forwarding diagnostics', async t => {
  const { root } = await fixture(t)
  const job = { role: 'scout', workspace: root, prompt: 'test' }
  const scout = (fetch, signal) => executeAgentAdapter({ provider: 'ollama', env, fetch, job, signal })
  const answer = { summary: 'ok', proposals: [] }
  const reply = result => url => url === origin + 'show' ? Response.json(local) : result
  assert.equal((await scout(reply(envelope(answer)))).summary, 'ok')
  for (const result of [envelope(answer, { done_reason: 'length' }), envelope({ ...answer, extra: true }),
    envelope({ ...answer, summary: env.OLLAMA_API_KEY }), new Response('private-diagnostic', { status: 500 }),
    new Response('x'.repeat(1024 * 1024 + 1))]) {
    await assert.rejects(scout(reply(result)), e => !e.message.includes('private-'))
  }
  await assert.rejects(scout(() => assert.fail(), AbortSignal.abort()), /중단/)
})

test('local work accepts only scoped replacements and a separate reviewer gets the committed diff', async t => {
  const { root } = await fixture(t)
  const file = path.join(root, 'spec/tasks/T001.first.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('dep:-', 'dep:- | touches:one.txt'))
  const baseCommit = await commit(root)
  const tasks = ['T001']
  const brief = await assembleBrief({ source: commitSource(root, baseCommit), roots: tasks, referrers: false })
  const worker = { role: 'worker', workspace: root, taskId: 'T001', brief, touches: ['one.txt'] }
  const run = (job, reply) => executeAgentAdapter({ provider: 'ollama', env, job, fetch: async (url, init) => {
    if (url === origin + 'show') return Response.json(local)
    assert.equal(url, origin + 'chat')
    const { messages } = JSON.parse(init.body)
    return envelope(reply(JSON.parse(messages[1].content)))
  } })
  const propose = path => data => {
    assert.deepEqual(data.files.map(f => f.path), ['spec/tasks/T001.first.md', 'one.txt'])
    return { outcome: 'completed', summary: 'added', decision: { question: '', options: [], recommendation: '' },
      agentChecks: [], files: [{ path, content: 'added\n' }] }
  }
  await assert.rejects(run(worker, propose('shared.txt')))
  assert.equal(await readFile(path.join(root, 'shared.txt'), 'utf8'), 'base\n')
  await run(worker, propose('one.txt'))
  const review = { baseCommit, commit: await commit(root) }
  const result = await run({ role: 'reviewer', workspace: root, tasks, review }, data => {
    assert.match(data.diff, /\+added/)
    assert.equal(data.files, undefined)
    return { verdict: 'approved', summary: 'reviewed', findings: [] }
  })
  assert.equal(result.verdict, 'approved')
})
