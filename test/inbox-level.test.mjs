import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { CLI_LINE_NAMES, INBOX_PART, INBOX_SUBJECTS, cliLine, gradedText, levelOf, partProblems, readGraded } from '../src/inbox-level.mjs'
import { EMPTY_SESSIONS, applyEvent, inboxEntries, mergeSessions, readSessions } from '../src/coord-doc.mjs'
import { waitOf } from '../src/external-wait.mjs'
import { vibeSession, vibeStatus } from '../src/vibe.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { coordWrite } from '../src/vibe-coord.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

const at = { coord: { now: () => new Date('2026-10-13T07:44:00Z') } }
const parts = { why: 'it costs money', result: 'the build is faster', detail: 'runner → large (alt: small | "none") ← time' }
const none = { level: null, subject: null, why: null, result: null, detail: null }
const refusal = (pattern) => (error) => pattern.test(error.message) && ['--about', '--why', '--result', '--detail'].every((name) => error.details[0].includes(name)) && Object.keys(INBOX_SUBJECTS).every((name) => error.details[1].includes(name))

test('each subject has its level, and a level that is not the subject\'s reads as no level', () => {
  assert.deepEqual({ ...INBOX_SUBJECTS }, { direction: 1, cost: 1, deletion: 1, privacy: 1, security: 1, experience: 2, quality: 3, speed: 3, upkeep: 3, record: 4 })
  assert.deepEqual([levelOf('toString'), levelOf(undefined)], [null, null])
  const text = gradedText('cost', parts)
  assert.equal(text, 'L1 cost ¦ it costs money ¦ the build is faster ¦ runner → large (alt: small | "none") ← time')
  assert.deepEqual(readGraded(text), { level: 1, subject: 'cost', ...parts })
  for (const other of [text.replace('L1', 'L2'), text.replace('cost', 'money'), `${text} ¦ more`, 'L1 cost ¦ a ¦ b', 'runtime → node (alt: deno)']) assert.deepEqual(readGraded(other), none, other)
})

test('an entry keeps the whole text; the detail leaves the until clause out, and a line without a level has no parts', () => {
  const clause = ' — until@host: `test "¦" = "¦"`', text = `${gradedText('upkeep', parts)}${clause}`
  const [graded, plain] = inboxEntries([`- 261013 waiting T001: ${text}`, '- 261013 decided T002: old (alt: new)'])
  assert.deepEqual([graded.text, graded.level, graded.detail, waitOf(graded).command], [text, 3, parts.detail, 'test "¦" = "¦"'])
  assert.deepEqual([plain.text, plain.level, plain.subject, plain.why, plain.result, plain.detail], ['old (alt: new)', null, null, null, null, null])
})

test('every line the CLI writes by itself can be written in the owner\'s language, whatever its detail holds', () => {
  for (const name of CLI_LINE_NAMES) {
    const [en, ko, other, unset] = ['en', 'ko', 'fr', undefined].map((lang) => cliLine(name, lang, ['failed ¦ at\r\n line 2', '실패 ¦ 2행']))
    for (const { about, ...parts } of [en, ko]) assert.deepEqual([levelOf(about) !== null, partProblems(parts)], [true, { missing: [], wrong: [] }], name)
    assert.deepEqual([en.detail, ko.detail, other, unset], ['failed at line 2', '실패 2행', en, en])
    assert.deepEqual([en, ko].map(({ why, result }) => [why, result].map((text) => /[가-힣]/.test(text))), [[false, false], [true, true]], name)
  }
  assert.deepEqual(['spendCap', 'secretLeak', 'taskTaken', 'routeChanged'].map((name) => cliLine(name, 'ko', 'x').about), ['cost', 'security', 'record', 'record'])
  assert.equal(cliLine('login', 'ko', 'one text').detail, 'one text')
})

test('a line without a level is kept as it is by a read, by the merge of two devices and by the settling of another line', () => {
  const old = '- 261012 parked T001: saved before the rule', graded = `- 261013 decided T002: ${gradedText('speed', parts)}`
  const base = applyEvent(EMPTY_SESSIONS, { type: 'inbox-add', line: old }).text
  const ours = applyEvent(base, { type: 'inbox-add', line: graded }).text, theirs = applyEvent(base, { type: 'inbox-add', line: '- 261013 suggest -: tidy' }).text
  const merged = mergeSessions(base, ours, theirs).text
  assert.deepEqual(readSessions(merged).inbox, [old, graded, '- 261013 suggest -: tidy'])
  assert.deepEqual(inboxEntries(readSessions(merged).inbox).map(({ line, level }) => [line, level]), [[old, null], [graded, 3], ['- 261013 suggest -: tidy', null]])
  assert.deepEqual(readSessions(applyEvent(merged, { type: 'inbox-resolve', line: graded }).text).inbox, [old, '- 261013 suggest -: tidy'])
})

test('vibe inbox add writes the subject, its level and the parts, and names everything a refused line lacks', async (t) => {
  const { root, temporary } = await fixture(t)
  const add = (own) => vibeInbox({ targetRoot: root, step: 'add', kind: 'parked', ...own }, at)
  const { line } = await add({ ref: ['T001'], about: 'cost', ...parts, until: 'test -f done' })
  assert.match(line, /^- 261013 parked T001: L1 cost ¦ it costs money ¦ the build is faster ¦ runner → .* ← time — until@\S+: `test -f done`$/)
  const before = await git(root, 'rev-parse', 'gusta'), file = path.join(temporary, 'parts.txt')
  const refused = [
    [{ text: 'free text' }, /빠진 부분: about·why·result·detail; --text는 받지 않습니다/],
    [parts, /빠진 부분: about\./],
    [{ about: 'money', ...parts }, /모르는 주제: money/],
    [{ about: 'cost', ...parts, why: ' ', detail: '' }, /빠진 부분: why·detail/],
    [{ about: 'cost', ...parts, detail: 'a ¦ b' }, /detail에 구분 기호 ¦/],
    [{ about: 'cost', ...parts, result: 'a\nb' }, /result에 줄바꿈/],
    [{ about: 'cost', ...parts, detail: 'a — until@here: `true`' }, /detail에 until@ 절/],
    [{ about: 'cost', ...parts, why: 'x'.repeat(INBOX_PART.max + 1) }, /why가 200자를 넘습니다\(201자\)/],
    ['why: a\nwhy: b\nlevel: 1\n\nresult: c', /빠진 부분: detail; .*why:이 두 번.*"level: 1"/],
  ]
  for (const [own, pattern] of refused) {
    if (typeof own === 'string') await writeFile(file, own)
    await assert.rejects(add(typeof own === 'string' ? { about: 'cost', file } : own), refusal(pattern))
  }
  for (const text of ['kept (alt: redo)', gradedText('cost', parts).replace('L1', 'L2')]) await assert.rejects(vibeInbox({ targetRoot: root, step: 'add', line: `- 261013 parked T001: ${text}` }, at), refusal(/L<단계> <주제>/))
  await assert.rejects(add({ kind: 'waiting', about: 'cost', ...parts }), /완료 조건이 필요합니다/)
  assert.equal(await git(root, 'rev-parse', 'gusta'), before)
  assert.equal((await add({ about: 'cost', ...parts, why: '가'.repeat(INBOX_PART.max) })).added, true)
})

test('list filters and counts by level, status carries the level, and a rewrite keeps the subject, the level and the clause', async (t) => {
  const { root, temporary } = await fixture(t)
  const add = (own) => vibeInbox({ targetRoot: root, step: 'add', ...own }, at), list = (own) => vibeInbox({ targetRoot: root, step: 'list', ...own })
  const wait = await add({ kind: 'parked', ref: ['T001'], about: 'cost', ...parts, until: 'test -f done' })
  await add({ kind: 'suggest', about: 'speed', ...parts })
  const old = '- 261001 parked T002: saved before the rule'
  const state = path.join(root, 'spec/STATE.md')
  await writeFile(state, `${await git(root, 'show', 'HEAD:spec/STATE.md')}\n\n## inbox\n${old}\n`)
  assert.deepEqual((await list()).counts, { 1: 1, 2: 0, 3: 1, 4: 0, none: 1 })
  const ungraded = await list({ level: 'none' })
  assert.deepEqual([ungraded.count, ungraded.inbox.map(({ line, level }) => [line, level]), ungraded.counts[1]], [1, [[old, null]], 1])
  assert.deepEqual((await list({ level: '1' })).inbox.map(({ subject, why }) => [subject, why]), [['cost', parts.why]])
  await assert.rejects(list({ level: '5' }), /--level은 1\|2\|3\|4\|none/)
  const { inbox, counts } = await vibeStatus({ targetRoot: root })
  assert.deepEqual([inbox.map(({ level, subject }) => [level, subject]), counts.inbox], [[[1, 'cost'], [3, 'speed'], [null, null]], 3])
  assert.equal((await vibeStatus({ targetRoot: root, section: 'inbox' })).inbox[0].detail, parts.detail)

  const file = path.join(temporary, 'rewrite.txt')
  const rewrite = async (row) => { await writeFile(file, `${row}\n`); return vibeInbox({ targetRoot: root, step: 'rewrite', file }, at) }
  const json = (own) => JSON.stringify({ id: wait.id, why: '비용이 든다', result: '빌드가 빨라진다', detail: '큰 러너 (대안: 작은 러너)', ...own })
  // The free text form is for a line without a level.
  assert.deepEqual((await rewrite(`${wait.id} 비용이 든다`)).skipped, [{ id: wait.id, reason: 'format' }])
  assert.deepEqual((await rewrite(json({ why: 'x'.repeat(INBOX_PART.max + 1) }))).skipped, [{ id: wait.id, reason: 'format', part: 'why' }])
  const { replaced: [next] } = await rewrite(json())
  assert.equal(next.line, `- 261013 parked T001: L1 cost ¦ 비용이 든다 ¦ 빌드가 빨라진다 ¦ 큰 러너 (대안: 작은 러너)${wait.line.slice(wait.line.indexOf(' — until@'))}`)
  assert.notEqual(next.newId, wait.id)
})

test('one rewrite file grades and translates saved lines, skips each line it cannot take and keeps everything but the text', async (t) => {
  const { root, temporary } = await fixture(t)
  const file = path.join(temporary, 'grade.txt'), clause = ' — until@host: `test -f done`'
  const old = [`- 261001 parked T001 ARCH-1: needs a runner | paid${clause}`, '- 261002 suggest -: tidy', '- 261003 decided T002: a (alt: b)', '- 261004 decided T003: kept (alt: redo)']
  const graded = `- 261005 decided T001: ${gradedText('speed', parts)}`
  await writeFile(path.join(root, 'spec/STATE.md'), `${await git(root, 'show', 'HEAD:spec/STATE.md')}\n`)
  // Lines of before the levels get in as another version left them.
  const context = await vibeSession({ targetRoot: root })
  await coordWrite(context, (current) => ({ text: [...old, graded].reduce((text, line) => applyEvent(text, { type: 'inbox-add', line }).text, current) }))
  const listed = (await vibeInbox({ targetRoot: root, step: 'list', level: 'none' })).inbox
  assert.deepEqual(listed.map(({ line }) => line), old)
  const [wait, tidy, choice, kept] = listed.map(({ id }) => id), [{ id: done }] = (await vibeInbox({ targetRoot: root, step: 'list', level: '3' })).inbox
  const run = async (...rows) => { await writeFile(file, rows.map((row) => typeof row === 'string' ? row : JSON.stringify(row)).join('\n')); return vibeInbox({ targetRoot: root, step: 'rewrite', file }, at) }
  const before = await git(root, 'rev-list', '--count', 'gusta')
  const result = await run({ id: wait, about: 'cost', ...parts }, `${tidy} 정리 (대안: 유지)`, '', { id: choice, about: 'cost', ...parts, level: '4' }, '{"id":',
    { id: kept, about: 'money', ...parts }, { id: done, about: 'record', ...parts }, { id: 'deadbeef', about: 'cost', ...parts })
  assert.deepEqual(result.skipped, [{ id: choice, reason: 'key', part: 'level' }, { id: null, reason: 'format', part: 'json', row: 5 },
    { id: kept, reason: 'format', part: 'about' }, { id: done, reason: 'graded' }, { id: 'deadbeef', reason: 'missing' }])
  assert.deepEqual(result.replaced.map(({ id, line }) => [id, line]), [[wait, `- 261001 parked T001 ARCH-1: ${gradedText('cost', parts)}${clause}`], [tidy, '- 261002 suggest -: 정리 (대안: 유지)']])
  assert.equal(Number(await git(root, 'rev-list', '--count', 'gusta')) - Number(before), 1)
  const tip = await git(root, 'rev-parse', 'gusta')
  const refused = await run({ id: kept, ...parts }, { id: kept, about: 'cost', ...parts, why: '' }, { id: choice, about: 'cost', ...parts, detail: 'a ¦ b' })
    .then(() => null, (error) => error.message)
  assert.match(refused, /같은 id/)
  assert.deepEqual((await run({ id: kept, ...parts }, { id: choice, about: 'cost', ...parts, detail: 'a ¦ b' }, { id: 7 })).skipped,
    [{ id: kept, reason: 'format', part: 'about' }, { id: choice, reason: 'format', part: 'detail' }, { id: null, reason: 'format', part: 'id', row: 3 }])
  for (const text of ['L1 cost ¦ a ¦ b ¦ c', 'a ¦ b', `text${clause}`]) assert.deepEqual((await run(`${kept} ${text}`)).skipped, [{ id: kept, reason: 'format' }])
  assert.equal(await git(root, 'rev-parse', 'gusta'), tip)
})
