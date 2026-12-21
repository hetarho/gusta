import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { planUnits } from '../src/task-graph.mjs'

const source = readFileSync(new URL('../vscode/chat/view/board.js', import.meta.url), 'utf8')
const task = (id, extra) => ({ id, title: 'Example', st: 'todo', deps: [], ...extra })

// Use the graph's unit flags for every member, just as the project monitor does.
const graph = planUnits([
  task('T101'),
  task('T102', { explore: '5m' }),
  task('T103', { deps: ['T102'] }),
  task('T104', { deps: ['T103'] }),
  task('T105', { lane: 'pair', st: 'blocked@260101' }),
  task('T106', { lane: 'pair' }),
], []).flatMap(({ tasks, waitingOn, ready, mainSession }) =>
  tasks.map(entry => ({ ...entry, waitingOn, ready, mainSession, conflicts: [] })))

// Feed the Tasks panel a monitor response and read its text without opening VS Code.
function render(tasks, language = 'en', warnings = []) {
  const element = (_, text) => ({
    text, children: [], classList: { add() {} },
    append(...items) { this.children.push(...items) },
    replaceChildren(...items) { this.children = items },
  })
  const nodes = new Map()
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element('div'))
    return nodes.get(selector)
  }
  let request
  const panel = runInNewContext(source + '\nworkPanel()', {
    $, $$: () => [], element, Option: class {}, state: { connection: 'ready' },
    document: { addEventListener() {}, createTextNode: text => ({ text }) },
    t: (en, ko) => language === 'ko' ? ko : en, send: (_, data) => { request = data.request },
    clearTimeout() {}, setTimeout() {},
  })
  panel.sync({})
  panel.openTasks()
  panel.receive({ request, result: { tasks, work: null, groups: [], history: [], omitted: {}, errors: [], warnings } })
  const text = node => [node.text, ...(node.children || []).map(text)].filter(Boolean).join(' ')
  return $('#board').children.map(text)
}

test('only the eligible unit appears under Ready now and held tasks precede their waiting chains', () => {
  assert.deepEqual(graph.map(task => task.ready), [true, false, false, false, false, false])
  const lines = render(graph)
  assert.match(lines[0], /^Ready now · 1 .*T101/)
  assert.doesNotMatch(lines[0], /T102|T106/)
  assert.ok(lines.includes('Not ready for assignment · 2'))
  assert.ok(lines.some(line => /Ask the coordinator in Chat what.*needed/.test(line)))
  const rows = lines.filter(line => /^T\d/.test(line))
  assert.deepEqual(rows.map(row => row.slice(0, 4)), ['T102', 'T106', 'T103', 'T104', 'T105'])
  assert.match(rows[0], /Coordinator only/)
  assert.match(rows[1], /Lane pair$/)
  assert.doesNotMatch(rows[1], /Coordinator only|Waits on|Shares files|Blocked/)
  assert.match(rows[2], /Waits on T102 \(Coordinator only\)/)
  assert.match(rows[3], /Waits on T103 \(Waiting\)/)
  assert.ok(lines.includes('After 2 steps'))
})

test('a known dependency and a file conflict keep their explanations in the same waiting step', () => {
  const busy = { ...graph[0], id: 'T107', st: 'doing@260101.ab', ready: false }
  const waiting = { ...graph[0], ready: false, waitingOn: ['T106'], conflicts: [busy.id] }
  const lines = render([busy, graph.at(-1), waiting])
  assert.ok(lines.includes('Waiting · 1'))
  assert.ok(lines.includes('Next'))
  assert.match(lines.at(-1), /Waits on T106 \(Not ready\) · Shares files with T107 \(In progress\)/)
})

test('an explicit hold alone provides localized guidance without inventing a dependency', () => {
  const held = { ...graph[0], ready: false }
  const lines = render([held], 'ko')
  assert.match(lines[0], /^지금 시작 가능 · 0/)
  assert.ok(lines.includes('배정 불가 · 1'))
  assert.ok(lines.includes('대화에서 조정자에게 시작 조건을 확인하세요.'))
  assert.equal(lines.filter(line => line.includes(held.id)).length, 1)
  assert.doesNotMatch(lines.join(' '), /선행|경로 중복|조정자 전용|차단|다음 차례/)
  assert.match(render([graph[1]], 'ko').join(' '), /조정자 전용/)
  const warned = render([held], 'en', ['Issue'])
  assert.match(warned.join(' '), /Resolve the issues above first\./)
  assert.doesNotMatch(warned.join(' '), /Ask the coordinator/)
})
