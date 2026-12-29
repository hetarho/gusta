import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { COORD_BRANCH, openCoord } from '../src/coord-branch.mjs'
import { EMPTY_SESSIONS, inboxEntries, readSessions } from '../src/coord-doc.mjs'
import { CONTRACT, INBOX_VIEW } from '../src/web-contract.mjs'
import { create, INBOX_SYNC, inboxPage, routes } from '../src/web-inbox.mjs'
import { migrateSpec } from '../src/migrate.mjs'
import { vibeBrief } from '../src/vibe-brief.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { fixture, git, withoutAuthor } from './helpers/vibe-fixture.mjs'
import { said } from './helpers/inbox.mjs'

const LINES = ['- 260101 decided T001 ARCH-1: first: with a colon', '- 260102 waiting T001: job — until@one: `true`', '- 260102 parked -: ask', '- 260101 suggest T001: late line of an earlier day']
const [DECIDED, WAITING, PARKED, SUGGEST] = inboxEntries(LINES).map(({ id }) => id)

function serve(root, projectAccess = async () => null, deps = {}) {
  const context = { env: {}, services: { projects: { find: async id => id === 'a' ? { id, root } : undefined } }, deps: { projectAccess, ...deps } }
  const [read, confirm] = routes(context, create(context))
  assert.deepEqual([read, confirm].map(({ method, path }) => ({ method, path })), [CONTRACT.routes.roomInbox, CONTRACT.routes.confirmInboxEntry])
  return {
    read: (query = '', id = 'a') => read.handler({ params: { id }, query: new URLSearchParams(query) }),
    confirm: (entry, id = 'a') => confirm.handler({ params: { id, entry } }),
  }
}

async function project(t, lines = LINES) {
  const { root } = await fixture(t, 1)
  const coord = await openCoord({ cwd: root, branch: COORD_BRANCH, push: false, remote: null })
  await coord.update(() => [EMPTY_SESSIONS, '## inbox', ...lines, ''].join('\n'))
  return { root, record: async () => readSessions((await coord.read()).text), ...serve(root) }
}

const refused = (statusCode, reason, words = /./) => error => {
  assert.deepEqual([error.statusCode, error.data?.reason], [statusCode, reason])
  if (reason) assert.ok(CONTRACT.inboxRefusals.includes(reason))
  assert.match(error.message, words)
  return true
}

test('a read answers the count of each kind and the entries newest first, all or of one kind', async t => {
  const { read } = await project(t)
  const counts = { waiting: 1, parked: 1, decided: 1, suggest: 1 }
  const all = await read()
  assert.deepEqual(all, { counts, next: null, entries: [
    { id: PARKED, kind: 'parked', refs: [], date: '260102', text: 'ask' },
    { id: WAITING, kind: 'waiting', refs: ['T001'], date: '260102', text: 'job — until@one: `true`' },
    { id: SUGGEST, kind: 'suggest', refs: ['T001'], date: '260101', text: 'late line of an earlier day' },
    { id: DECIDED, kind: 'decided', refs: ['T001', 'ARCH-1'], date: '260101', text: 'first: with a colon' },
  ] })
  assert.deepEqual(await read('kind=decided'), { counts, next: null, entries: [all.entries[3]] })
  await assert.rejects(read('kind=other'), refused(400))
  await assert.rejects(read('before=x'), refused(400))
  await assert.rejects(read('', 'b'), refused(404))
})

test('pages follow each other without a gap when entries come or go between them', () => {
  const size = INBOX_VIEW.pageSize
  const make = (from, count) => inboxEntries(Array.from({ length: count }, (_, i) => `- 260101 ${(from + i) % 2 ? 'parked' : 'decided'} -: entry ${from + i}`))
  const inbox = make(0, 2 * size + 1), ids = entries => entries.map(({ id }) => id), newest = ids(inbox).reverse()
  const first = inboxPage(inbox), second = inboxPage(inbox, { before: first.next }), third = inboxPage(inbox, { before: second.next })
  assert.deepEqual([first, second, third].map(({ entries }) => entries.length), [size, size, 1])
  assert.deepEqual([first, second, third].flatMap(({ entries }) => ids(entries)), newest)
  assert.equal(third.next, null)
  const later = [...inbox, ...make(500, 3)]
  assert.deepEqual(inboxPage(later, { before: first.next }).entries, second.entries)
  // The last entry shown was settled.
  assert.deepEqual(inboxPage(later.filter(({ id }) => id !== first.entries.at(-1).id), { before: first.next }).entries, second.entries)
  const decided = inboxPage(inbox, { kind: 'decided' })
  assert.deepEqual(ids([...decided.entries, ...inboxPage(inbox, { kind: 'decided', before: decided.next }).entries]), ids(inbox.filter(({ kind }) => kind === 'decided')).reverse())
})

test('confirming takes an entry out with one log line, and one that is gone was already settled', async t => {
  const { read, confirm, record } = await project(t)
  assert.deepEqual(await Promise.all([confirm(DECIDED), confirm(PARKED), confirm(DECIDED)]), [{ already: false }, { already: false }, { already: true }])
  const { inbox, log } = await record()
  assert.deepEqual(inbox, [LINES[1], LINES[3]])
  assert.deepEqual(log.map(line => line.replace(/^- \d{6} /, '')), ['web client: confirmed parked -', 'web client: confirmed decided T001 ARCH-1'])
  assert.equal((await read()).entries.length, 2)
  assert.deepEqual(await confirm('00000000'), { already: true })
  await assert.rejects(confirm(WAITING), refused(409, 'waiting'))
  await assert.rejects(confirm('../x'), refused(400))
  await assert.rejects(confirm(SUGGEST, 'b'), refused(404))
  const after = await record()
  assert.deepEqual([after.inbox, after.log], [inbox, log])
})

test('confirming commits as GUSTA where Git names nobody, and as the owner where one is configured', async t => {
  const { root, confirm } = await project(t)
  const env = await withoutAuthor(root, path.join(root, '../home'))
  const changed = ['HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']
  const before = Object.fromEntries(changed.map(key => [key, process.env[key]]))
  const set = values => { for (const key of changed) if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key] }
  t.after(() => set(before))
  set(env)
  const author = () => git(root, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', COORD_BRANCH)
  assert.deepEqual(await confirm(DECIDED), { already: false })
  assert.equal(await author(), 'GUSTA <noreply@gusta.haeram.me>|GUSTA <noreply@gusta.haeram.me>')
  assert.equal(process.env.GIT_AUTHOR_NAME, undefined, 'the server works in other projects too')
  await git(root, 'config', 'user.name', 'Owner')
  await git(root, 'config', 'user.email', 'owner@example.invalid')
  assert.deepEqual(await confirm(PARKED), { already: false })
  assert.equal(await author(), 'Owner <owner@example.invalid>|Owner <owner@example.invalid>')
})

const ids = ({ entries }) => entries.map(({ id }) => id)
const withOldInbox = async (root, ...lines) => {
  const file = path.join(root, 'spec/STATE.md')
  await writeFile(file, `${(await readFile(file, 'utf8')).trimEnd()}\n\n## inbox\n${lines.join('\n')}\n`)
  await git(root, 'commit', '-qam', 'old inbox')
  return file
}

test('an entry of the old inbox in STATE is confirmed on the branch alone, and a migration does not bring it back', async t => {
  const { root, read, confirm, record } = await project(t, [])
  const file = await withOldInbox(root, ...LINES), state = await readFile(file, 'utf8')
  assert.equal((await read()).entries.length, 4)
  assert.deepEqual(await confirm(DECIDED), { already: false })
  assert.deepEqual(await confirm(DECIDED), { already: true })
  await assert.rejects(confirm(WAITING), refused(409, 'waiting'))
  assert.deepEqual(ids(await read()), [PARKED, WAITING, SUGGEST])
  const { inbox, log } = await record()
  assert.deepEqual([inbox, log.map(line => line.slice(9))], [[], ['web client: confirmed decided T001 ARCH-1']])
  assert.equal(await readFile(file, 'utf8'), state)

  assert.equal((await migrateSpec({ targetRoot: root })).ok, true)
  assert.deepEqual(ids(await read()), [PARKED, WAITING, SUGGEST])
  assert.deepEqual(await confirm(PARKED), { already: false })
  // A checkout that does not have the migration yet.
  await writeFile(file, state)
  assert.deepEqual(ids(await read()), [WAITING, SUGGEST])
  assert.deepEqual(await confirm(PARKED), { already: true })
})

test('a brief leaves out an entry of the old inbox once it is confirmed, before and after a migration and at an earlier commit', async t => {
  const { root, confirm } = await project(t, [])
  const file = await withOldInbox(root, ...LINES), state = await readFile(file, 'utf8'), old = await git(root, 'rev-parse', 'HEAD')
  const about = LINES.filter(line => line.includes('T001')), left = about.filter(line => line !== LINES[0])
  const brief = async ref => { const { inbox, source } = await vibeBrief({ targetRoot: root, roots: ['T001'], ref }); return [inbox.toSorted(), source.inbox.state] }
  assert.deepEqual(await brief(), [about.toSorted(), 3])
  assert.deepEqual(await confirm(DECIDED), { already: false })
  assert.deepEqual(await brief(), [left.toSorted(), 2])
  assert.deepEqual(await brief(old), [left.toSorted(), 2])

  assert.equal((await migrateSpec({ targetRoot: root })).ok, true)
  assert.deepEqual(await brief(), [left.toSorted(), undefined])
  assert.deepEqual(await confirm(SUGGEST), { already: false })
  // An earlier commit, and a checkout that does not have the migration yet.
  assert.deepEqual(await brief(old), [[LINES[1]], undefined])
  await writeFile(file, state)
  assert.deepEqual(await brief(), [[LINES[1]], undefined])
})

test('opening the inbox brings in what another device added and settled, and asks the remote once in a while', async t => {
  const { root } = await project(t)
  const remote = path.join(root, '../remote.git'), other = path.join(root, '../other')
  await git(root, 'init', '-q', '--bare', remote)
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'main', COORD_BRANCH)
  await git(root, 'clone', '-q', remote, other)
  for (const [key, value] of [['user.name', 'Other'], ['user.email', 'other@example.invalid']]) await git(other, 'config', key, value)
  let time = 0
  const { read, confirm } = serve(root, undefined, { now: () => time })
  assert.equal((await read()).entries.length, 4)

  const { id } = await vibeInbox({ targetRoot: other, step: 'add', kind: 'parked', ...said('from another device') })
  await vibeInbox({ targetRoot: other, step: 'resolve', id: DECIDED })
  time = INBOX_SYNC.everyMs - 1
  assert.deepEqual((await read()).counts, { waiting: 1, parked: 1, decided: 1, suggest: 1 })
  time += 1
  assert.equal((await read(`before=${PARKED}.3`)).counts.parked, 1, 'a later page asks nothing')
  assert.deepEqual((await read()).counts, { waiting: 1, parked: 2, decided: 0, suggest: 1 })
  // And the other way round.
  assert.deepEqual(await confirm(id), { already: false })
  assert.equal((await vibeInbox({ targetRoot: other, step: 'list', kind: 'parked' })).count, 1)
})

test('a remote that is slow or fails does not hold the read', async () => {
  const names = []
  const { read } = serve('/srv/a', async () => ({ invoke: async (_, name) => {
    names.push(name)
    if (name === 'syncInbox') return new Promise(() => {})
    return { entries: [] }
  } }), { inboxSync: { waitMs: 1 } })
  assert.deepEqual([await read(), await read()], [{ entries: [] }, { entries: [] }])
  assert.deepEqual(names, ['syncInbox', 'readInbox', 'readInbox'])
})

test('both work as the project user when there is one, and a failure answers its reason', async () => {
  const invoked = [], answers = [null, { entries: [] }, { already: false }]
  const { read, confirm } = serve('/srv/a', async () => ({ invoke: async (...args) => {
    invoked.push(args)
    if (!answers.length) throw new Error('broken record\nstack')
    return answers.shift()
  } }))
  await read('kind=parked')
  await confirm(PARKED)
  assert.deepEqual(invoked, [['./web-inbox.mjs', 'syncInbox', '/srv/a'], ['./web-inbox.mjs', 'readInbox', '/srv/a', { kind: 'parked', before: undefined }], ['./web-inbox.mjs', 'confirmEntry', '/srv/a', PARKED]])
  await assert.rejects(read(), refused(424, 'failed', /broken record$/))
  await assert.rejects(confirm(PARKED), refused(424, 'failed', /broken record$/))
})
