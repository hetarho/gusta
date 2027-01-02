import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { remoteEnv } from './coord-branch.mjs'
import { coordinatorSkill } from './orchestrator.mjs'
import { SHARED_CLIENTS, PROVIDERS } from './providers.mjs'
import { callLocal } from './web-cli.mjs'
import { projectId } from './web-contract.mjs'
import { beginDocuments, beginRepository } from './new-project.mjs'
import { HOST_USERS, projectAccess } from './host-users.mjs'
import { changeKit, installRefusal, oneLine } from './web-kit.mjs'
import { shareAccountUsage } from './web-lobby.mjs'
import { getPackageInfo } from './package-info.mjs'
import { registerProject, registeredProjects, removeProject } from './project-registry.mjs'

const exec = promisify(execFile)
const git = (args, options) => exec('git', args, options)
const refuse = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
const inside = (root, child) => { const rel = path.relative(root, child); return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) }
const SIGN_IN = /authentication failed|permission denied|could not read (?:username|password)|terminal prompts disabled|access denied|publickey|\b40[13]\b/i
const nameOK = name => typeof name === 'string' && name !== '.' && name !== '..' && name.length > 0 && !name.includes('/') && !name.includes('\\') && !name.startsWith('-')

export function create(context) {
  const io = context.deps?.fs ?? fs
  const run = context.deps?.git ?? git
  const rootPath = () => io.realpath(context.root)
  const baseEnv = { ...process.env, ...context.env }
  // `users`: what projectAccess returned. With the two users a project is the project user's, and so is all Git in it (ARCH-18).
  const access = () => (context.deps?.projectAccess ?? projectAccess)({ env: context.env })
  const shareUsage = context.deps?.shareUsage ?? (project => shareAccountUsage(context, null, [project]))
  async function asProject(users, argv, options) {
    const result = await users.as(argv, options)
    if (result.code !== 0) throw Object.assign(new Error(`${argv[0]} failed (${result.code})`), { stderr: result.stderr })
    return result
  }
  const runGit = (users, args, cwd) => users ? asProject(users, ['git', '-C', cwd, ...args]) : run(args, { cwd, env: baseEnv, windowsHide: true })
  // The root folder is the server's, so the project user cannot make a folder there.
  async function makeFolder(users, folder) {
    const made = await users.admin(['install', '-d', '-m', '2750', '-o', HOST_USERS.project, '-g', HOST_USERS.service, folder])
    if (made.code !== 0) throw refuse(made.stderr?.trim() || `The folder ${folder} was not made`)
  }
  const isThere = target => io.lstat(target).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
  // GUSTA puts the worktrees of a project beside it (worktreeHome in src/work-runtime.mjs).
  const makeWorktrees = async (users, root) => { if (users) await makeFolder(users, path.join(root, '.gusta-worktrees')) }
  async function clone(users, url, folder, root) {
    if (!users) {
      const ssh = await runGit(null, ['config', '--get', 'core.sshCommand'], root).then(r => r.stdout.trim(), () => null)
      await run(['clone', '--', url, folder], { cwd: root, env: remoteEnv(baseEnv, ssh), windowsHide: true })
      return
    }
    await makeFolder(users, folder)
    const variables = Object.entries(remoteEnv({})).map(([name, value]) => `${name}=${value}`)
    try { await asProject(users, ['env', ...variables, 'git', 'clone', '--', url, folder], { timeout: 0 }) }
    catch (error) {
      if (SIGN_IN.test(error.stderr)) error.stderr = `${error.stderr.trim()}\nThe project user has no sign-in that may read this repository. See the git-auth row of gusta vps doctor.`
      throw error
    }
  }
  function coordinator() {
    const provider = context.settings?.orchestrator
    if (!provider || provider === 'off') throw refuse('Select a coordinator before adding a project')
    return provider
  }
  // Installs GUSTA for the coordinator's tool where it is missing, in a commit of its own as the Install button makes it
  // (WEB-7). It answers why nothing was installed, with the folder as before, and never throws: the project stays added.
  async function install(users, target, provider) {
    try {
      if ((await coordinatorSkill(target, provider)).skill) return
      const layout = SHARED_CLIENTS[provider] || PROVIDERS[provider]?.layout === 'shared' ? 'shared' : provider
      const options = { version: (await (context.deps?.getPackageInfo ?? getPackageInfo)()).version, layout, addLayout: true }
      const change = context.deps?.changeKit ?? changeKit
      const result = await (users ? users.invoke('./web-kit.mjs', 'changeKit', target, options) : change(target, options))
      if (result?.refused) return await installRefusal(result)
    } catch (error) {
      return installRefusal({ refused: 'unknown', detail: oneLine(error) })
    }
  }
  async function discard(users, folder) {
    // Its content is the project user's. The emptied folder can be removed by the root's owner alone.
    if (users) {
      await users.as(['find', folder, '-mindepth', '1', '-delete'])
      return io.rmdir(folder).catch(error => { if (error.code !== 'ENOENT') throw error })
    }
    let entries
    try { entries = await io.readdir(folder, { withFileTypes: true }) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    for (const entry of entries) {
      const child = path.join(folder, entry.name)
      if (entry.isDirectory()) await discard(null, child)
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
      if (real && inside(root, real)) {
        const id = projectId(real)
        // An omakase project is called by the name its plan settled (WEB-68). The folder keeps its first one.
        result.push({ id, name: context.services.omakase?.nameOf(id) ?? path.basename(real), root: real })
      }
    }
    return result
  }
  // The folder's name before a settled one, which sessions chose and another project can have too.
  async function find(id) {
    const all = await list()
    return all.find(p => p.id === id || path.basename(p.root) === id) ?? all.find(p => p.name === id)
  }
  // Its routing counts the accounts by the figures the server holds (ARCH-16). A failure leaves the project added.
  const share = project => Promise.resolve().then(() => shareUsage(project))
    .catch(() => process.emitWarning(`The usage figures were not written into the limits record of the project ${project.name}.`))
  async function add(source) {
    const root = await rootPath(), users = await access(), provider = coordinator()
    let name, target
    if (typeof source?.url === 'string') {
      const url = source.url.replace(/\/+$/, '')
      name = url.split(/[/:]/).pop().replace(/\.git$/, '')
      if (!nameOK(name) || url.startsWith('-')) throw refuse('Invalid repository URL')
      target = path.join(root, name)
      await makeWorktrees(users, root)
      if (await isThere(target)) throw refuse('Project folder already exists', 409)
      const temporary = path.join(root, `.${name}-${randomUUID()}`)
      try {
        await clone(users, url, temporary, root)
        await io.rename(temporary, target)
        try { await registerProject({ targetRoot: target, exact: true, mark: false, kitless: true }) }
        catch (error) { await discard(users, target); throw error }
      } catch (error) {
        // Only the newly-created temporary clone may be discarded.
        await discard(users, temporary)
        throw refuse(error.stderr?.trim() || error.message)
      }
    } else {
      name = source?.name
      if (!nameOK(name)) throw refuse('Invalid project folder name')
      target = await io.realpath(path.join(root, name)).catch(() => { throw refuse('Project folder not found', 404) })
      if (!inside(root, target) || path.dirname(target) !== root) throw refuse('Project folder is outside the root')
      if (users && (await io.lstat(target)).uid !== users.project.uid) throw refuse(`The folder does not belong to ${HOST_USERS.project}. Add the project by its Git URL.`)
      const result = await runGit(users, ['rev-parse', '--show-toplevel'], target).catch(() => { throw refuse('Project folder is not a Git repository') })
      if (await io.realpath(result.stdout.trim()) !== target) throw refuse('Project folder is not a Git repository root')
      const gitDir = await runGit(users, ['rev-parse', '--absolute-git-dir'], target)
      const common = await runGit(users, ['rev-parse', '--git-common-dir'], target)
      if (await io.realpath(gitDir.stdout.trim()) !== await io.realpath(path.resolve(target, common.stdout.trim()))) throw refuse('Linked worktrees cannot be added')
      await makeWorktrees(users, root)
      try { await registerProject({ targetRoot: target, exact: true, mark: false, kitless: true }) }
      catch (error) { throw refuse(error.message) }
    }
    // After the registration: Git then names the project's own folder, and a failure here discards nothing.
    const notInstalled = await install(users, target, provider)
    context.journal.append('lobby', 'rooms')
    const project = { id: projectId(target), name, root: target }
    await share(project)
    return { ...project, ...notInstalled && { notInstalled } }
  }
  // Makes a new project without a remote in the folder `name` (ARCH-59), with GUSTA for `tools` and documents for an owner
  // of `language`. `begin(project)` writes what it starts with, before it is registered. Answers { project, undo }. A failure
  // here leaves no folder, and `undo` takes back a project that was made. The caller tells the devices.
  async function make(name, { tools, language, begin }) {
    const root = await rootPath(), users = await access(), target = path.join(root, name)
    const inProject = (work, ...args) => users ? users.invoke('./new-project.mjs', work.name, target, ...args) : work(target, ...args)
    let registered = false
    const undo = async () => {
      if (registered) await removeProject(target)
      await discard(users, target)
    }
    if (!nameOK(name)) throw refuse('Invalid project folder name')
    await makeWorktrees(users, root)
    if (await isThere(target)) throw refuse('Project folder already exists', 409)
    await (users ? makeFolder(users, target) : io.mkdir(target))
    const project = { id: projectId(target), name, root: target }
    try {
      await inProject(beginRepository)
      for (const tool of tools) {
        const notInstalled = await install(users, target, tool)
        if (notInstalled) throw refuse(notInstalled, 424)
      }
      await inProject(beginDocuments, language)
      await begin(project)
      await registerProject({ targetRoot: target, exact: true, mark: false, kitless: true })
      registered = true
    } catch (error) {
      await undo().catch(left => process.emitWarning(`The folder of a project that was not made stays: ${left.message}`))
      throw error
    }
    await share(project)
    return { project, undo }
  }
  // The folder stays, and so do the conversations. Answers nothing, or with what the hosted product left on the server
  // (`left`). `dataGoes`: the caller deletes the folder afterwards, and with it the product's data.
  async function remove(id, { dataGoes = false } = {}) {
    const project = await find(id)
    if (!project) throw refuse('Project not found', 404)
    await context.services.rooms?.close(project.id)
    for (const preview of await context.services.previews?.list(project.id) ?? []) await context.services.previews.close(preview.id)
    // While the project is still listed (WEB-48). What cannot be removed does not keep it.
    const cleaned = await context.services.live?.remove(project.id, { dataGoes }).catch(error => ({ ok: false, reason: error.message }))
    await removeProject(project.root)
    context.services.omakase?.forget(project.id)
    context.journal.append('lobby', 'rooms')
    if (cleaned && !cleaned.ok) return { id: project.id, name: project.name, left: cleaned.reason }
  }
  return { list, find, add, make, remove }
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
  if (result !== undefined && result !== null) process.stdout.write(args.includes('--json') ? JSON.stringify(result) + '\n' : Array.isArray(result) ? result.map(p => `${p.id} ${p.name}`).join('\n') + (result.length ? '\n' : '') : `${result.id} ${result.name}\n${[result.left, result.notInstalled].filter(Boolean).map(line => `${line}\n`).join('')}`)
}
