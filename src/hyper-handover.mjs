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
      const { ok, state, status } = await rooms.send(project.id, text)
      // The lobby's model reads only this line, so it says what to do next. Another conversation of the room can have
      // another state.
      if (!ok) refuse(409, `Not handed over. The conversation used last in ${project.name} is ${state}${line(status) && `: ${line(status)}`} — tell the owner; do not retry.`, { state, status })
      return { id: project.id, name: project.name }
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
  const { name } = await call(CONTRACT.localRoutes.handover, { project, text })
  output.write(`Handed over to ${name}.\n`)
}
