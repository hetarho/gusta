import assert from 'node:assert/strict'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { answerPlan } from '../src/inbox-answer.mjs'
import { EMPTY_SESSIONS, applyEvent, inboxEntries, mergeSessions, readSessions, reviewMissing } from '../src/coord-doc.mjs'
import { reviewLines } from '../src/integration-branch.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { vibeStatus } from '../src/vibe.mjs'
import { execute, fixture, git, machines } from './helpers/vibe-fixture.mjs'
import { saidText } from './helpers/inbox.mjs'

const bin = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const clock = { coord: { now: () => new Date('2026-10-13T07:44:00Z') } }
const line = (kind, refs, detail, about = 'upkeep') => `- 261012 ${kind} ${refs}: ${saidText(detail, about)}`
const until = ' — until@host: `true`'
const inboxOf = async (root) => readSessions(await git(root, 'show', 'gusta:SESSIONS.md'))
const cli = (root) => (step, own = {}) => vibeInbox({ targetRoot: root, step, ...own }, clock)
const seed = async (run, lines) => { for (const entry of lines) await run('add', { line: entry }); return (await run('list')).inbox.map(({ id }) => id) }

test('an answer does what the table says for each kind, and a wait that only its command ends takes none', () => {
  const entries = inboxEntries([line('decided', 'T001', 'a'), line('suggest', '-', 'b'), line('parked', 'T002', 'c'), line('waiting', 'T003', 'd'), `${line('waiting', 'T003', 'e')}${until}`, `${line('parked', 'T003', 'f')}${until}`])
  const outcomes = (answer) => answerPlan(entries, answer).map(({ outcome }) => outcome)
  assert.deepEqual(outcomes('approve'), ['leave', 'request', 'request', 'request', 'refused', 'request'])
  assert.deepEqual(outcomes('reject'), ['request', 'leave', 'request', 'request', 'refused', 'request'])
  assert.deepEqual([answerPlan(entries, 'approve')[0].log, answerPlan(entries, 'approve')[4].reason], ['inbox approve: decided T001 a', 'until-command'])
  const [cost, plain, ungraded] = inboxEntries([line('parked', 'T002', 'c', 'cost'), line('parked', 'T002', 'c'), '- 261012 parked T002: old text'])
  const text = (entry, answer = 'approve', extra = {}) => answerPlan([entry], answer, extra)[0].text
  assert.match(text(cost), /covers this entry alone[\s\S]*L1 cost/)
  assert.match(text(cost, 'approve', { lang: 'ko' }), /이 줄에만 해당/)
  assert.doesNotMatch(text(plain) + text(cost, 'reject'), /entry alone/)
  assert.ok(text(ungraded).endsWith('\n- 261012 parked T002: old text'))
  const rejected = answerPlan(entries, 'reject', { built: () => 'built' })
  assert.deepEqual([rejected[0].built, /built and landed already/.test(rejected[0].text), rejected[2].built], ['built', true, undefined])
})

test('the answer module reaches no adapter, no session and no loop', async () => {
  const seen = new Set(), visit = async (file) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const [, next] of (await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')).matchAll(/(?:from|import\()\s*'\.\/([^']+)'/g)) await visit(next)
  }
  await visit('inbox-answer.mjs')
  assert.deepEqual([...seen], ['inbox-answer.mjs', 'inbox-level.mjs'])
})

test('requests of two devices are both kept, and one that a planning took on either stays gone', () => {
  const lines = [line('parked', 'T001', 'a'), line('parked', 'T002', 'b')]
  const base = lines.reduce((text, entry) => applyEvent(text, { type: 'inbox-add', line: entry }).text, EMPTY_SESSIONS)
  const answered = (text, id, entry) => applyEvent(text, { type: 'inbox-answer', id, answer: 'approve', now: '2026-10-13T07:44Z', lines: [entry], requests: [{ line: entry }] }).text
  const [ours, theirs] = [answered(base, 'aaaaaaaa', lines[0]), answered(base, 'bbbbbbbb', lines[1])]
  const merged = readSessions(mergeSessions(base, ours, theirs).text)
  assert.deepEqual([merged.inbox, merged.requests], [[], [`- 261013 approve aaaaaaaa: ${lines[0]}`, `- 261013 approve bbbbbbbb: ${lines[1]}`]])
  const other = applyEvent(ours, { type: 'log', text: 'x', now: '2026-10-13T07:44Z' }).text
  assert.deepEqual(readSessions(mergeSessions(ours, other, applyEvent(ours, { type: 'requests-take' }).text).text).requests, [])
})

test('status counts the waiting requests and the inbox by level, and gives no request count without a record it read', async (t) => {
  const { root } = await fixture(t), run = cli(root)
  const [parked] = await seed(run, [line('parked', 'T002', 'a', 'cost'), line('suggest', '-', 'b')])
  const counts = async () => Promise.all([{}, { section: 'summary' }].map(async (own) => {
    const { inbox, inboxLevels, requests } = (await vibeStatus({ targetRoot: root, ...own })).counts
    return { inbox, inboxLevels, requests }
  }))
  const levels = (own) => ({ 1: 0, 2: 0, 3: 0, 4: 0, none: 0, ...own })
  const both = (value) => [value, value]
  assert.deepEqual(await counts(), both({ inbox: 2, inboxLevels: levels({ 1: 1, 3: 1 }), requests: 0 }))
  await run('approve', { id: [parked] })
  assert.deepEqual(await counts(), both({ inbox: 1, inboxLevels: levels({ 3: 1 }), requests: 1 }))
  // A branch of that name which holds code is no record: the read fails and nothing says that nothing waits.
  await git(root, 'update-ref', 'refs/heads/gusta', 'HEAD')
  assert.deepEqual((await counts()).map(({ requests }) => requests), [null, null])
  await rm(path.join(root, '.git'), { recursive: true, force: true })
  assert.deepEqual((await counts()).map(({ requests }) => requests), [null, null])
})

test('approve and reject by id are one event each; undo puts the lines back where they stood', async (t) => {
  const { root } = await fixture(t), run = cli(root)
  await rename(path.join(root, 'spec/tasks/T003.example.md'), path.join(root, 'spec/tasks/done/T003.example.md'))
  const lines = [line('decided', 'T001', 'first'), line('parked', 'T002', 'second', 'cost'), line('suggest', '-', 'third'), line('decided', 'T003 ARCH-1', 'fourth'), '- 261012 decided ARCH-1: fifth, saved without a level']
  const ids = await seed(run, lines.slice(0, 4))
  // A line of before the levels gets in as another version left it.
  const store = await import('../src/vibe-coord.mjs'), { vibeSession } = await import('../src/vibe.mjs')
  await store.coordWrite(await vibeSession({ targetRoot: root }), (text) => applyEvent(text, { type: 'inbox-add', line: lines[4] }))
  ids.push((await run('list')).inbox[4].id)
  const before = await git(root, 'rev-list', '--count', 'gusta')
  const approved = await run('approve', { id: [ids[0], ids[1], 'deadbeef', ids[4]] })
  assert.deepEqual([approved.ok, approved.leave, approved.requests, approved.skipped, approved.entries.at(-1)], [true, 2, 1, 1, { id: 'deadbeef', reason: 'missing', outcome: 'skipped' }])
  assert.equal(Number(await git(root, 'rev-list', '--count', 'gusta')) - Number(before), 1)
  let doc = await inboxOf(root)
  assert.deepEqual([doc.inbox, doc.requests, doc.log.length], [[lines[2], lines[3]], [`- 261013 approve ${approved.answerId}: ${lines[1]}`], 2])
  // The request keeps its task from starting, as the parked line did.
  assert.deepEqual((await vibeStatus({ targetRoot: root })).runnable, ['T001', 'T003'])
  // built: the one task that is done here and landed.
  const rejected = await run('reject', { id: [ids[3]] })
  assert.deepEqual([rejected.entries[0].built, (await run('requests')).requests.map(({ answer, built }) => [answer, built])], ['built', [['approve', undefined], ['reject', 'built']]])
  const again = await run('approve', { id: [ids[0]] })
  assert.deepEqual([again.ok, again.applied, again.answerId, again.entries[0].reason], [false, false, null, 'missing'])

  const undone = await run('undo', { answer: approved.answerId })
  assert.deepEqual([undone.restored.map(({ line: text }) => text), undone.requestsRemoved, undone.logRemoved, /20줄/.test(undone.note)], [[lines[0], lines[1], lines[4]], 1, 2, true])
  doc = await inboxOf(root)
  assert.deepEqual([doc.inbox, doc.requests.length, doc.log], [[lines[0], lines[1], lines[2], lines[4]], 1, []])
  await assert.rejects(run('undo', { answer: approved.answerId }), /이미 되돌린/)
  await assert.rejects(run('undo', { answer: 'deadbeef' }), /그 답이 없습니다/)
  const waiting = await run('requests')
  const taken = await run('requests', { take: true })
  assert.equal(taken.text, waiting.text)
  assert.match(taken.text, /^1\. 소유자가 이 결정을 거절했다\..*반영됐다[\s\S]*fourth$/)
  assert.deepEqual([taken.taken, (await inboxOf(root)).requests, (await run('requests', { take: true })).taken], [1, [], 0])
  await assert.rejects(run('undo', { answer: rejected.answerId }), /기획이 이미 가져가/)
})

const unread = (task) => `- 261012 parked ${task}: ${saidText(`no verdict [${reviewMissing(task)}]`, 'quality')}`

test('a verdict on one device ends the hold of its review, whatever another device did with the answer meanwhile', () => {
  const now = '2026-10-13T07:44Z', [held, other] = [unread('T001'), line('parked', 'T002', 'b')]
  const event = (text, type, own = {}) => applyEvent(text, { type, now, ...own }).text
  const open = [held, other].reduce((text, entry) => event(text, 'inbox-add', { line: entry }), EMPTY_SESSIONS)
  const answered = event(open, 'inbox-answer', { id: 'aaaaaaaa', answer: 'approve', lines: [held, other], requests: [{ line: held }, { line: other }] })
  const request = (entry) => `- 261013 approve aaaaaaaa: ${entry}`
  const undo = { id: 'aaaaaaaa', before: [held, other].map((entry, index) => ({ index, line: entry })) }
  const settled = event(answered, 'requests-settle', { lines: [request(held)] })
  const both = (base, ours, theirs) => [[ours, theirs], [theirs, ours]].map((sides) => { const { inbox, requests } = readSessions(mergeSessions(base, ...sides).text); return { inbox, requests } })
  const twice = (inbox, requests) => [{ inbox, requests }, { inbox, requests }]
  // Taken, taken back or left alone there: the other line of the answer stands as that device left it.
  assert.deepEqual(both(answered, event(answered, 'requests-take'), settled), twice([], []))
  assert.deepEqual(both(answered, event(answered, 'inbox-undo', undo), settled), twice([other], []))
  assert.deepEqual(both(answered, event(answered, 'log', { text: 'x' }), settled), twice([], [request(other)]))
  // The answer came after the last sync.
  assert.deepEqual(both(open, answered, event(open, 'inbox-resolve', { line: held })), twice([], [request(other)]))
  // Without a verdict the taken line holds on, and so does one the other device has not seen.
  assert.deepEqual(both(answered, event(answered, 'requests-take'), event(answered, 'log', { text: 'x' })), twice([held], []))
  assert.deepEqual(both(EMPTY_SESSIONS, event(EMPTY_SESSIONS, 'inbox-add', { line: held }), event(EMPTY_SESSIONS, 'log', { text: 'x' })), twice([held], []))
})

test('a planning that takes the request of a review without a verdict leaves its line in the inbox', async (t) => {
  const { root } = await fixture(t), run = cli(root), lines = [unread('T001'), line('parked', 'T002', 'b')]
  const ids = await seed(run, lines)
  for (const answer of ['approve', 'reject']) {
    const { answerId } = await run(answer, { id: answer === 'approve' ? ids : [ids[0]] })
    const taken = await run('requests', { take: true })
    assert.equal(taken.taken, answer === 'approve' ? 2 : 1)
    const doc = await inboxOf(root)
    assert.deepEqual([doc.inbox, doc.requests], [[lines[0]], []])
    await assert.rejects(run('undo', { answer: answerId }), /기획이 이미 가져가/)
  }
  assert.equal((await run('resolve', { id: [ids[0]] })).ok, true)
  assert.deepEqual((await inboxOf(root)).inbox, [])
})

test('settling one line of an answer is one event, and the answer to the others can still be taken back', async (t) => {
  const { root } = await fixture(t), run = cli(root)
  const lines = [line('decided', 'T001', 'a'), unread('T001'), line('parked', 'T002', 'b'), line('suggest', '-', 'c')]
  const ids = await seed(run, lines), { answerId } = await run('approve', { id: ids.slice(0, 3) })
  const kept = (await inboxOf(root)).requests[1], before = Number(await git(root, 'rev-list', '--count', 'gusta'))
  const view = async () => ({ doc: await inboxOf(root) })
  await reviewLines({ root, tag: 'aa', inbox: (options) => vibeInbox(options, clock), view }).settle('T001', 'T001: reviewed')
  const doc = await inboxOf(root)
  assert.deepEqual([Number(await git(root, 'rev-list', '--count', 'gusta')) - before, doc.inbox, doc.requests, doc.log.length], [1, [lines[3]], [kept], 2])
  const undone = await run('undo', { answer: answerId })
  assert.deepEqual([undone.restored.map(({ line: text }) => text), undone.requestsRemoved, /1개는 돌아오지/.test(undone.note)], [[lines[0], lines[2]], 1, true])
  assert.deepEqual((await inboxOf(root)).inbox, [lines[0], lines[2], lines[3]])
})

test('a level is answered only after its counts, never level 1 or a line without a level', async (t) => {
  const { root } = await fixture(t), run = cli(root)
  const lines = [line('decided', 'T001', 'a'), line('parked', 'T002', 'b'), `${line('waiting', 'T003', 'c')}${until}`, line('decided', '-', 'd', 'cost'), line('decided', '-', 'e', 'experience')]
  const ids = await seed(run, lines), tip = await git(root, 'rev-parse', 'gusta')
  for (const own of [{ dryRun: true }, {}]) {
    const plan = await run('approve', { level: '3', ...own })
    assert.deepEqual([plan.applied, plan.stay, plan.leave, plan.requests, plan.skipped], [false, 1, 1, 1, null])
  }
  for (const own of [{ level: '1', yes: true }, { level: 'none', yes: true }, {}, { id: [ids[0]], level: '3' }, { id: [ids[0]], yes: true }]) await assert.rejects(run('approve', own), /단계|--level/)
  await assert.rejects(run('reject', { level: '3', yes: true }), /하나씩|한 줄씩/)
  assert.equal(await git(root, 'rev-parse', 'gusta'), tip)
  const pinned = await run('approve', { level: '3', ids: `${ids[0]},${ids[4]}` })
  assert.deepEqual([pinned.leave, pinned.skipped, pinned.entries[1].reason, (await inboxOf(root)).inbox.length], [1, 1, 'level', 4])
  const whole = await run('approve', { level: '3', yes: true })
  assert.deepEqual([whole.applied, whole.stay, whole.requests, (await inboxOf(root)).inbox], [true, 1, 1, [lines[2], lines[3], lines[4]]])
})

test('a request reaches the other device, and what it took there cannot be taken back here', async (t) => {
  const { a, b } = await machines(t)
  const here = cli(a), there = cli(b)
  const [id, other] = await seed(here, [line('parked', 'T001', 'a'), line('suggest', '-', 'b')])
  const { answerId } = await there('approve', { id: [id, other] })
  assert.equal((await here('approve', { id: [id] })).entries[0].reason, 'missing')
  // What a start reads through the CLI, before it takes anything, is the whole request text that taking gives.
  const read = JSON.parse((await execute(process.execPath, [bin, 'vibe', 'inbox', 'requests', '--target', a])).stdout)
  assert.match(read.text, /^1\. [\s\S]*\n2\. [\s\S]*suggest/)
  const taken = await here('requests', { take: true })
  assert.deepEqual([taken.taken, taken.text], [2, read.text])
  await assert.rejects(there('undo', { answer: answerId }), /기획이 이미 가져가/)
})
