import assert from 'node:assert/strict'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { executeAgentAdapter } from '../src/agent-adapter.mjs'
import { builtInAdapter, availableProvider } from '../src/work-providers.mjs'
import { openRouterModel, openRouterStatus, AGENT_TOOLS } from '../src/providers.mjs'
import { workScout } from '../src/work-scout.mjs'
import { applyReplacements, scoutFiles } from '../src/openrouter-files.mjs'
import { commit, fixture } from './helpers/work-fixture.mjs'

const env = { OPENROUTER_API_KEY: 'sample-credential-123', OPENROUTER_MODEL: 'vendor/model' }
const answer = { summary: 'scouted', proposals: [] }
const envelope = (data = answer, more = {}) => Response.json({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }], ...more,
})
const scout = (workspace, fetch, overrides = {}) => executeAgentAdapter({
  provider: 'openrouter', job: { role: 'scout', workspace, prompt: 'Inspect only this' }, env, fetch, ...overrides,
})

test('OpenRouter requires an explicit supported role, a model and an environment key', async t => {
  const { root } = await fixture(t)
  assert.deepEqual(AGENT_TOOLS, ['claude', 'codex'])
  assert.equal(openRouterStatus({}).configured, false)
  assert.equal(openRouterModel({ env }, 'other/chosen'), 'other/chosen')
  assert.throws(() => openRouterModel({ env }, '--malformed'), /모델/)
  await assert.rejects(availableProvider({ provider: 'openrouter' }), /지원하지/)
  let calls = 0
  const request = async () => { calls++; return envelope() }
  await assert.rejects(scout(root, request, { model: 'vendor/model', env: {} }), /OPENROUTER_API_KEY/)
  await assert.rejects(scout(root, request, { job: { workspace: root, role: 'unit' } }), /worker/)
  await assert.rejects(scout(root, request, { job: { workspace: root, role: 'scout', prompt: env.OPENROUTER_API_KEY } }), /비밀/)
  await assert.rejects(scout(root, request, { job: { workspace: root, role: 'scout', prompt: 'a'.repeat(200000) } }), /192/)
  const empty = { PATH: path.join(root, 'no-cli') }
  const opts = { targetRoot: root, provider: 'openrouter', model: 'vendor/model', env: empty }
  await assert.rejects(builtInAdapter(opts), /OPENROUTER_API_KEY/)
  const plan = await builtInAdapter({ ...opts, dryRun: true })
  assert.equal(plan.openrouter.configured, false)
  assert.deepEqual(plan.compatible, ['openrouter'])
  assert.equal(calls, 0)
})

test('only the question and named HEAD files reach the API, with strict output and accounted usage', async t => {
  const { root, temporary } = await fixture(t)
  const promptFile = path.join(temporary, 'prompt')
  await writeFile(promptFile, 'read the file')
  await writeFile(path.join(root, 'shared.txt'), 'private uncommitted text')
  const result = await workScout({ targetRoot: root, env, promptFile, provider: 'openrouter', context: ['shared.txt'] }, {
    execute: input => executeAgentAdapter({ ...input, fetch: async (url, options) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
      assert.equal(options.headers.Authorization, 'Bearer ' + env.OPENROUTER_API_KEY)
      assert.equal(options.redirect, 'error')
      assert.ok(!options.body.includes(root))
      assert.ok(!options.body.includes(env.OPENROUTER_API_KEY))
      const body = JSON.parse(options.body)
      assert.deepEqual(body.provider, { require_parameters: true, data_collection: 'deny' })
      assert.equal(body.response_format.json_schema.strict, true)
      assert.equal(body.model, 'vendor/model')
      assert.deepEqual(JSON.parse(body.messages[1].content), { question: 'read the file', files: [{ path: 'shared.txt', content: 'base\n' }] })
      return envelope(answer, { model: 'vendor/model', usage: { prompt_tokens: 43, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 0 }, cost: 0.0001 } })
    } }),
  })
  assert.equal(result.summary, 'scouted')
  assert.deepEqual(result.usage, { input: 43, cacheRead: 20, cacheWrite: 0, output: 6 })
  assert.equal(result.reportedUsd, 0.0001)
})

test('upstream failures, malformed JSON and truncation fail without leaking raw bodies or credentials', async t => {
  const { root } = await fixture(t)
  for (const [code, kind] of [[401, 'auth'], [429, 'rate-limit'], [503, 'overloaded'], [402, undefined]]) {
    const start = Date.now()
    await assert.rejects(scout(root, async () => new Response(env.OPENROUTER_API_KEY, { status: code, headers: { 'retry-after': '45' } })), e => {
      assert.equal(e.message, 'OpenRouter HTTP ' + code)
      assert.equal(e.failure?.kind, kind)
      if (code === 429) assert.ok(Date.parse(e.failure.resetAt) >= start + 45000)
      return !JSON.stringify(e).includes(env.OPENROUTER_API_KEY)
    })
  }
  for (const mock of [
    () => envelope({ ...answer, files: [] }),
    () => envelope({ summary: env.OPENROUTER_API_KEY, proposals: [] }),
    () => envelope(answer, { choices: [{ finish_reason: 'length', message: { content: JSON.stringify(answer) } }] }),
    () => Response.json({ error: { code: 403, message: env.OPENROUTER_API_KEY } }),
    () => new Response('x'.repeat(1024 * 1024 + 1)),
    () => new Response('invalid ' + env.OPENROUTER_API_KEY),
    () => { throw Error(env.OPENROUTER_API_KEY) },
  ]) await assert.rejects(scout(root, mock), e => e.name === 'SkillPackageError' && !e.message.includes(env.OPENROUTER_API_KEY))
})

test('no directory escape, repository secrets, symlink, or changed files in a replacement set', async t => {
  const { root } = await fixture(t)
  for (const name of ['.env.local', '../other', '/absolute', 'nested/.git/config', 'credentials.json', 'file.key', 'untracked']) {
    await assert.rejects(scoutFiles(root, [name]), /OpenRouter/)
  }
  const originals = new Map([
    ['shared.txt', { path: 'shared.txt', content: 'base\n', mode: 0o644 }],
    ['new.txt', { path: 'new.txt', content: null, mode: null }],
  ])
  const first = { path: 'new.txt', content: 'ok' }
  for (const path of ['../other', '.git/config', 'new.txt']) {
    await assert.rejects(applyReplacements(root, originals, [first, { path, content: 'bad' }]), /범위/)
  }
  await writeFile(path.join(root, 'shared.txt'), 'human change')
  await assert.rejects(applyReplacements(root, originals, [first, { path: 'shared.txt', content: 'overwrite' }]), /변경/)
  await assert.rejects(readFile(path.join(root, first.path)), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(root, 'shared.txt'), 'utf8'), 'human change')
  if (process.platform === 'win32') return
  await mkdir(path.join(root, 'nested'))
  await symlink('../shared.txt', path.join(root, 'nested/link'))
  await commit(root)
  await assert.rejects(scoutFiles(root, ['nested/link']), /일반 파일/)
  await symlink('shared.txt', path.join(root, 'new.txt'))
  await assert.rejects(applyReplacements(root, originals, [first]), /일반 파일/)
})

test('interrupt aborts an in-flight remote scout and does not start queued slots', async t => {
  const { root, temporary } = await fixture(t)
  const promptFile = path.join(temporary, 'prompt')
  await writeFile(promptFile, 'question')
  const controller = new AbortController()
  let calls = 0
  const result = await workScout({ targetRoot: root, env, promptFile, providers: 'openrouter,openrouter', parallel: 1, signal: controller.signal }, {
    execute: input => executeAgentAdapter({ ...input, fetch: async (url, { signal }) => {
      calls++
      controller.abort()
      signal.throwIfAborted()
    } }),
  })
  assert.equal(calls, 1)
  assert.equal(result.ok, false)
  assert.ok(result.slots.every(entry => entry.error.includes('중단')))
})
