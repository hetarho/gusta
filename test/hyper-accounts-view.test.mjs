import assert from 'node:assert/strict'
import test from 'node:test'
import { create, routes } from '../src/hyper-accounts-view.mjs'

test('accounts endpoint projects the public fields and leaves missing usage unknown', async () => {
  const now = Date.UTC(2026, 0, 1)
  const context = {
    clock: () => now,
    services: { projects: { list: async () => [{ root: '/project' }] } },
    deps: {
      limitsRuntime: async () => '/runtime',
      readLimits: async () => ({ usage: { 'claude/team': { percent: 23, at: new Date(now).toISOString() } } }),
      agentCatalog: async () => ({ tools: [
        { tool: 'claude', accounts: [{ label: 'team', loggedIn: true, dir: '/private', token: 'fixture' }] },
        { tool: 'codex', accounts: [{ label: 'default', loggedIn: null, folder: '/private' }] },
      ] }),
    },
  }
  const [route] = routes(context, create(context))
  assert.deepEqual([route.method, route.path], ['GET', '/api/accounts'])
  assert.deepEqual(await route.handler(), [
    { tool: 'claude', label: 'team', loggedIn: true, usage: 23 },
    { tool: 'codex', label: 'default', loggedIn: null, usage: null },
  ])
})
