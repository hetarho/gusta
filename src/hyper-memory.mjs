// The administrator's memory and procedures: one file per entry in the owner's folder (ARCH-20).
// The server alone stamps and writes them. They stay outside screen promotion and return (ARCH-19).
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { openOwner } from './hyper-owner.mjs'
import { printable } from './hyper-screens.mjs'
import { CONVERSATION_ENV } from './hyper-turns.mjs'
import { agentGuard } from './secret-guard.mjs'
import { SECRET_LITERALS } from './toolkit-manifest.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

export const MEMORY = { titleChars: 120, textBytes: 8192 }
const FOLDERS = { memory: 'memory', procedure: 'procedures' }
const ENTRY = /^---\ntitle: (.*)\nat: (.*)\nfrom: (\d+)\n---\n([^]*)$/
const ID = /^[0-9a-f]{12}$/
// Credentials this server meets that the shared patterns do not name: fine-grained Git host tokens,
// private network keys and a password inside an address.
const SERVER_LITERALS = [/\bgithub_pat_[A-Za-z0-9_]{30,}/, /\btskey-[A-Za-z0-9-]{10,}/, /:\/\/[^\s/:@]+:[^\s/@]+@/]

const execute = promisify(execFile)
const refuse = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }) }

export async function create(context) {
  const owner = await openOwner({ env: context.env })
  const git = (...args) => execute('git', ['-C', owner.dir, ...args])
  const fileOf = (kind, id) => `${FOLDERS[kind]}/${id}.md`
  // Only the entry's own path is committed, so a screen candidate is never swept in.
  async function commit(file, message) {
    await git('add', '-A', '--', file)
    await git('commit', '--quiet', '--only', '-m', message, '--', file)
  }
  let last = Promise.resolve()
  // Git takes one writer at a time.
  const inTurn = work => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }

  async function holdsCredential(text) {
    if ([...SECRET_LITERALS, ...SERVER_LITERALS].some(pattern => pattern.test(text))) return true
    const guard = await agentGuard(context.root, context.env)
    try { guard(text) } catch (error) {
      if (error instanceof SkillPackageError) return true
      throw error
    }
    return false
  }

  async function list() {
    const entries = []
    for (const [kind, folder] of Object.entries(FOLDERS)) {
      for (const name of await fs.readdir(path.join(owner.dir, folder))) {
        const id = name.slice(0, -3)
        if (!name.endsWith('.md') || !ID.test(id)) continue
        const found = ENTRY.exec(await fs.readFile(path.join(owner.dir, folder, name), 'utf8'))
        if (found) entries.push({ id, kind, title: found[1], text: found[4], at: found[2], from: Number(found[3]) })
      }
    }
    return entries.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  }

  async function add({ kind, title, text, conversation }) {
    // Saved in a turn the owner started, and nowhere else (HYPER-22). The session names its conversation. That gives
    // no right: the turn of that conversation decides.
    const turn = context.services.lobby?.turn?.(conversation)
    if (!turn) refuse(409, 'Nothing is saved outside a turn the owner started.')
    if (!Object.hasOwn(FOLDERS, kind ?? '')) refuse(400, 'The kind is memory or procedure.')
    if (typeof title !== 'string' || !title.trim() || title.length > MEMORY.titleChars || /[\p{Cc}\u2028\u2029]/u.test(title)) {
      refuse(400, `The title is one line of at most ${MEMORY.titleChars} characters.`)
    }
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MEMORY.textBytes) refuse(400, `The text has at most ${MEMORY.textBytes} bytes and is not empty.`)
    if (await holdsCredential(`${title}\n${text}`)) refuse(400, 'This looks like it holds a credential. Nothing was saved.')
    const at = new Date(context.clock()).toISOString()
    return inTurn(async () => {
      const id = randomBytes(6).toString('hex')
      const file = fileOf(kind, id)
      await fs.writeFile(path.join(owner.dir, file), `---\ntitle: ${title}\nat: ${at}\nfrom: ${turn.id}\n---\n${text}`, { flag: 'wx', mode: 0o600 })
      await commit(file, `Save ${kind}`)
      return { id }
    })
  }

  const remove = id => inTurn(async () => {
    const entry = (await list()).find(item => item.id === id)
    if (!entry) refuse(404, 'There is no such entry.')
    const file = fileOf(entry.kind, id)
    await fs.rm(path.join(owner.dir, file))
    await commit(file, `Delete ${entry.kind}`)
    return { ok: true }
  })

  return { list, add, remove }
}

export function routes(_context, memory) {
  const list = async () => ({ entries: await memory.list() })
  const write = ({ body }) => {
    if (body?.action === 'add') return memory.add(body)
    if (body?.action === 'remove') return memory.remove(body.id)
    refuse(400, 'The action is add or remove.')
  }
  return [
    { ...CONTRACT.routes.memory, handler: list },
    { ...CONTRACT.routes.deleteMemory, handler: ({ params }) => memory.remove(params.id) },
    { method: 'GET', path: CONTRACT.localRoutes.memory, local: true, handler: list },
    { method: 'POST', path: CONTRACT.localRoutes.memory, local: true, handler: write },
  ]
}

const STEPS = {
  index: { usage: 'index', positionals: 0 },
  show: { usage: 'show <id>', positionals: 1 },
  add: { usage: 'add --kind <memory|procedure> --title <text> --file <path>', positionals: 0, options: { kind: { type: 'string' }, title: { type: 'string' }, file: { type: 'string' } } },
  remove: { usage: 'remove <id>', positionals: 1 },
}

export async function memoryCLI(_command, [step, ...args], { stdout = process.stdout, env = process.env } = {}) {
  const t = translator(await readUiLanguage())
  const use = usage => new SkillPackageError(t(`Use: gusta hyper memory ${usage}`, `사용법: gusta hyper memory ${usage}`))
  if (!Object.hasOwn(STEPS, step ?? '')) throw use(Object.keys(STEPS).join(' | '))
  const { usage, positionals: count, options = {} } = STEPS[step]
  let values, positionals
  try { ({ values, positionals } = parseArgs({ args, options, allowPositionals: true })) }
  catch (error) { throw new SkillPackageError(printable(error.message)) }
  if (positionals.length !== count || Object.keys(options).some(name => !values[name])) throw use(usage)
  const call = body => callLocal(CONTRACT.localRoutes.memory, body, { env })
  const [id] = positionals
  const missing = () => new SkillPackageError(t(`Memory entry not found: ${printable(id)}`, `기억 항목이 없습니다: ${printable(id)}`))

  if (step === 'add') {
    let text
    try { text = await fs.readFile(values.file, 'utf8') }
    catch (error) { throw new SkillPackageError(printable(error.message)) }
    const saved = await call({ action: 'add', kind: values.kind, title: values.title, text, conversation: readEnv(env, CONVERSATION_ENV) })
    stdout.write(`saved ${values.kind} ${saved.id}\n`)
    return
  }
  if (step === 'remove') {
    await call({ action: 'remove', id })
    stdout.write(`removed ${id}\n`)
    return
  }
  const { entries } = await call()
  if (step === 'index') {
    stdout.write(entries.map(entry => `${entry.kind} ${entry.id} ${printable(entry.title)}\n`).join(''))
    return
  }
  const entry = entries.find(item => item.id === id)
  if (!entry) throw missing()
  stdout.write(`${entry.kind} ${entry.id} ${printable(entry.title)}\nat: ${entry.at}\nfrom: ${entry.from}\n\n${entry.text}${entry.text.endsWith('\n') ? '' : '\n'}`)
}
