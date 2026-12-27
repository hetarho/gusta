import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseReleases, formatReleases, addWaiting, release } from '../src/release-doc.mjs'

const HEAD = '---\ngusta-kind: releases\n---\n# RELEASES\n'
const RECORD = HEAD + `
## waiting
- T012 설정 화면에서 언어를 바꿀 수 있다
- - 목록이 더 빨리 열린다

## 1.3.0 | 261220
- T009 알림을 끌 수 있다

## 261101 | 261101
- -
`

test('a record parsed and written again is byte-identical', () => {
  const doc = parseReleases(RECORD)
  assert.deepEqual(doc.errors, [])
  assert.deepEqual(doc.waiting, [{ task: 'T012', text: '설정 화면에서 언어를 바꿀 수 있다' }, { task: null, text: '목록이 더 빨리 열린다' }])
  assert.deepEqual(doc.releases.map(({ name, date, entries }) => [name, date, entries.length]), [['1.3.0', '261220', 1], ['261101', '261101', 0]])
  assert.equal(formatReleases(doc), RECORD)
})

test('a missing record is an empty one, and waiting entries and a release give the documented text', () => {
  const empty = parseReleases(null)
  assert.equal(formatReleases(empty), HEAD + '\n## waiting\n- -\n')
  const waiting = addWaiting(empty, [{ task: 'T001', text: '첫 화면이\n  생겼다 ' }, { text: '오타를 고쳤다' }, { task: '-', text: '색을 바꿨다' }])
  assert.equal(formatReleases(waiting), HEAD + '\n## waiting\n- T001 첫 화면이 생겼다\n- - 오타를 고쳤다\n- - 색을 바꿨다\n')
  assert.deepEqual(empty.waiting, [], 'the input document is not changed')
  const again = addWaiting(waiting, [{ task: 'T001', text: '첫 화면을 고쳤다' }, { task: 'T002', text: '둘째' }])
  assert.deepEqual(again.waiting.map(({ task, text }) => [task, text]), [['T001', '첫 화면을 고쳤다'], [null, '오타를 고쳤다'], [null, '색을 바꿨다'], ['T002', '둘째']])
  const released = release(waiting, { name: '0.2.0', date: '261227' })
  assert.equal(formatReleases(released), HEAD + '\n## waiting\n- -\n\n## 0.2.0 | 261227\n- T001 첫 화면이 생겼다\n- - 오타를 고쳤다\n- - 색을 바꿨다\n')
  assert.deepEqual(parseReleases(formatReleases(released)), { ...released, errors: [] })
})

test('a release with nothing waiting is a release without entries, newest first', () => {
  const first = release(parseReleases(null), { name: '0.1.0', date: '261226' })
  const second = release(first, { name: '261227', date: '261227' })
  const text = HEAD + '\n## waiting\n- -\n\n## 261227 | 261227\n- -\n\n## 0.1.0 | 261226\n- -\n'
  assert.equal(formatReleases(second), text)
  assert.deepEqual(parseReleases(text).errors, [])
})

test('invalid entries and releases are refused', () => {
  const doc = parseReleases(null)
  for (const entry of [{ task: 'T1', text: 'a' }, { task: 'ARCH-1', text: 'a' }, { task: 'T001', text: ' \n ' }, { task: 'T001' }]) assert.throws(() => addWaiting(doc, [entry]), /release entry/)
  for (const target of [{ name: '', date: '261227' }, { name: 'waiting', date: '261227' }, { name: 'a | b', date: '261227' }, { name: '1.0.0', date: '2026-12-27' }, { name: '1.0.0' }]) assert.throws(() => release(doc, target), /Invalid release/)
})

test('what breaks the skeleton is listed as errors', () => {
  const broken = (text, pattern) => {
    const { errors } = parseReleases(text)
    assert.ok(errors.some((error) => pattern.test(error)), `${pattern} not in ${JSON.stringify(errors)}`)
  }
  broken('', /frontmatter/)
  broken(RECORD.replace('gusta-kind: releases', 'gusta-kind: report'), /frontmatter/)
  broken(RECORD.replace('## waiting\n', ''), /before ## waiting/)
  broken(HEAD + '\n## 1.0.0 | 261220\n- -\n', /first part is ## waiting/)
  broken(RECORD + '\n## waiting\n- -\n', /appears once/)
  broken(RECORD.replace('## 1.3.0 | 261220', '## 1.3.0'), /release heading/)
  broken(RECORD.replace('| 261220', '| 2026-12-20'), /YYMMDD/)
  broken(RECORD.replace('| 261220', '| 261001'), /newest first/)
  broken(RECORD.replace('- T009 알림을 끌 수 있다', '- 알림을 끌 수 있다'), /not an entry line/)
  broken(RECORD.replace('- T009 알림을 끌 수 있다', '- T009'), /not an entry line/)
  broken(RECORD.replace('- T009 알림을 끌 수 있다\n', ''), /`- -` alone/)
  broken(RECORD.replace('- T009 알림을 끌 수 있다', '- T009 알림\n- -'), /`- -` alone/)
  broken(RECORD.replace('- T009 알림을 끌 수 있다', 'released from main'), /not an entry line/)
})
