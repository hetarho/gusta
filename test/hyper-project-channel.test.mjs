// The project channel behind a real server: what a session's token opens, and what it does not.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { underBothNames } from '../src/env-names.mjs'
import * as accountsModule from '../src/hyper-accounts-view.mjs'
import { CONTRACT, LOCAL_TOKEN_HEADER, PROJECT_ENV, PROJECT_TOKEN_HEADER, projectId, serverFile, SERVICES } from '../src/hyper-contract.mjs'
import * as liveModule from '../src/hyper-live.mjs'
import { createLiveStore } from '../src/hyper-live-store.mjs'
import * as lobbyModule from '../src/hyper-lobby.mjs'
import * as noticesModule from '../src/hyper-notices.mjs'
import { announce, previewsOf, withdraw } from '../src/hyper-preview-sources.mjs'
import * as previewsModule from '../src/hyper-previews.mjs'
import * as projectsModule from '../src/hyper-projects.mjs'
import * as rightsModule from '../src/hyper-rights.mjs'
import * as conversationsModule from '../src/hyper-conversations.mjs'
import * as roomsModule from '../src/hyper-rooms.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'
import { announceAccountSwitch } from '../src/loop-control.mjs'
import { lockKit } from './helpers/kit.mjs'

// The real server and route modules. The engine and the list of projects are stand-ins.
async function serve(t) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-project-channel-')))
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(base, 'config')
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    rmSync(base, { recursive: true, force: true })
  })
  const projects = ['app', 'other'].map(name => {
    const root = path.join(base, name)
    for (const folder of ['spec', '.claude/skills/gusta']) mkdirSync(path.join(root, folder), { recursive: true })
    writeFileSync(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n')
    writeFileSync(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
    lockKit(root)
    return { id: projectId(root), name, root }
  })
  const service = { list: async () => projects, find: async key => projects.find(({ id, name }) => [id, name].includes(key)) }
  // The real service of hosted products over a store of its own. Nothing is published, so no unit and no Git runs.
  const store = createLiveStore({ deps: { dir: path.join(base, 'live') } })
  const live = { routes: liveModule.routes, create: context => liveModule.create({ ...context, deps: {
    projectAccess: async () => ({}), live: { store, units: { list: async () => ({ ok: true, units: [] }) }, every: () => () => {} },
  } }) }
  const modules = {
    [SERVICES.projects]: { create: () => service, routes: projectsModule.routes },
    [SERVICES.conversations]: conversationsModule, [SERVICES.rooms]: roomsModule, [SERVICES.notices]: noticesModule, [SERVICES.lobby]: lobbyModule,
    [SERVICES.previews]: previewsModule, [SERVICES.accounts]: accountsModule, [SERVICES.rights]: rightsModule, [SERVICES.live]: live,
  }
  const sessions = []
  const env = { XDG_STATE_HOME: path.join(base, 'state') }
  const server = await createHyperServer({
    env, root: base,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '0', 'publish-preview-base': '-' },
    deps: {
      loadModule: async specifier => modules[specifier] ?? null,
      projectAccess: async () => null,
      editorChat: async options => {
        sessions.push(options.env)
        options.emit({ type: 'ready', conversation: 'c1' })
        return { receive: async () => {}, dispose: () => {} }
      },
    },
  })
  t.after(() => server.close())
  await server.context.services.rooms.receive(projects[0].id, { type: 'models' })
  const screen = net.createServer(socket => socket.end())
  await new Promise(resolve => screen.listen(0, '127.0.0.1', resolve))
  t.after(() => screen.close())
  return { server, env, projects, store, session: sessions[0], port: screen.address().port }
}

test('a session announces its previews and account changes with its project token alone', { timeout: 20_000 }, async t => {
  const { server, projects: [app, other], session, port } = await serve(t)
  const { previews } = server.context.services
  // The session holds no path to the server's state, so the local token is out of its reach.
  const whole = { env: { ...session, XDG_STATE_HOME: path.join(app.root, 'none') } }
  // The session itself sends nothing from a folder of another project (HYPER-6).
  assert.equal(await announce({ root: other.root, kind: 'variant', name: 'cart-a', port }, whole), null)
  assert.deepEqual(await previews.list(), [])
  // The server trusts no such check: whatever a request names, the token alone names the project.
  const options = { env: { ...whole.env, ...underBothNames({ [PROJECT_ENV.project]: undefined }) } }
  const opened = await announce({ root: other.root, kind: 'variant', name: 'cart-a', port }, options)
  assert.equal(opened.project, app.id)
  assert.deepEqual(await previewsOf(other.root, options), [opened])
  assert.deepEqual(await previews.list(other.id), [])
  await withdraw({ root: other.root, id: opened.id }, options)
  assert.deepEqual(await previews.list(), [])

  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, { root: other.root, ...options })
  const events = server.context.journal.since(0, ['system']).filter(({ kind }) => kind === 'accounts').map(({ data }) => data)
  assert.deepEqual(events, [{ switch: { tool: 'claude', from: 'team', to: 'backup', project: { id: app.id, name: 'app' } } }])
})

test('a project token opens no route that hands over a request, issues a pairing code, lists devices or adds a project', { timeout: 20_000 }, async t => {
  const { server, env, session } = await serve(t)
  const token = session[PROJECT_ENV.token]
  const { localToken } = JSON.parse(readFileSync(serverFile(env), 'utf8'))
  const status = async (method, route, headers) => {
    const response = await fetch(`${server.context.controlUrl}${route}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'POST' && { body: '{}' }) })
    await response.arrayBuffer()
    return response.status
  }
  const { handover, pairCode, devices, projects } = CONTRACT.localRoutes
  const { pairCode: ownCode, addProject } = CONTRACT.routes
  const closed = [['POST', handover], ['POST', pairCode], ['GET', devices], ['POST', projects], ['POST', ownCode.path], ['POST', addProject.path]]
  // As either header, so a project token is never taken for the local one.
  for (const header of [PROJECT_TOKEN_HEADER, LOCAL_TOKEN_HEADER]) {
    for (const [method, route] of closed) assert.equal(await status(method, route, { [header]: token }), 401, `${method} ${route} ${header}`)
  }
  // The routes are there: the server's own user reaches them.
  for (const [method, route] of closed.filter(([, route]) => route.startsWith('/local/'))) {
    assert.ok(![401, 404, 405].includes(await status(method, route, { [LOCAL_TOKEN_HEADER]: localToken })), `${method} ${route}`)
  }
  // Nor does another path under /project/ reach them.
  for (const route of ['/project/handover', '/project/pair-code', '/project/devices', '/project/projects']) {
    assert.equal(await status('POST', route, { [PROJECT_TOKEN_HEADER]: token }), 404, route)
  }
})

test('a project token reads the hosted product of its own project alone, and no saved value', { timeout: 20_000 }, async t => {
  const { server, projects: [app, other], store, session } = await serve(t)
  for (const [{ id }, name] of [[app, 'own'], [other, 'theirs']]) {
    store.setValue(id, `${name.toUpperCase()}_KEY`, `${name}-secret`)
    store.write(id, { ...store.read(id), hosts: [`${name}.example.com`] })
  }
  for (const query of ['', `?project=${other.id}`, `?id=${other.name}`]) {
    const response = await fetch(`${server.context.controlUrl}${CONTRACT.projectRoutes.live}${query}`, { headers: { [PROJECT_TOKEN_HEADER]: session[PROJECT_ENV.token] } })
    assert.equal(response.status, 200)
    const text = await response.text()
    const { hosting, hosts, valueNames } = JSON.parse(text)
    assert.deepEqual([hosting, hosts, valueNames], [true, ['own.example.com'], ['OWN_KEY']])
    assert.doesNotMatch(text, /secret|theirs|THEIRS/)
  }
})
