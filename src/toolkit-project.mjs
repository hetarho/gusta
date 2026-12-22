// What `gusta toolkit` needs of a target project, apart from the kit itself: a journal of the
// files it changes (so a lint failure puts every byte back), where each task stands, task numbers
// from the planning branch's reservation, the STATE tasks/next edit and the planning commit.
import { spawn } from 'node:child_process'
import { chmod, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inspectWorkspace, git } from './workspace.mjs'
import { sections, tableRows, rowCells, quoteLine, quoteFields, splitRefs, parseSsot, RUN, TASK_ID } from './spec-format.mjs'
import { parseState, renderState, closeTasks, updateTaskNext } from './state-doc.mjs'
import { vibeSession } from './vibe-session.mjs'
import { cell } from './toolkit-doc.mjs'
import { SkillPackageError } from './errors.mjs'

export const STATE = 'spec/STATE.md'
export const NEXT_LIMIT = 3
const RESERVE_TAG = 'kit', RESERVE_MAX = 50
const TASK_HEADER = ['| id | title | ssot | dep | st |', '|---|---|---|---|---|']
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const absent = (error) => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error }

// A shell command with its last output lines: the license hook and verify commands.
export function runShell(command, { cwd, env = process.env, timeoutMs = 600000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    const keep = (chunk) => { output = (output + chunk).slice(-8000) }
    child.stdout.on('data', keep); child.stderr.on('data', keep)
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: 127, tail: [error.message], timedOut }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, tail: output.trim().split('\n').filter(Boolean).slice(-10), timedOut }) })
  })
}

// Files under a directory as forward-slash relative paths ([] when it does not exist).
export async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true }).catch((error) => absent(error) ?? [])
  return entries.filter((entry) => entry.isFile()).map((entry) => path.relative(directory, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join('/')).sort()
}

// Every file a command writes or deletes, with the bytes that were there before it.
export class Journal {
  constructor(root) { this.root = root; this.before = new Map() }
  async remember(relative) {
    if (!this.before.has(relative)) this.before.set(relative, await readFile(path.join(this.root, relative)).catch(absent))
  }
  async write(relative, content, mode) {
    await this.remember(relative)
    const file = path.join(this.root, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
    if (mode !== undefined) await chmod(file, mode)
  }
  async remove(relative) {
    await this.remember(relative)
    await rm(path.join(this.root, relative), { force: true })
    await this.prune(relative)
  }
  // Empty folders are dropped only inside spec/kits: nothing else here owns its directory.
  async prune(relative) {
    for (let directory = path.posix.dirname(relative); directory.startsWith('spec/kits'); directory = path.posix.dirname(directory)) {
      try { await rmdir(path.join(this.root, directory)) } catch { return }
    }
  }
  get paths() { return [...this.before.keys()] }
  async rollback() {
    for (const [relative, content] of this.before) {
      const file = path.join(this.root, relative)
      if (content === null) { await rm(file, { force: true }); await this.prune(relative) }
      else { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, content) }
    }
  }
}

// The checkout a kit is installed into: a Git work tree with a commit and a spec/.
export async function openProject(options = {}) {
  const workspace = await inspectWorkspace({ targetRoot: options.targetRoot })
  if (!workspace.git?.head) fail('커밋이 있는 Git checkout이 필요합니다.', [workspace.targetRoot])
  const root = workspace.git.root
  if (await readFile(path.join(root, STATE), 'utf8').catch(absent) === null) fail('spec/STATE.md가 없습니다 — /gusta sketch로 spec을 먼저 만드세요.')
  return root
}
export async function assertCommitted(root) {
  const dirty = (await git(root, ['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean)
  if (dirty.length) fail('커밋하지 않은 변경이 있습니다. 먼저 커밋하세요 — 툴킷 명령은 spec/만 담은 기획 커밋 하나를 만듭니다.', dirty.slice(0, 10))
}

// Where each task stands in this checkout: its STATE row (the truth of progress), its open file, its archive.
export async function taskIndex(root) {
  const state = await readFile(path.join(root, STATE), 'utf8')
  const rows = new Map(tableRows(sections(state).get('tasks')).map((row) => [row[0], { title: row[1], domain: row[2], dep: splitRefs(row[3]), st: row[4] }]))
  const files = new Map(), done = new Map()
  for (const [directory, index] of [['spec/tasks', files], ['spec/tasks/done', done]]) {
    for (const name of await readdir(path.join(root, directory)).catch((error) => absent(error) ?? [])) {
      const id = name.match(/^(T\d{3,})\..+\.md$/)?.[1]
      if (id) index.set(id, `${directory}/${name}`)
    }
  }
  return { root, state, rows, files, done }
}
// st: what a reader sees now. todo: not started anywhere this checkout can see — the only state a kit may rewrite or remove.
export async function taskSt(index, id, held = new Set()) {
  const file = index.done.get(id) ?? index.files.get(id) ?? null
  const fileSt = file ? quoteFields(quoteLine(await readFile(path.join(index.root, file), 'utf8')) ?? '').get('st') ?? null : null
  if (index.done.has(id)) return { st: fileSt ?? 'done', file, todo: false, open: false }
  const rowSt = index.rows.get(id)?.st ?? null
  return { st: rowSt ?? fileSt ?? 'missing', file, open: Boolean(file), todo: Boolean(file) && fileSt === 'todo' && rowSt === 'todo' && !held.has(id) }
}

// Tasks a session holds on the coordination branch — claimed, or finished and not landed yet. Their
// file and row can still say todo here. A coordination branch that cannot be read holds nothing.
export async function heldTasks(root, view) {
  try {
    const { doc } = await view(await vibeSession({ targetRoot: root }), { fetch: true })
    return new Set([...doc.active.map((row) => row.doing), ...doc.unlanded.map((row) => row.id)].filter((id) => TASK_ID.test(id ?? '')))
  } catch {
    return new Set()
  }
}

// `--bind <ID-n>`: the decision the owner binds the kit to. Unbound kits base on ARCH, like a repair task.
export async function binding(root, state, bind) {
  const rows = tableRows(sections(state).get('ssot'))
  if (bind && !/^[A-Z]{2,6}-\d+$/.test(bind)) fail('--bind에는 결정 ID(<ID>-<n>)가 필요합니다.', [bind])
  const domain = bind ? bind.split('-')[0] : 'ARCH', rev = rows.find(([id]) => id === domain)?.[1]
  if (!rev) fail(bind ? `STATE ssot 표에 ${domain} 도메인이 없습니다.` : 'STATE ssot 표에 ARCH가 없습니다 — --bind <ID>-<n>으로 툴킷을 결정에 묶으세요.')
  if (bind) {
    const decision = parseSsot(await readFile(path.join(root, 'spec/ssot', `${domain}.md`), 'utf8').catch((error) => absent(error) ?? '')).decisions.get(bind)
    if (!decision || decision.status === 'rejected') fail(`${bind}는 ${decision ? '[x] 결정입니다' : 'spec/ssot에 없습니다'} — 유효한 결정에 묶으세요.`)
  }
  return { ssot: bind ?? '-', domain, base: `${domain}@${rev}` }
}

// judgment → run: `high` the most capable combination the policy's tools can run now, `low` the
// cheapest; ties follow policy order. `-` (the loop routes by default) without a judgment or a
// readable catalog. `agents`: the resolved policy's tools.
export function kitRun(judgment, agents, catalog) {
  if (!judgment || !agents?.length || !catalog) return '-'
  const ready = new Set((catalog.tools ?? []).filter((tool) => tool.installed && tool.loggedIn !== false && tool.status === 'ok').map((tool) => tool.tool))
  const options = (catalog.options ?? []).filter((option) => agents.includes(option.tool) && ready.has(option.tool) && option.known !== false)
  const order = (option) => agents.indexOf(option.tool)
  const [pick] = [...options].sort(judgment === 'high' ? (a, b) => b.score - a.score || a.cost - b.cost || order(a) - order(b) : (a, b) => a.cost - b.cost || b.score - a.score || order(a) - order(b))
  const label = pick ? `${pick.tool}/${pick.model}@${pick.effort}` : '-'
  return RUN.test(label) ? label : '-'
}

// count numbers nobody else has: the planning branch's reservation (create-only refs, shared with
// the remote). With SETTINGS plan `-` there is no planning branch and this checkout is the one
// planning writer, so its own files decide.
export async function allocateIds(root, count, { reserve, planDisabled }) {
  if (!count) return []
  if (planDisabled) {
    const names = (await Promise.all(['spec/tasks', 'spec/tasks/done'].map((directory) => readdir(path.join(root, directory)).catch((error) => absent(error) ?? [])))).flat()
    const max = Math.max(0, ...names.map((name) => Number(name.match(/^T(\d+)\./)?.[1] ?? 0)))
    return Array.from({ length: count }, (_, index) => `T${String(max + 1 + index).padStart(3, '0')}`)
  }
  const ids = []
  while (ids.length < count) {
    const reserved = await reserve({ targetRoot: root, count: Math.min(RESERVE_MAX, count - ids.length), tag: RESERVE_TAG })
    if (!reserved.ids?.length) fail('태스크 번호를 예약하지 못했습니다. 원격 연결을 확인한 뒤 다시 실행하세요.', reserved.error ? [reserved.error] : [])
    ids.push(...reserved.ids)
  }
  return ids
}

// STATE: rows written (replaced in place by ID, new ones after the last row), rows dropped, and
// next — the kit's first runnable tasks on top, closed IDs out, never left empty.
export function editTasks(text, { rows = [], drop = [], suggest = [] }) {
  const blocks = parseState(text), block = blocks.find((entry) => entry.name === 'tasks')
  if (!block) fail('STATE.md에 ## tasks 섹션이 없습니다.')
  const lines = new Map(rows.map((row) => [row.id, `| ${row.id} | ${cell(row.title)} | ${row.domain} | ${row.dep.join(' ') || '-'} | todo |`]))
  const isRow = (line) => line.trim().startsWith('|')
  block.body = block.body.map((line) => {
    const id = isRow(line) ? rowCells(line)[0] : null
    if (!lines.has(id)) return line
    const replaced = lines.get(id)
    lines.delete(id)
    return replaced
  })
  if (!block.body.some(isRow)) block.body.unshift(...TASK_HEADER)
  block.body.splice(block.body.findLastIndex(isRow) + 1, 0, ...lines.values())
  const lead = suggest.length ? [`- gusta-implement-task ${suggest.slice(0, NEXT_LIMIT).join(' ')}`] : []
  return closeTasks(renderState(blocks), drop, { next: (current) => {
    const next = updateTaskNext(current, drop, lead)
    return next.some((line) => line.trim()) ? next : ['- no runnable task: plan next with gusta-sketch']
  } }).text
}

// One spec-only planning commit of exactly the journal's paths. null when nothing changed.
export async function commitPlanning(root, journal, message) {
  const paths = journal.paths
  if (paths.some((file) => !file.startsWith('spec/'))) fail('기획 커밋에는 spec/ 파일만 담습니다.', paths.filter((file) => !file.startsWith('spec/')))
  // A path that is neither on disk nor tracked (written and withdrawn again) is no change at all.
  const literal = (files) => files.map((file) => `:(literal)${file}`)
  const tracked = new Set()
  for (let index = 0; index < paths.length; index += 100) for (const file of (await git(root, ['ls-files', '-z', '--', ...literal(paths.slice(index, index + 100))])).split('\0')) tracked.add(file)
  const present = await Promise.all(paths.map((file) => readFile(path.join(root, file)).then(() => true, () => false)))
  const changed = paths.filter((file, index) => present[index] || tracked.has(file))
  for (let index = 0; index < changed.length; index += 100) await git(root, ['add', '-A', '--', ...literal(changed.slice(index, index + 100))])
  if (await git(root, ['diff', '--cached', '--quiet'], [1]) !== null) return null
  try { await git(root, ['commit', '--quiet', '-m', message]) } catch (error) {
    await git(root, ['reset', '--quiet']).catch(() => {})
    throw new SkillPackageError('기획 커밋을 만들지 못했습니다.', [(error.stderr || error.message).trim().split('\n').at(-1)])
  }
  return (await git(root, ['rev-parse', 'HEAD'])).trim()
}
