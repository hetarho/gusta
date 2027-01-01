// The project channel behind a real server: what a session's token opens, and what it does not.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { underBothNames } from '../src/env-names.mjs'
import * as accountsModule from '../src/web-accounts-view.mjs'
import { CONTRACT, LOCAL_TOKEN_HEADER, PROJECT_ENV, PROJECT_TOKEN_HEADER, projectId, serverFile, SERVICES } from '../src/web-contract.mjs'
import * as liveModule from '../src/publish-live.mjs'
import { createLiveStore } from '../src/publish-live-store.mjs'
import * as lobbyModule from '../src/web-lobby.mjs'
import * as noticesModule from '../src/web-notices.mjs'
import { announce, previewsOf, withdraw } from '../src/publish-preview-sources.mjs'
import * as previewsModule from '../src/publish-previews.mjs'
import * as projectsModule from '../src/web-projects.mjs'
import * as rightsModule from '../src/host-rights.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import * as roomsModule from '../src/web-rooms.mjs'
import { callProject } from '../src/web-project-channel.mjs'
import { createWebServer } from '../src/web-server.mjs'
import { announceAccountSwitch, finishedEvent, finishedSummary } from '../src/loop-control.mjs'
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
  const server = await createWebServer({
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
  // The session itself sends nothing from a folder of another project (WEB-6).
  assert.equal(await announce({ root: other.root, kind: 'variant', name: 'cart-a', port }, whole), null)
  assert.deepEqual(await previews.list(), [])
  // The server trusts no such check: whatever a request names, the token alone names the project.
  const options = { env: { ...whole.env, ...underBothNames({ [PROJECT_ENV.project]: undefined }) } }
  const opened = await announce({ root: other.root, kind: 'variant', name: 'cart-a', port }, options)
  assert.equal(opened.project, app.id)
  assert.deepEqual(await previewsOf(other.root, options), [{ ...opened, landing: 'not-applicable', closesOn: 'settlement', replaceable: false }])
  assert.deepEqual(await previews.list(other.id), [])
  await withdraw({ root: other.root, id: opened.id }, options)
  assert.deepEqual(await previews.list(), [])

  await announceAccountSwitch({ tool: 'claude', account: 'team' }, { tool: 'claude', account: 'backup' }, { root: other.root, ...options })
  const events = server.context.journal.since(0, ['system']).filter(({ kind }) => kind === 'accounts').map(({ data }) => data)
  assert.deepEqual(events, [{ switch: { tool: 'claude', from: 'team', to: 'backup', project: { id: app.id, name: 'app' } } }])
})

test('the end of a loop run posts one notice in the conversation of its own project that started it', { timeout: 20_000 }, async t => {
  const { server, projects: [app, other], session } = await serve(t)
  const { conversations, notices } = server.context.services
  const conversation = session[PROJECT_ENV.conversation], foreign = (await conversations.create(`room:${other.id}`)).id
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gusta-run-end-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const summary = finishedSummary({ status: 'stopped', reason: 'no-work', finished: ['T001', 'T002'], continuation: { next: 'publish the work' },
    batches: [{ command: 'npm test', ok: false, exitCode: 1, log: 'a.log' }] },
  { added: ['- 261111 decided T001: one', '- 261111 parked T003: needs the owner'], inbox: ['- 261111 parked T003: needs the owner'] })
  // The fixture's folders are no Git checkouts, so the session's own check of its folder is left out.
  const env = { ...session, ...underBothNames({ [PROJECT_ENV.project]: undefined }) }
  // A report without all five facts is refused, and leaves the run's id free for the whole one.
  const report = facts => callProject(CONTRACT.projectRoutes.runs, { run: 'run-1', conversation, summary: facts }, { env })
  for (const facts of [{}, ...['finished', 'inbox', 'leftParked', 'checks', 'next'].map(name => ({ ...summary, [name]: undefined }))]) await assert.rejects(report(facts), { statusCode: 400 })
  const posted = new Promise(resolve => server.context.journal.subscribe(({ kind, data }) => { if (kind === 'notice') resolve(data) }))
  await finishedEvent(directory, { runId: 'run-1', tag: 'ctrl01', cwd: app.root }, summary, { env })
  const { at, ...notice } = await posted
  assert.deepEqual(notice, { project: { id: app.id, name: 'app' }, conversation: { id: conversation, title: '' }, kind: 'done', links: { room: `/rooms/${app.id}` }, alert: 'ended', run: 'run-1',
    summary: `Tasks finished: T001, T002\nInbox lines added: 1 decided, 1 parked\nLeft parked: T003\nChecks not run or not passed:\n- ${summary.checks.items[0]}\nNext step: publish the work` })
  const send = body => callProject(CONTRACT.projectRoutes.runs, body, { env })
  await send({ run: 'run-1', conversation, summary })
  await assert.rejects(send({ run: 'run-2', conversation: foreign, project: other.id, summary }), { statusCode: 404 })
  await assert.rejects(send({ run: 'run-2', summary }), { statusCode: 400 })
  assert.equal((await notices.list()).length, 1)
  // A restarted service reads from the journal which ends it told.
  const again = noticesModule.create(server.context)
  await again.ended(app.id, { run: 'run-1', conversation, summary })
  assert.equal((await again.list()).length, 1)
  await again.dispose()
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
