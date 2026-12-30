import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { workScout } from '../src/work-scout.mjs'
import { git } from '../src/workspace.mjs'

const prefer = 'agy/gemini-helium,claude/haiku@low'
const asked = [{ tool: 'agy', model: 'gemini-helium' }, { tool: 'claude', model: 'haiku', effort: 'low' }]
const tool = (...names) => ({ installed: true, loggedIn: true, models: names.map(model => ({ model, efforts: ['low', 'medium', 'high'], context: null })) })
const routeOf = ({ provider, model, effort }) => [provider, model, effort ?? null]

async function setup(t, limits = []) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scout-prefer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'spec'))
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: codex,agy,claude\n- agents-models: codex:difficulty,agy:own,claude:own\n')
  const tools = { codex: tool('terra', 'sol'), agy: tool('gemini-helium'), claude: tool('haiku') }
  const order = Object.keys(tools), calls = []
  const deps = {
    inspect: async () => ({ providers: order.map(provider => ({ provider, compatible: true })) }),
    catalog: async () => buildCatalog(tools, order),
    ranking: async () => null,
    flags: async provider => [provider],
    now: () => calls.length * 100,
    execute: async input => {
      const kind = limits[calls.length]
      calls.push({ route: routeOf(input), flags: input.flags, budget: input.job.timeoutMs })
      if (kind) throw Object.assign(new Error(kind), { failure: { kind, tool: input.provider, scope: 'tool' } })
      return { summary: 'found', proposals: [] }
    },
  }
  const scout = options => workScout({ targetRoot: root, prompt: 'Inspect', prefer, timeoutMs: 1000, ...options }, deps)
  return { root, scout, tools, calls }
}

test('preview and result show the first available preference and the reasons for falling back to policy', async t => {
  const { scout, tools, calls } = await setup(t)
  const { slots: [plain] } = await scout({ dryRun: true, prefer: undefined })
  assert.equal(plain.preference, undefined)
  const { slots: [preview] } = await scout({ dryRun: true })
  assert.equal(calls.length, 0)
  assert.deepEqual(preview.preference, { asked, passed: [] })
  const first = await scout()
  assert.deepEqual(calls[0].route, ['agy', 'gemini-helium', null])
  assert.deepEqual(routeOf(first), calls[0].route)
  assert.deepEqual(routeOf(preview), calls[0].route)
  assert.equal(first.preferenceText, preview.preferenceText)
  assert.ok(first.preferenceText.includes(prefer))

  tools.agy.loggedIn = false
  const second = await scout()
  assert.deepEqual(calls[1].route, ['claude', 'haiku', 'low'])
  assert.deepEqual(routeOf(second), calls[1].route)
  assert.deepEqual(second.preference, { asked, passed: [{ option: asked[0], reason: 'not-logged-in' }] })
  assert.match(second.preferenceText, /→ .*claude\/haiku@low.*agy\/gemini-helium.*not-logged-in/)

  tools.claude.installed = false
  const fallback = await scout()
  assert.deepEqual(calls[2].route, routeOf(plain))
  assert.deepEqual(routeOf(fallback), routeOf(plain))
  assert.deepEqual(fallback.preference.passed.map(item => item.reason), ['not-logged-in', 'not-installed'])
  assert.match(fallback.preferenceText, /→ .*codex\/terra@medium.*not-logged-in.*not-installed/)
  assert.equal(fallback.summary, 'found')
})

test('successive limits take the next preference then the ordinary route within one budget', async t => {
  const { root, scout, calls } = await setup(t, ['usage-limit', 'rate-limit'])
  await git(root, ['init', '-q', '-b', 'trunk'])
  await git(root, ['read-tree', '--empty'])
  const result = await scout()
  assert.deepEqual(calls, [
    { route: ['agy', 'gemini-helium', null], flags: ['agy'], budget: 1000 },
    { route: ['claude', 'haiku', 'low'], flags: ['claude'], budget: 900 },
    { route: ['codex', 'terra', 'medium'], flags: ['codex'], budget: 800 },
  ])
  assert.deepEqual(routeOf(result), calls[2].route)
  assert.deepEqual(result.preference, { asked, passed: [{ option: asked[0], reason: 'usage-limit' }, { option: asked[1], reason: 'rate-limit' }] })
  assert.match(result.preferenceText, /→ .*codex\/terra@medium.*usage-limit.*rate-limit/)
  assert.deepEqual([result.earlier.earlier.provider, result.earlier.provider], ['agy', 'claude'])
  const { slots: [preview] } = await scout({ dryRun: true })
  assert.deepEqual(preview.preference, result.preference)
  assert.equal(preview.preferenceText, result.preferenceText)
})

test('tool and model pins conflict before execution, while difficulty and a pinned effort go with preferences', async t => {
  const { scout, calls } = await setup(t, ['usage-limit'])
  for (const [key, value] of [['provider', 'agy'], ['providers', 'agy,claude'], ['model', 'haiku']]) {
    await assert.rejects(scout({ [key]: value }), new RegExp(`--prefer.*--${key}`))
  }
  assert.equal(calls.length, 0)
  const result = await scout({ effort: 'high' })
  assert.deepEqual(calls.map(call => call.route), [['agy', 'gemini-helium', 'high'], ['claude', 'haiku', 'high']])
  assert.deepEqual(result.preference.passed.map(item => item.reason), ['usage-limit', 'pinned'])
  assert.match(result.preferenceText, /→ .*claude\/haiku@high.*pinned/)
  // Outside Git the limit lasts only for this call.
  assert.equal((await scout({ dryRun: true })).slots[0].provider, 'agy')
  assert.deepEqual(routeOf(await scout({ prefer: 'codex', difficulty: 'hard' })), ['codex', 'sol', 'high'])
})
