import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, stat, truncate, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FILE_LIMITS, filesIn, listFiles, useFiles } from '../src/chat-files.mjs'
import { openConversation } from '../src/conversations.mjs'
import { webStateDir } from '../src/web-contract.mjs'
import { createConversations } from '../src/web-conversations.mjs'
import { create as createFiles, projectFilesFolder } from '../src/web-files.mjs'
import { routes } from '../src/web-handover.mjs'
import { createJournal } from '../src/web-journal.mjs'
import { create as createLobby } from '../src/web-lobby.mjs'
import { create as createRooms } from '../src/web-rooms.mjs'
import { lockKit } from './helpers/kit.mjs'
import { git } from './helpers/work-fixture.mjs'

const message = text => ({ type: 'send', text })
const contents = text => Readable.from([Buffer.from(text)])
const provider = 'claude'
const place = 'room:sample'
const time = value => new Date(value).toISOString()

async function setup(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-file-messages-')))
  const stops = [], previousState = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = path.join(dir, 'state')
  t.after(async () => {
    try { for (const service of stops) await service.dispose() }
    finally {
      if (previousState === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = previousState
      await rm(dir, { recursive: true, force: true })
    }
  })
  const env = { ...process.env }, root = path.join(dir, 'project')
  await mkdir(path.join(root, 'spec'), { recursive: true })
  await git(root, 'init', '-q')
  lockKit(root)
  await mkdir(path.join(root, '.claude/skills/gusta'), { recursive: true })
  await writeFile(path.join(root, '.claude/skills/gusta/SKILL.md'), '')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n\n- orchestrator: claude\n- agents: claude\n- permission-mode: bypass\n')
  let now = 10000
  const record = { id: 'sample', name: 'Sample', root }
  const journal = createJournal({ dir: path.join(dir, 'journal') })
  const services = { projects: { find: async id => id === record.id ? record : undefined, list: async () => [record] } }
  const conversations = services.conversations = createConversations({ dir, journal, store: () => openConversation(root), clock: () => now })
  const received = []
  const context = {
    env, root, journal, services, clock: () => now, controlUrl: 'http://127.0.0.1:4600',
    deps: {
      projectAccess: async () => null, accountSignIn: async () => true, ownModel: async () => null,
      workspaces: { hasStart: async () => true, findWorkspace: async () => null, sweepWorkspaces: async () => [] },
      editorChat: async ({ emit }) => {
        let running = false
        return { dispose() {}, async receive(frame) {
          received.push(frame)
          if (frame.type !== 'send') return
          if (frame.text.startsWith('Refuse ')) return emit({ type: 'notice', text: 'Message refused.' })
          if (running) return emit({ type: 'waiting', id: 'wait-' + received.length, text: frame.text })
          emit({ type: 'start', text: frame.text, speaker: frame.text.startsWith('/') ? null : provider })
          running = !frame.text.startsWith('/')
          if (!running) emit({ type: 'answer', text: 'Shown.' })
        } }
      },
    },
  }
  const start = create => {
    const service = create(context)
    stops.unshift(service)
    return service
  }
  stops.push(conversations)
  const files = services.files = createFiles(context)
  const upload = (target, name, text = name) => files.write(target, { name, stream: contents(text) })
  return { context, services, received, start, upload, advance: () => (now += 10000),
    roomFolder: await projectFilesFolder(root), lobbyFolder: path.join(webStateDir(env), 'lobby', 'files') }
}

test('room intake binds owner labels even when waiting, renews on plain text, and ignores external and refused labels', async t => {
  const { services, start, upload, advance, roomFolder } = await setup(t)
  const rooms = start(createRooms)
  const external = await upload(place, 'external.txt'), refused = await upload(place, 'refused.txt')
  const first = await upload(place, 'first.txt'), later = await upload(place, 'later.txt')
  const { id } = await services.conversations.create(place)
  const send = (text, options) => rooms.receive('sample', { ...message(text), conversation: id }, options)
  advance()
  await send(external.label, { external: true })
  advance()
  await send(first.label)
  advance()
  await send(later.label)
  const renewedAt = time(advance())
  await send('A later message without a file')
  advance()
  await send('Refuse this\n' + refused.label)
  await rooms.dispose()
  const records = new Map((await listFiles({ folder: roomFolder })).map(file => [file.id, file]))
  for (const file of [first, later]) assert.deepEqual([records.get(file.id).conversation, records.get(file.id).usedAt], [id, renewedAt])
  for (const file of [external, refused]) assert.deepEqual([records.get(file.id).conversation, records.get(file.id).usedAt], [null, records.get(file.id).at])
})

test('the lobby renews an attached file on a waiting message and skips a refused message and a command', async t => {
  const { services, start, upload, advance, lobbyFolder } = await setup(t)
  const lobby = start(createLobby)
  const file = await upload('lobby', 'first.txt')
  const { id } = await services.conversations.create('lobby')
  const send = text => lobby.receive({ ...message(text), conversation: id })
  advance()
  await send(file.label)
  const renewedAt = time(advance())
  await send('A waiting message without a file')
  advance()
  await send('Refuse this one')
  await send('/status')
  await lobby.dispose()
  const [record] = await listFiles({ folder: lobbyFolder })
  assert.deepEqual([record.conversation, record.usedAt], [id, renewedAt])
})

test('a hand-over copies each lobby file once through the project writer and sends its new label', async t => {
  const { context, services, received, start, upload, roomFolder } = await setup(t)
  const file = await upload('lobby', 'reading.txt', 'attached contents')
  services.rooms = start(createRooms)
  // Use the real streaming worker with a stand-in for the project-account switch.
  let switched = 0
  const { deps } = context
  const writer = fileURLToPath(new URL('../src/web-files.mjs', import.meta.url))
  services.files = createFiles({ ...context, deps: { ...deps,
    projectAccess: async () => ({ copy: '/package', invoke: async (module, name, ...args) =>
      (await import(new URL(module, new URL('../src/', import.meta.url))))[name](...args) }),
    files: { asProjectUser: () => { switched++; return [process.execPath, writer, '--write'] } },
  } })
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  const result = await handler({ body: { project: 'sample', text: `Please read\n${file.label}\n${file.label}` } })
  assert.equal(switched, 1)
  const [{ text }] = received
  const [copied] = filesIn(text, { folder: roomFolder })
  assert.ok(copied)
  assert.notEqual(copied.id, file.id)
  assert.equal(text, `Please read\n[File ${copied.name} · ${copied.path}]\n[File ${copied.name} · ${copied.path}]`)
  assert.equal(await readFile(copied.path, 'utf8'), 'attached contents')
  assert.equal((await stat(copied.path)).mode & 0o777, 0o600)
  await services.rooms.dispose()
  assert.equal((await listFiles({ folder: roomFolder }))[0].conversation, result.conversation)
})

test('a hand-over rolls back earlier copies if a later file exceeds the protected quota', async t => {
  const { context, services, upload, roomFolder } = await setup(t)
  const filler = await upload(place, 'kept.txt')
  await useFiles({ folder: roomFolder, ids: [filler.id], conversation: 'busy' })
  await truncate(path.join(roomFolder, filler.id, filler.name), FILE_LIMITS.total - 2)
  services.conversations.busy = () => ['busy']
  services.rooms = { admission: () => assert.fail('A copy failure must precede room admission') }
  const first = await upload('lobby', 'first.txt', 'a'), second = await upload('lobby', 'second.txt', 'bbb')
  const { handler } = routes(context).find(({ method }) => method === 'POST')
  await assert.rejects(handler({ body: { project: 'sample', text: `${first.label}\n${second.label}` } }),
    { statusCode: 409, message: 'Not handed over. There is no room for this file.' })
  const records = await listFiles({ folder: roomFolder })
  assert.deepEqual(records.filter(file => !file.removedAt).map(file => file.id), [filler.id])
  assert.ok(records.some(file => file.name === 'first.txt' && file.removedAt))
})
