import { gitAt, managedInstructions } from './project-git.mjs'
import { branchPlan, effectiveSettings, readGlobalSettings } from './settings.mjs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AGENT_CONFIG, LOCK_FILE, skillRoots } from './constants.mjs'
import { newer } from './cli-update.mjs'
import { installSkills, readLock } from './installer.mjs'
import { machineFile, optional, recordUpdate, registerProject, registeredProjects, savePrivate } from './project-registry.mjs'
import { getPackageInfo } from './package-info.mjs'
import { createHash } from 'node:crypto'
import { withMetadata } from './frontmatter.mjs'
import { recentFile, recentProjects } from './tui-projects.mjs'

const format = 'spec/FORMAT.md'
const state = 'spec/STATE.md'
const instructions = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md']
const template = 'gusta-create-architecture/assets/FORMAT.md'
const paths = names => names.join('\0') + '\0'
const roots = skillRoots()

async function prepare(root, scratch, version) {
  const git = gitAt(root)
  if (path.resolve(await git(['rev-parse', '--show-toplevel'])) !== root) throw new Error('Expected a Git project root')
  // Use committed configuration. The active checkout may be mid-edit.
  const head = await git(['rev-parse', '--verify', 'HEAD^{commit}'])
  async function configuration(commit) {
    const config = await git(['ls-tree', '--name-only', commit, '--', 'spec/SETTINGS.md', state])
    const read = file => config.split('\n').includes(file) ? git(['cat-file', 'blob', commit + ':' + file]) : null
    const settings = effectiveSettings(await read('spec/SETTINGS.md'), await read(state), await readGlobalSettings())
    if (settings.errors.length) throw new Error(settings.errors.join('\n'))
    return Object.fromEntries(settings.settings.map(entry => [entry.key, entry.value]))
  }
  const active = await configuration(head)
  const { land } = branchPlan(active)
  const base = land ? await git(['rev-parse', '--verify', 'refs/heads/' + land + '^{commit}']) : head
  // The coordination branch can already occupy refs/heads/gusta.
  const branch = 'gusta-update-' + version
  const ref = 'refs/heads/' + branch
  async function published() {
    const existing = await git(['for-each-ref', '--format=%(refname) %(objectname)', ref])
    const commitId = existing.split('\n').find(row => row.startsWith(ref + ' '))?.split(' ')[1]
    if (!commitId) return
    const installed = await git(['cat-file', 'blob', commitId + ':' + LOCK_FILE]).catch(() => null)
    if (JSON.parse(installed)?.packageVersion !== version) throw new Error('Branch name in use: ' + branch)
    return { status: 'existing', branch, commit: commitId }
  }
  const earlier = await published()
  if (earlier) return earlier
  const objects = path.resolve(root, await git(['rev-parse', '--git-path', 'objects']))
  const type = await git(['rev-parse', '--show-object-format'])
  await gitAt(scratch)(['init', '--quiet', '--template=', '--object-format=' + type])
  const work = gitAt(scratch, objects)
  await work(['read-tree', base])
  const settings = base === head ? active : await configuration(base)
  const managed = [LOCK_FILE, format, state, 'spec/TASTE.md', 'spec/ssot/VISION.md', ...(settings['agent-block'] === true ? instructions : [])]
  const listing = await work(['ls-files', '-z', '--stage', '--', ...managed, ...roots])
  const files = []
  for (const row of listing.split('\0').filter(Boolean)) {
    const file = row.slice(row.indexOf('\t') + 1)
    if (!managed.includes(file) && !roots.some(dir => file.startsWith(dir + '/gusta/') || file.startsWith(dir + '/gusta-'))) continue
    if (!row.startsWith('100')) throw new Error('Unsafe Git entry: ' + file)
    files.push(file)
  }
  const copied = Object.entries(AGENT_CONFIG).filter(([, config]) => files.includes(config.root + '/gusta/SKILL.md')).map(([key]) => key)
  if (!files.includes(LOCK_FILE) && !copied.length) throw new Error('Commit the installed skills and lock file first.')
  await work(['checkout-index', '--stdin', '-z'], paths(files))
  const lock = await readLock(scratch)
  const versions = [lock.packageVersion, ...Object.values(lock.agentVersions ?? {})].filter(Boolean)
  if (versions.some(v => v !== version && !newer(version, v))) throw new Error('Refusing a downgrade or unknown project version.')
  if (versions.length && versions.every(v => v === version)) return { status: 'current', base }
  // A lock is project input. Do not let it remove unrelated agent skills.
  for (const file of Object.keys(lock.files)) {
    if (!roots.some(dir => file.startsWith(dir + '/gusta/') || file.startsWith(dir + '/gusta-'))) throw new Error('Unexpected lock path: ' + file)
  }
  let oldFormat
  for (const dir of roots) {
    const name = dir + '/' + template
    if (!lock.files[name]) continue
    const text = await optional(path.join(scratch, name))
    if (text && createHash('sha256').update(text).digest('hex') === lock.files[name].sha256) { oldFormat = text; break }
  }
  const result = await installSkills({ targetRoot: scratch, packageVersion: version, agents: Object.keys(lock.files).length ? undefined : copied })
  const changed = [LOCK_FILE, ...result.actions.filter(item => item.type !== 'unchanged').map(item => item.relativePath)]
  changed.push(...await managedInstructions(scratch, settings))
  if (files.includes(state)) {
    const local = path.join(scratch, state)
    const before = await readFile(local, 'utf8')
    const after = withMetadata(before, 'state', true)
    if (before !== after) { await writeFile(local, after); changed.push(state) }
    const { initializeTasteDocuments } = await import('./taste.mjs')
    const added = await initializeTasteDocuments(await realpath(scratch), { upgrade: true })
    changed.push(...added)
    if (added.includes('spec/ssot/VISION.md') && before === after) changed.push(state)
  }
  if (oldFormat && files.includes(format)) {
    const local = path.join(scratch, format)
    const packaged = await readFile(new URL('../skills/' + template, import.meta.url), 'utf8')
    const before = await readFile(local, 'utf8')
    const { syncFormat } = await import('./migrate.mjs')
    const after = syncFormat(oldFormat, before, packaged)
    if (after !== before) { await writeFile(local, after); changed.push(format) }
  }
  await work(['--literal-pathspecs', 'add', '-f', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], paths(changed))
  const tree = await work(['write-tree'])
  const commit = await work(['commit-tree', tree, '-p', base, '-m', 'Update GUSTA to ' + version])
  // An empty old value means create only. Every started CLI updates all registered projects,
  // so two sessions race here: the one that loses reports the branch the other made.
  try { await git(['update-ref', ref, commit, '']) }
  catch (error) {
    const winner = await published()
    if (!winner) throw error
    return winner
  }
  return { status: 'created', branch, base, commit }
}

export async function updateProjects(version) {
  version ??= (await getPackageInfo()).version
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a stable release')
  const projects = []
  for (const project of await registeredProjects()) {
    let result, scratch
    try {
      if (!project.available) throw new Error(project.error || 'Missing or replaced project directory')
      scratch = await mkdtemp(path.join(tmpdir(), 'gusta-update-'))
      result = await prepare(project.root, scratch, version)
    } catch (error) {
      result = { status: 'failed', error: [error.message, ...(error.details ?? [])].join('\n').slice(0, 1000) }
    } finally { if (scratch) await rm(scratch, { recursive: true, force: true }) }
    const update = { version, ...result }
    if (project.root) {
      try { await recordUpdate(project, update) }
      catch (error) { update.status = 'failed'; update.error = 'Could not save update result: ' + error.message }
    }
    projects.push({ root: project.root, ...update })
  }
  return { schemaVersion: 1, ok: projects.every(project => project.status !== 'failed'), version, projects }
}

export async function maintainProjects() {
  const version = (await getPackageInfo()).version
  const marker = machineFile('cli-version')
  const last = (await optional(marker))?.trim()
  if (last && !newer(version, JSON.parse(last))) return
  // Migrate known folders once. Do not scan the disk or write to their checkouts.
  if (!last) for (const targetRoot of await recentProjects(recentFile()).catch(() => [])) {
    try { await registerProject({ targetRoot, optional: true, mark: false }) }
    catch { /* A missing or unsafe recent folder is not a registration. */ }
  }
  const result = await updateProjects(version)
  await savePrivate(marker, version)
  return result
}
