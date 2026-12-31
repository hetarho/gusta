// `gusta web rooms` and `gusta web handover`: how the lobby sees the rooms and gives one a request (WEB-2).
import { randomUUID } from 'node:crypto'
import { lstat, open, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { FILE_LIMITS, filesIn, listFiles } from './chat-files.mjs'
import { MESSAGE_LIMIT } from './editor-chat.mjs'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './web-cli.mjs'
import { CONTRACT, webStateDir } from './web-contract.mjs'

const USAGE = 'gusta web rooms [--json]\ngusta web handover --project <id|name> --request-file <file>'
const line = value => String(value ?? '').replace(/\s+/gu, ' ').trim()
const refuse = (statusCode, message, data) => { throw Object.assign(new Error(message), { statusCode, data }) }

async function copyAttachments(text, folder, place, files, attached, copies, reservation) {
  if (attached.length > FILE_LIMITS.count) throw new Error(`A message can have at most ${FILE_LIMITS.count} files.`)
  const records = new Map((await listFiles({ folder })).map(file => [file.id, file]))
  const labels = []
  for (const file of attached) {
    const record = records.get(file.id)
    const info = record && !record.removedAt && record.path === file.path && await lstat(record.path).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info || !info.isFile()) {
      throw new Error(`The attached file ${file.name} is no longer available in the lobby.`)
    }
    const handle = await open(record.path)
    try {
      const copy = await files.write(place, { name: record.name, stream: handle.createReadStream({ autoClose: false }), reservation })
      copies.push(copy.id)
      labels.push(copy.label)
    } finally { await handle.close() }
  }
  text = [text.trimEnd(), ...labels].filter(Boolean).join('\n')
  if (text.trim().length > MESSAGE_LIMIT) throw new Error(`The request with the copied file labels is longer than ${MESSAGE_LIMIT} characters.`)
  return text
}

export function routes({ env, services }) {
  const service = name => services[name] ?? refuse(409, `This server runs without ${name}.`)
  return [
    { method: 'GET', path: CONTRACT.localRoutes.status, local: true, handler: async () => ({ rooms: await service('rooms').list() }) },
    { method: 'POST', path: CONTRACT.localRoutes.handover, local: true, async handler({ body }) {
      const { project: wanted, text } = body ?? {}
      if (typeof wanted !== 'string' || !wanted || typeof text !== 'string' || !text.trim()) refuse(400, 'A hand-over needs a project and a request.')
      // The room would drop a longer message without an answer.
      if (text.trim().length > MESSAGE_LIMIT) refuse(400, `The request is longer than ${MESSAGE_LIMIT} characters.`)
      const projects = service('projects'), rooms = service('rooms')
      const project = await projects.find(wanted)
      if (!project) {
        const names = (await projects.list()).map(({ name }) => name)
        refuse(404, `Unknown project: ${line(wanted)}. ${names.length ? 'Known projects: ' + names.join(', ') : 'No project is added yet'}.`)
      }
      const folder = path.resolve(webStateDir(env), 'lobby', 'files'), place = `room:${project.id}`
      const attached = new Map(), words = []
      // The lobby can hand over several messages together, with more owner text after a file.
      for (const row of text.split('\n')) {
        const [file] = filesIn(row, { folder })
        if (file) attached.set(file.id, file)
        else words.push(row)
      }
      const copies = [], reservation = attached.size ? randomUUID() : undefined
      let request = text, accepted = false
      try {
        if (attached.size) {
          try { request = await copyAttachments(words.join('\n'), folder, place, service('files'), [...attached.values()], copies, reservation) }
          catch (error) { refuse(409, `Not handed over. ${line(error.message)}`) }
        }
        // The conversation used last takes it unless it works or waits for an answer. `first`: the room had none.
        const last = await rooms.admission(project.id)
        let { conversation } = last, opened = Boolean(last.opened)
        const options = { handover: true, ...(reservation && { attachments: { reservation, ids: copies } }) }
        let taken = last.admitted ? await rooms.send(project.id, request, conversation, options) : last
        if (!taken.ok && !taken.refused) {
          // No trusted device started it, so it ends no external mark of the room (WEB-33).
          conversation = (await rooms.newConversation(project.id, { handover: true })).id
          opened = true
          taken = await rooms.send(project.id, request, conversation, options)
        }
        const { ok, state, status } = taken
        if (taken.refused) refuse(409, `Not handed over. ${line(status) || 'The room refused the message.'}`, { state, status })
        // The lobby's model reads only this line, so it says what to do next.
        if (!ok) refuse(409, `Not handed over. The new conversation in ${project.name} is ${state}${line(status) && `: ${line(status)}`} — tell the owner; do not retry.`, { state, status })
        accepted = true
        return { id: project.id, name: project.name, conversation, opened, first: opened && conversation === last.conversation }
      } finally {
        if (!accepted) await Promise.all(copies.map(id => services.files.remove(place, id, reservation)
          .catch(error => process.emitWarning(`The hand-over could not remove a draft copy: ${line(error.message)}`))))
      }
    } },
  ]
}

function options(args, accepted) {
  try { return parseArgs({ args, options: accepted }).values }
  catch (error) { throw new SkillPackageError(`${error.message}\n${USAGE}`) }
}

export async function handoverCLI(command, args, { call = callLocal, output = process.stdout } = {}) {
  if (command === 'rooms') {
    const { json } = options(args, { json: { type: 'boolean' } })
    const { rooms } = await call(CONTRACT.localRoutes.status)
    output.write(json ? JSON.stringify(rooms) + '\n' : rooms.map(room => [room.id, room.name, room.state, line(room.status)].join('  ').trimEnd() + '\n').join(''))
    return
  }
  const { project, 'request-file': file } = options(args, { project: { type: 'string' }, 'request-file': { type: 'string' } })
  if (!project || !file) throw new SkillPackageError(USAGE)
  let text
  try { text = await readFile(file, 'utf8') }
  catch (error) { throw new SkillPackageError(`Cannot read the request file: ${error.message}`) }
  const { name, conversation, opened, first } = await call(CONTRACT.localRoutes.handover, { project, text })
  // The lobby tells the owner which conversation took it (WEB-2).
  const how = first ? `the room had no conversation, so its first conversation ${conversation} was opened for it`
    : opened ? `its last conversation works or waits for an answer, so new conversation ${conversation} was opened for it`
    : `conversation ${conversation}, the one used last, took it`
  output.write(`Handed over to ${name}: ${how}. opened: ${opened}\n`)
}
