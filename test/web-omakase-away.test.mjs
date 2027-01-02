// Put away deletes the omakase project on the server (ARCH-74, WEB-70): a real repository, record, project list and
// conversation list in temporary folders. The eraser of the core, the rooms and the hosted product are stand-ins, except
// where the worktrees of the kept versions are the matter.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { conversationFolder, conversationStores, projectKey } from '../src/conversations.mjs'
import { eraseOmakase } from '../src/omakase-erase.mjs'
import { changeOmakase } from '../src/omakase.mjs'
import { registerProject } from '../src/project-registry.mjs'
import { create as createLive } from '../src/publish-live.mjs'
import { createLiveStore } from '../src/publish-live-store.mjs'
import { projectId, webStateDir } from '../src/web-contract.mjs'
import * as conversationsModule from '../src/web-conversations.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { create } from '../src/web-omakase.mjs'
import * as projectsModule from '../src/web-projects.mjs'
import { worktreeHome } from '../src/work-runtime.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { plannedOmakase } from './helpers/omakase-record.mjs'

// `erase`: what stands in for the eraser, called with the real one. `remove`: what the removal of the hosted product answers.
// `values`: the saved values of the product, each with its value, also a secret one. `language`: the recorded one.
async function setup(t, { erase = (real, ...args) => real(...args), remove = async () => ({ ok: true }), values = [], language = 'en' } = {}) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-away-'))), folders = path.join(base, 'root'), root = path.join(folders, 'omakase-abc123')
  const saved = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(key => [key, process.env[key]])
  Object.assign(process.env, { XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, 'config') })
  mkdirSync(root, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'])
  await registerProject({ targetRoot: root, exact: true, mark: false, kitless: true })
  const id = projectId(root), place = `room:${id}`, runtime = path.join(root, '.git/gusta/v1'), env = { HOME: base, XDG_STATE_HOME: path.join(base, 'state') }
  await plannedOmakase(runtime, Date.now, { features: 1, language, approved: false })
  const journal = createJournal({ dir: path.join(webStateDir(env), 'events') }), erased = [], removed = [], services = {}
  // The eraser as the server would call it, on this folder alone.
  const real = (target, options) => eraseOmakase(target, options, { home: base, profiles: () => [], conversations: conversationFolder(), processes: async () => [] })
  const context = { root: folders, journal, settings: {}, clock: Date.now, services, env,
    deps: { projectAccess: async () => null, shareUsage: async () => {}, eraseOmakase: (...args) => { erased.push(args); return erase(real, ...args) } } }
  services.projects = projectsModule.create(context)
  services.live = {
    // As in the real service: a device is told no secret value, and the server itself can read it.
    values: () => values.map(({ value, ...told }) => told.open ? { ...told, value } : told),
    chosenData: () => {
      const saved = values.find(entry => entry.name === 'DATA_DIR' && entry.saved)
      return saved && path.isAbsolute(saved.value) ? { path: saved.value, open: saved.open } : null
    },
    remove: async (project, options) => { removed.push({ project, ...options, listed: (await services.projects.list()).length }); return remove() },
  }
  services.rooms = { close: async () => services.conversations.forget(place), flag: async () => {}, omakaseChanged: async () => {}, markExternal() {} }
  services.conversations = conversationsModule.create(context)
  const { id: conversation } = await services.conversations.create(place)
  const consents = path.join(webStateDir(env), 'omakase-consents.json'), pending = path.join(webStateDir(env), 'omakase-erasures.json')
  writeFileSync(consents, JSON.stringify({ [id]: { conversation, consent: null } }))
  // The store of the room's conversations and a picture of a look, as the server keeps them.
  const key = await projectKey(root), [store] = conversationStores(key, conversationFolder()), pictures = path.join(webStateDir(env), 'omakase-looks', id)
  for (const folder of [store, pictures]) { mkdirSync(folder, { recursive: true }); writeFileSync(path.join(folder, 'one'), '') }
  const running = []
  const start = async () => { const service = await create(context); services.omakase = service; running.push(service); return service }
  await start()
  t.after(async () => {
    for (const service of running) await service.dispose()
    await services.conversations.dispose()
    for (const [name, value] of saved) value === undefined ? delete process.env[name] : process.env[name] = value
    rmSync(base, { recursive: true, force: true })
  })
  const entries = () => { try { return Object.values(JSON.parse(readFileSync(pending, 'utf8'))) } catch (error) { if (error.code === 'ENOENT') return []; throw error } }
  const until = async found => {
    for (let n = 0; !await found(); n++) {
      assert.ok(n < 500, 'it never happened')
      await delay(10)
    }
  }
  return { id, place, root, folders, services, erased, removed, pending, store, pictures, conversation, start, entries, until,
    notices: () => journal.since(0, ['lobby']).filter(event => event.kind === 'notice').map(({ data }) => data),
    places: () => JSON.parse(readFileSync(path.join(webStateDir(env), 'conversations.json'), 'utf8')).places,
    away: () => services.omakase.away(id, { yes: true }),
    // Waits until the deletion has ended.
    done: () => until(() => !entries().length),
  }
}
// An eraser that does not answer until `open` is called.
function held() {
  let open
  const opened = new Promise(resolve => { open = resolve })
  return { open, erase: async (real, ...args) => { await opened; return real(...args) } }
}
const partly = (...paths) => ({ ok: true, emptied: false, removed: [], skipped: [], left: paths.map(file => ({ path: file, code: 'EACCES', reason: 'denied' })) })

test('a yes stops the product, takes the project off the list and answers, and then deletes all of it without a notice', async t => {
  const gate = held(), room = await setup(t, { erase: gate.erase })
  assert.equal((await room.away()).state, 'away')
  assert.deepEqual([room.removed, await room.services.projects.list()], [[{ project: room.id, dataGoes: true, listed: 1 }], []])
  // While the deletion runs the server keeps what it needs to go on.
  const [entry] = room.entries(), info = statSync(room.root, { bigint: true })
  assert.deepEqual(entry, { root: room.root, parent: room.folders, dev: String(info.dev), ino: String(info.ino), name: 'Tea Timer', key: await projectKey(room.root), language: 'en' })
  assert.equal(statSync(room.pending).mode & 0o777, 0o600)
  assert.deepEqual([existsSync(room.root), existsSync(room.store), existsSync(room.pictures)], [true, true, true])
  gate.open()
  await room.done()
  assert.deepEqual([existsSync(room.root), existsSync(room.store), existsSync(room.pictures), room.places()[room.place], room.notices()], [false, false, false, undefined, []])
})

test('nothing is deleted when the product or the project was not removed', async t => {
  await t.test('the product', async t => {
    const room = await setup(t, { remove: async () => ({ ok: false, reason: 'The unit was not stopped.' }) })
    await room.away()
    await room.done()
    assert.deepEqual([room.erased, existsSync(room.root), existsSync(room.store), existsSync(room.pictures)], [[], true, true, true])
    const [notice, ...others] = room.notices()
    assert.deepEqual([notice.project, notice.links, notice.conversation, others], [null, {}, undefined, []])
    for (const part of ['"Tea Timer"', room.root, 'nothing was deleted', 'The unit was not stopped.']) assert.ok(notice.summary.includes(part), part)
  })
  await t.test('the project', async t => {
    const room = await setup(t)
    room.services.rooms.close = async () => { throw new Error('busy') }
    await assert.rejects(room.away(), error => error.data.reason === 'failed')
    assert.deepEqual([room.entries(), room.erased, existsSync(room.root), room.notices()], [[], [], true, []])
  })
})

test('the eraser is called again while it leaves less, and what stays is one notice in the recorded language', async t => {
  let calls = 0
  const room = await setup(t, { language: 'ko', values: [{ name: 'DATA_DIR', saved: true, open: true, value: '/var/tea' }],
    erase: async () => ++calls === 1 ? partly('/one', '/two') : partly('/one') })
  await room.away()
  await room.done()
  // Two entries, then one, and no less after that.
  assert.equal(calls, 3)
  const [notice, ...others] = room.notices()
  assert.deepEqual(others, [])
  for (const part of ['"Tea Timer"', room.root, '/one: 지울 권한이 없습니다.', '/var/tea: 제품의 DATA_DIR로 직접 지정한 곳이라 남겨 둡니다.']) assert.ok(notice.summary.includes(part), part)
})

test('a DATA_DIR saved as a secret is told without its value', async t => {
  await t.test('outside the folder', async t => {
    const room = await setup(t, { values: [{ name: 'DATA_DIR', saved: true, open: false, value: '/var/hidden-tea' }] })
    await room.away()
    await room.done()
    assert.equal(existsSync(room.root), false)
    assert.match(room.notices()[0].summary, /DATA_DIR: The folder that your secret DATA_DIR names stays\./)
    assert.doesNotMatch(room.notices()[0].summary, /hidden-tea/)
  })
  await t.test('in what the eraser could not delete', async t => {
    const value = '/var/hidden-tea'
    const room = await setup(t, { values: [{ name: 'DATA_DIR', saved: true, open: false, value }],
      erase: async () => ({ ...partly(`${value}/open`), left: [{ path: `${value}/open`, code: 'EACCES', reason: 'denied' }] }) })
    await room.away()
    await room.done()
    assert.match(room.notices()[0].summary, /DATA_DIR\/open: There is no right to delete it\./)
    assert.doesNotMatch(room.notices()[0].summary, /hidden-tea/)
  })
  await t.test('relative, which goes with the folder', async t => {
    const room = await setup(t, { values: [{ name: 'DATA_DIR', saved: true, open: false, value: 'data' }] })
    await room.away()
    await room.done()
    assert.deepEqual([existsSync(room.root), room.notices()], [false, []])
  })
})

test('a relative DATA_DIR goes with the folder', async t => {
  const room = await setup(t, { values: [{ name: 'DATA_DIR', saved: true, open: true, value: 'data' }] })
  await room.away()
  await room.done()
  assert.deepEqual(room.notices(), [])
})

for (const open of [true, false]) {
  test(`${open ? 'an open' : 'a secret'} DATA_DIR that the owner saved inside the folder stays, also when the server stops before the entry goes`, async t => {
    const never = new Promise(() => {}), values = []
    let first = true, ended = false
    // The eraser ends, and the server stops before it has its answer.
    const room = await setup(t, { values, erase: async (real, ...args) => {
      if (!first) return real(...args)
      first = false
      await real(...args)
      ended = true
      return never
    } })
    const data = path.join(room.root, 'stored/hidden')
    mkdirSync(data, { recursive: true })
    writeFileSync(path.join(data, 'mine'), '')
    writeFileSync(path.join(room.root, 'stored/made'), '')
    values.push({ name: 'DATA_DIR', saved: true, open, value: data })
    await room.away()
    await room.until(() => ended)
    await room.services.omakase.dispose()
    await (await room.start()).resume()
    await room.done()
    assert.deepEqual([path.join(data, 'mine'), path.join(room.root, '.git'), path.join(room.root, 'stored/made'), room.store].map(existsSync), [true, false, false, false])
    const [notice, ...others] = room.notices()
    assert.deepEqual(others, [])
    if (open) assert.ok(notice.summary.includes(`${data}: You chose this DATA_DIR for the product, so it stays.`), notice.summary)
    else {
      assert.ok(notice.summary.includes('DATA_DIR: The folder that your secret DATA_DIR names stays.'), notice.summary)
      assert.ok(!notice.summary.includes(data), notice.summary)
    }
  })
}

test('no deletion begins while a turn of the room still ends', async t => {
  const room = await setup(t)
  let end
  const turn = new Promise(resolve => { end = resolve })
  room.services.rooms.ended = id => id === room.id ? turn : assert.fail('another room')
  await room.away()
  await delay(100)
  assert.deepEqual([room.erased, existsSync(room.root), existsSync(room.store)], [[], true, true])
  end()
  await room.done()
  assert.deepEqual([existsSync(room.root), existsSync(room.store)], [false, false])
})

test('a call that ran out of time counts as progress once', async t => {
  await t.test('once', async t => {
    let calls = 0
    const room = await setup(t, { erase: async (real, ...args) => { if (++calls === 1) throw new Error('timed out'); return real(...args) } })
    await room.away()
    await room.done()
    assert.deepEqual([calls, existsSync(room.root), room.notices()], [2, false, []])
  })
  await t.test('twice', async t => {
    const room = await setup(t, { erase: async () => { throw new Error('timed out') } })
    await room.away()
    await room.done()
    assert.deepEqual([room.erased.length, existsSync(room.root), existsSync(room.store), room.notices().length], [2, true, true, 1])
  })
})

test('a server that stops in between goes on after its next start, as often as it was cut', async t => {
  let cuts = 2
  const never = new Promise(() => {})
  const room = await setup(t, { erase: async (real, ...args) => cuts-- > 0 ? never : real(...args) })
  await room.away()
  await room.until(() => room.erased.length === 1)
  await room.services.omakase.dispose()
  for (const calls of [2, 3]) {
    const service = await room.start()
    await service.resume()
    await room.until(() => room.erased.length === calls)
    if (calls === 2) await service.dispose()
  }
  await room.done()
  assert.deepEqual([existsSync(room.root), existsSync(room.store), room.notices()], [false, false, []])
})

test('a start drops the entry of a project that is still listed, and deletes nothing in a folder that another one took', async t => {
  const never = new Promise(() => {})
  const cut = async t => {
    let first = true
    const room = await setup(t, { erase: async (real, ...args) => { if (!first) return real(...args); first = false; return never } })
    await room.away()
    await room.until(() => room.erased.length === 1)
    await room.services.omakase.dispose()
    return room
  }
  await t.test('listed', async t => {
    const room = await cut(t)
    await registerProject({ targetRoot: room.root, exact: true, mark: false, kitless: true })
    await (await room.start()).resume()
    await room.done()
    assert.deepEqual([room.erased.length, existsSync(room.root), existsSync(room.store), room.notices()], [1, true, true, []])
  })
  await t.test('taken', async t => {
    const room = await cut(t)
    renameSync(room.root, `${room.root}-old`)
    mkdirSync(room.root)
    writeFileSync(path.join(room.root, 'mine'), '')
    await (await room.start()).resume()
    await room.done()
    assert.equal(existsSync(path.join(room.root, 'mine')), true)
    assert.match(room.notices()[0].summary, /Another folder is at this path now/)
  })
})

test('a folder that was emptied before the stop is removed without a notice', async t => {
  // The eraser had deleted all but the folder itself, and the server stopped: the next call finds no record in it.
  const room = await setup(t, { erase: async (real, root) => {
    rmSync(path.join(root, '.git'), { recursive: true })
    return { ok: false, code: 'no-record', reason: 'no record', left: [] }
  } })
  await room.away()
  await room.done()
  assert.deepEqual([existsSync(room.root), existsSync(room.store), room.notices()], [false, false, []])
})

test('removing an ordinary project, or one the owner took over, deletes nothing', async t => {
  await t.test('taken over', async t => {
    const room = await setup(t)
    await changeOmakase(path.join(room.root, '.git/gusta/v1'), 'take')
    await assert.rejects(room.away(), error => error.data.reason === 'failed')
    await room.services.projects.remove(room.id)
    assert.deepEqual([room.erased, room.entries(), existsSync(room.root), existsSync(room.store), Boolean(room.places()[room.place]), room.removed[0].dataGoes], [[], [], true, true, true, false])
  })
  await t.test('removed', async t => {
    const room = await setup(t)
    await room.services.projects.remove(room.id)
    assert.deepEqual([room.erased, room.entries(), existsSync(room.root), existsSync(room.store), room.removed[0].dataGoes], [[], [], true, true, false])
  })
})

// The real service of the hosted product in place of the stand-in, with one kept version whose worktree Git made. Its
// units are stand-ins.
async function hosted(t, room) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gusta-omakase-live-'))
  const git = (...args) => execFileSync('git', ['-C', room.root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' })
  writeFileSync(path.join(room.root, 'app.js'), '')
  git('add', 'app.js')
  git('commit', '-q', '-m', 'product')
  const home = worktreeHome(await inspectWorkspace({ targetRoot: room.root })), tree = path.join(home, 'live-v1')
  git('worktree', 'add', '-q', '--detach', tree, 'HEAD')
  const store = createLiveStore({ deps: { dir } })
  const as = ([command, ...args]) => new Promise(resolve => {
    execFile(command, args, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
  })
  const live = await createLive({ env: { XDG_STATE_HOME: dir, HOME: dir }, settings: {}, services: room.services, clock: Date.now, journal: { append() {} },
    deps: { projectAccess: async () => ({ as }), live: { store, every: () => () => {},
      units: { list: async () => ({ ok: true, units: [] }), stop: async () => ({ ok: true }) } } } })
  t.after(async () => {
    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const commit = git('rev-parse', 'HEAD').trim()
  store.write(room.id, { ...store.read(room.id), versions: [{ id: 'v1', commit, worktree: tree, port: 4700, serve: 'npm start' }], published: 'v1' })
  room.services.live = live
  return { home, tree, store }
}

for (const open of [true, false]) {
  test(`${open ? 'an open' : 'a secret'} DATA_DIR inside the worktree of a kept version stays with its content`, async t => {
    const room = await setup(t), { tree, store } = await hosted(t, room), data = path.join(tree, 'stored/data')
    mkdirSync(data, { recursive: true })
    writeFileSync(path.join(data, 'mine'), 'kept')
    store.setValue(room.id, 'DATA_DIR', data, open)
    await room.away()
    await room.done()
    assert.equal(readFileSync(path.join(data, 'mine'), 'utf8'), 'kept')
    assert.deepEqual([path.join(tree, 'app.js'), room.root].map(existsSync), [false, false])
    const [notice, ...others] = room.notices()
    assert.deepEqual(others, [])
    if (open) assert.ok(notice.summary.includes(`${data}: You chose this DATA_DIR for the product, so it stays.`), notice.summary)
    else {
      assert.ok(notice.summary.includes('DATA_DIR: The folder that your secret DATA_DIR names stays.'), notice.summary)
      assert.ok(!notice.summary.includes(data), notice.summary)
    }
  })
}

test('without a DATA_DIR of the owner\'s own no worktree of a kept version is left behind', async t => {
  const room = await setup(t), { home, tree } = await hosted(t, room)
  await room.away()
  await room.done()
  assert.deepEqual([tree, home, room.root].map(existsSync), [false, false, false])
  assert.deepEqual(room.notices(), [])
})

test('removing an ordinary project removes the worktrees of its kept versions', async t => {
  const room = await setup(t), { tree } = await hosted(t, room)
  // Nothing is answered when all of the product was removed.
  assert.equal(await room.services.projects.remove(room.id), undefined)
  assert.deepEqual([tree, room.root].map(existsSync), [false, true])
  assert.ok(!execFileSync('git', ['-C', room.root, 'worktree', 'list'], { encoding: 'utf8' }).includes('live-v1'))
})

test('an external session puts nothing away', async t => {
  const room = await setup(t)
  await assert.rejects(room.services.omakase.away(room.id, { yes: true }, { external: true }), error => error.data.reason === 'trusted')
  assert.deepEqual([room.erased, room.entries(), existsSync(room.root)], [[], [], true])
})
