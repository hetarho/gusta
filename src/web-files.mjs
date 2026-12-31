// Adapts control-plane requests to the attachment store. Room storage always runs under the project account
// when the server has two users. The lobby store belongs to the service account.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { FILE_LIMITS, labelOf, listFiles, removeFile, saveFile } from './chat-files.mjs'
import { asProjectUser, projectAccess } from './host-users.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'
import { git } from './workspace.mjs'

const UPLOADS_PER_PLACE = 2
const UPLOAD_IDLE_MS = 60_000
const WORKER = './web-files.mjs'
const MODULE_PATH = fileURLToPath(import.meta.url)
const limits = { bytes: FILE_LIMITS.bytes, count: FILE_LIMITS.count }
const uploadTimers = { set: setTimeout, clear: clearTimeout }

const refusal = (statusCode, reason) => Object.assign(new Error(reason), { statusCode, data: { reason } })
const tooLarge = () => refusal(413, `A file can be at most ${FILE_LIMITS.bytes / 1024 ** 2} MB.`)
const closed = () => refusal(400, 'The upload ended before the file arrived.')
const storageError = error => {
  if (error.code === 'FILE_TOO_LARGE') return tooLarge()
  if (['FILE_NO_ROOM', 'ENOSPC', 'EDQUOT'].includes(error.code)) return refusal(507, 'There is no room for this file.')
  return error
}

export async function projectFilesFolder(root) {
  const common = (await git(root, ['rev-parse', '--git-common-dir'])).trimEnd()
  return path.join(await realpath(path.resolve(root, common)), 'gusta', 'v1', 'files')
}

export async function removeDraftFile({ folder, id }) {
  const record = (await listFiles({ folder })).find(file => file.id === id)
  if (!record) return 404
  if (record.conversation !== null) return 409
  if (!record.removedAt) await removeFile({ folder, id })
  return 204
}

function checkLength(header) {
  if (header === undefined) return
  if (!/^\d+$/.test(header)) throw refusal(400, 'The upload length is not valid.')
  if (Number(header) > FILE_LIMITS.bytes) throw tooLarge()
}

// Keep the socket out of the store's pipeline so a refusal can still be sent after the pipeline fails.
async function receive(req, timers, write) {
  checkLength(req.headers['content-length'])
  if (req.destroyed) throw closed()
  const stream = new PassThrough()
  const fail = () => stream.destroy(closed())
  const timer = timers.set(() => stream.destroy(refusal(408, 'The upload stopped sending data. Try again.')), UPLOAD_IDLE_MS)
  const data = () => timer.refresh()
  const end = () => timers.clear(timer)
  const close = () => { if (!req.readableEnded) fail() }
  // The request can fail before the store has opened its destination.
  stream.on('error', () => {})
  req.on('data', data).once('end', end).once('error', fail).once('close', close)
  req.pipe(stream)
  try { return await write(stream) }
  finally {
    req.unpipe(stream)
    req.pause()
    req.off('data', data).off('end', end).off('error', fail).off('close', close)
    end()
    stream.destroy()
  }
}

// The worker sees EOF even when the parent loses the request. Only a complete upload has a trailer, which carries
// the current busy conversations. Keep just enough of the file in reserve to recognize the trailer's start.
async function* withCompletion(stream, metadata, marker, readBusy) {
  yield Buffer.from(JSON.stringify({ ...metadata, marker: marker.toString('hex') }) + '\n')
  yield* stream
  const busy = await readBusy()
  yield marker
  yield Buffer.from(JSON.stringify(busy ?? null))
}

async function* confirmed(input, first, marker, setBusy) {
  let chunk = first
  for (;;) {
    const end = chunk.indexOf(marker)
    if (end !== -1) {
      yield chunk.subarray(0, end)
      const trailer = [chunk.subarray(end + marker.length)]
      for (let next = await input.next(); !next.done; next = await input.next()) trailer.push(next.value)
      setBusy(JSON.parse(Buffer.concat(trailer)))
      return
    }
    const keep = Math.min(chunk.length, marker.length - 1)
    if (chunk.length > keep) yield chunk.subarray(0, chunk.length - keep)
    const tail = chunk.subarray(chunk.length - keep)
    const { value, done } = await input.next()
    if (done) throw closed()
    chunk = Buffer.concat([tail, value])
  }
}

// saveFile consults busy only after its input ends. Without a snapshot, protect every sent file.
function saveWithBusy(metadata, input) {
  let ids
  const busy = { includes: id => ids?.includes(id) ?? true }
  return saveFile({ ...metadata, busy, stream: input(found => { ids = found }) })
}

async function* withBusy(stream, readBusy, setBusy) {
  yield* stream
  setBusy(await readBusy())
}

async function workerSave(stream) {
  const input = stream[Symbol.asyncIterator]()
  const line = []
  try {
    for (;;) {
      const { value, done } = await input.next()
      if (done) throw closed()
      const newline = value.indexOf(10)
      if (newline === -1) { line.push(value); continue }
      line.push(value.subarray(0, newline))
      const { marker, ...metadata } = JSON.parse(Buffer.concat(line))
      return await saveWithBusy(metadata, setBusy => confirmed(input, value.subarray(newline + 1), Buffer.from(marker, 'hex'), setBusy))
    }
  } finally { await input.return() }
}

async function sendToWorker(child, stream, metadata, readBusy) {
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject).once('close', resolve)
  })
  const output = []
  child.stdout.on('data', chunk => output.push(chunk))
  const marker = randomBytes(24)
  const [sent, exit] = await Promise.allSettled([pipeline(withCompletion(stream, metadata, marker, readBusy), child.stdin), exited])
  if (exit.status === 'rejected') throw exit.reason
  if (exit.value !== 0) throw new Error('The project attachment writer failed.')
  const answer = JSON.parse(Buffer.concat(output))
  // A rejecting worker can close its input while the parent still has data to send.
  if (answer.error && (sent.status === 'fulfilled' || ['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(sent.reason.code))) {
    throw Object.assign(new Error(answer.error.message), answer.error)
  }
  if (sent.status === 'rejected') throw sent.reason
  return answer.file
}

if (process.argv[1] && path.resolve(process.argv[1]) === MODULE_PATH && process.argv[2] === '--write') {
  const answer = await workerSave(process.stdin).then(file => ({ file }),
    ({ message, code, statusCode, data }) => ({ error: { message, code, statusCode, data } }))
  process.stdout.write(JSON.stringify(answer))
}

export function create({ env, services, deps = {} }) {
  const access = deps.projectAccess ?? projectAccess
  const asUser = deps.files?.asProjectUser ?? asProjectUser
  const start = deps.files?.spawn ?? spawn
  const active = new Map()

  async function store(place) {
    if (place === 'lobby') return { folder: path.join(webStateDir(env), 'lobby', 'files') }
    const id = place.slice('room:'.length)
    const project = place.startsWith('room:') && await services.projects?.find(id)
    if (!project || project.id !== id) throw refusal(404, 'There is no such room.')
    const users = await access({ env })
    const folder = await (users ? users.invoke(WORKER, 'projectFilesFolder', project.root) : projectFilesFolder(project.root))
    return { folder, users }
  }

  async function busy(place) {
    try {
      const ids = await services.conversations.busy(place)
      if (Array.isArray(ids)) return ids
    } catch { /* Without the busy list only unsent attachments can make room. */ }
  }

  async function write(place, { name, stream }) {
    try {
      const { folder, users } = await store(place)
      const metadata = { folder, name }
      const readBusy = () => busy(place)
      let file
      if (users) {
        const argv = await asUser([path.join(users.copy, 'bin', 'node'), path.join(users.copy, 'gusta', 'src', 'web-files.mjs'), '--write'])
        if (!argv) throw new Error('The project attachment writer is unavailable.')
        const [command, ...args] = argv
        file = await sendToWorker(start(command, args, { env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'ignore'] }), stream, metadata, readBusy)
      } else file = await saveWithBusy(metadata, setBusy => withBusy(stream, readBusy, setBusy))
      return { id: file.id, name: file.name, bytes: file.bytes, label: labelOf(file) }
    } catch (error) { throw storageError(error) }
  }

  async function upload(place, { body, query }) {
    const count = active.get(place) ?? 0
    if (count >= UPLOADS_PER_PLACE) throw refusal(429, 'Two files are already uploading here. Try again when one finishes.')
    active.set(place, count + 1)
    try {
      return await receive(body, deps.files?.timers ?? uploadTimers, stream => write(place, { name: query.get('name') ?? 'file', stream }))
    } finally {
      const left = active.get(place) - 1
      if (left) active.set(place, left)
      else active.delete(place)
    }
  }

  async function list(place) {
    const { folder, users } = await store(place)
    const records = await (users ? users.invoke('./chat-files.mjs', 'listFiles', { folder }) : listFiles({ folder }))
    return { files: records.map(({ id, name, bytes, usedAt, removedAt }) => ({
      id, name, bytes, removesAt: removedAt ? null : new Date(Date.parse(usedAt) + FILE_LIMITS.keepMs).toISOString(), removed: Boolean(removedAt),
    })), limits }
  }

  async function remove(place, id) {
    const { folder, users } = await store(place)
    const status = await (users ? users.invoke(WORKER, 'removeDraftFile', { folder, id }) : removeDraftFile({ folder, id }))
    if (status === 404) throw refusal(404, 'No attached file has this id.')
    if (status === 409) throw refusal(409, 'This file has already been sent.')
  }

  return { write, upload, list, remove }
}

export function routes(_context, service) {
  const route = CONTRACT.routes
  return [
    { ...route.uploadLobbyFile, handler: req => service.upload('lobby', req) },
    { ...route.lobbyFiles, handler: () => service.list('lobby') },
    { ...route.removeLobbyFile, handler: ({ params }) => service.remove('lobby', params.file) },
    { ...route.uploadRoomFile, handler: req => service.upload(`room:${req.params.id}`, req) },
    { ...route.roomFiles, handler: ({ params }) => service.list(`room:${params.id}`) },
    { ...route.removeRoomFile, handler: ({ params }) => service.remove(`room:${params.id}`, params.file) },
  ]
}
