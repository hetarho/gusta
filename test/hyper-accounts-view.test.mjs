import assert from 'node:assert/strict'
import test from 'node:test'
import { announceAccountSwitch } from '../src/loop-control.mjs'
import { git } from '../src/workspace.mjs'
import { projectId } from '../src/hyper-contract.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { create, routes } from '../src/hyper-accounts-view.mjs'

test('accounts endpoint projects the public fields and leaves missing usage unknown', async () => {
  const now = Date.UTC(2026, 0, 1)
  const context = {
    clock: () => now,
    services: { projects: { list: async () => [{ root: '/project' }] } },
    deps: {
      accountIdentity: async tool => tool === 'claude' ? 'person@example.test' : null,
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
    { tool: 'claude', label: 'team', loggedIn: true, identifier: 'person@example.test', usage: 23 },
    { tool: 'codex', label: 'default', loggedIn: null, identifier: null, usage: null },
  ])
})

test('an account switch crosses the local route and emits only labels with project identity', async () => {
  const events = [], id = '012345abcdef'
  const context = {
    journal: { append: (...event) => events.push(event) },
    services: { projects: { find: async project => project === id ? { id, name: 'sample', root: '/private' } : undefined } },
  }
  const route = routes(context, create(context)).find(route => route.path === '/local/accounts')
  assert.deepEqual([route.method, route.local], ['POST', true])
  await route.handler({ body: { tool: 'claude', from: 'default', to: 'team', project: id, dir: '/private' } })
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, {
    lobby: true, call: (endpoint, body) => {
      assert.equal(endpoint, route.path)
      return route.handler({ body })
    },
  })
  assert.deepEqual(events, [
    ['system', 'accounts', { switch: { tool: 'claude', from: 'default', to: 'team', project: { id, name: 'sample' } } }],
    ['system', 'accounts', { switch: { tool: 'claude', from: 'team', to: 'backup', project: null } }],
  ])
  await assert.rejects(route.handler({ body: { tool: 'claude', from: 'team', to: '/private', project: id } }), { statusCode: 400 })
})

test('linked worktrees report switches against the primary project and ignore tool changes', async t => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-account-event-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'primary'), linked = path.join(temporary, 'linked')
  await git(temporary, ['init', root])
  await git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'fixture'])
  await git(root, ['worktree', 'add', '--detach', linked])
  const id = projectId(root), events = []
  const context = { journal: { append: (...event) => events.push(event) },
    services: { projects: { find: async key => key === id ? { id, name: 'primary' } : undefined } } }
  const route = routes(context, create(context)).find(route => route.local)
  const opts = { root: linked, env: { GUSTA_HYPER: '1' }, call: (_path, body) => route.handler({ body }) }
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'codex' }, opts)
  assert.deepEqual(events, [])
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, opts)
  assert.deepEqual(events, [['system', 'accounts', { switch: { tool: 'claude', from: 'team', to: 'backup', project: { id, name: 'primary' } } }]])
})
