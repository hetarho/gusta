import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/hyper-contract.mjs'
import { create, routes } from '../src/hyper-settings.mjs'
import { SETTINGS } from '../src/settings.mjs'

// `users`: the server has a project user, whose global settings are in another folder.
async function setup(t, { project, global, users = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-settings-')), before = process.env.XDG_CONFIG_HOME
  const root = path.join(dir, 'app'), homes = { server: path.join(dir, 'server'), project: path.join(dir, 'project') }
  const file = path.join(root, 'spec/SETTINGS.md'), globalOf = home => path.join(homes[home], 'gusta/SETTINGS.md')
  process.env.XDG_CONFIG_HOME = homes.server
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before
    return rm(dir, { recursive: true, force: true })
  })
  const put = async (at, lines) => { await mkdir(path.dirname(at), { recursive: true }); await writeFile(at, ['# SETTINGS', ...lines, ''].join('\n')) }
  await mkdir(root)
  if (project) await put(file, project)
  if (global) await put(globalOf('server'), global)
  const invoked = [], failing = { now: false }
  const access = users ? { async invoke(module, name, ...args) {
    invoked.push([module, name, ...args])
    if (failing.now) throw new Error('disk full\nstack')
    process.env.XDG_CONFIG_HOME = homes.project
    try { return await (await import(new URL(`../src/${module}`, import.meta.url)))[name](...args) } finally { process.env.XDG_CONFIG_HOME = homes.server }
  } } : null
  const context = { env: {}, services: { projects: { find: async id => id === 'a' ? { id, root } : undefined } }, deps: { projectAccess: async () => access } }
  const [room, saveRoom, every, saveEvery] = routes(context, create(context)).map(({ handler }) => handler)
  const read = at => readFile(at, 'utf8').catch(() => null)
  return {
    root, invoked, failing, put: lines => put(file, lines), file: () => read(file), global: home => read(globalOf(home)),
    room: () => room({ params: { id: 'a' } }), every: () => every({ params: {} }), other: () => room({ params: { id: 'b' } }),
    saveRoom: body => saveRoom({ params: { id: 'a' }, body }), saveEvery: body => saveEvery({ params: {}, body }),
  }
}
const rowOf = ({ settings }, key) => settings.find(row => row.key === key)
const refused = (statusCode, reason, words = /./) => error => {
  assert.deepEqual([error.statusCode, error.data], [statusCode, { reason }])
  assert.ok(CONTRACT.settingRefusals.includes(reason))
  assert.match(error.message, words)
  return true
}

test('a project lists every key with its kind, its value and where the value comes from', async t => {
  const { room, other } = await setup(t, { project: ['- push: true', '- land: main'], global: ['- push: false', '- ab-mode: speed', '- hyper-port: 4700'] })
  const list = await room()
  assert.deepEqual(list.settings.map(({ key }) => key), Object.keys(SETTINGS))
  assert.deepEqual(list.errors, [])
  for (const { group, kind, values } of list.settings) {
    assert.ok(CONTRACT.settingGroups.includes(group) && CONTRACT.settingKinds.includes(kind))
    assert.equal(Array.isArray(values), kind === 'choice')
  }
  const { note, confirm, ...push } = rowOf(list, 'push')
  assert.deepEqual(push, { key: 'push', group: 'landing', kind: 'switch', values: null, value: true, own: true, inherited: false, lobbyOnly: false })
  assert.equal(note, SETTINGS.push.note)
  assert.match(confirm, /published/)
  const abMode = rowOf(list, 'ab-mode')
  assert.deepEqual([abMode.kind, abMode.values, abMode.value, abMode.own, abMode.inherited, abMode.confirm], ['choice', ['speed', 'balanced', 'tokens'], 'speed', false, 'speed', null])
  assert.deepEqual(['land', 'yammy-hours', 'agents', 'yammy-level', 'agent-block'].map(key => rowOf(list, key).kind), ['text', 'text', 'sheet', 'sheet', 'choice'])
  assert.deepEqual(list.settings.filter(row => row.confirm).map(({ key }) => key), ['land', 'land-via', 'push', 'session-push', 'deploy', 'permission-mode'])
  const port = rowOf(list, 'hyper-port')
  assert.deepEqual([port.value, port.own, port.lobbyOnly], ['4700', false, true])
  await assert.rejects(other(), { statusCode: 404 })
})

test('the list for every project has the same shape and falls back to the default', async t => {
  const { room, every } = await setup(t, { project: ['- ab-mode: tokens'], global: ['- ab-mode: speed'] })
  const list = await every()
  assert.deepEqual(list.settings.map(Object.keys), (await room()).settings.map(Object.keys))
  const { value, own, inherited } = rowOf(list, 'ab-mode')
  assert.deepEqual({ value, own, inherited }, { value: 'speed', own: true, inherited: 'balanced' })
  assert.ok(list.settings.every(({ lobbyOnly }) => !lobbyOnly))
})

test('a project value is saved as the project user, refused with the reason of the registry and removed again', async t => {
  const { root, saveRoom, file, invoked, room } = await setup(t, { project: ['- land: main', '- observe: true'], global: ['- ab-mode: speed'], users: true })
  const saved = rowOf(await saveRoom({ key: 'ab-mode', value: 'tokens' }), 'ab-mode')
  assert.deepEqual([saved.value, saved.own, saved.inherited], ['tokens', true, 'speed'])
  assert.deepEqual(invoked.find(([, name]) => name === 'vibeSettings'), ['./settings.mjs', 'vibeSettings', { root, set: ['ab-mode=tokens'], unset: [] }])
  const text = await file()
  assert.match(text, /- ab-mode: tokens .*\n/)
  assert.match(text, /- observe: true\n/)
  await assert.rejects(saveRoom({ key: 'ab-mode', value: 'fast' }), refused(400, 'value', /speed\|balanced\|tokens/))
  await assert.rejects(saveRoom({ key: 'yammy-hours', value: '2\n- push: true' }), refused(400, 'value'))
  await assert.rejects(saveRoom({ key: 'integration', value: 'main' }), refused(400, 'value', /same branch as land/))
  for (const body of [undefined, { key: 'color', value: 'x' }, { key: 'toString', value: 'x' }, { key: 'observe' }, { key: 'observe', value: 1 }]) await assert.rejects(saveRoom(body), refused(400, 'value'))
  await assert.rejects(saveRoom({ key: 'agents', value: 'claude' }), refused(409, 'sheet'))
  await assert.rejects(saveRoom({ key: 'hyper-port', value: '4700' }), refused(409, 'lobby-only'))
  assert.equal(await file(), text)
  const back = rowOf(await saveRoom({ key: 'ab-mode', value: null }), 'ab-mode')
  assert.deepEqual([back.value, back.own], ['speed', false])
  assert.equal(rowOf(await room(), 'observe').value, true)
})

test('a damaged line is told and its key can be saved, and a line that is there twice is not guessed', async t => {
  const { room, saveRoom, put, file } = await setup(t, { project: ['- observe: maybe'] })
  assert.match((await room()).errors[0], /observe: maybe/)
  const fixed = await saveRoom({ key: 'observe', value: true })
  assert.deepEqual([fixed.errors, rowOf(fixed, 'observe').value], [[], true])
  await put(['- observe: true', '- observe: false'])
  const text = await file()
  await assert.rejects(saveRoom({ key: 'observe', value: false }), refused(400, 'value', /Duplicate setting observe/))
  await assert.rejects(saveRoom({ key: 'observe', value: null }), refused(400, 'value', /Duplicate setting observe/))
  assert.equal(await file(), text)
})

test('a key that needs a yes is saved only with it', async t => {
  const { saveRoom, saveEvery, file, global } = await setup(t, { project: ['- land: main', '- permission-mode: acceptEdits'] })
  const text = await file()
  await assert.rejects(saveRoom({ key: 'push', value: true }), refused(409, 'confirm', /published to the land branch/))
  await assert.rejects(saveRoom({ key: 'permission-mode', value: null, confirmed: 'yes' }), refused(409, 'confirm', /any command/))
  await assert.rejects(saveEvery({ key: 'push', value: true }), refused(409, 'confirm'))
  assert.deepEqual([await file(), await global('server')], [text, null])
  assert.equal(rowOf(await saveRoom({ key: 'push', value: true, confirmed: true }), 'push').value, true)
  assert.equal(rowOf(await saveRoom({ key: 'permission-mode', value: null, confirmed: true }), 'permission-mode').value, 'bypass')
})

test('a value for every project reaches the server and the project user, and a server key stays with the server', async t => {
  const { saveEvery, every, global, failing } = await setup(t, { users: true })
  assert.equal(rowOf(await saveEvery({ key: 'ab-mode', value: 'speed' }), 'ab-mode').value, 'speed')
  for (const home of ['server', 'project']) assert.match(await global(home), /- ab-mode: speed/)
  await saveEvery({ key: 'hyper-preview-limit', value: '9' })
  assert.match(await global('server'), /hyper-preview-limit: 9/)
  assert.doesNotMatch(await global('project'), /hyper-/)
  await assert.rejects(saveEvery({ key: 'hyper-port', value: SETTINGS['hyper-dev-port'].default }), refused(400, 'value', /must differ/))
  failing.now = true
  await assert.rejects(saveEvery({ key: 'ab-mode', value: 'tokens' }), refused(424, 'failed', /disk full$/))
  assert.equal(rowOf(await every(), 'ab-mode').value, 'speed')
  failing.now = false
  assert.equal(rowOf(await saveEvery({ key: 'ab-mode', value: null }), 'ab-mode').value, 'balanced')
  for (const home of ['server', 'project']) assert.doesNotMatch(await global(home), /ab-mode/)
})

test('saves that arrive together are all kept', async t => {
  const { saveRoom, room } = await setup(t)
  const wanted = { observe: true, 'auto-call': false, 'yammy-hours': '3', plan: 'main', 'yammy-level': 'design' }
  await Promise.all(Object.entries(wanted).map(([key, value]) => saveRoom({ key, value })))
  const list = await room()
  for (const [key, value] of Object.entries(wanted)) assert.equal(rowOf(list, key).value, value, key)
})
