import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { COORD_BRANCH, openCoord } from '../src/coord-branch.mjs'
import { EMPTY_SESSIONS, inboxEntries, readSessions } from '../src/coord-doc.mjs'
import { CONTRACT, INBOX_VIEW } from '../src/hyper-contract.mjs'
import { create, inboxPage, routes } from '../src/hyper-inbox.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

const LINES = ['- 260101 decided T001 ARCH-1: first: with a colon', '- 260102 waiting T001: job — until@one: `true`', '- 260102 parked -: ask', '- 260101 suggest T001: late line of an earlier day']
const [DECIDED, WAITING, PARKED, SUGGEST] = inboxEntries(LINES).map(({ id }) => id)

function serve(root, projectAccess = async () => null) {
  const context = { env: {}, services: { projects: { find: async id => id === 'a' ? { id, root } : undefined } }, deps: { projectAccess } }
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

test('an entry of the old inbox in STATE is shown and not confirmed', async t => {
  const { root, read, confirm } = await project(t, [])
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(state, `${(await readFile(state, 'utf8')).trimEnd()}\n\n## inbox\n${LINES[0]}\n`)
  assert.deepEqual((await read()).entries.map(({ id }) => id), [DECIDED])
  await assert.rejects(confirm(DECIDED), refused(409, 'legacy', /gusta migrate/))
})

test('a read leaves the remote alone', async t => {
  const { root, read } = await project(t)
  const marker = path.join(root, '../asked')
  await git(root, 'config', 'protocol.ext.allow', 'always')
  await git(root, 'remote', 'add', 'origin', `ext::touch ${marker}`)
  assert.equal((await read()).entries.length, 4)
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
  await git(root, 'fetch', 'origin').catch(() => {})
  assert.equal(await readFile(marker, 'utf8'), '', 'a fetch would have left the marker')
})

test('both work as the project user when there is one, and a failure answers its reason', async () => {
  const invoked = [], answers = [{ entries: [] }, { already: false }]
  const { read, confirm } = serve('/srv/a', async () => ({ invoke: async (...args) => {
    invoked.push(args)
    if (!answers.length) throw new Error('broken record\nstack')
    return answers.shift()
  } }))
  await read('kind=parked')
  await confirm(PARKED)
  assert.deepEqual(invoked, [['./hyper-inbox.mjs', 'readInbox', '/srv/a', { kind: 'parked', before: undefined }], ['./hyper-inbox.mjs', 'confirmEntry', '/srv/a', PARKED]])
  await assert.rejects(read(), refused(424, 'failed', /broken record$/))
  await assert.rejects(confirm(PARKED), refused(424, 'failed', /broken record$/))
})
