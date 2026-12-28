import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, hyperStateDir, LOCAL_TOKEN_HEADER, SERVICES, THEMES } from '../src/hyper-contract.mjs'
import * as externalModule from '../src/hyper-external.mjs'
import { createHyperServer } from '../src/hyper-server.mjs'
import * as themeModule from '../src/hyper-theme.mjs'

const HOST = 'remote.example.com'
const { theme: read, chooseTheme: choose, events, pair, session: hello } = CONTRACT.routes

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-theme-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// prod with the real theme and external services, no project, on real listeners of free ports.
async function start(t, dir = folder(t)) {
  const server = await createHyperServer({
    env: { XDG_STATE_HOME: dir }, root: dir,
    settings: { 'web-bind': '127.0.0.1', 'web-port': '0', 'web-hostnames': '-', 'publish-preview-port': '4601', 'publish-external-hostname': HOST, 'publish-external-port': '0' },
    deps: {
      clientDist: dir, log: () => {},
      loadModule: async specifier => ({
        [SERVICES.theme]: themeModule, [SERVICES.external]: externalModule,
        [SERVICES.projects]: { create: () => ({ list: async () => [] }) },
      })[specifier] ?? null,
    },
  })
  t.after(() => server.close())
  const open = (port, host, { method, path: target }, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const sent = { host, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }
    http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: sent }, resolve)
      .on('error', reject).end(body === undefined ? undefined : JSON.stringify(body))
  })
  const answered = async response => {
    let text = ''
    for await (const chunk of response) text += chunk
    return { status: response.statusCode, headers: response.headers, json: () => JSON.parse(text) }
  }
  const control = (...args) => open(server.control.port, `127.0.0.1:${server.control.port}`, ...args)
  const outside = (route, { headers, body } = {}) => open(server.context.externalListener.port, HOST, route,
    { headers: { ...(route.method === 'GET' ? {} : { origin: `https://${HOST}` }), ...headers }, body })
  const call = async (...args) => answered(await control(...args))
  return { server, dir, control, outside, call, answered }
}

// The first event of the stream that is a theme.
async function themeEvent(response) {
  let text = ''
  for await (const chunk of response) {
    text += chunk
    const found = [...text.matchAll(/^data: (.*)$/gm)].map(match => JSON.parse(match[1])).find(({ kind }) => kind === 'theme')
    if (found) return found
  }
  assert.fail(`no theme event: ${text}`)
}

test('the choice is one of THEMES, the default without one, and survives a restart', async t => {
  const dir = folder(t), told = []
  const choice = themeModule.themeChoice({ dir, announce: now => told.push(now) })
  assert.deepEqual(THEMES, { names: ['walnut', 'midnight', 'forest', 'ebony'], default: 'walnut' })
  assert.deepEqual(choice.read(), { theme: THEMES.default })

  assert.deepEqual(await choice.choose({ theme: 'forest' }), { theme: 'forest' })
  assert.deepEqual(await choice.choose({ theme: 'forest' }), { theme: 'forest' })
  assert.deepEqual(told, [{ theme: 'forest' }], 'only a change is told')

  for (const body of [{ theme: 'plain' }, { theme: 1 }, {}, undefined, null]) {
    await assert.rejects(choice.choose(body), error => error.statusCode === 400 && /walnut, midnight, forest, ebony/.test(error.message))
  }
  assert.deepEqual(choice.read(), { theme: 'forest' })
  assert.deepEqual(themeModule.themeChoice({ dir, announce: () => {} }).read(), { theme: 'forest' })

  for (const damaged of ['{', 'null', '{"theme":"plain"}']) {
    writeFileSync(path.join(dir, 'theme.json'), damaged)
    assert.deepEqual(themeModule.themeChoice({ dir, announce: () => {} }).read(), { theme: THEMES.default }, damaged)
  }
})

test('a choice that cannot be stored does not count', async t => {
  const dir = folder(t), told = []
  mkdirSync(path.join(dir, 'theme.json.tmp'))
  const choice = themeModule.themeChoice({ dir, announce: now => told.push(now) })
  await assert.rejects(choice.choose({ theme: 'ebony' }), { code: 'EISDIR' })
  assert.deepEqual(choice.read(), { theme: THEMES.default })
  assert.deepEqual(told, [])
})

test('a paired device changes it, every client hears, and an external session only reads', async t => {
  const first = await start(t)
  const { server, call, control, outside, answered } = first
  assert.equal((await call(read)).status, 401)
  assert.equal((await call(choose, { body: { theme: 'ebony' } })).status, 401)
  assert.equal((await call(hello)).json().theme, 'walnut')

  const local = JSON.parse(readFileSync(path.join(hyperStateDir({ XDG_STATE_HOME: first.dir }), 'server.json'), 'utf8')).localToken
  const issued = await call({ method: 'POST', path: CONTRACT.localRoutes.pairCode }, { headers: { [LOCAL_TOKEN_HEADER]: local } })
  const paired = await call(pair, { body: { code: issued.json().code } })
  assert.equal(paired.status, 200)
  const cookie = paired.headers['set-cookie'][0].split(';')[0]
  const device = { headers: { cookie } }

  const { external } = server.context.services
  const { code } = await external.issue({ projects: 'all', lobby: false, minutes: 30 })
  const entered = await answered(await outside({ method: 'POST', path: CONTRACT.externalRoutes.enter.path }, { body: { code } }))
  assert.equal(entered.status, 200)
  await external.answer(external.view().request.id, true)
  const session = { headers: { cookie: entered.headers['set-cookie'][0].split(';')[0] } }

  assert.deepEqual((await call(read, device)).json(), { theme: 'walnut' })
  const streams = [await control(events, device), await outside(events, session)]
  t.after(() => { for (const stream of streams) stream.destroy() })
  const heard = streams.map(themeEvent)

  const chosen = await call(choose, { ...device, body: { theme: 'midnight' } })
  assert.equal(chosen.status, 200)
  assert.deepEqual(chosen.json(), { theme: 'midnight' })
  for (const event of await Promise.all(heard)) {
    assert.equal(event.stream, 'system')
    assert.deepEqual(event.data, { theme: 'midnight' })
  }

  // The pairing page of a new browser shows it. The external page hears nothing of it before a session.
  assert.equal((await call(hello)).json().theme, 'midnight')
  assert.equal('theme' in (await call(hello, device)).json(), false)
  const stranger = await answered(await outside(hello))
  assert.equal(stranger.json().state, 'none')
  assert.equal('theme' in stranger.json(), false)
  assert.equal((await answered(await outside(read))).status, 401)

  const unknown = await call(choose, { ...device, body: { theme: 'plain' } })
  assert.equal(unknown.status, 400)
  assert.match(unknown.json().error, /walnut/)

  assert.equal((await answered(await outside(choose, { ...session, body: { theme: 'ebony' } }))).status, 404)
  assert.deepEqual((await answered(await outside(read, session))).json(), { theme: 'midnight' })

  for (const stream of streams) stream.destroy()
  await server.close()
  const again = await start(t, first.dir)
  assert.deepEqual((await again.call(read, device)).json(), { theme: 'midnight' })
})
