// `gusta hyper rooms` and `gusta hyper handover`: how the lobby sees the rooms and gives one a request (HYPER-2).
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { MESSAGE_LIMIT } from './editor-chat.mjs'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT } from './hyper-contract.mjs'

const USAGE = 'gusta hyper rooms [--json]\ngusta hyper handover --project <id|name> --request-file <file>'
const line = value => String(value ?? '').replace(/\s+/gu, ' ').trim()
const refuse = (statusCode, message, data) => { throw Object.assign(new Error(message), { statusCode, data }) }

export function routes({ services }) {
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
      // The conversation used last takes it unless it works or waits for an answer. Then a new one does, and the working
      // one gets nothing. `first`: the room had no conversation, so the one that took it was opened for it.
      const last = await rooms.admission(project.id)
      let { conversation } = last, opened = Boolean(last.opened)
      let taken = last.admitted ? await rooms.send(project.id, text, conversation) : last
      if (!taken.ok) {
        // No trusted device started it, so it ends no external mark of the room (HYPER-33).
        conversation = (await rooms.newConversation(project.id, { handover: true })).id
        opened = true
        taken = await rooms.send(project.id, text, conversation)
      }
      const { ok, state, status } = taken
      // The lobby's model reads only this line, so it says what to do next.
      if (!ok) refuse(409, `Not handed over. The new conversation in ${project.name} is ${state}${line(status) && `: ${line(status)}`} — tell the owner; do not retry.`, { state, status })
      return { id: project.id, name: project.name, conversation, opened, first: opened && conversation === last.conversation }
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
  // The lobby tells the owner which conversation took it (HYPER-2).
  const how = first ? `the room had no conversation, so its first conversation ${conversation} was opened for it`
    : opened ? `its last conversation works or waits for an answer, so new conversation ${conversation} was opened for it`
    : `conversation ${conversation}, the one used last, took it`
  output.write(`Handed over to ${name}: ${how}. opened: ${opened}\n`)
}
