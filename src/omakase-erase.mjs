// The deletion of an omakase project that was put away (ARCH-74): its folder with the repository, its worktree home, its
// saved conversations and the session records that Claude and Codex keep for it. Arguments and answers are plain JSON, for
// the host calls both functions as the project user. `deps` is the outside world, which a test replaces.
//
// The key of the conversations and the paths of the worktrees and records are known only while the folder is there. So a
// plan of them is written before the first deletion, and a second call finishes from it.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, readFile, readlink, realpath, rm, rmdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { accounts } from './accounts.mjs'
import { conversationFolder, conversationStores, projectKey, removeConversations } from './conversations.mjs'
import { readOmakase } from './omakase.mjs'
import { PROBE_KILL_GRACE_MS } from './probe-run.mjs'
import { savePrivate } from './project-registry.mjs'
import { runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { inspectWorkspace } from './workspace.mjs'

// firstRecord: how much of a Codex file is read for its first record. claude: how far a Claude file is searched for a folder.
const READ = Object.freeze({ firstRecord: 1024 * 1024, claude: 16 * 1024 * 1024 })
const PROFILE = { claude: ['.claude', 'CLAUDE_CONFIG_DIR'], codex: ['.codex', 'CODEX_HOME'] }
const SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const REASONS = {
  expected: 'What the caller saw of the folder is missing.',
  link: 'The folder is a link.',
  parent: 'The folder does not lie directly in the folder it was made in.',
  changed: 'Another folder is at this path now.',
  gone: 'Nothing is at this path and no deletion is pending.',
  'no-record': 'The folder holds no omakase record.',
  damaged: 'The omakase record cannot be read.',
  state: 'The project is not put away.',
  'state-folder': 'The state folder of this account lies inside the project.',
}
const AGY = { code: 'agy', reason: 'The session records of Agy stay.' }

// Every process of the machine, null where no list can be read, as on Windows and macOS.
async function readProcesses() {
  const names = await readdir('/proc').catch(() => null)
  if (!names?.includes('self')) return null
  const found = await Promise.all(names.filter((name) => /^\d+$/.test(name)).map(async (name) => {
    try {
      const [text, info] = await Promise.all([readFile(`/proc/${name}/stat`, 'utf8'), stat(`/proc/${name}`)])
      // After the name, which can hold spaces: the state first, the parent second, the start time as the 20th.
      const fields = text.slice(text.lastIndexOf(')') + 2).split(' ')
      if (['Z', 'X'].includes(fields[0])) return null
      return { pid: Number(name), ppid: Number(fields[1]), born: fields[19], uid: info.uid, cwd: await readlink(`/proc/${name}/cwd`).catch(() => null) }
    } catch { return null }
  }))
  return found.filter(Boolean)
}

function outside({ env = process.env, home = homedir(), ...rest } = {}) {
  return {
    env, home,
    // The profile folders of a tool: the default one, and every registered account's.
    profiles: (tool) => {
      const [folder, variable] = PROFILE[tool]
      return [path.join(home, folder), env[variable], ...accounts(tool).map(({ dir }) => dir)].filter((dir) => dir && path.isAbsolute(dir))
    },
    conversations: conversationFolder(env, home),
    processes: readProcesses,
    kill: (pid, signal) => process.kill(pid, signal),
    clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    uid: process.getuid?.(), pid: process.pid,
    remove: (target) => rm(target, { recursive: true, force: true }),
    rmdir,
    ...rest,
  }
}

const within = (bases, file) => {
  if (!path.isAbsolute(file)) return false
  const resolved = path.resolve(file)
  return bases.some((base) => resolved === base || resolved.startsWith(base + path.sep))
}
const union = (...lists) => [...new Set(lists.flat())]

async function identity(file) {
  const info = await lstat(file, { bigint: true }).catch((error) => { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error })
  return info ? { dev: String(info.dev), ino: String(info.ino), link: info.isSymbolicLink(), directory: info.isDirectory() } : null
}
const sameFolder = (a, b) => Boolean(a && b) && a.dev === String(b.dev) && a.ino === String(b.ino)
const present = async (file) => await identity(file) !== null
const existing = async (files) => (await Promise.all(files.map(async (file) => await present(file) ? file : null))).filter(Boolean)

// The path with its parent resolved. The last part stays as given, so that a link there is seen as one.
async function resolved(root) {
  const given = path.resolve(root)
  return path.join(await realpath(path.dirname(given)).catch(() => path.dirname(given)), path.basename(given))
}

const planFile = (root, deps) => path.join(path.dirname(deps.conversations), 'omakase-erase', createHash('sha256').update(root).digest('hex') + '.json')
async function readPlan(root, deps) {
  try {
    const plan = JSON.parse(await readFile(planFile(root, deps), 'utf8'))
    return plan?.schemaVersion === 1 && plan.root === root ? plan : null
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}
// The plan of a deletion of `root` that is not finished, null without one.
export const pendingDeletion = async (root, deps) => readPlan(await resolved(root), outside(deps))

// The omakase record of the repository whose main checkout is `root` itself. A folder inside another repository has none.
export async function omakaseRecordAt(root) {
  const workspace = await inspectWorkspace({ targetRoot: root }).catch(() => null)
  if (!workspace?.git || workspace.git.root !== root || !within([root], workspace.git.commonDir)) return { code: 'no-record' }
  const runtime = runtimeRoot(workspace)
  try {
    const record = await readOmakase(runtime)
    return record ? { workspace, runtime, record } : { code: 'no-record' }
  } catch { return { code: 'damaged' } }
}

const isEmpty = async (folder) => !(await readdir(folder).catch(() => [null])).length

// The checks of the folder. `code` alone: nothing can be said of it. Else what is there, with `code` 'state' for a project
// that is not put away. `mine`: the folder at the path is the one to delete. `hollow`: it is what is left of it, empty.
// `full`: no other project is at the path.
async function survey(root, expected, deps) {
  if (!path.isAbsolute(root)) return { code: 'parent' }
  const info = await identity(path.resolve(root))
  if (info?.link) return { code: 'link' }
  if (expected && !(path.isAbsolute(expected.parent ?? '') && path.dirname(path.resolve(root)) === path.resolve(expected.parent))) return { code: 'parent' }
  const folder = await resolved(root), plan = await readPlan(folder, deps)
  if (!plan && !expected) return { code: info ? 'expected' : 'gone' }
  if (info && !info.directory) return { code: 'changed' }
  // A new project under the name of one whose deletion is not finished: what the caller saw is not what the plan has.
  const resumes = plan && (!expected || sameFolder(plan, expected))
  if (expected && !resumes && !sameFolder(info, expected)) return { code: plan || info ? 'changed' : 'gone' }
  const mine = Boolean(info) && (resumes ? !plan.folderDone && sameFolder(info, plan) : true)
  const hollow = Boolean(resumes && plan.folderDone && sameFolder(info, plan)) && await isEmpty(folder)
  const context = { root: folder, info, plan, mine, hollow, full: mine || hollow || !info }
  if (!mine) return resumes ? context : { code: 'gone' }
  const read = await omakaseRecordAt(folder)
  // On a second call the record can be gone with the repository.
  if (read.code) return resumes ? context : { code: read.code }
  return { ...context, workspace: read.workspace, ...(read.record.state === 'away' ? {} : { code: 'state' }) }
}

// ---- The session records

// The lines of a file within its first `cap` bytes. A line that the cap cuts is none.
async function* linesOf(file, cap) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) return
    const chunk = Buffer.alloc(64 * 1024)
    let parts = [], read = 0
    while (read < cap) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, cap - read), read)
      if (!bytesRead) break
      read += bytesRead
      let start = 0
      for (let end; (end = chunk.indexOf(10, start)) >= 0 && end < bytesRead; start = end + 1) {
        yield Buffer.concat([...parts, chunk.subarray(start, end)]).toString('utf8')
        parts = []
      }
      if (start < bytesRead) parts.push(Buffer.from(chunk.subarray(start, bytesRead)))
    }
    if (parts.length && read >= info.size) yield Buffer.concat(parts).toString('utf8')
  } finally { await handle.close() }
}

// The folder that a Claude file records first, undefined without one.
async function claudeFolder(file) {
  try {
    for await (const line of linesOf(file, READ.claude)) {
      try {
        const { cwd } = JSON.parse(line)
        if (typeof cwd === 'string') return cwd
      } catch { /* A broken line records nothing. */ }
    }
  } catch { /* A file that cannot be read records nothing. */ }
}

// The folder in the first record of a Codex file, undefined where it cannot be told.
async function codexFolder(file) {
  try {
    for await (const line of linesOf(file, READ.firstRecord)) {
      const record = JSON.parse(line), cwd = record.payload?.cwd ?? record.cwd
      return typeof cwd === 'string' ? cwd : undefined
    }
  } catch { /* A file that cannot be read tells nothing. */ }
}

// Absent is nothing to delete. Any other failure leaves records behind, so it is told.
async function entries(directory, left) {
  try { return await readdir(directory, { withFileTypes: true }) }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) left.push({ path: directory, code: error.code ?? 'error', reason: error.message })
    return []
  }
}
async function logsIn(directory, left) {
  const found = []
  for (const entry of await entries(directory, left)) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await logsIn(file, left))
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) found.push(file)
  }
  return found
}

// The folders below every profile of a tool, each real one once: two profiles can share one.
async function sharedFolders(tool, names, deps, left) {
  let profiles
  try { profiles = deps.profiles(tool) }
  catch (error) { left.push({ path: `${tool} accounts`, code: 'accounts', reason: error.message }); return [] }
  const found = []
  for (const profile of profiles) for (const name of names) {
    try { found.push(await realpath(path.join(profile, name))) }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) left.push({ path: path.join(profile, name), code: error.code ?? 'error', reason: error.message }) }
  }
  return union(found)
}

// One folder of Claude whose name can be the project's: {dir, whole, files}, null where it holds no session. The name does
// not tell: the folder recorded in the files does. A session without one can be another project's, so the folder is not
// `whole` then. Such an item also replaces the one of an earlier plan.
async function claudeProject(dir, bases, skipped, left) {
  const children = await entries(dir, left), sessions = new Map()
  for (const entry of children) {
    const log = entry.isFile() && entry.name.endsWith('.jsonl')
    if (!log && !(entry.isDirectory() && (SESSION_ID.test(entry.name) || children.some(({ name }) => name === entry.name + '.jsonl')))) continue
    const id = log ? entry.name.slice(0, -6) : entry.name
    sessions.set(id, [...sessions.get(id) ?? [], path.join(dir, entry.name)])
  }
  const ours = [], others = [], unknown = []
  for (const paths of sessions.values()) {
    const main = paths.find((file) => file.endsWith('.jsonl'))
    let cwd = main && await claudeFolder(main)
    if (cwd === undefined) {
      const folder = paths.find((file) => file !== main)
      for (const file of folder ? await logsIn(folder, left) : []) if ((cwd = await claudeFolder(file)) !== undefined) break
    }
    ;(cwd === undefined ? unknown : within(bases, cwd) ? ours : others).push(...paths)
  }
  if (!ours.length && !others.length) skipped.push({ code: 'unknown-folder', path: dir, reason: 'No file in this Claude folder records its project, so it stays.' })
  else if (ours.length) for (const file of unknown) skipped.push({ code: 'unknown-session', path: file, reason: 'This Claude session records no project, so it stays.' })
  return sessions.size ? { dir, whole: !others.length && !unknown.length, files: ours } : null
}

async function sessionRecords(bases, deps, skipped, left) {
  const claude = [], codex = [], names = bases.map((base) => base.replace(/[^A-Za-z0-9]/g, '-'))
  for (const projects of await sharedFolders('claude', ['projects'], deps, left)) {
    for (const entry of await entries(projects, left)) {
      if (!entry.isDirectory() || !names.some((name) => entry.name === name || entry.name.startsWith(name + '-'))) continue
      const found = await claudeProject(path.join(projects, entry.name), bases, skipped, left)
      if (found) claude.push(found)
    }
  }
  let unread = 0
  for (const sessions of await sharedFolders('codex', ['sessions', 'archived_sessions'], deps, left)) {
    for (const file of await logsIn(sessions, left)) {
      const cwd = await codexFolder(file)
      if (cwd === undefined) unread++
      else if (within(bases, cwd)) codex.push(file)
    }
  }
  if (unread) skipped.push({ code: 'unreadable', count: unread, reason: 'Codex session files whose first record does not tell their project stay.' })
  return { claude, codex }
}

// ---- What is there to delete

// `known` with what can be found now. Without `full` another project is at the path, and only `known` counts.
async function collect({ root, info, plan, mine, full, workspace }, expected, deps, skipped, left) {
  const known = plan ?? { schemaVersion: 1, root, parent: path.dirname(root), dev: String(expected.dev), ino: String(expected.ino),
    folderDone: false, home: null, data: null, keys: [], worktrees: [], claude: [], codex: [] }
  // Another folder than the plan's, deleted now: what the plan still had goes along.
  const fresh = Boolean(plan && mine && !sameFolder(plan, info))
  const next = { ...known, ...(fresh ? { dev: info.dev, ino: info.ino, folderDone: false } : {}) }
  skipped.push(AGY)
  if (!full) return next
  if (workspace) {
    next.home = worktreeHome(workspace)
    const data = path.join(runtimeRoot(workspace), 'live-data')
    if (await present(data)) next.data = data
    next.keys = union(next.keys, await projectKey(root))
  }
  // Without the repository and without a home in the plan nothing says where the worktrees are.
  const home = next.home && await identity(next.home)
  if (home?.directory) {
    for (const entry of await entries(next.home, left)) {
      const file = path.join(next.home, entry.name), found = await identity(file)
      if (!found) continue
      next.worktrees = [...next.worktrees.filter((tree) => tree.path !== file), { path: file, dev: found.dev, ino: found.ino }]
      // A conversation that was opened in a worktree has its own store.
      if (found.directory) next.keys = union(next.keys, await projectKey(file))
    }
  }
  const { claude, codex } = await sessionRecords([root, next.home].filter(Boolean), deps, skipped, left)
  const folders = new Map(next.claude.map((item) => [item.dir, item]))
  for (const item of claude) folders.set(item.dir, { ...item, files: union(folders.get(item.dir)?.files ?? [], item.files) })
  next.claude = [...folders.values()]
  next.codex = union(next.codex, codex)
  return next
}

// The worktrees of the plan that are still the ones it saw. A new project of the same name has the same worktree home.
const ownWorktrees = async (plan) => (await Promise.all(plan.worktrees.map(async (tree) => sameFolder(await identity(tree.path), tree) ? tree.path : null))).filter(Boolean)

async function targetsOf(plan, { mine, full }, deps) {
  const of = async (kind, files) => (await existing(files)).map((file) => ({ kind, path: file }))
  return [
    ...await of('folder', mine ? [plan.root] : []),
    ...await of('data', mine && plan.data ? [plan.data] : []),
    ...await of('worktrees', full ? [plan.home].filter(Boolean) : await ownWorktrees(plan)),
    ...await of('conversation', plan.keys.flatMap((key) => conversationStores(key, deps.conversations))),
    ...await of('claude', plan.claude.flatMap((item) => full && item.whole ? [item.dir] : item.files)),
    ...await of('codex', plan.codex),
  ]
}

const refused = (code) => ({ ok: false, code, reason: REASONS[code] })

// What a deletion would remove, without changing anything. options: {expected: {parent, dev, ino}}, the folder as the
// caller saw it. A project that is not put away is listed with code 'state'.
export async function eraseTargets(root, { expected } = {}, injected) {
  const deps = outside(injected), found = await survey(root, expected, deps)
  if (!found.root) return { ...refused(found.code), targets: [], skipped: [] }
  const skipped = [], left = [], plan = await collect(found, expected, deps, skipped, left)
  return { ...(found.code ? refused(found.code) : { ok: true }), targets: await targetsOf(plan, found, deps), skipped }
}

// ---- Deleting

async function endProcesses(roots, deps, skipped, left) {
  const list = roots.length ? await deps.processes() : []
  if (!list) return skipped.push({ code: 'processes', reason: 'No process list can be read here, so running processes were not ended.' })
  const parents = new Map(list.map(({ pid, ppid }) => [pid, ppid])), spared = new Set()
  for (let pid = deps.pid; pid > 1 && !spared.has(pid); pid = parents.get(pid)) spared.add(pid)
  const inside = (entry) => entry.uid === deps.uid && entry.pid > 1 && !spared.has(entry.pid) && typeof entry.cwd === 'string' &&
    within(roots, entry.cwd.replace(/ \(deleted\)$/, ''))
  const signal = ({ pid, cwd }, name) => {
    try { deps.kill(pid, name) }
    catch (error) { if (error.code !== 'ESRCH') left.push({ path: cwd ?? `/proc/${pid}`, code: error.code ?? 'error', reason: `Process ${pid} could not be ended: ${error.message}` }) }
  }
  const first = list.filter(inside)
  if (!first.length) return
  for (const entry of first) signal(entry, 'SIGTERM')
  const signalled = (entry) => first.some(({ pid, born }) => pid === entry.pid && born === entry.born)
  for (const until = deps.clock.now() + PROBE_KILL_GRACE_MS; deps.clock.now() < until;) {
    await deps.clock.sleep(100)
    if (!(await deps.processes() ?? []).some(signalled)) break
  }
  for (const entry of await deps.processes() ?? []) if (signalled(entry) || inside(entry)) signal(entry, 'SIGKILL')
}

// Removes `target`, a link as a link. A part that cannot be removed keeps no other part; one failure of a folder is told.
async function erase(target, deps, left) {
  try { await deps.remove(target); return true } catch { /* Part by part below. */ }
  if ((await lstat(target).catch(() => null))?.isDirectory()) {
    let whole = true
    for (const name of await readdir(target).catch(() => [])) whole = await erase(path.join(target, name), deps, left) && whole
    if (!whole) return false
  }
  try { await deps.remove(target); return true }
  catch (error) {
    const code = error.code ?? 'error'
    if (!left.some((other) => other.code === code && path.dirname(other.path) === path.dirname(target))) left.push({ path: target, code, reason: error.message })
    return false
  }
}
// As `erase`, but `kept` and the folders on the way to it stay. false: something stays.
async function eraseBut(target, kept, deps, left) {
  if (!kept || !within([target], kept) && !within([kept], target)) return erase(target, deps, left)
  if (!within([kept], target)) for (const name of await readdir(target).catch(() => [])) await eraseBut(path.join(target, name), kept, deps, left)
  return false
}
// The folder that the caller keeps, as far as it lies in what is deleted here. null: none.
async function keptFolder(keep, bases) {
  if (!keep) return null
  const real = await realpath(keep).catch(() => null)
  return real && within(bases, real) ? real : null
}
// Removes the folder where nothing is in it.
const dropEmpty = (folder, deps) => deps.rmdir(folder).catch(() => {})

// The folder itself. true: it is empty and the rights of its parent keep it.
async function removeFolder(folder, deps, left) {
  try { await deps.rmdir(folder) }
  catch (error) {
    if (error.code === 'ENOENT') return false
    if (['EACCES', 'EPERM'].includes(error.code) && await isEmpty(folder)) return true
    left.push({ path: folder, code: error.code ?? 'error', reason: error.message })
  }
  return false
}

// Deletes all that the project holds on this machine. options as for eraseTargets; a second call needs no `expected`.
// `keep`: a folder that the owner chose (ARCH-74). It stays also where it lies in what is deleted, so every call names it.
// ok: the deletion ran, and `left` names what it could not remove. emptied: the folder is empty and the caller removes it.
export async function eraseOmakase(root, { expected, keep } = {}, injected) {
  const deps = outside(injected), refusal = (code, reason) => ({ ...refused(code), ...(reason ? { reason } : {}), removed: [], emptied: false, left: [], skipped: [] })
  const found = await survey(root, expected, deps)
  if (found.code) return refusal(found.code)
  const file = planFile(found.root, deps), skipped = [], left = []
  let plan = await collect(found, expected, deps, skipped, left)
  if (within([found.root, plan.home].filter(Boolean), file)) return refusal('state-folder')
  try { await savePrivate(file, plan) }
  catch (error) { return refusal('plan', `The plan of the deletion could not be written: ${error.message}`) }
  await endProcesses(found.full ? [found.root, plan.home].filter(Boolean) : await ownWorktrees(plan), deps, skipped, left)
  // A process writes its last records while it ends.
  if (found.full) {
    const again = []
    plan = await collect({ ...found, plan }, expected, deps, again, [])
    skipped.push(...again.filter(({ code, path: folder }) => !skipped.some((other) => other.code === code && other.path === folder)))
    await savePrivate(file, plan).catch(() => {})
  }
  const targets = await targetsOf(plan, found, deps)

  // Right before the first deletion, as the caller saw it.
  const now = await identity(found.root)
  if (found.mine || found.hollow ? !sameFolder(now, plan) : found.full && now) return refusal('changed')
  const kept = await keptFolder(keep, [found.root, plan.home].filter(Boolean))
  let emptied = false
  if (found.mine) {
    // The repository goes last, so that a cut deletion leaves the record as long as it can.
    const names = (await entries(found.root, left)).map(({ name }) => name).sort((a, b) => (a === '.git') - (b === '.git'))
    let whole = true
    for (const name of names) whole = await eraseBut(path.join(found.root, name), kept, deps, left) && whole
    whole &&= kept !== found.root
    if (whole) emptied = await removeFolder(found.root, deps, left)
    plan.folderDone = whole && (emptied || !await present(found.root))
    if (plan.folderDone) await savePrivate(file, plan).catch(() => {})
  } else if (found.hollow) emptied = await removeFolder(found.root, deps, left)
  if (plan.home) {
    if (found.full) await eraseBut(plan.home, kept, deps, left)
    else {
      for (const tree of await ownWorktrees(plan)) await eraseBut(tree, kept, deps, left)
      await dropEmpty(plan.home, deps)
    }
  }
  for (const key of plan.keys) {
    try { await removeConversations(key, deps.conversations, deps.remove) }
    catch (error) {
      for (const store of await existing(conversationStores(key, deps.conversations))) left.push({ path: store, code: error.code ?? 'error', reason: error.message })
    }
  }
  for (const item of plan.claude) {
    if (found.full && item.whole) { await erase(item.dir, deps, left); continue }
    for (const record of item.files) await erase(record, deps, left)
    await dropEmpty(item.dir, deps)
  }
  for (const record of plan.codex) await erase(record, deps, left)

  const removed = []
  for (const target of targets) if (!await present(target.path)) removed.push(target)
  if (!left.length) await rm(file, { force: true }).catch((error) => left.push({ path: file, code: error.code ?? 'error', reason: error.message }))
  return { ok: true, removed, emptied, left, skipped }
}
