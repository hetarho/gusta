// `gusta hyper rights`: the administrator lists open rights requests and records how each ended.
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT } from './hyper-contract.mjs'

const USAGE = 'gusta hyper rights list [--json] | done <id> --result <text> | fail <id> --reason <text>'
// The option that carries the text of each closing command.
const CLOSING = { done: 'result', fail: 'reason' }

function parse(args, options) {
  try { return parseArgs({ args, options, allowPositionals: true }) } catch { throw new SkillPackageError(USAGE) }
}

export async function rightsCLI(command, [action, ...args], { env, callLocal: call = callLocal, write = text => process.stdout.write(text) } = {}) {
  const route = CONTRACT.localRoutes.rights
  if (action === 'list') {
    const { values, positionals } = parse(args, { json: { type: 'boolean' } })
    if (positionals.length) throw new SkillPackageError(USAGE)
    const { requests } = await call(route, undefined, { env })
    // Quoted: the reason is the project's text and stays on its line.
    write(values.json ? JSON.stringify(requests) + '\n'
      : requests.map(({ id, state, name, kind, reason }) => `${id}  ${state}  ${name}  ${kind}  ${JSON.stringify(reason)}\n`).join('') || 'No open rights requests.\n')
    return
  }
  if (!Object.hasOwn(CLOSING, action ?? '')) throw new SkillPackageError(USAGE)
  const option = CLOSING[action]
  const { values, positionals: [id, ...extra] } = parse(args, { [option]: { type: 'string' } })
  const text = values[option]
  if (!id || extra.length || !text?.trim()) throw new SkillPackageError(USAGE)
  const { state } = await call(route, { id, ok: action === 'done', text }, { env })
  write(`Rights request ${id}: ${state}. The project is told.\n`)
}
