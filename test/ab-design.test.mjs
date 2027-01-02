import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { routeAgent } from '../src/agent-route.mjs'
import { designPreferences, designPrompt, designReport, designRoles, requireFinish } from '../src/ab-design.mjs'
import { mergeRecord, portable } from '../src/vibe-ab-remote.mjs'

const tool = (...names) => ({ installed: true, loggedIn: true, models: names.map(model => ({ model, efforts: ['high'] })) })
const tools = ['claude', 'codex']
const catalog = buildCatalog({ claude: tool('claude-opus-5-6', 'sonnet', 'fable'), codex: tool('gpt-6.3-astra', 'terra') }, tools)
const route = (role, extra) => routeAgent({ role: 'variant', catalog, policy: { tools, switchAt: 90 },
  designDraft: true, preferred: designPreferences(role, catalog), ...extra })

test('design roles choose eligible listed models without boosting performance or preference scores', () => {
  const roles = designRoles('polish,concept,layout,experiment,layout,concept', 'abcdef', 'screen')
  assert.deepEqual(Object.values(roles).map(role => route(role).chosen.model),
    ['gpt-6.3-astra', 'claude-opus-5-6', 'sonnet', 'fable', 'sonnet', 'claude-opus-5-6'])
  const ranked = route('finish', { ranking: { screen: { 'astra@6.3': 10, 'sonnet@5.6': 100 } } })
  assert.equal(ranked.chosen.model, 'gpt-6.3-astra')
  assert.equal(ranked.candidates[0].parts.preference, 1)
  assert.match(designPrompt('finish'), /Preserve the selected concept/)
  assert.match(designPrompt('concept'), /request Codex through the coordinator/)
  for (const kind of ['plan', 'write', 'code', 'review', 'search']) assert.throws(() => designRoles('polish,concept', 'ab', kind))
  assert.throws(() => designRoles('polish,finish', 'ab'))
  assert.throws(() => designRoles('layout', 'ab'))
})

test('a role yields to an explicit model, owner policy, limits, and switch threshold', () => {
  for (const extra of [
    { explicit: { tool: 'claude', model: 'sonnet' } },
    { policy: { tools: ['claude'] } },
    { models: { codex: 'own' } },
    { models: { codex: 'terra' } },
    { blocked: [{ tool: 'codex', family: 'astra', reason: 'usage-limit' }] },
  ]) {
    const result = route('polish', extra)
    assert.notEqual(result.chosen.model, 'gpt-6.3-astra')
    assert.ok(result.preference.passed[0].reason)
  }
  assert.equal(route('concept', { usage: { claude: 95 } }).chosen.tool, 'codex')
  assert.equal(designReport('finish', null, 'usage-limit').fallback, 'usage-limit')
  assert.equal(designReport('finish', { provider: 'codex', model: 'astra' }).fallback, 'model-unavailable')
})

test('only the selected revision can be kept and a changed finish needs fresh approval after resume', () => {
  const finish = { at: '2026-01-01T00:00:00Z', selected: 'before', commit: 'after', changed: true }
  const mine = { variants: { a: { runs: [] }, b: { runs: [] } } }
  const remote = portable({ variants: { a: { runs: [], finish }, b: { runs: [] } } })
  const { a, b } = mergeRecord(mine, remote).variants
  assert.throws(() => requireFinish(b.finish, 'after', 'after'))
  assert.throws(() => requireFinish(a.finish, 'after'))
  assert.throws(() => requireFinish(a.finish, 'after', 'before'))
  assert.throws(() => requireFinish(a.finish, 'later', 'after'))
  requireFinish(a.finish, 'after', 'after')
  requireFinish({ ...finish, commit: 'before', changed: false }, 'before')
})
