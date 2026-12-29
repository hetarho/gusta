import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT } from '../src/web-contract.mjs'
import { create, routes } from '../src/web-settings.mjs'
import { SETTINGS } from '../src/settings.mjs'

// `users`: the server has a project user, whose global settings are in another folder.
async function setup(t, { project, global, users = false, services = {} } = {}) {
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
  const context = { env: {}, services: { ...services, projects: { find: async id => id === 'a' ? { id, root } : undefined } }, deps: { projectAccess: async () => access } }
  const [room, saveRoom, every, saveEvery] = routes(context, create(context)).map(({ handler }) => handler)
  const read = at => readFile(at, 'utf8').catch(() => null)
  return {
    root, invoked, failing, put: lines => put(file, lines), putState: text => writeFile(path.join(root, 'spec/STATE.md'), text), state: () => read(path.join(root, 'spec/STATE.md')), file: () => read(file), global: home => read(globalOf(home)),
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
  const { note, confirm, about, ...push } = rowOf(list, 'push')
  assert.deepEqual(about, { en: SETTINGS.push.about[0], ko: SETTINGS.push.about[1] })
  assert.deepEqual(push, { key: 'push', group: 'landing', kind: 'switch', values: null, value: true, own: true, inherited: false, lobbyOnly: false })
  assert.equal(note, SETTINGS.push.note)
  assert.match(confirm, /published/)
  const abMode = rowOf(list, 'ab-mode')
  assert.deepEqual([abMode.kind, abMode.values, abMode.value, abMode.own, abMode.inherited, abMode.confirm], ['choice', ['speed', 'balanced', 'tokens'], 'speed', false, 'speed', null])
  assert.deepEqual(['land', 'yammy-hours', 'agents', 'yammy-level', 'agent-block'].map(key => rowOf(list, key).kind), ['text', 'text', 'sheet', 'sheet', 'choice'])
  assert.deepEqual(list.settings.filter(row => row.confirm).map(({ key }) => key), ['land', 'land-via', 'push', 'session-push', 'deploy', 'permission-mode', 'coord-push', 'yammy-interval'])
  assert.ok(list.settings.every(({ key, note }) => !/hyper/i.test(key + note)), 'the new names alone')
  const port = rowOf(list, 'web-port')
  assert.deepEqual([port.value, port.own, port.lobbyOnly], ['4700', false, true])
  await assert.rejects(other(), { statusCode: 404 })
})

test('the list for every project has the same shape and falls back to the default', async t => {
  const { room, every } = await setup(t, { project: ['- ab-mode: tokens'], global: ['- ab-mode: speed'] })
  const list = await every()
  const inRoom = (await room()).settings.map(({ key }) => key)
  assert.deepEqual(list.settings.map(({ key }) => key).filter(key => !inRoom.includes(key)), ['strengths-renew'])
  assert.deepEqual(list.settings.filter(({ key }) => inRoom.includes(key)).map(Object.keys), (await room()).settings.map(Object.keys))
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
  for (const key of ['web-port', 'hyper-port']) await assert.rejects(saveRoom({ key, value: '4700' }), refused(409, 'lobby-only'))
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
  for (const value of [true, null]) await assert.rejects(saveRoom({ key: 'coord-push', value }), refused(409, 'confirm', /published to the remote/))
  assert.deepEqual([await file(), await global('server')], [text, null])
  assert.equal(rowOf(await saveRoom({ key: 'push', value: true, confirmed: true }), 'push').value, true)
  assert.equal(rowOf(await saveRoom({ key: 'permission-mode', value: null, confirmed: true }), 'permission-mode').value, 'bypass')
})

test('a value for every project is saved in the settings of the server alone, whose sessions get it from there', async t => {
  const { saveEvery, every, global, invoked } = await setup(t, { users: true })
  assert.equal(rowOf(await saveEvery({ key: 'ab-mode', value: 'speed' }), 'ab-mode').value, 'speed')
  assert.equal(rowOf(await saveEvery({ key: 'publish-preview-port', value: '8080' }), 'publish-preview-port').value, '8080')
  assert.match(await global('server'), /- ab-mode: speed[^]*- hyper-preview-port: 8080/)
  assert.deepEqual([await global('project'), invoked], [null, []])
  await assert.rejects(saveEvery({ key: 'web-port', value: SETTINGS['host-dev-port'].default }), refused(400, 'value', /^host-dev-port and web-port must differ/))
  assert.equal(rowOf(await saveEvery({ key: 'ab-mode', value: null }), 'ab-mode').value, 'balanced')
  assert.equal(rowOf(await every(), 'publish-preview-port').value, '8080')
  // A page of an earlier build sends the former key.
  assert.equal(rowOf(await saveEvery({ key: 'hyper-preview-port', value: '8081' }), 'publish-preview-port').value, '8081')
})

test('a project file that cannot be written is told and changes nothing', async t => {
  const { saveRoom, room, failing } = await setup(t, { users: true, project: ['- ab-mode: speed'] })
  failing.now = true
  await assert.rejects(saveRoom({ key: 'ab-mode', value: 'tokens' }), refused(424, 'failed', /disk full$/))
  failing.now = false
  assert.equal(rowOf(await room(), 'ab-mode').value, 'speed')
})

test('a public name is turned off through its connection, and a name is connected there only', async t => {
  const off = [], answers = { externalHost: { host: '-' }, domain: { base: '-' } }
  const services = Object.fromEntries(Object.keys(answers).map(name => [name, { turnOff: async () => { off.push(name); return answers[name] } }]))
  const { saveEvery, global } = await setup(t, { services, global: ['- hyper-external-host: remote.example.com', '- hyper-preview-base: preview.example.com'] })
  const text = await global('server')
  for (const key of ['publish-external-hostname', 'publish-preview-base', 'hyper-external-host']) await assert.rejects(saveEvery({ key, value: 'other.example.com' }), refused(409, 'sheet', /Connect this name/))
  assert.deepEqual(off, [])
  await saveEvery({ key: 'publish-external-hostname', value: '-' })
  await saveEvery({ key: 'publish-preview-base', value: null })
  assert.deepEqual([off, await global('server')], [['externalHost', 'domain'], text], 'the connection writes the setting')
  answers.externalHost = { host: 'remote.example.com' }
  await assert.rejects(saveEvery({ key: 'publish-external-hostname', value: '-' }), refused(424, 'failed', /still connected/))
})

test('a key held by the legacy cfg of STATE goes back to the value for every project', async t => {
  const { saveRoom, putState, state, room } = await setup(t, { project: ['- observe: true'], global: ['- land: trunk', '- plan: -'] })
  await putState('# STATE\n\n## cfg\n- level: mid\n- push: main\n- plan: planning\n')
  assert.equal(rowOf(await room(), 'land').own, true)
  const list = await saveRoom({ key: 'land', value: null, confirmed: true })
  assert.deepEqual(['land', 'push', 'plan', 'observe'].map(key => [rowOf(list, key).value, rowOf(list, key).own]), [['trunk', false], [true, true], ['planning', true], [true, true]])
  assert.equal(await state(), '# STATE\n\n## cfg\n- level: mid\n')
  assert.deepEqual([rowOf(await saveRoom({ key: 'plan', value: null }), 'plan').value, rowOf(await saveRoom({ key: 'push', value: null, confirmed: true }), 'push').value], ['-', false])
})

test('saves that arrive together are all kept', async t => {
  const { saveRoom, room } = await setup(t)
  const wanted = { observe: true, 'auto-call': false, 'yammy-hours': '3', plan: 'main', 'yammy-level': 'design' }
  await Promise.all(Object.entries(wanted).map(([key, value]) => saveRoom({ key, value })))
  const list = await room()
  for (const [key, value] of Object.entries(wanted)) assert.equal(rowOf(list, key).value, value, key)
})

test('the agent tool update is a switch of the lobby, saved as on or off for every project only', async t => {
  const { room, saveRoom, saveEvery, every, global } = await setup(t, { users: true })
  const row = async list => { const { kind, values, value, inherited, lobbyOnly } = rowOf(await list, 'host-tools-update'); return [kind, values, value, inherited, lobbyOnly] }
  assert.deepEqual(await row(every()), ['switch', null, true, true, false])
  assert.deepEqual(await row(saveEvery({ key: 'host-tools-update', value: false })), ['switch', null, false, true, false])
  assert.match(await global('server'), /- hyper-tools-update: off/)
  assert.equal(await global('project'), null)
  assert.deepEqual(await row(room()), ['switch', null, false, false, true])
  await assert.rejects(saveRoom({ key: 'host-tools-update', value: true }), refused(409, 'lobby-only'))
  await assert.rejects(saveEvery({ key: 'host-tools-update', value: 'sometimes' }), refused(400, 'value'))
  assert.deepEqual(await row(saveEvery({ key: 'host-tools-update', value: true })), ['switch', null, true, true, false])
  assert.match(await global('server'), /- hyper-tools-update: on/)
})

test('a key of the machine alone is saved and removed in the settings for every project', async t => {
  const { saveEvery, saveRoom, global } = await setup(t, { global: ['- ab-mode: speed'] })
  const off = rowOf(await saveEvery({ key: 'strengths-renew', value: false }), 'strengths-renew')
  assert.deepEqual([off.kind, off.value, off.own, off.inherited], ['switch', false, true, true])
  assert.match(await global('server'), /- strengths-renew: false/)
  await assert.rejects(saveEvery({ key: 'strengths-renew', value: 'maybe' }), refused(400, 'value', /true\|false/))
  await assert.rejects(saveRoom({ key: 'strengths-renew', value: true }), refused(400, 'value'))
  const back = rowOf(await saveEvery({ key: 'strengths-renew', value: null }), 'strengths-renew')
  assert.deepEqual([back.value, back.own], [true, false])
})

test('the interval of Yammy is named buttons with a field, and off alone needs no yes', async t => {
  const { room } = await setup(t, { project: ['- yammy-interval: 2d'] })
  const list = await room()
  const { kind, values, field, quiet, value } = rowOf(list, 'yammy-interval')
  assert.deepEqual({ kind, values, field, quiet, value }, { kind: 'choice', values: ['off', '6h', '12h', '1d', '3d', '7d'], field: true, quiet: 'off', value: '2d' })
  assert.deepEqual(list.settings.filter(row => row.field || row.quiet).map(({ key }) => key), ['yammy-interval'])
})

test('an interval of Yammy waits for a yes by the value in effect after the change', async t => {
  const { saveRoom, saveEvery, global } = await setup(t, { project: ['- yammy-interval: off'], global: ['- yammy-interval: 1d'] })
  await assert.rejects(saveRoom({ key: 'yammy-interval', value: '6h' }), refused(409, 'confirm', /provider quota/))
  // Removing the project's off uncovers the value for every project.
  await assert.rejects(saveRoom({ key: 'yammy-interval', value: null }), refused(409, 'confirm'))
  await assert.rejects(saveRoom({ key: 'yammy-interval', value: '3w', confirmed: true }), refused(400, 'value', /d\(일\)/))
  assert.equal(rowOf(await saveRoom({ key: 'yammy-interval', value: null, confirmed: true }), 'yammy-interval').value, '1d')
  assert.equal(rowOf(await saveRoom({ key: 'yammy-interval', value: 'off' }), 'yammy-interval').value, 'off')
  await assert.rejects(saveEvery({ key: 'yammy-interval', value: '3d' }), refused(409, 'confirm'))
  assert.equal(rowOf(await saveEvery({ key: 'yammy-interval', value: null }), 'yammy-interval').value, 'off')
  assert.doesNotMatch(await global('server'), /yammy-interval/)
})
