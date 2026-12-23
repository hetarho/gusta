import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { startSignIn } from '../src/account-sign-in.mjs'
import { accounts } from '../src/accounts.mjs'
import { CONTRACT, PROJECT_ENV } from '../src/hyper-contract.mjs'
import { createJournal } from '../src/hyper-journal.mjs'
import * as noticesModule from '../src/hyper-notices.mjs'
import { announceAccountSwitch, announceSignedIn, announceSignIn } from '../src/loop-control.mjs'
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

// The real registry, relay, journal and notices. Only the tool's program and its status command are stand-ins.
async function composed(t) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'gusta-account-routes-'))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = temporary
  const children = []
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), typed: '' })
    child.stdin.on('data', data => { child.typed += data })
    child.kill = () => setImmediate(() => child.emit('close'))
    children.push(child)
    return child
  }
  const context = {
    env: {}, root: temporary, journal: createJournal({ dir: path.join(temporary, 'events') }), services: {},
    deps: {
      startSignIn: (request, options) => startSignIn(request, { ...options, spawn, find: name => name }),
      accountSignIn: async () => true,
    },
  }
  const notices = context.services.notices = noticesModule.create(context)
  const service = create(context)
  t.after(async () => {
    await service.dispose()
    await notices.dispose()
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    await rm(temporary, { recursive: true, force: true })
  })
  const table = routes(context, service)
  const call = async (name, { params = {}, body, after } = {}) => {
    const { method, path: pattern } = CONTRACT.routes[name]
    const route = table.find(route => route.method === method && route.path === pattern)
    return route.handler({ params, body, query: new URLSearchParams(after === undefined ? '' : { after: String(after) }) })
  }
  const events = () => context.journal.since(0, ['system']).map(event => event.data)
  return { context, notices, service, children, call, events }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('adding and removing an account records its tool and label only and refuses what the registry refuses', async t => {
  const { call, events } = await composed(t)
  assert.deepEqual(await call('addAccount', { body: { tool: 'codex', label: 'team', dir: '/private' } }), { tool: 'codex', label: 'team' })
  assert.deepEqual(accounts().map(({ tool, label }) => [tool, label]), [['codex', 'team']])
  for (const [body, message] of [
    [{ tool: 'other', label: 'team' }, /Unknown agent tool/],
    [{ tool: 'codex', label: 'Bad/label' }, /lower-case letters/],
    [{ tool: 'codex', label: 'default' }, /regular sign-in/],
    [{ tool: 'codex', label: 'team' }, /already registered/],
    [undefined, /Unknown agent tool/],
  ]) await assert.rejects(call('addAccount', { body }), { statusCode: 400, message })
  assert.deepEqual(await call('removeAccount', { params: { tool: 'codex', label: 'team' } }), { tool: 'codex', label: 'team', profileKept: true })
  assert.deepEqual(accounts(), [])
  await assert.rejects(call('removeAccount', { params: { tool: 'codex', label: 'team' } }), { statusCode: 400, message: /not registered/ })
  assert.deepEqual(events(), [{ added: { tool: 'codex', label: 'team' } }, { removed: { tool: 'codex', label: 'team' } }])
})

const posix = { skip: process.platform === 'win32' && 'the relay needs a POSIX terminal wrapper' }

test('a sign-in relays lines through the routes, keeps them out of the journal and clears the notice', posix, async t => {
  const { context, notices, children, call } = await composed(t)
  const signInNotices = async () => (await notices.list()).filter(({ data }) => data.kind === 'sign-in').length
  const reject = () => context.journal.append('system', 'accounts', { signIn: { tool: 'claude', account: 'default', project: null } })
  reject()
  assert.equal(await signInNotices(), 1)

  const params = { tool: 'claude', label: 'default' }
  const { id } = await call('signIn', { params })
  await assert.rejects(call('signIn', { params }), { statusCode: 409 })
  const [child] = children
  child.stdout.write('Open https://example.test/private-link\nPaste code: \n')
  await settle()
  const first = await call('signInState', { params: { id } })
  assert.deepEqual(first, { lines: ['Open https://example.test/private-link', 'Paste code:'], next: 2, state: 'running' })
  assert.deepEqual((await call('signInState', { params: { id }, after: 1 })).lines, ['Paste code:'])
  await assert.rejects(call('signInInput', { params: { id }, body: {} }), { statusCode: 400 })
  await assert.rejects(call('signInInput', { params: { id }, body: { text: 'two\nlines' } }), { statusCode: 400 })
  assert.equal(await call('signInInput', { params: { id }, body: { text: 'typed-secret-code' } }), undefined)
  await settle()
  assert.equal(child.typed, 'typed-secret-code\r')

  child.emit('close')
  await settle()
  assert.deepEqual(await call('signInState', { params: { id } }), { lines: [], next: 2, state: 'signed-in' })
  await assert.rejects(call('signInInput', { params: { id }, body: { text: 'late' } }), { statusCode: 409 })
  assert.doesNotMatch(JSON.stringify(context.journal.since(0)), /private-link|Paste code|typed-secret/)
  assert.deepEqual(context.journal.since(0, ['system']).at(-1).data, { signedIn: { tool: 'claude', account: 'default' } })
  reject()
  assert.equal(await signInNotices(), 2)
})

test('cancel, removal and dispose end a relay, and an unknown sign-in is refused', posix, async t => {
  const { service, call, events } = await composed(t)
  const params = { tool: 'claude', label: 'default' }
  const { id } = await call('signIn', { params })
  assert.equal(await call('signInCancel', { params: { id } }), undefined)
  assert.equal((await call('signInState', { params: { id } })).state, 'cancelled')

  const again = await call('signIn', { params })
  assert.notEqual(again.id, id)
  await assert.rejects(call('signInState', { params: { id } }), { statusCode: 404 })

  const team = { tool: 'claude', label: 'team' }
  await call('addAccount', { body: team })
  const removed = await call('signIn', { params: team })
  await call('removeAccount', { params: team })
  assert.equal((await call('signInState', { params: removed })).state, 'cancelled')

  await service.dispose()
  assert.equal((await call('signInState', { params: again })).state, 'cancelled')
  assert.ok(!events().some(data => data.signedIn))
  await assert.rejects(call('signIn', { params: { tool: 'claude', label: 'missing' } }), { statusCode: 400, message: /not registered/ })
  await assert.rejects(call('signInState', { params: { id: 'unknown' } }), { statusCode: 404 })
})

test('a project session announces over its project route, and the server takes the project from the token', async () => {
  const events = [], sent = [], worked = [], id = '012345abcdef', other = 'fedcba543210'
  const context = {
    journal: { append: (...event) => events.push(event) },
    services: {
      projects: { find: async key => ({ [id]: { id, name: 'sample', root: '/private' }, [other]: { id: other, name: 'other' } })[key] },
      notices: { worked: data => worked.push(data) },
    },
  }
  const route = routes(context, create(context)).find(route => route.project)
  assert.deepEqual([route.method, route.path], ['POST', CONTRACT.projectRoutes.accounts])
  const options = {
    env: { GUSTA_HYPER: '1', [PROJECT_ENV.token]: 'token' },
    call: (endpoint, body) => {
      sent.push([endpoint, body])
      return route.handler({ project: id, body: JSON.parse(JSON.stringify(body)) })
    },
  }
  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, options)
  await announceSignIn({ tool: 'codex' }, options)
  await announceSignedIn({ tool: 'codex', account: 'team', startedAt: 5 }, options)
  assert.deepEqual(sent.map(([endpoint]) => endpoint), Array(3).fill('/project/accounts'))
  const project = { id, name: 'sample' }
  assert.deepEqual(events, [
    ['system', 'accounts', { switch: { tool: 'claude', from: 'team', to: 'backup', project } }],
    ['system', 'accounts', { signIn: { tool: 'codex', account: 'default', project } }],
  ])
  assert.deepEqual(worked, [{ tool: 'codex', account: 'team', startedAt: 5 }])

  events.length = 0
  await route.handler({ project: id, body: { tool: 'claude', from: 'default', to: 'team', project: other, dir: '/private' } })
  await route.handler({ project: id, body: { signIn: { tool: 'claude', account: 'team', project: null } } })
  assert.deepEqual(events.map(([, , data]) => (data.switch ?? data.signIn).project), [project, project])
  assert.doesNotMatch(JSON.stringify(events), /private/)
  await assert.rejects(route.handler({ project: id, body: undefined }), { statusCode: 400 })
})
