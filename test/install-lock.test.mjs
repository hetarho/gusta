import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { installLock } from '../src/install-lock.mjs'
import { globalSettingsFile } from '../src/settings.mjs'

async function folder(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'gusta install lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return path.join(root, 'gusta', 'install.lock')
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
// A lock that waits when it should not would hang the whole run: fail instead.
const within = (ms, promise) => Promise.race([promise,
  new Promise((resolve, reject) => setTimeout(reject, ms, new Error('still waiting after ' + ms + 'ms')).unref())])
// Waits for a state instead of assuming how long the lock takes to reach it.
async function until(ms, reached) {
  for (const end = Date.now() + ms; !await reached();) {
    if (Date.now() > end) throw new Error('not reached after ' + ms + 'ms')
    await pause(2)
  }
}
const ended = () => spawnSync(process.execPath, ['-e', '']).pid
const turn = (dir, number, pid, text = JSON.stringify({ pid, id: 'another installer' })) => writeFile(path.join(dir, String(number)), text)
const aged = (dir, number, ms) => utimes(path.join(dir, String(number)), new Date(Date.now() - ms), new Date(Date.now() - ms))
const turns = async dir => (await readdir(dir)).sort().join()
// Installers that count how many of them run at once.
function installers(dir, options) {
  const seen = { running: 0, most: 0 }
  const install = (hold, body = () => {}) => installLock(async () => {
    seen.most = Math.max(seen.most, ++seen.running)
    try { await pause(hold); return await body() } finally { seen.running-- }
  }, { dir, pause: 1, ...options })
  return { seen, install }
}

test('installers on one machine run one at a time and leave no turn behind', async t => {
  const dir = await folder(t)
  const { seen, install } = installers(dir)
  const mine = async () => {
    const [first] = (await readdir(dir)).map(Number).sort((a, b) => a - b)
    assert.equal(JSON.parse(await readFile(path.join(dir, String(first)), 'utf8')).pid, process.pid)
  }
  const results = await within(5000, Promise.allSettled([install(15, async () => { await mine(); return 'first' }),
    install(15, () => { throw new Error('npm failed') }), install(15, () => 'third'), install(15, () => 'fourth')]))
  assert.deepEqual(results.map(result => result.value ?? result.reason.message).sort(), ['first', 'fourth', 'npm failed', 'third'])
  assert.equal(seen.most, 1)
  assert.deepEqual(await readdir(dir), [])
})

test('installers that meet abandoned turns together still run one at a time', async t => {
  const dir = await folder(t)
  await mkdir(dir, { recursive: true })
  const gone = ended()
  for (let round = 0; round < 40; round++) {
    await turn(dir, 1, gone)
    await turn(dir, 3, gone)
    // Installers that keep giving up their numbers for each other's climb far past the few they need.
    let highest = 0
    const list = async folder => {
      const names = await readdir(folder)
      highest = Math.max(highest, ...names.map(Number))
      return names
    }
    const { seen, install } = installers(dir, { list })
    await within(5000, Promise.all(Array.from({ length: 6 }, () => install(1))))
    assert.equal(seen.most, 1, 'round ' + round)
    assert.ok(highest < 100, 'round ' + round + ' reached turn ' + highest)
    assert.deepEqual(await readdir(dir), [], 'round ' + round)
  }
})

test('an installer that numbered itself from a listing gone stale takes a new turn behind the running one', async t => {
  const dir = await folder(t)
  await mkdir(dir, { recursive: true })
  // Another process listed the folder before turn 5 existed and creates its file only now.
  await turn(dir, 5, process.pid)
  let stale = true
  const list = async folder => { if (!stale) return readdir(folder); stale = false; return [] }
  let entered = false
  const waiting = installLock(async () => { entered = true }, { dir, pause: 1, list })
  await until(2000, async () => await turns(dir) === '5,6')
  await pause(20)
  assert.equal(entered, false)
  assert.equal(await turns(dir), '5,6')
  await rm(path.join(dir, '5'))
  await within(2000, waiting)
  assert.equal(entered, true)
})

test('a turn whose installer ended or that is older than the limit is abandoned, a live one is waited for', async t => {
  const dir = await folder(t)
  await mkdir(dir, { recursive: true })
  await turn(dir, 1, ended())
  assert.equal(await within(2000, installLock(async () => 'after ended', { dir, pause: 1 })), 'after ended')
  // A live pid proves nothing about an old turn: the installer's number may be another program's now.
  await turn(dir, 1, process.pid)
  await aged(dir, 1, 60_000)
  assert.equal(await within(2000, installLock(async () => 'after old', { dir, pause: 1, abandoned: 30_000 })), 'after old')
  // A turn exists a moment before its installer writes who it is. One left unwritten was stopped in between.
  for (const text of ['', 'unreadable', '{}']) {
    await turn(dir, 1, 0, text)
    await aged(dir, 1, 20_000)
    assert.equal(await within(2000, installLock(async () => 'after unwritten', { dir, pause: 1 })), 'after unwritten')
  }
  // A written turn of a live installer is an installer at work, and so is one created just now.
  for (const [text, age] of [[JSON.stringify({ pid: process.pid }), 20_000], ['', 0]]) {
    await turn(dir, 1, 0, text)
    await aged(dir, 1, age)
    let entered = false
    const waiting = installLock(async () => { entered = true }, { dir, pause: 1 })
    await pause(40)
    assert.equal(entered, false)
    await rm(path.join(dir, '1'))
    await within(2000, waiting)
    assert.equal(entered, true)
  }
  assert.deepEqual(await readdir(dir), [])
})

test('waiting does not age a turn, and an installer leaves a turn that replaced its own', async t => {
  const dir = await folder(t)
  // The last of five waits longer than the limit. Its turn must still count when it is reached.
  const { seen, install } = installers(dir, { abandoned: 1000 })
  await within(10_000, Promise.all(Array.from({ length: 5 }, () => install(300))))
  assert.equal(seen.most, 1)
  const theirs = JSON.stringify({ pid: process.pid, id: 'took the number after ours was abandoned' })
  await installLock(async () => writeFile(path.join(dir, (await readdir(dir))[0]), theirs), { dir, pause: 1 })
  assert.deepEqual(await Promise.all((await readdir(dir)).map(name => readFile(path.join(dir, name), 'utf8'))), [theirs])
})

test('an installer whose turn is gone or another installer\'s by now takes a new turn', async t => {
  const dir = await folder(t)
  await mkdir(dir, { recursive: true })
  await turn(dir, 1, process.pid)
  let entered = false
  const waiting = installLock(async () => { entered = true }, { dir, pause: 1 })
  await until(2000, async () => await turns(dir) === '1,2')
  // Judged abandoned while this process was stopped: the number is free again.
  await rm(path.join(dir, '2'))
  await until(2000, async () => await turns(dir) === '1,2')
  // Or the number was taken by an installer that came after.
  const theirs = JSON.stringify({ pid: process.pid, id: 'took the number after ours was abandoned' })
  await writeFile(path.join(dir, '2'), theirs)
  await until(2000, async () => await turns(dir) === '1,2,3')
  await rm(path.join(dir, '1'))
  await pause(20)
  assert.equal(entered, false)
  assert.equal(await readFile(path.join(dir, '2'), 'utf8'), theirs)
  await rm(path.join(dir, '2'))
  await within(2000, waiting)
  assert.equal(entered, true)
  assert.deepEqual(await readdir(dir), [])
})

test('an installer that fails while taking or waiting for its turn installs anyway and leaves no turn behind', async t => {
  const dir = await folder(t)
  // The second listing follows the creation of its turn, the third is the first one of its wait.
  for (const failing of [2, 3]) {
    let calls = 0
    const list = async folder => {
      if (++calls === failing) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' })
      return readdir(folder)
    }
    assert.equal(await within(2000, installLock(async () => 'installed', { dir, pause: 1, list })), 'installed')
    assert.equal(calls, failing)
    assert.deepEqual(await readdir(dir), [], 'listing ' + failing)
  }
})

test('a folder that cannot hold the lock does not block the install', { skip: process.platform === 'win32' }, async t => {
  const dir = await folder(t)
  await mkdir(path.dirname(dir), { recursive: true })
  await writeFile(path.join(path.dirname(dir), 'a file'), '')
  assert.equal(await within(2000, installLock(async () => 'installed', { dir: path.join(path.dirname(dir), 'a file', 'install.lock') })), 'installed')
  await symlink(path.join(path.dirname(dir), 'nowhere'), dir)
  assert.equal(await within(2000, installLock(async () => 'installed', { dir })), 'installed')
})

test('the lock is kept beside the global settings', async t => {
  const dir = await folder(t)
  const prior = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.dirname(path.dirname(dir))
  t.after(() => { if (prior === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prior })
  assert.equal(path.dirname(globalSettingsFile()), path.dirname(dir))
  assert.equal(await installLock(async () => (await readdir(dir)).length), 1)
  assert.deepEqual(await readdir(dir), [])
})
