import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CONTRACT, SERVICES } from '../src/web-contract.mjs'
import { create, readReleaseTexts, releaseView, routes } from '../src/web-releases.mjs'
import { formatReleases } from '../src/release-doc.mjs'
import { git } from './helpers/vibe-fixture.mjs'

const entry = (task, text) => ({ task, text })
const release = (name, date, ...entries) => ({ name, date, entries })
const record = (waiting, releases) => formatReleases({ waiting, releases })

// A project whose land branch is ahead of its release branch. Returns the commit of every release.
async function project(t, { releases = 3 } = {}) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-releases-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'project')
  await mkdir(path.join(root, 'spec'), { recursive: true })
  await git(root, 'init', '-q', '-b', 'shipped')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) await git(root, 'config', key, value)
  const commit = async (file, text, message) => {
    await writeFile(path.join(root, file), text)
    await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', message)
    return git(root, 'rev-parse', 'HEAD')
  }
  await commit('spec/SETTINGS.md', '# SETTINGS\n- land: landing\n- deploy: shipped\n', 'settings')
  const held = [], commits = {}
  for (let index = 1; index <= releases; index += 1) {
    held.unshift(release(`1.${index}.0`, `26010${index}`, entry(`T00${index}`, `change ${index}`)))
    commits[`1.${index}.0`] = await commit('spec/RELEASES.md', record([], held), `release ${index}`)
  }
  await git(root, 'checkout', '-q', '-b', 'landing')
  if (releases) await commit('spec/RELEASES.md', record([entry('T010', 'waits first'), entry(null, 'waits without a task')], held), 'landed')
  return { root, commits, commit }
}

function setup({ root = '/srv/a', published = null, projectAccess = async () => null, ...deps } = {}) {
  const liveStore = { read: project => ({ versions: published && project === 'a' ? [{ id: 'old', commit: 'stale' }, { id: 'now', commit: published, publishedAt: '2026-01-05T03:00:00.000Z' }] : [], published: published ? 'now' : null }) }
  const context = { env: {}, services: { projects: { find: async id => id === 'a' ? { id, name: 'app', root } : undefined } }, deps: { liveStore, projectAccess, ...deps } }
  const [route] = routes(context, create(context))
  assert.deepEqual([route.method, route.path], ['GET', CONTRACT.routes.roomReleases.path])
  return { get: (id, before) => route.handler({ params: { id }, query: new URLSearchParams(before === undefined ? {} : { before }) }) }
}

test('the answer holds the newest release, what waits on the land branch and the releases of the release branch in pages, without a branch or a commit', async t => {
  const { root, commits } = await project(t)
  // What the checkout shows is not read: the committed record is.
  await writeFile(path.join(root, 'spec/RELEASES.md'), record([entry('T099', 'only in the working tree')], []))
  const { get } = setup({ root, pageSize: 2 })
  const first = await get('a')
  assert.deepEqual(first, {
    record: true, newest: { name: '1.3.0', date: '260103' }, published: null, publishedAt: null,
    waiting: [entry('T010', 'waits first'), entry(null, 'waits without a task')],
    releases: [release('1.3.0', '260103', entry('T003', 'change 3')), release('1.2.0', '260102', entry('T002', 'change 2'))],
    next: '1.2.0',
  })
  const second = await get('a', first.next)
  assert.deepEqual([second.releases, second.next], [[release('1.1.0', '260101', entry('T001', 'change 1'))], null])
  assert.deepEqual([(await get('a', 'unknown')).releases, (await get('a', '1.1.0')).releases], [[], []])
  const said = JSON.stringify([first, second])
  for (const hidden of ['landing', 'shipped', ...Object.values(commits), ...Object.values(commits).map(sha => sha.slice(0, 7))]) assert.equal(said.includes(hidden), false, hidden)
  assert.ok(SERVICES.releases)
})

test('a hosted product published at an earlier release is named, and one at the newest is not', async t => {
  const { root, commits } = await project(t)
  assert.deepEqual((await setup({ root, published: commits['1.1.0'] }).get('a')).published, { name: '1.1.0', date: '260101' })
  const newest = await setup({ root, published: commits['1.3.0'] }).get('a')
  // The time names the version the answer was read for, also where no other release is named.
  assert.deepEqual([newest.published, newest.publishedAt], [null, '2026-01-05T03:00:00.000Z'])
  // A published commit the server no longer has, or a Live record that cannot be read, names none.
  assert.equal((await setup({ root, published: '0'.repeat(40) }).get('a')).published, null)
  assert.equal((await setup({ root, liveStore: { read: () => { throw new Error('broken') } } }).get('a')).newest.name, '1.3.0')
})

test('a project without the record answers that there is none', async t => {
  const { root } = await project(t, { releases: 0 })
  assert.deepEqual(await setup({ root }).get('a'), { record: false, newest: null, published: null, publishedAt: null, waiting: [], releases: [], next: null })
  // A record without a release yet has a line of what waits alone.
  assert.deepEqual(releaseView({ land: record([entry('T001', 'waits')], []), release: null }),
    { record: true, newest: null, published: null, waiting: [entry('T001', 'waits')], releases: [], next: null })
})

test('a branch is read where it is further, the remote one included, and the read changes nothing', async t => {
  const { root, commit } = await project(t, { releases: 1 })
  const tree = async () => [(await readdir(path.join(root, '.git'), { recursive: true })).filter(name => !name.startsWith('objects')).sort(), await git(root, 'status', '--porcelain'), await git(root, 'for-each-ref')]
  // The remote had a release more at the last exchange: the local release branch is behind it.
  const pushed = await commit('spec/RELEASES.md', record([], [release('1.2.0', '260102'), release('1.1.0', '260101', entry('T001', 'change 1'))]), 'released elsewhere')
  await git(root, 'remote', 'add', 'origin', path.join(root, '..', 'nowhere'))
  await git(root, 'update-ref', 'refs/remotes/origin/shipped', pushed)
  await git(root, 'update-ref', 'refs/remotes/origin/landing', 'shipped')
  const before = await tree()
  const texts = await readReleaseTexts(root, null)
  assert.deepEqual(releaseView(texts).newest, { name: '1.2.0', date: '260102' })
  // The local land branch is ahead of the remote's: its waiting part is the one read.
  assert.deepEqual(releaseView(texts).waiting, [])
  assert.equal(texts.published, null)
  assert.deepEqual(await tree(), before)
})

test('the project is read as the second user when there is one, with the published commit', async () => {
  const invoked = []
  const projectAccess = async () => ({ invoke: async (...args) => { invoked.push(args); return { land: null, release: null, published: null } } })
  assert.equal((await setup({ published: 'abc', projectAccess }).get('a')).record, false)
  assert.deepEqual(invoked, [['./web-releases.mjs', 'readReleaseTexts', '/srv/a', 'abc']])
})

test('a reader that fails answers an error with the reason, and an unknown room is not found', async () => {
  const fails = (options, reason, words) => assert.rejects(setup(options).get('a'), error => {
    assert.deepEqual([error.statusCode, error.data, words.test(error.message)], [424, { reason }, true])
    assert.ok(CONTRACT.progressRefusals.includes(reason))
    return true
  })
  await fails({ readReleaseTexts: async () => { throw new Error('fatal: not a git repository\nsecond line') } }, 'failed', /could not be read: fatal: not a git repository$/)
  await fails({ readReleaseTexts: () => new Promise(() => {}), readMs: 5 }, 'timeout', /^Reading the release record took too long/)
  await assert.rejects(setup().get('b'), { statusCode: 404 })
})
