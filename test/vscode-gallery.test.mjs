import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = name => readFile(new URL('../vscode/chat/view/' + name + '.js', import.meta.url), 'utf8')
const gallery = await source('gallery')
const main = await source('main')
const yammy = main.slice(main.indexOf('function canRunYammy('), main.indexOf('function updateComposer('))
const submit = main.slice(main.indexOf('function submit('), main.indexOf("window.addEventListener('message'"))
const saved = { id: 'yammy:sample', kind: 'yammy', revision: 'a'.repeat(64), selected: ['one'],
  title: 'untrusted title', options: [{ id: 'one', title: 'untrusted option' }, { id: 'two', title: 'other' }] }

// Exercise the gallery and the real composer together without a VS Code window.
function open(group = saved, language = 'en') {
  const element = (tag, text, style) => ({
    tag, text, style, items: [], classList: { toggle() {} }, setAttribute() {}, prepend() {},
    append(...items) { this.items.push(...items) }, replaceChildren() { this.items = [] },
  })
  const nodes = new Map(), calls = []
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element('div'))
    return nodes.get(selector)
  }
  const context = {
    state: { choices: true, connection: 'ready', provider: 'codex', access: 'acceptEdits' },
    input: { value: 'unsent message' }, mode: 'research', files: ['local.txt'], pending: false,
    t: (en, ko) => language === 'ko' ? ko : en, localTool: name => ['claude', 'codex'].includes(name), panel: { chat() {} },
    send: (type, data) => calls.push({ type, ...data }), updateComposer() {}, icon() {},
    $, element, Option: class {}, setTimeout, clearTimeout,
  }
  const view = runInNewContext([gallery, yammy, submit, 'choiceGallery()'].join('\n'), context)
  view.sync({ gate: false, reset: true })
  view.receive({ request: calls[0].request, result: { groups: [group] } })
  const button = $('#saveBar').items.find(node => node.style === 'primary')
  const reply = (groups, warnings) => view.receive({ request: calls[1].request, result: { groups, warnings } })
  return { button, reply, calls, context, $ }
}

for (const kind of ['yammy', 'sketch', 'showcase']) {
  test(kind + ' continuation confirms the saved revision and preserves the composer', () => {
    const group = { ...saved, kind, id: kind + ':sample' }
    const { button, reply, calls, context } = open(group, kind === 'sketch' ? 'ko' : 'en')
    button.onclick()
    assert.deepEqual(calls.map(c => c.action), ['list', 'list'])
    reply([group])
    reply([group])
    assert.equal(calls.length, 3)
    assert.equal(calls[2].type, 'submit')
    assert.equal(calls[2].text.startsWith('/gusta-yammy '), kind === 'yammy')
    assert.ok(calls[2].text.includes(group.id + ', revision ' + group.revision))
    assert.doesNotMatch(calls[2].text, /untrusted|unsent|local.txt|scout/)
    assert.equal(context.input.value, 'unsent message')
    assert.equal(context.mode, 'research')
    assert.deepEqual(context.files, ['local.txt'])
  })
}

test('a Google chat sends only a confirmed Yammy selection to the agy approval flow', () => {
  const { button, reply, calls, context } = open()
  Object.assign(context.state, { provider: 'google', agyYammy: true })
  button.onclick()
  reply([saved])
  assert.match(calls[2].text, /^\/gusta-yammy /)
  assert.ok(calls[2].text.includes(saved.id + ', revision ' + saved.revision))
  assert.doesNotMatch(calls[2].text, /untrusted|unsent/)
  assert.equal(context.input.value, 'unsent message')
})

test('a stale, missing, cleared or unconfirmed selection cannot start a chat turn', () => {
  for (const [groups, warnings] of [
    [[{ ...saved, selected: ['two'], revision: 'b'.repeat(64) }]], [[]],
    [[{ ...saved, selected: [] }]], [[saved], ['sync unavailable']],
  ]) {
    const { button, reply, calls, $ } = open()
    button.onclick()
    reply(groups, warnings)
    assert.equal(calls.length, 2)
    assert.match($('#choiceNotice').textContent, /Review Choices/)
  }
  for (const extra of [{ id: 'yammy:sample:extra' }, { revision: 'invalid' }]) {
    assert.equal(open({ ...saved, ...extra }).button.text, 'Prepare for review')
  }
})

test('a busy chat or missing provider during refresh leaves the draft intact', () => {
  for (const change of [{ active: true }, { approval: {} }, { connection: 'offline' }, { provider: null }]) {
    const { button, reply, calls, context, $ } = open()
    $('#provider').click = () => {}
    button.onclick()
    Object.assign(context.state, change)
    reply([saved])
    assert.equal(calls.length, 2)
    assert.equal(context.input.value, 'unsent message')
    assert.deepEqual(context.files, ['local.txt'])
  }
})

test('a showcase opens its running prototypes or asks the coordinator to start them by id', () => {
  const group = { ...saved, kind: 'showcase', id: 'showcase:sample', selected: [] }
  const action = view => view.$('#cards').items.flatMap(node => node.items).find(node => node.style === 'preview')
  const live = open({ ...group, hub: 'http://localhost:4100' })
  assert.equal(action(live).text, 'View prototypes')
  action(live).onclick()
  assert.deepEqual([live.calls.length, live.calls[1].action, live.calls[1].id, live.calls[1].revision], [2, 'preview', group.id, group.revision])
  const idle = open(group)
  assert.equal(action(idle).text, 'Start prototypes')
  action(idle).onclick()
  assert.deepEqual([idle.calls.length, idle.calls[1].type], [2, 'submit'])
  assert.ok(idle.calls[1].text.includes(group.id))
  assert.doesNotMatch(idle.calls[1].text, /untrusted|unsent|local.txt|scout/)
  assert.equal(idle.context.input.value, 'unsent message')
  const waiting = open(group)
  waiting.context.state.active = true
  action(waiting).onclick()
  assert.equal(waiting.calls.length, 1)
  // A sketch keeps the gallery preview.
  assert.equal(action(open({ ...group, kind: 'sketch', id: 'sketch:sample' })).text, 'Open in browser')
})
