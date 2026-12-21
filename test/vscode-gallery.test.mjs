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
function open(group = saved, language = 'en', others = []) {
  const element = (tag, text, style) => ({
    tag, text, style, items: [], classList: { toggle() {} }, setAttribute() {}, prepend() {}, focus() { context.focused = this },
    showModal() { this.open = true }, close() { this.open = false },
    append(...items) { this.items.push(...items) }, replaceChildren() { this.items = [] },
  })
  const nodes = new Map(), calls = []
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element('div'))
    return nodes.get(selector)
  }
  const context = {
    state: { choices: true, connection: 'ready', provider: 'codex', access: 'acceptEdits' },
    input: { value: 'unsent message' }, mode: 'research', pending: false,
    t: (en, ko) => language === 'ko' ? ko : en, localTool: name => ['claude', 'codex', 'agy'].includes(name), panel: { chat() {} },
    send: (type, data) => calls.push({ type, ...data }), updateComposer() {}, icon() {},
    $, element, Option: class {}, setTimeout, clearTimeout,
  }
  const view = runInNewContext([gallery, yammy, submit, 'choiceGallery()'].join('\n'), context)
  view.sync({ gate: false, reset: true })
  view.receive({ request: calls[0].request, result: { groups: [group, ...others] } })
  const button = $('#saveBar').items.find(node => node.style === 'primary')
  const reply = (groups, warnings) => view.receive({ request: calls[1].request, result: { groups, warnings } })
  return { button, reply, calls, context, $, view }
}
const all = (node, match) => !node ? [] : [...(match(node) ? [node] : []), ...(node.items ?? []).flatMap(item => all(item, match))]
// The confirmation sheet holds every write until the person accepts it.
const accept = ({ $ }, why) => {
  assert.equal($('#confirm').open, true)
  if (why !== undefined) $('#whyInput').value = why
  $('#confirm form').onsubmit({ preventDefault() {} })
}
const press = (view, text) => {
  all(view.$('#cards'), node => node.text === text)[0].onclick()
  if (view.$('#confirm').open) accept(view)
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
    assert.doesNotMatch(calls[2].text, /untrusted|unsent|scout/)
    assert.equal(context.input.value, 'unsent message')
    assert.equal(context.mode, 'research')
  })
}

test('an agy chat with edit access sends only a confirmed Yammy selection to /gusta-yammy', () => {
  const { button, reply, calls, context } = open()
  Object.assign(context.state, { provider: 'agy', access: 'acceptEdits' })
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
  assert.doesNotMatch(idle.calls[1].text, /untrusted|unsent|scout/)
  assert.equal(idle.context.input.value, 'unsent message')
  const waiting = open(group)
  waiting.context.state.active = true
  action(waiting).onclick()
  assert.equal(waiting.calls.length, 1)
  // A sketch keeps the gallery preview.
  assert.equal(action(open({ ...group, kind: 'sketch', id: 'sketch:sample' })).text, 'Open in browser')
})

test('a pending set asks its question and saves the option chosen on its card', () => {
  const group = { ...saved, kind: 'showcase', id: 'showcase:sample', selected: [] }
  const { calls, $, view } = open(group)
  assert.equal($('#saveBar').hidden, true)
  assert.equal(all($('#cards'), node => node.tag === 'input').length, 0)
  const choices = () => all($('#cards'), node => node.style === 'choose')
  assert.deepEqual(choices().map(node => [node.text, node.disabled]), [['Choose this', false], ['Choose this', false]])
  choices()[1].onclick()
  assert.equal(calls.length, 1, 'nothing is sent while the sheet is open')
  assert.deepEqual(all($('#confirmOptions'), node => node.text === 'other').length, 1)
  $('#confirmCancel').onclick()
  assert.deepEqual([$('#confirm').open, calls.length], [false, 1])
  choices()[1].onclick()
  accept({ $ }, ' clear flow ')
  assert.deepEqual([calls[1].action, calls[1].id, calls[1].revision, [...calls[1].selected], calls[1].why],
    ['select', group.id, group.revision, ['two'], 'clear flow'])
  view.receive({ request: calls[1].request, result: { groups: [{ ...group, selected: ['two'], revision: 'b'.repeat(64) }] } })
  assert.deepEqual(choices().map(node => [node.text, node.disabled]), [['Choose this', false], ['Chosen', true]])
  assert.equal($('#saveBar').items.find(node => node.style === 'primary').text, 'Apply and continue')
})

const footerButton = ($, text) => all($('#saveBar'), node => node.tag === 'button' && node.text === text)[0]
function toggleOption($, index) {
  const box = all($('#cards'), node => node.type === 'checkbox')[index]
  box.checked = !box.checked
  box.onchange()
}

test('only a saved selection can be cleared and a nonempty draft still saves', () => {
  const { $, calls, reply } = open({ ...saved, selected: [] })
  toggleOption($, 0)
  toggleOption($, 0)
  assert.equal($('#saveBar').hidden, true)
  assert.equal(footerButton($, 'Clear selection'), undefined)
  toggleOption($, 0)
  footerButton($, 'Save selection').onclick()
  accept({ $ })
  assert.deepEqual([calls[1].action, ...calls[1].selected], ['select', 'one'])
  reply([saved])
  toggleOption($, 0)
  assert.equal(footerButton($, 'Save selection'), undefined)
  assert.equal(footerButton($, 'Clear selection').style, 'primary')
  footerButton($, 'Reset draft').onclick()
  assert.equal(all($('#cards'), node => node.type === 'checkbox')[0].checked, true)
  assert.equal(calls.length, 2)
})

test('unticking the last option offers to clear the saved items and lets the user back out', () => {
  const { $, calls, context, reply } = open({ ...saved, selected: ['one', 'two'] })
  toggleOption($, 0)
  assert.ok(footerButton($, 'Save selection'))
  toggleOption($, 1)
  assert.equal(calls.length, 1)
  footerButton($, 'Clear selection').onclick()
  assert.equal($('#confirm').open, true)
  assert.equal(context.focused, $('#confirmCancel'))
  assert.equal($('#confirmAccept').textContent, 'Clear selection')
  assert.deepEqual($('#confirmOptions').items.map(item => item.items[1].text), ['untrusted option', 'other'])
  assert.match($('#confirmEffect').textContent, /this device.*options.*work/i)
  assert.equal($('#confirmWhy').hidden, true)
  $('#confirmCancel').onclick()
  assert.equal($('#confirm').open, false)
  footerButton($, 'Clear selection').onclick()
  $('#confirm').oncancel()
  $('#confirm').close()
  assert.equal(calls.length, 1)
  footerButton($, 'Clear selection').onclick()
  accept({ $ })
  $('#confirm form').onsubmit({ preventDefault() {} })
  reply([{ ...saved, selected: [], revision: 'b'.repeat(64) }])
  assert.deepEqual(calls.slice(1), [{ type: 'choices', action: 'clear', id: saved.id, revision: saved.revision, request: calls[1].request }])
  assert.equal($('#saveBar').hidden, true)
  assert.equal(all($('#cards'), node => node.style === 'choose').length, 2)
})

test('a shared Showcase confirms a direct clear in Korean and ignores a late result', () => {
  const group = { ...saved, kind: 'showcase', id: 'showcase:sample', shared: true }
  const { $, calls, context, view, reply } = open(group, 'ko')
  footerButton($, '선택 해제').onclick()
  assert.equal(calls.length, 1)
  assert.equal(context.focused, $('#confirmCancel'))
  assert.equal($('#confirmAccept').textContent, '선택 해제')
  assert.match($('#confirmTitle').textContent, /선택.*해제/)
  assert.match($('#confirmEffect').textContent, /모든 기기.*후보.*작업/)
  assert.deepEqual($('#confirmOptions').items.map(item => item.items[1].text), ['untrusted option'])
  accept({ $ })
  assert.deepEqual([calls[1].action, calls[1].id, calls[1].revision], ['clear', group.id, group.revision])
  view.sync({ gate: false, reset: true })
  reply([{ ...group, selected: [] }])
  assert.equal($('#refreshChoices').disabled, true)
  view.receive({ request: calls[2].request, result: { groups: [group] } })
  assert.ok(footerButton($, '선택 해제'))
  assert.deepEqual(calls.map(call => call.action), ['list', 'clear', 'list'])
})

test('a changed revision invalidates an open clear confirmation', () => {
  const { $, calls, view, reply } = open()
  footerButton($, 'Clear selection').onclick()
  view.refresh()
  reply([{ ...saved, revision: 'b'.repeat(64), selected: ['two'] }])
  accept({ $ })
  assert.deepEqual(calls.map(call => call.action), ['list', 'list'])
  assert.match($('#choiceNotice').textContent, /Options changed/)
})

test('sets still awaiting a decision stay listed at the top', () => {
  const first = { ...saved, kind: 'sketch', id: 'sketch:first', title: 'first', selected: [] }
  const second = { ...first, id: 'sketch:second', title: 'second' }
  const { $ } = open(saved, 'en', [first, second])
  const strip = () => all($('#cards'), node => node.style === 'decideNow')[0]
  assert.deepEqual(strip().items.slice(1).map(node => node.text), ['Sketch · first', 'Sketch · second'])
  assert.equal(all($('#cards'), node => node.style === 'topic')[0].text, 'first')
  strip().items[2].onclick()
  assert.equal(all($('#cards'), node => node.style === 'topic')[0].text, 'second')
})

test('discarding every option ends the planning in chat with the stored revision', () => {
  const group = { ...saved, kind: 'sketch', id: 'sketch:sample', selected: [] }
  const closed = { ...group, revision: 'c'.repeat(64), archived: true, discarded: true }
  const busy = open(group)
  busy.context.state.active = true
  press(busy, 'Discard all and end this planning')
  assert.equal(busy.calls.length, 1)
  for (const stored of [{ ...closed, discarded: undefined }, { ...closed, id: 'sketch:other' }, undefined]) {
    const view = open(group)
    press(view, 'Discard all and end this planning')
    view.view.receive({ request: view.calls[1].request, result: { groups: [], group: stored } })
    assert.equal(view.calls.length, 2)
  }
  const done = open(group)
  press(done, 'Discard all and end this planning')
  const { calls, context, view } = done
  assert.deepEqual([calls[1].action, calls[1].id, calls[1].revision], ['discard', group.id, group.revision])
  view.receive({ request: calls[1].request, result: { groups: [], group: closed, notice: 'untrusted notice' } })
  assert.equal(calls[2].type, 'submit')
  assert.ok(calls[2].text.startsWith('I discarded every option in Choices (' + group.id + ', revision ' + closed.revision + '). End this planning.'))
  assert.doesNotMatch(calls[2].text, /untrusted|unsent|local.txt/)
  assert.equal(context.input.value, 'unsent message')
})

test('Yammy discards for new options through its command or ends without a chat turn', () => {
  const group = { ...saved, selected: [] }
  const closed = { ...group, revision: 'c'.repeat(64), archived: true, discarded: true }
  const renew = open(group)
  press(renew, 'Discard all and ask for new options')
  renew.view.receive({ request: renew.calls[1].request, result: { groups: [], group: closed } })
  assert.ok(renew.calls[2].text.startsWith('/gusta-yammy I discarded every option in Choices (' + group.id + ', revision ' + closed.revision + '). Make new options.'))
  const end = open(group)
  end.context.state.active = true
  press(end, 'Discard all and end this run')
  assert.deepEqual([end.calls[1].action, end.calls[1].id], ['discard', group.id])
  end.view.receive({ request: end.calls[1].request, result: { groups: [], group: closed, notice: 'Discarded' } })
  assert.equal(end.calls.length, 2)
  assert.equal(end.$('#choiceNotice').textContent, 'Discarded')
})

test('words typed for a set reach chat after its revision is confirmed', () => {
  const group = { ...saved, kind: 'sketch', id: 'sketch:sample', selected: [] }
  const type = (view, text) => {
    const box = all(view.$('#cards'), node => node.tag === 'textarea')[0]
    box.value = text
    box.oninput()
    return box
  }
  const ask = view => all(view.$('#cards'), node => node.style === 'secondary')[0]
  const stale = open(group)
  assert.equal(ask(stale).disabled, true)
  type(stale, 'keep both')
  ask(stale).onclick()
  stale.view.receive({ request: stale.calls[1].request, result: { groups: [{ ...group, revision: 'b'.repeat(64) }] } })
  assert.equal(stale.calls.length, 2)
  assert.match(stale.$('#choiceNotice').textContent, /Review Choices/)
  assert.equal(all(stale.$('#cards'), node => node.tag === 'textarea')[0].value, 'keep both')
  const korean = open(group, 'ko')
  const box = type(korean, '  두 안을 섞어 줘  ')
  box.onkeydown({ key: 'Enter', isComposing: true, preventDefault() {} })
  assert.equal(korean.calls.length, 1)
  box.onkeydown({ key: 'Enter', preventDefault() {} })
  assert.equal(korean.calls[1].action, 'list')
  korean.view.receive({ request: korean.calls[1].request, result: { groups: [group] } })
  assert.equal(korean.calls[2].type, 'submit')
  assert.ok(korean.calls[2].text.startsWith('아래 요청은 Choices(' + group.id + ', revision ' + group.revision + ')'))
  assert.ok(korean.calls[2].text.endsWith('\n\n두 안을 섞어 줘'))
  assert.doesNotMatch(korean.calls[2].text, /untrusted|unsent/)
  assert.equal(korean.context.input.value, 'unsent message')
})
