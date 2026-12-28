import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AGENT_CONFIG, LOCK_FILE } from './constants.mjs'
import { SkillPackageError } from './errors.mjs'
import { metadata, withMetadata } from './frontmatter.mjs'
import { globalSettingsFile } from './settings.mjs'
import { inspectWorkspace } from './workspace.mjs'

export const machineFile = name => path.join(path.dirname(globalSettingsFile()), name)
const key = root => createHash('sha256').update(root).digest('hex') + '.json'
const location = root => path.join(machineFile('projects'), key(root))

export async function savePrivate(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } finally { await rm(temp, { force: true }) }
}

export async function optional(file) {
  try { return await readFile(file, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

async function regular(root, relative) {
  const file = path.join(root, relative)
  try {
    if (!(await lstat(file)).isFile() || await realpath(file) !== file) throw new SkillPackageError('Unsafe project path: ' + relative)
    return file
  } catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function identity(root) {
  const stat = await lstat(root, { bigint: true })
  if (!stat.isDirectory() || await realpath(root) !== root) throw new SkillPackageError('Project directory changed')
  return stat.dev + ':' + stat.ino
}

export async function projectPaths(targetRoot, exact = false) {
  const { git, targetRoot: folder } = await inspectWorkspace({ targetRoot })
  const checkout = exact ? folder : git?.root ?? folder
  // Linked checkouts share a registry entry, but only mark the one the caller opened.
  const linked = git?.isLinkedWorktree && checkout === git.root && !git.worktrees[0]?.bare
  return { checkout, root: linked ? await realpath(git.worktrees[0].path) : checkout }
}

// `kitless`: a folder without GUSTA is registered too. The always-on server adds a project before it installs (HYPER-7).
export async function registerProject({ targetRoot, optional: skip = false, mark = true, exact = false, kitless = false } = {}) {
  const { root, checkout } = await projectPaths(targetRoot, exact)
  const state = await regular(checkout, 'spec/STATE.md')
  const lock = await regular(checkout, LOCK_FILE)
  const skills = []
  if (!lock) for (const [agent, config] of Object.entries(AGENT_CONFIG)) {
    if (await regular(checkout, config.root + '/gusta/SKILL.md')) skills.push(agent)
  }
  if (!state && !lock && !skills.length && !kitless) {
    if (skip) return null
    throw new SkillPackageError('No GUSTA project here. Run gusta install or gusta new.')
  }
  const before = state && await readFile(state, 'utf8')
  const header = state && metadata(before, 'state')
  // Opening the UI in a parent folder must not claim another tool's STATE.md.
  if (skip && !lock && !skills.length && header?.values.kind !== 'state' &&
      !(/^# STATE\s*$/m.test(before) && /^## cfg\s*$/m.test(before) && /^## ssot\s*$/m.test(before))) return null
  const after = mark && state && header.values.registered !== 'true' ? withMetadata(before, 'state', true) : before
  const stamp = await identity(root)
  const file = location(root)
  const existing = JSON.parse(await optional(file))
  const added = existing?.root !== root || existing.identity !== stamp
  if (added) await savePrivate(file, { root, identity: stamp, registeredAt: new Date().toISOString() })
  if (before !== after) {
    if (await readFile(state, 'utf8') !== before) throw new SkillPackageError('STATE changed. Retry registration.')
    await writeFile(state, after)
  }
  return { root, added, marked: before !== after }
}

export async function removeProject(targetRoot = process.cwd()) {
  const absolute = path.resolve(targetRoot)
  const root = await optional(location(absolute)) !== null ? absolute : await projectPaths(absolute).then(paths => paths.root).catch(error => {
    if (error.code === 'ENOENT') return absolute
    throw error
  })
  await rm(location(root), { force: true })
  return { root, removed: true }
}

export async function registeredProjects() {
  const dir = machineFile('projects')
  const files = await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  const projects = []
  for (const name of files.sort()) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
    try {
      const entry = JSON.parse(await readFile(path.join(dir, name), 'utf8'))
      if (!path.isAbsolute(entry.root) || key(entry.root) !== name) throw new Error('Invalid project record')
      const available = await identity(entry.root).then(id => id === entry.identity, () => false)
      projects.push({ ...entry, available })
    } catch (error) {
      if (error.code !== 'ENOENT') projects.push({ record: name, available: false, error: error.message })
    }
  }
  return projects.sort((a, b) => (a.root ?? '').localeCompare(b.root ?? ''))
}

export async function recordUpdate(project, update) {
  const file = location(project.root)
  const current = JSON.parse(await optional(file))
  if (current?.identity === project.identity && current.registeredAt === project.registeredAt) {
    await savePrivate(file, { ...current, update })
  }
}
