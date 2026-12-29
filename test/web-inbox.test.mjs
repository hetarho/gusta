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
import { fixture, git, machines, withoutAuthor } from './helpers/vibe-fixture.mjs'
import { said, saidText } from './helpers/inbox.mjs'

const LINES = ['- 260101 decided T001 ARCH-1: first: with a colon', '- 260102 waiting T001: job — until@one: `true`', '- 260102 parked -: ask', '- 260101 suggest T001: late line of an earlier day']
const [DECIDED, WAITING, PARKED, SUGGEST] = inboxEntries(LINES).map(({ id }) => id)

function serve(root, projectAccess = async () => null, deps = {}) {
  const context = { env: {}, services: { projects: { find: async id => id === 'a' ? { id, root } : undefined } }, deps: { projectAccess, ...deps } }
  const table = routes(context, create(context))
  // As the server: the first route whose path matches.
  const call = (method, path, { query, body } = {}) => {
    const parts = path.split('/')
    for (const route of table) {
      const names = route.path.split('/')
      if (route.method !== method || names.length !== parts.length || !names.every((name, i) => name.startsWith(':') || name === parts[i])) continue
      return route.handler({ params: Object.fromEntries(names.flatMap((name, i) => name.startsWith(':') ? [[name.slice(1), parts[i]]] : [])), query: new URLSearchParams(query), body })
    }
    throw new Error(`no route ${method} ${path}`)
  }
  return {
    read: (query = '', id = 'a') => call('GET', `/api/rooms/${id}/inbox`, { query }),
    answer: (entry, answer = 'approve', id = 'a') => call('POST', `/api/rooms/${id}/inbox/${entry}`, { body: { answer } }),
    level: (level, body) => call('POST', `/api/rooms/a/inbox/level/${level}`, { body }),
    undo: body => call('POST', '/api/rooms/a/inbox/undo', { body }),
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

const GRADED = [`- 260101 decided T001 ARCH-1: ${saidText('kept')}`, `- 260102 parked T001: ${saidText('ask', 'cost')}`, `- 260103 suggest -: ${saidText('idea')}`, `- 260104 parked -: ${saidText('later')}`]
const [KEPT, COST, IDEA, LATER] = inboxEntries(GRADED).map(({ id }) => id)
const bare = { level: null, subject: null, why: null, result: null, detail: null }
const leave = { outcome: 'leave' }, request = { outcome: 'request' }

test('a read answers the counts by level and the entries newest first with their parts and what each answer does', async t => {
  const { read } = await project(t, [...LINES, ...GRADED])
  const counts = { 1: 1, 2: 0, 3: 3, 4: 0, none: 4, requests: 0, waiting: 1 }
  const refusedByCommand = { outcome: 'refused', reason: 'until-command' }
  const parts = (detail, subject = 'upkeep') => ({ ...said(detail), about: undefined, level: subject === 'cost' ? 1 : 3, subject, text: saidText(detail, subject) })
  const same = (page, expected) => assert.deepEqual(JSON.parse(JSON.stringify(page)), JSON.parse(JSON.stringify(expected)))
  same(await read('level=none'), { counts, next: null, entries: [
    { id: PARKED, ...bare, kind: 'parked', refs: [], date: '260102', text: 'ask', answers: { approve: request, reject: request } },
    { id: WAITING, ...bare, kind: 'waiting', refs: ['T001'], date: '260102', text: 'job — until@one: `true`', answers: { approve: refusedByCommand, reject: refusedByCommand } },
    { id: SUGGEST, ...bare, kind: 'suggest', refs: ['T001'], date: '260101', text: 'late line of an earlier day', answers: { approve: request, reject: leave } },
    { id: DECIDED, ...bare, kind: 'decided', refs: ['T001', 'ARCH-1'], date: '260101', text: 'first: with a colon', answers: { approve: leave, reject: { ...request, built: 'not-built' } } },
  ] })
  same(await read('level=1'), { counts, next: null, entries: [{ id: COST, ...parts('ask', 'cost'), kind: 'parked', refs: ['T001'], date: '260102', answers: { approve: request, reject: request } }] })
  assert.deepEqual((await read('level=3')).entries.map(({ id }) => id), [LATER, IDEA, KEPT])
  assert.deepEqual((await read()).entries.length, 8)
  for (const query of ['level=5', 'level=', 'before=x']) await assert.rejects(read(query), refused(400))
  await assert.rejects(read('', 'b'), refused(404))
})

test('pages follow each other without a gap when entries come or go between them', () => {
  const size = INBOX_VIEW.pageSize
  const listed = inbox => ({ inbox, counts: {}, requests: 0 }), page = (inbox, asked) => inboxPage(listed(inbox), asked)
  const make = (from, count) => inboxEntries(Array.from({ length: count }, (_, i) => `- 260101 ${(from + i) % 2 ? 'parked' : 'decided'} -: ${(from + i) % 2 ? `entry ${from + i}` : saidText(`entry ${from + i}`)}`))
  const inbox = make(0, 2 * size + 1), ids = entries => entries.map(({ id }) => id), newest = ids(inbox).reverse()
  const first = page(inbox), second = page(inbox, { before: first.next }), third = page(inbox, { before: second.next })
  assert.deepEqual([first, second, third].map(({ entries }) => entries.length), [size, size, 1])
  assert.deepEqual([first, second, third].flatMap(({ entries }) => ids(entries)), newest)
  assert.equal(third.next, null)
  const later = [...inbox, ...make(500, 3)]
  assert.deepEqual(page(later, { before: first.next }).entries, second.entries)
  // The last entry shown was settled.
  assert.deepEqual(page(later.filter(({ id }) => id !== first.entries.at(-1).id), { before: first.next }).entries, second.entries)
  const graded = page(inbox, { level: '3' })
  assert.deepEqual(ids([...graded.entries, ...page(inbox, { level: '3', before: graded.next }).entries]), ids(inbox.filter(({ kind }) => kind === 'decided')).reverse())
})

test('an answer is carried out by the core, and an entry that is gone was already settled', async t => {
  const { read, answer, record } = await project(t)
  const [kept, asked, again] = await Promise.all([answer(DECIDED), answer(PARKED, 'reject'), answer(DECIDED)])
  assert.match(kept.answerId, /^[0-9a-f]{8}$/)
  assert.deepEqual([kept.already, asked.already, again], [false, false, { answerId: null, already: true }])
  const { inbox, log, requests } = await record()
  assert.deepEqual([inbox, log.map(line => line.slice(9)), requests.length], [[LINES[1], LINES[3]], ['inbox approve: decided T001 ARCH-1 first: with a colon'], 1])
  assert.ok(requests[0].endsWith(`reject ${asked.answerId}: ${LINES[2]}`))
  assert.deepEqual((await read()).counts, { 1: 0, 2: 0, 3: 0, 4: 0, none: 2, requests: 1, waiting: 1 })
  await assert.rejects(answer(WAITING), refused(409, 'until-command'))
  await assert.rejects(answer('..x'), refused(400))
  await assert.rejects(answer(SUGGEST, 'maybe'), refused(400))
  await assert.rejects(answer(SUGGEST, 'approve', 'b'), refused(404))
  const after = await record()
  assert.deepEqual([after.inbox, after.log, after.requests], [inbox, log, requests])
})

test('a level is approved for the entries its dry run named, and taken back once', async t => {
  const { root, level, undo, record } = await project(t, [...LINES, ...GRADED])
  const before = await record(), dry = await level(3, { dryRun: true })
  assert.deepEqual({ ...dry, ids: dry.ids.toSorted() }, { stay: 0, leave: 1, requests: 2, skipped: null, answerId: null, ids: [KEPT, IDEA, LATER].toSorted() })
  for (const body of [undefined, {}, { dryRun: false }, { ids: [] }, { ids: ['x'] }, { ids: KEPT }, { dryRun: true, ids: [KEPT] }]) await assert.rejects(level(3, body), refused(400))
  for (const name of ['1', 'none']) await assert.rejects(level(name, { dryRun: true }), refused(409, 'level'))
  await assert.rejects(level('5', { dryRun: true }), refused(400))
  assert.deepEqual(await record(), before)

  // One was settled and one was added after the counts were read.
  const list = { targetRoot: root, fetch: false }
  await vibeInbox({ ...list, step: 'resolve', id: LATER })
  await vibeInbox({ ...list, step: 'add', kind: 'parked', ...said('added since') })
  const open = await record(), { answerId, ...done } = await level(3, { ids: dry.ids })
  assert.deepEqual(done, { stay: 0, leave: 1, requests: 1, skipped: 1 })
  assert.deepEqual((await record()).inbox, open.inbox.filter(line => ![GRADED[0], GRADED[2]].includes(line)))
  assert.deepEqual(await undo({ answerId }), { answerId, restored: 2 })
  assert.deepEqual(await record(), open)
  assert.equal((await level(3, { ids: [LATER] })).answerId, null)

  await assert.rejects(undo({ answerId }), refused(409, 'undone'))
  await assert.rejects(undo({ answerId: '00000000' }), refused(409, 'gone'))
  for (const body of [undefined, { answerId: 'x' }]) await assert.rejects(undo(body), refused(400))
  const taken = await level(3, { ids: [IDEA] })
  await vibeInbox({ ...list, step: 'requests', take: true })
  await assert.rejects(undo({ answerId: taken.answerId }), refused(409, 'taken'))
})

test('an answer commits as GUSTA where Git names nobody, and as the owner where one is configured', async t => {
  const { root, answer } = await project(t)
  const env = await withoutAuthor(root, path.join(root, '../home'))
  const changed = ['HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']
  const before = Object.fromEntries(changed.map(key => [key, process.env[key]]))
  const set = values => { for (const key of changed) if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key] }
  t.after(() => set(before))
  set(env)
  const author = () => git(root, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', COORD_BRANCH)
  assert.equal((await answer(DECIDED)).already, false)
  assert.equal(await author(), 'GUSTA <noreply@gusta.haeram.me>|GUSTA <noreply@gusta.haeram.me>')
  assert.equal(process.env.GIT_AUTHOR_NAME, undefined, 'the server works in other projects too')
  await git(root, 'config', 'user.name', 'Owner')
  await git(root, 'config', 'user.email', 'owner@example.invalid')
  assert.equal((await answer(PARKED)).already, false)
  assert.equal(await author(), 'Owner <owner@example.invalid>|Owner <owner@example.invalid>')
})

const ids = ({ entries }) => entries.map(({ id }) => id)
const withOldInbox = async (root, ...lines) => {
  const file = path.join(root, 'spec/STATE.md')
  await writeFile(file, `${(await readFile(file, 'utf8')).trimEnd()}\n\n## inbox\n${lines.join('\n')}\n`)
  await git(root, 'commit', '-qam', 'old inbox')
  return file
}

// Settles a line as a landing does, a line of STATE's old inbox too.
const settle = async (root, id) => (await vibeInbox({ targetRoot: root, fetch: false, step: 'resolve', id, settleLegacy: true })).resolved.length

test('an entry of the old inbox in STATE is answered like any other; settled, it is gone on the branch alone, and a migration does not bring it back', async t => {
  const { root, read, answer, undo, record } = await project(t, [])
  const file = await withOldInbox(root, ...LINES), state = await readFile(file, 'utf8')
  assert.deepEqual((await read()).entries.map(({ answers }) => answers.approve.outcome), ['request', 'refused', 'request', 'leave'])
  await assert.rejects(answer(WAITING), refused(409, 'until-command'))
  assert.deepEqual((await record()).inbox, [])
  const { answerId } = await answer(DECIDED)
  assert.deepEqual(await undo({ answerId }), { answerId, restored: 1 })
  assert.deepEqual((await record()).inbox, [LINES[0]])
  assert.equal((await answer(DECIDED)).already, false)
  assert.deepEqual(await answer(DECIDED), { answerId: null, already: true })
  assert.deepEqual(ids(await read()), [PARKED, WAITING, SUGGEST])
  assert.deepEqual((await record()).inbox, [])
  assert.equal(await readFile(file, 'utf8'), state)

  assert.equal((await migrateSpec({ targetRoot: root })).ok, true)
  assert.deepEqual(ids(await read()), [PARKED, WAITING, SUGGEST])
  assert.equal((await answer(PARKED)).already, false)
  // A checkout that does not have the migration yet.
  await writeFile(file, state)
  assert.deepEqual(ids(await read()), [WAITING, SUGGEST])
  assert.deepEqual(await answer(PARKED), { answerId: null, already: true })
})

test('a brief leaves out an entry of the old inbox once it is settled, before and after a migration and at an earlier commit', async t => {
  const { root } = await project(t, [])
  const file = await withOldInbox(root, ...LINES), state = await readFile(file, 'utf8'), old = await git(root, 'rev-parse', 'HEAD')
  const about = LINES.filter(line => line.includes('T001')), left = about.filter(line => line !== LINES[0])
  const brief = async ref => { const { inbox, source } = await vibeBrief({ targetRoot: root, roots: ['T001'], ref }); return [inbox.toSorted(), source.inbox.state] }
  assert.deepEqual(await brief(), [about.toSorted(), 3])
  assert.equal(await settle(root, DECIDED), 1)
  assert.deepEqual(await brief(), [left.toSorted(), 2])
  assert.deepEqual(await brief(old), [left.toSorted(), 2])

  assert.equal((await migrateSpec({ targetRoot: root })).ok, true)
  assert.deepEqual(await brief(), [left.toSorted(), undefined])
  assert.equal(await settle(root, SUGGEST), 1)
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
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, none: 4, requests: 0, waiting: 1 }
  const { read, answer } = serve(root, undefined, { now: () => time })
  assert.equal((await read()).entries.length, 4)

  const { id } = await vibeInbox({ targetRoot: other, step: 'add', kind: 'parked', ...said('from another device') })
  await vibeInbox({ targetRoot: other, step: 'resolve', id: DECIDED })
  time = INBOX_SYNC.everyMs - 1
  assert.deepEqual((await read()).counts, counts)
  time += 1
  assert.equal((await read(`before=${PARKED}.3`)).counts[3], 0, 'a later page asks nothing')
  assert.deepEqual((await read()).counts, { ...counts, 3: 1, none: 3 })
  // And the other way round.
  assert.equal((await answer(id)).already, false)
  assert.equal((await vibeInbox({ targetRoot: other, step: 'list', kind: 'parked' })).count, 1)
})

test('an answer and its undo see what another clone settled or took since this one read', async t => {
  const { a, b } = await machines(t), other = own => vibeInbox({ targetRoot: b, ...own })
  const add = async detail => (await vibeInbox({ targetRoot: a, step: 'add', kind: 'parked', ...said(detail) })).id
  const [first, second, third] = [await add('first'), await add('second'), await add('third')]
  const { read, answer, level, undo } = serve(a)
  assert.equal((await read()).entries.length, 3)
  const requests = async () => (await other({ step: 'requests' })).requests.map(({ answer, entry }) => [answer, entry.id])

  await other({ step: 'approve', id: first })
  assert.deepEqual(await answer(first, 'reject'), { answerId: null, already: true })
  await other({ step: 'reject', id: second })
  const { answerId, skipped } = await level(3, { ids: [second, third] })
  assert.equal(skipped, 1)
  assert.deepEqual(await requests(), [['approve', first], ['reject', second], ['approve', third]])

  await other({ step: 'requests', take: true })
  await assert.rejects(undo({ answerId }), refused(409, 'taken'))
  assert.deepEqual([(await other({ step: 'list' })).count, await requests(), (await read()).entries], [0, [], []])
})

test('while the remote does not answer nothing is written, and once it does an answer sees what the other clone did', async t => {
  const { a, b } = await machines(t), other = own => vibeInbox({ targetRoot: b, ...own })
  const add = async detail => (await vibeInbox({ targetRoot: a, step: 'add', kind: 'parked', ...said(detail) })).id
  const [first, second, third] = [await add('first'), await add('second'), await add('third')]
  const { read, answer, level, undo } = serve(a)
  await read()
  const { answerId } = await answer(first)
  const url = await git(a, 'remote', 'get-url', 'origin'), tip = () => git(a, 'rev-parse', COORD_BRANCH), before = await tip()
  // The first failure starts the backoff, and the next ones fall in it.
  await git(a, 'remote', 'set-url', 'origin', 'http://127.0.0.1:1/none.git')
  for (const act of [() => answer(second), () => level(3, { ids: [second] }), () => undo({ answerId })]) await assert.rejects(act(), refused(409, 'remote'))
  assert.equal((await level(3, { dryRun: true })).requests, 2, 'counting needs no remote')
  assert.equal(await tip(), before)

  await other({ step: 'requests', take: true })
  await other({ step: 'reject', id: second })
  await git(a, 'remote', 'set-url', 'origin', url)
  // Still in the backoff.
  await assert.rejects(undo({ answerId }), refused(409, 'taken'))
  await git(a, 'remote', 'set-url', 'origin', 'http://127.0.0.1:1/none.git')
  await assert.rejects(answer(second), refused(409, 'remote'))
  await git(a, 'remote', 'set-url', 'origin', url)
  assert.deepEqual(await answer(second), { answerId: null, already: true })
  assert.equal((await answer(third)).already, false)
  assert.deepEqual((await other({ step: 'requests' })).requests.map(({ answer, entry }) => [answer, entry.id]), [['reject', second], ['approve', third]])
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

test('all of it works as the project user when there is one, and a failure answers its reason', async () => {
  const invoked = [], done = { answerId: DECIDED, already: false }, answers = [null, { entries: [] }, done, { stay: 0 }, { refused: 'taken' }]
  const { read, answer, level, undo } = serve('/srv/a', async () => ({ invoke: async (...args) => {
    invoked.push(args)
    if (!answers.length) throw new Error('broken record\nstack')
    return answers.shift()
  } }))
  await read('level=2')
  assert.deepEqual(await answer(PARKED, 'reject'), done)
  await level(2, { ids: [PARKED] })
  await assert.rejects(undo({ answerId: DECIDED }), refused(409, 'taken'))
  assert.deepEqual(invoked, [['./web-inbox.mjs', 'syncInbox', '/srv/a'], ['./web-inbox.mjs', 'readInbox', '/srv/a', { level: '2', before: undefined }],
    ['./web-inbox.mjs', 'answerEntry', '/srv/a', PARKED, 'reject'], ['./web-inbox.mjs', 'approveLevel', '/srv/a', '2', [PARKED]], ['./web-inbox.mjs', 'undoAnswer', '/srv/a', DECIDED]])
  await assert.rejects(read(), refused(424, 'failed', /broken record$/))
  await assert.rejects(answer(PARKED), refused(424, 'failed', /broken record$/))
})
