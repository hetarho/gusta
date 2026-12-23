import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { openOwner } from './hyper-owner.mjs'
import { printable, validateTheme } from './hyper-screens.mjs'

const execute = promisify(execFile)

export async function create(context) {
  const owner = await openOwner({ env: context.env })
  const stateDir = hyperStateDir(context.env)
  const stateFile = path.join(stateDir, 'owner-skipped.json')
  let reported
  try { reported = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; reported = {} }
  const reference = context.instance === 'dev' ? 'tree' : 'prod'
  async function read() {
    const data = await owner.read(reference)
    for (const item of data.skipped.filter(item => item.id !== 'theme')) {
      const file = `screens/${item.id}.json`
      const content = reference === 'tree' ? await fs.readFile(path.join(owner.dir, file)) : (await execute('git', ['-C', owner.dir, 'show', `refs/gusta/prod:${file}`], { encoding: 'buffer' })).stdout
      const hash = createHash('sha256').update(content).digest('hex')
      if (reported[item.id] === hash) continue
      context.journal.append('lobby', 'notice', { project: null, kind: 'screen-skipped', summary: `${printable(item.id)}: ${item.missing.slice(0, 3).map(entry => `${printable(entry.name)} ${printable(entry.where)}`).join(', ')}`, links: {} })
      reported[item.id] = hash
      await fs.mkdir(stateDir, { recursive: true, mode: 0o700 })
      await fs.writeFile(stateFile, JSON.stringify(reported), { mode: 0o600 })
    }
    return data
  }
  return {
    async theme() {
      const values = (await read()).theme
      if (!values || !validateTheme(values).ok || !Object.keys(values).length) return ''
      return `:root {\n${Object.entries(values).map(([key, value]) => `  --${key}: ${value};`).join('\n')}\n}\n`
    },
    async screens() { const { screens, skipped } = await read(); return { screens, skipped } },
    async additions() { return { additions: (await read()).additions.map(({ name, purpose, off }) => ({ name, purpose, off })) } },
    changed() { context.journal.append('system', 'owner', {}) },
  }
}

export function routes(_context, service) {
  return [
    { ...CONTRACT.routes.ownerScreens, handler: () => service.screens() },
    { ...CONTRACT.routes.additions, handler: () => service.additions() },
    { method: 'POST', path: CONTRACT.localRoutes.owner, local: true, handler: ({ body }) => { if (body?.changed === true) service.changed(); return { ok: true } } },
  ]
}
