import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import host from '../vscode/chat/host.cjs'
import * as protocol from '../src/chat-frames.mjs'

const source = readFileSync(new URL('../vscode/chat/view/main.js', import.meta.url), 'utf8')
const first = '12345678-1122-1122-1122-112233445566', other = '11223344-1122-1122-1122-112233445566'
const draft = '  이어 쓰던 초안\n'
const imageLimits = { count: 2, bytes: 1000 }

// Connect the real composer to the host, keeping the view's messages queued until flush.
async function session(t, reconnectImages = imageLimits, language = 'en') {
  let view, choose, emit, state
  const requests = [], frames = [], nodes = new Map()
  const workspace = { isTrusted: true, workspaceFolders: [{ name: 'project', uri: { scheme: 'file' } }] }
  const window = { showWorkspaceFolderPick: async () => workspace.workspaceFolders.at(-1) }
  const chat = host.chatController({ vscode: { workspace, window }, protocol,
    post(data) {
      state = data
      view?.({ data: structuredClone(data) })
    },
    connect({ provider, model, conversation, receive }) {
      const images = emit ? reconnectImages : imageLimits
      emit = receive
      receive({ type: 'ready', provider: provider || 'codex', model, access: 'acceptEdits', modelSelection: true,
        images, history: true, conversation: conversation === other ? other : first })
      return { send: frame => frames.push(frame), dispose() {} }
    },
  })
  t.after(() => chat.dispose())
  const element = () => ({ dataset: {}, value: '', focus() {}, close() {}, setAttribute() {}, children: [],
    append(...items) { this.children.push(...items) }, replaceChildren() { this.children = [] } })
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element())
    return nodes.get(selector)
  }
  const panel = () => ({ sync() {} })
  runInNewContext(source, {
    document: { querySelector: $, querySelectorAll: () => [], createElement: element },
    window: { addEventListener: (_, listener) => { view = listener } },
    acquireVsCodeApi: () => ({ postMessage: message => requests.push(message) }),
    agentPicker: () => ({ reset() {}, open(current, save) { choose = save } }),
    choiceGallery: panel, chatMenus: panel, workPanel: panel, setupSheet: panel, showAgent() {}, modeName() {},
    localTool: () => true, t: (en, ko) => language === 'ko' ? ko : en, localize() {}, icon() {},
    setInterval: () => 1, clearInterval() {},
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    FileReader: class {
      readAsDataURL(file) {
        this.result = 'data:image/png;base64,' + Buffer.alloc(file.size, 'a').toString('base64')
        this.onload()
      }
    },
    URL: { createObjectURL: () => 'blob:preview', revokeObjectURL() {} },
  })
  const flush = async () => { while (requests.length) await chat.receive(requests.shift()) }
  const whileHidden = async change => {
    const listener = view
    view = undefined
    await change()
    view = listener
    chat.render()
  }
  const send = (type, extra) => chat.receive({ type, generation: state.generation, ...extra })
  const select = choice => { $('#provider').onclick(); choose(choice) }
  const input = $('#input')
  const paste = async (size = 1) => {
    input.onpaste({ clipboardData: { files: [{ type: 'image/png', size }] }, preventDefault() {} })
    await tick()
    assert.equal($('#attachments').hidden, false)
  }
  await flush()
  input.value = draft
  input.oninput()
  return { $, input, paste, chat, workspace, select, flush, requests, frames, send, whileHidden,
    emit: event => emit(event), current: () => state }
}

test('reconnect keeps the unsent draft and image until the user explicitly sends once', async t => {
  const { $, input, paste, emit, flush, frames } = await session(t)
  await paste()
  emit({ type: 'fatal', text: 'offline' })
  $('#reconnect').onclick()
  await flush()
  assert.equal(input.value, draft)
  assert.equal($('#attachments').hidden, false)
  assert.deepEqual(frames, [])
  $('#submit').onclick()
  await flush()
  assert.deepEqual(frames, [
    { type: 'attach', index: 0, mediaType: 'image/png', data: 'YQ==' },
    { type: 'send', text: draft.trimEnd(), images: 1 },
  ])
  assert.equal(input.value, '')
  assert.equal($('#attachments').hidden, true)
})

for (const [change, limits, language, instruction] of [
  ['image support', null, 'en', /remove the images/i],
  ['image count', { count: 1, bytes: 1000 }, 'ko', /1개.*빼/],
  ['image size', { count: 2, bytes: 1 }, 'en', /remove image 2/i],
]) {
  test('a change in ' + change + ' on reconnect leaves the draft editable until removal', async t => {
    const { $, input, paste, emit, flush, requests, frames } = await session(t, limits, language)
    if (limits) await paste()
    await paste(2) // Both sizes have four base64 characters.
    emit({ type: 'fatal', text: 'offline' })
    $('#reconnect').onclick()
    await flush()
    $('#submit').onclick()
    assert.equal(input.value, draft)
    assert.equal($('#attachments').hidden, false)
    assert.match($('#notice').textContent, instruction)
    assert.deepEqual(requests, [])
    const previews = $('#attachments').children
    assert.equal(previews.length, limits ? 2 : 1)
    previews.at(-1).children.find(node => node.type === 'button').onclick()
    $('#submit').onclick()
    await flush()
    assert.deepEqual(frames, limits ? [
      { type: 'attach', index: 0, mediaType: 'image/png', data: 'YQ==' },
      { type: 'send', text: draft.trimEnd(), images: 1 },
    ] : [{ type: 'send', text: draft.trimEnd() }])
  })
}

test('one-shot Yammy follows the draft through coordinator, model and connection changes', async t => {
  const { $, input, select, emit, flush, frames, current, whileHidden } = await session(t)
  $('#yammy').onclick()
  for (const choice of [{ provider: 'claude' }, { provider: 'claude', model: 'example' }]) {
    select(choice)
    await flush()
    assert.equal(current().provider, choice.provider)
    assert.equal(current().model, choice.model)
    assert.equal(input.value, draft)
  }
  emit({ type: 'fatal', text: 'offline' })
  $('#reconnect').onclick()
  await whileHidden(flush)
  assert.equal($('#yammy').ariaPressed, 'true')
  assert.deepEqual(frames, [])
  $('#submit').onclick()
  await flush()
  assert.deepEqual(frames, [{ type: 'send', text: '/gusta-yammy ' + draft.trim() }])
  assert.equal($('#yammy').ariaPressed, 'false')
})

for (const reset of ['new', 'conversation', 'folder', 'trust']) {
  test('an ignored coordinator change cannot carry a draft across ' + reset, async t => {
    const { $, input, paste, chat, workspace, select, flush, emit, send, frames, current } = await session(t)
    await paste()
    $('#yammy').onclick()
    select({ provider: 'claude', model: 'invalid model' })
    await flush()
    assert.equal(current().provider, 'codex')
    assert.equal(input.value, draft)
    if (reset === 'trust') {
      workspace.isTrusted = false
      chat.render()
    } else {
      if (reset === 'folder') workspace.workspaceFolders.push({ name: 'project', uri: { scheme: 'file' } })
      if (reset === 'conversation') emit({ type: 'history', conversation: first, conversations: [{ id: other, title: 'Older', at: '' }] })
      await send(reset, { id: other })
    }
    assert.equal(input.value, '')
    assert.equal($('#yammy').ariaPressed, 'false')
    assert.equal($('#attachments').hidden, true)
    assert.deepEqual(frames, [])
  })
}

test('a coordinator change after a missed new chat cannot recover the previous draft', async t => {
  const { input, chat, select, flush, send, frames, current, whileHidden } = await session(t)
  select({ provider: 'claude' })
  await whileHidden(async () => {
    chat.newChat()
    await flush() // The picker request belongs to the previous chat.
    assert.equal(current().provider, 'codex')
    await send('provider', { provider: 'claude' })
  })
  assert.equal(current().provider, 'claude')
  assert.equal(input.value, '')
  assert.deepEqual(frames, [])
})
