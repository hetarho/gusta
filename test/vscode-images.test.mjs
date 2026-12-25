import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'

const view = name => readFileSync(new URL('../vscode/chat/view/' + name, import.meta.url), 'utf8')
const script = view('localization.js') + '\n' + view('main.js')
const image = data => ({ type: 'image/png', size: 1, data })
function delayed(data, stage) {
  const file = image(data)
  file[stage] = new Promise(resolve => { file.finish = resolve })
  return file
}

// Drive the webview handlers with a controllable bitmap decoder and FileReader.
function composer() {
  const nodes = new Map(), sent = [], created = [], revoked = []
  const element = () => ({
    dataset: {}, classList: { remove() {} }, value: '', children: [], focus() {}, close() {}, setAttribute() {},
    append(...items) { this.children.push(...items) }, replaceChildren() { this.children = [] },
    click() { if (!this.disabled) this.onclick() },
  })
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element())
    return nodes.get(selector)
  }
  let receive
  const panel = () => ({ sync() {} })
  runInNewContext(script, {
    document: { documentElement: {}, querySelector: $, querySelectorAll: () => [], createElement: element },
    window: { addEventListener: (_, listener) => { receive = listener } },
    acquireVsCodeApi: () => ({ postMessage: message => sent.push(structuredClone(message)) }),
    agentPicker: () => ({ reset() {}, open(state, save) { save({ provider: 'claude', access: state.access }) } }),
    choiceGallery: panel, chatMenus: panel, workPanel: panel, setupSheet: panel,
    atob, Uint8Array, Blob: class { constructor([bytes], { type }) { this.type = type; this.data = Buffer.from(bytes).toString('base64') } },
    icon() {}, showAgent() {}, modeName() {}, localTool: () => true,
    setInterval: () => 1, clearInterval() {},
    async createImageBitmap(file) {
      await file.decode
      return { width: 1, height: 1, close() {} }
    },
    FileReader: class {
      async readAsDataURL(file) {
        await file.encode
        if (file.fail) return this.onerror()
        this.result = 'data:image/png;base64,' + file.data
        this.onload()
      }
    },
    URL: {
      createObjectURL(file) { created.push(file.data); return file.data },
      revokeObjectURL(url) { revoked.push(url) },
    },
  })
  const render = extra => receive({ data: { type: 'state', generation: 1, connection: 'ready', trusted: true, folder: 'project',
    language: 'en', provider: 'codex', access: 'acceptEdits', messages: [], images: { count: 4, bytes: 1024 }, ...extra } })
  render()
  const input = $('#input')
  const enter = extra => {
    let prevented = false
    input.onkeydown({ key: 'Enter', preventDefault() { prevented = true }, ...extra })
    return prevented
  }
  const paste = (...files) => input.onpaste({ clipboardData: { files }, preventDefault() {} })
  const drop = (...files) => $('#box').ondrop({ dataTransfer: { files }, preventDefault() {} })
  const restore = (text, images) => receive({ data: { type: 'restore', generation: 1, text, images } })
  return { $, input, enter, restore, render, paste, drop, created, revoked, sent, requests: () => sent.filter(m => m.type === 'submit') }
}

for (const action of ['click', 'Enter']) {
  test(action + ' waits for explicit resubmission after image preparation', async () => {
    const { $, input, enter, paste, render, requests, revoked } = composer()
    const file = delayed('first', 'decode')
    input.value = 'look here'
    input.oninput()
    paste(file)
    const submit = action === 'click' ? () => $('#submit').click() : enter
    submit()
    assert.equal(requests().length, 0)
    assert.equal(input.value, 'look here')
    assert.equal($('#submit').disabled, true)
    assert.match(view('index.html'), /id="imageStatus" role="status"/)
    assert.match($('#imageStatus').textContent, /Preparing images/)
    render({ language: 'ko', error: 'Host error' })
    assert.match($('#imageStatus').textContent, /이미지 준비 중/)
    assert.equal($('#notice').textContent, 'Host error')
    file.finish()
    await tick()
    assert.equal($('#imageStatus').textContent, '')
    assert.equal($('#submit').disabled, false)
    assert.equal(requests().length, 0)
    assert.equal(enter({ isComposing: true }), false)
    assert.equal(enter({ keyCode: 229 }), false)
    assert.equal(enter({ shiftKey: true }), false)
    if (action === 'Enter') assert.equal(enter({ repeat: true }), true)
    assert.equal(requests().length, 0)
    submit()
    enter()
    assert.equal(requests().length, 1)
    assert.equal(requests()[0].text, 'look here')
    assert.deepEqual(requests()[0].images, [{ mediaType: 'image/png', data: 'first' }])
    assert.deepEqual(revoked, ['first'])
  })
}

for (const stage of ['decode', 'encode']) {
  test('a fresh draft bypasses a discarded ' + stage + ' and ignores its completion', async () => {
    const { $, render, paste, drop, created, enter, requests } = composer()
    const old = delayed('old', stage)
    paste(old, image('queued'))
    await tick()
    render({ generation: 2 })
    drop(image('current'))
    await tick()
    const waiting = $('#submit').disabled
    old.finish()
    await tick()
    assert.deepEqual(created, ['current'])
    assert.equal(waiting, false)
    enter()
    assert.equal(requests()[0].text, '')
    assert.deepEqual(requests()[0].images, [{ mediaType: 'image/png', data: 'current' }])
  })
}

test('a discarded read error cannot overwrite a new draft or release its pending send', async () => {
  const { $, render, paste, revoked } = composer()
  const old = delayed('broken', 'encode'), current = delayed('current', 'decode')
  old.fail = true
  paste(image('preview'))
  await tick()
  paste(old)
  await tick()
  render({ generation: 2, error: 'Host error' })
  paste(current)
  old.finish()
  await tick()
  assert.deepEqual(revoked, ['preview'])
  assert.equal($('#notice').textContent, 'Host error')
  assert.equal($('#submit').disabled, true)
  current.finish()
  await tick()
  assert.equal($('#submit').disabled, false)
})

test('switching coordinators preserves the same draft during preparation', async () => {
  const { $, input, render, paste, enter, requests } = composer()
  const file = delayed('kept', 'decode')
  input.value = 'look here'
  paste(file)
  $('#provider').click()
  render({ generation: 2, draftFrom: 1, provider: 'claude' })
  enter()
  assert.equal(requests().length, 0)
  file.finish()
  await tick()
  enter()
  assert.equal(requests()[0].text, 'look here')
  assert.deepEqual(requests()[0].images, [{ mediaType: 'image/png', data: 'kept' }])
})

test('paste and drop keep their order through a read error, and active Stop still works', async () => {
  const { $, paste, drop, render, enter, sent, requests } = composer()
  const last = delayed('last', 'encode')
  render({ active: true })
  paste(image('first'), { ...image('broken'), fail: true })
  drop(last)
  await tick()
  $('#submit').click()
  assert.equal(sent.at(-1).type, 'interrupt')
  assert.match($('#notice').textContent, /Could not read/)
  render()
  enter()
  assert.equal(requests().length, 0)
  last.finish()
  await tick()
  enter()
  assert.deepEqual(requests()[0].images.map(item => item.data), ['first', 'last'])
})

test('Yammy, its aliases and slash commands leave the image and text in the composer', async () => {
  const { $, input, enter, paste, requests } = composer()
  paste(image('kept'))
  await tick()
  for (const text of ['focus', '/agents', '/gusta-yammy', '$gusta-yammy focus']) {
    if (text === 'focus') $('#yammy').click()
    input.value = text
    enter()
    assert.equal(requests().length, 0)
    assert.equal(input.value, text)
    assert.match($('#notice').textContent, /Send images/)
    if (text === 'focus') $('#yammy').click()
  }
  input.value = 'describe'
  enter()
  assert.deepEqual(requests()[0].images, [{ mediaType: 'image/png', data: 'kept' }])
})

test('images wait during a turn where the CLI keeps them, and a withdrawn message returns ahead of what was written since', async () => {
  const { $, input, enter, render, paste, restore, requests } = composer(), turn = { active: true, canWait: true }
  render(turn)
  input.value = 'look'
  paste(image('b25l'))
  await tick()
  enter()
  assert.match($('#notice').textContent, /Images cannot wait/)
  assert.deepEqual([requests().length, input.value], [0, 'look'])
  render({ ...turn, canWaitImages: true })
  enter()
  assert.deepEqual(requests().map(({ text, images }) => [text, images]), [['look', [{ mediaType: 'image/png', data: 'b25l' }]]])
  assert.equal(input.value, '')
  render({ ...turn, canWaitImages: true })
  input.value = 'since'
  paste(image('dHdv'))
  await tick()
  restore('look', [{ mediaType: 'image/png', data: 'b25l' }])
  assert.equal(input.value, 'look\nsince')
  enter()
  assert.deepEqual(requests().at(-1).images.map(({ data }) => data), ['b25l', 'dHdv'])
})

test('a withdrawn message with images keeps the indent of its first line', async () => {
  const { input, enter, render, restore, requests } = composer(), code = '    if (ready) {\n      run()\n    }'
  const images = [{ mediaType: 'image/png', data: 'b25l' }]
  render()
  restore(code, images)
  assert.equal(input.value, code)
  enter()
  assert.deepEqual([requests()[0].text, requests()[0].images], [code, images])
})
