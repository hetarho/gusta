// Hands the client the owner's theme, screens and additions: prod's commit on prod, the working tree on dev.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { openOwner } from './hyper-owner.mjs'
import { printable } from './hyper-screens.mjs'
import { getPackageInfo } from './package-info.mjs'

const execute = promisify(execFile)

export async function create(context) {
  const owner = await (context.deps?.openOwner ?? openOwner)({ env: context.env })
  const git = context.deps?.executeOwnerGit ?? execute
  const reference = context.instance === 'dev' ? 'tree' : 'prod'
  const stateDir = hyperStateDir(context.env)
  // The content hash of each definition already reported, so a restart does not repeat the notice.
  const stateFile = path.join(stateDir, 'owner-skipped.json')
  let reported = {}
  try { reported = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
  // A torn record only repeats a notice. It must not keep the server from starting.
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }

  const contentOf = async file => reference === 'tree'
    ? fs.readFile(path.join(owner.dir, file))
    : (await git('git', ['-C', owner.dir, 'show', `refs/gusta/prod:${file}`], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })).stdout

  async function report({ id, missing }) {
    const hash = createHash('sha256').update(await contentOf(`screens/${id}.json`)).digest('hex')
    if (reported[id] === hash) return
    const lacks = missing.slice(0, 3).map(({ kind, name, where, expected }) => `${kind} "${name}"${where && ` at ${where}`}: expected ${expected}`)
    context.journal.append('lobby', 'notice', { project: null, kind: 'screen-skipped', summary: printable(`${id}: ${lacks.join('; ')}`), links: {} })
    reported[id] = hash
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 })
    await fs.writeFile(stateFile, JSON.stringify(reported), { mode: 0o600 })
  }

  let last = Promise.resolve()
  // One read at a time, so two requests that arrive together do not write the record over each other.
  function read() {
    const next = last.then(async () => {
      const data = await owner.read(reference)
      // A refused theme is null and is listed first. It is not a definition.
      for (const item of data.skipped.slice(data.theme === null ? 1 : 0)) await report(item)
      return data
    })
    last = next.catch(() => {})
    return next
  }

  return {
    async theme() {
      // `read` gives only values that passed validateTheme, else null.
      const lines = Object.entries((await read()).theme ?? {}).map(([name, value]) => `  --${name}: ${value};\n`)
      return lines.length ? `:root {\n${lines.join('')}}\n` : ''
    },
    async screens() {
      const { screens, skipped } = await read()
      return { screens, skipped }
    },
    async additions() {
      return { additions: (await read()).additions.map(({ name, purpose, off }) => ({ name, purpose, off: off === true })) }
    },
    async changed() {
      context.journal.append('system', 'owner', {})
      await read()
    },
    async status(includeVersion = false) {
      const data = await read()
      const commit = reference === 'prod' ? (await git('git', ['-C', owner.dir, 'rev-parse', '--verify', 'refs/gusta/prod'], { encoding: 'utf8' })).stdout.trim() : null
      const version = includeVersion ? (await (context.deps?.getPackageInfo ?? getPackageInfo)()).version : undefined
      return { commit, skipped: data.skipped, ...(includeVersion && { version }) }
    },
    returned(reason) {
      context.journal.append('lobby', 'notice', { project: null, kind: 'owner-returned', summary: printable(`Returned to the previous version: ${reason}`), links: {} })
    },
  }
}

export function routes(context, service) {
  return [
    { method: 'GET', path: CONTRACT.assets.ownerTheme, raw: true, handler: async () => ({ type: 'text/css; charset=utf-8', body: await service.theme() }) },
    { ...CONTRACT.routes.ownerScreens, handler: () => service.screens() },
    { ...CONTRACT.routes.additions, handler: () => service.additions() },
    {
      method: 'POST', path: CONTRACT.localRoutes.owner, local: true,
      handler: async ({ body }) => {
        if (body?.answering === true) return { answering: context.services?.lobby?.answering() === true }
        if (body?.changed === true) await service.changed()
        if (body?.check === true) return service.status(body.version === true)
        if (typeof body?.returned === 'string') service.returned(body.returned)
        return { ok: true }
      },
    },
  ]
}
