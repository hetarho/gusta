import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { remoteEnv } from './coord-branch.mjs'
import { coordinatorSkill } from './orchestrator.mjs'
import { SHARED_CLIENTS, PROVIDERS } from './providers.mjs'
import { callLocal } from './hyper-cli.mjs'
import { projectId } from './hyper-contract.mjs'
import { installSkills } from './installer.mjs'
import { registerProject, registeredProjects, removeProject } from './project-registry.mjs'

const exec = promisify(execFile)
const git = (args, options) => exec('git', args, options)
const refuse = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
const inside = (root, child) => { const rel = path.relative(root, child); return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) }
const nameOK = name => typeof name === 'string' && name !== '.' && name !== '..' && name.length > 0 && !name.includes('/') && !name.includes('\\') && !name.startsWith('-')

export function create(context) {
  const io = context.deps?.fs ?? fs
  const run = context.deps?.git ?? git
  const rootPath = () => io.realpath(context.root)
  const baseEnv = { ...process.env, ...context.env }
  const runGit = (args, cwd, env = baseEnv) => run(args, { cwd, env, windowsHide: true })
  async function prepare(target) {
    const provider = context.settings?.orchestrator
    if (!provider || provider === 'off') throw refuse('Select a coordinator before adding a project')
    if (!(await coordinatorSkill(target, provider)).skill) {
      const layout = SHARED_CLIENTS[provider] || PROVIDERS[provider]?.layout === 'shared' ? 'shared' : provider
      await installSkills({ targetRoot: target, agents: [layout] })
    }
  }
  async function discard(folder) {
    let entries
    try { entries = await io.readdir(folder, { withFileTypes: true }) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    for (const entry of entries) {
      const child = path.join(folder, entry.name)
      if (entry.isDirectory()) await discard(child)
      else await io.unlink(child)
    }
    await io.rmdir(folder)
  }
  async function list() {
    const root = await rootPath()
    const entries = await registeredProjects()
    const result = []
    for (const entry of entries) {
      if (!entry.available || !entry.root) continue
      const real = await io.realpath(entry.root).catch(() => null)
      if (real && inside(root, real)) result.push({ id: projectId(real), name: path.basename(real), root: real })
    }
    return result
  }
  async function find(id) { return (await list()).find(p => p.id === id || p.name === id) }
  async function add(source) {
    const root = await rootPath()
    let name, target
    if (typeof source?.url === 'string') {
      const url = source.url.replace(/\/+$/, '')
      name = url.split(/[/:]/).pop().replace(/\.git$/, '')
      if (!nameOK(name) || url.startsWith('-')) throw refuse('Invalid repository URL')
      target = path.join(root, name)
      if (await io.lstat(target).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e })) throw refuse('Project folder already exists', 409)
      const temporary = path.join(root, `.${name}-${randomUUID()}`)
      try {
        const ssh = await runGit(['config', '--get', 'core.sshCommand'], root).then(r => r.stdout.trim(), () => null)
        await runGit(['clone', '--', url, temporary], root, remoteEnv(baseEnv, ssh))
        await prepare(temporary)
        await io.rename(temporary, target)
        try { await registerProject({ targetRoot: target, exact: true, mark: false }) }
        catch (error) { await discard(target); throw error }
      } catch (error) {
        // Only the newly-created temporary clone may be discarded.
        await discard(temporary)
        throw refuse(error.stderr?.trim() || error.message)
      }
    } else {
      name = source?.name
      if (!nameOK(name)) throw refuse('Invalid project folder name')
      target = await io.realpath(path.join(root, name)).catch(() => { throw refuse('Project folder not found', 404) })
      if (!inside(root, target) || path.dirname(target) !== root) throw refuse('Project folder is outside the root')
      const result = await runGit(['rev-parse', '--show-toplevel'], target).catch(() => { throw refuse('Project folder is not a Git repository') })
      if (await io.realpath(result.stdout.trim()) !== target) throw refuse('Project folder is not a Git repository root')
      const gitDir = await runGit(['rev-parse', '--absolute-git-dir'], target)
      const common = await runGit(['rev-parse', '--git-common-dir'], target)
      if (await io.realpath(gitDir.stdout.trim()) !== await io.realpath(path.resolve(target, common.stdout.trim()))) throw refuse('Linked worktrees cannot be added')
      try {
        await prepare(target)
        await registerProject({ targetRoot: target, exact: true, mark: false })
      } catch (error) { throw refuse(error.message) }
    }
    const project = { id: projectId(target), name, root: target }
    context.journal.append('lobby', 'rooms')
    return project
  }
  async function remove(id) {
    const project = await find(id)
    if (!project) throw refuse('Project not found', 404)
    await context.services.rooms?.close(project.id)
    for (const preview of await context.services.previews?.list(project.id) ?? []) await context.services.previews.close(preview.id)
    await removeProject(project.root)
    context.journal.append('lobby', 'rooms')
  }
  return { list, find, add, remove }
}

export function routes(context, service) {
  return [
    { method: 'GET', path: '/api/projects', handler: () => service.list() },
    { method: 'POST', path: '/api/projects', handler: ({ body }) => service.add(body) },
    { method: 'DELETE', path: '/api/projects/:id', handler: ({ params }) => service.remove(params.id) },
    { method: 'GET', path: '/local/projects', local: true, handler: () => service.list() },
    { method: 'POST', path: '/local/projects', local: true, handler: ({ body }) => body?.action === 'add' ? service.add(body.source) : body?.action === 'remove' ? service.remove(body.id) : Promise.reject(refuse('Invalid project action')) },
  ]
}

export async function projectsCLI(command, args, deps = {}) {
  const call = deps.callLocal ?? callLocal
  let result
  if (command === 'projects' && (args.length === 0 || (args.length === 1 && args[0] === '--json'))) result = await call('/local/projects', undefined, deps)
  else if (command === 'add' && args.length === 1) {
    const value = args[0]
    const url = /^(?:[a-z][a-z0-9+.-]*:\/\/|[^/:]+:)/i.test(value) || path.isAbsolute(value)
    result = await call('/local/projects', { action: 'add', source: url ? { url: value } : { name: value } }, deps)
  } else if (command === 'remove' && args.length === 1) result = await call('/local/projects', { action: 'remove', id: args[0] }, deps)
  else throw refuse('Invalid project command')
  if (result !== undefined && result !== null) process.stdout.write(args.includes('--json') ? JSON.stringify(result) + '\n' : Array.isArray(result) ? result.map(p => `${p.id} ${p.name}`).join('\n') + (result.length ? '\n' : '') : `${result.id} ${result.name}\n`)
}
