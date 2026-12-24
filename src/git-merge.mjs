import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SkillPackageError } from './errors.mjs'
import { TASK_ID } from './spec-format.mjs'
import { closeTasks, dropDoneTasks, mergeState, reopenTasks, taskRow } from './state-doc.mjs'
import { git, gitInput } from './workspace.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

// `git -c ...` arguments that merge spec/STATE.md by section (vibe merge-state) for one
// invocation only. Nothing is written to the user's Git config; their global attributes
// file is carried over.
export async function stateMergeArgs(root, runtime) {
  await mkdir(runtime, { recursive: true })
  const file = path.join(runtime, 'state.gitattributes')
  const configured = (await git(root, ['config', '--get', 'core.attributesFile'], [1]))?.trim()
  const global = configured ? configured.replace(/^~(?=\/)/, os.homedir()) : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'git', 'attributes')
  const inherited = await readFile(global, 'utf8').catch(() => '')
  await writeFile(file, `${inherited.trimEnd()}\nspec/STATE.md merge=gusta-state\n`.trimStart())
  return ['-c', `core.attributesFile=${file}`, '-c', 'merge.gusta-state.name=gusta STATE sections',
    '-c', `merge.gusta-state.driver="${process.execPath}" "${cli}" vibe merge-state %O %A %B`]
}

// A done task stays done through every merge (ARCH-28). The same task is the same ID and file name:
// archived on one side and still open on the other, the archived file stays alone, as it is. Archived
// on both, only an open copy goes and the archives are Git's to merge. The same ID under two names is
// two tasks with one number, and the merge is refused. Two entries share the rule: mergeCheckout runs
// `git merge` in a checkout, mergeTree builds a tree beside it.
const TASKS = 'spec/tasks', DONE = 'spec/tasks/done', STATE = 'spec/STATE.md'

// task id → file name → { open, done }, each { mode, oid } where that side has the file.
async function taskFiles(root, commit) {
  const tasks = new Map()
  for (const line of (await git(root, ['ls-tree', '-z', commit, `${TASKS}/`, `${DONE}/`])).split('\0').filter(Boolean)) {
    const [meta, file] = line.split('\t'), [mode, type, oid] = meta.split(' ')
    const name = path.posix.basename(file), id = name.split('.')[0]
    if (type !== 'blob' || !TASK_ID.test(id)) continue
    if (!tasks.has(id)) tasks.set(id, new Map())
    const names = tasks.get(id)
    names.set(name, { ...names.get(name), [path.posix.dirname(file) === DONE ? 'done' : 'open']: { mode, oid } })
  }
  return tasks
}

// What the merge of two commits has to settle, from the task files of both and of their bases.
async function compareTasks(root, ours, theirs, bases) {
  const [left, right, ...before] = await Promise.all([ours, theirs, ...bases].map((commit) => taskFiles(root, commit)))
  const settled = [], clashes = []
  for (const [id, mine] of left) {
    const other = right.get(id)
    if (!other) continue
    // The names a three-way merge leaves: on both sides, or at a path (open or done) new on one.
    const added = (name) => ['open', 'done'].some((at) => (mine.get(name)?.[at] || other.get(name)?.[at]) && !before.some((tasks) => tasks.get(id)?.get(name)?.[at]))
    const names = [...new Set([...mine.keys(), ...other.keys()])].filter((name) => (mine.has(name) && other.has(name)) || added(name))
    if (names.length > Math.max(mine.size, other.size)) {
      clashes.push({ id, paths: names.flatMap((name) => [[TASKS, 'open'], [DONE, 'done']].filter(([, at]) => mine.get(name)?.[at] || other.get(name)?.[at]).map(([folder]) => `${folder}/${name}`)) })
      continue
    }
    for (const name of names) {
      const sides = [mine.get(name), other.get(name)]
      const archives = sides.flatMap((side) => side?.done ?? [])
      if (sides.includes(undefined) || !archives.length || !sides.some((side) => side.open)) continue
      // Archived in the common past already: neither side archived it now. The open file is one side's
      // later change, or land's own when a planning commit is replayed from a branch that is ahead.
      if (archives.length === 1 && before.some((tasks) => { const past = tasks.get(id)?.get(name); return past?.done && !past.open })) continue
      // Two archives that differ are both records: Git merges them or reports the conflict (archived: null).
      const agreed = archives.every(({ mode, oid }) => mode === archives[0].mode && oid === archives[0].oid)
      settled.push({ id, open: `${TASKS}/${name}`, done: `${DONE}/${name}`, archived: agreed ? archives[0] : null })
    }
  }
  return { settled, clashes, duplicates: clashes.map(({ id, paths }) => `${id}: ${paths.join(' ')}`) }
}

const basesOf = async (root, ours, theirs) => ((await git(root, ['merge-base', '--all', ours, theirs], [1])) ?? '').split('\n').filter(Boolean)

// Git on the checkout's own index, or on the temporary one given.
const indexed = (root, index) => (args, input) => new Promise((resolve, reject) => {
  const child = execFile('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', ...(index ? { GIT_INDEX_FILE: index } : {}) } },
    (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout))
  child.stdin.on('error', () => {})
  child.stdin.end(input ?? '')
})
const unmergedIn = async (run) => [...new Set((await run(['ls-files', '-u', '-z'])).split('\0').filter(Boolean).map((line) => line.slice(line.indexOf('\t') + 1)))]

// STATE without the settled tasks, neither a row nor a place in next: null when nothing changes or
// it stays in conflict.
async function settledState(root, stages, ids) {
  const text = (stage) => { const entry = stages.find((item) => item.stage === stage); return entry ? git(root, ['cat-file', 'blob', entry.oid]) : null }
  const drop = (value) => value !== null && ids.some((id) => taskRow(value, id)) ? closeTasks(value, ids).text : value
  const [merged, base, ours, theirs] = await Promise.all(['0', '1', '2', '3'].map(text))
  if (merged !== null) { const next = dropDoneTasks(merged, ids); return next === merged ? null : next }
  if (ours === null || theirs === null) return null
  const again = mergeState(drop(base) ?? '', drop(ours), drop(theirs))
  return again.conflicts.length ? null : dropDoneTasks(again.text, ids)
}

// Run work on a temporary index that holds a tree, never on the checkout's.
async function withIndex(root, runtime, tree, work) {
  await mkdir(runtime, { recursive: true })
  const folder = await mkdtemp(path.join(runtime, 'merge-'))
  try {
    const run = indexed(root, path.join(folder, 'index'))
    await run(['read-tree', tree])
    return await work(run)
  } finally { await rm(folder, { recursive: true, force: true }) }
}
const writeBlob = async (root, text) => (await gitInput(root, ['hash-object', '-w', '--stdin'], text)).toString().trim()

// Apply the rule to an index that holds a merge result, stopped or not, and settle the conflicted
// files in `ours` as this side has them. Returns the paths it wrote and removed.
async function settleIndex(root, run, settled, ours = []) {
  const entries = (await run(['ls-files', '-s', '-z', '--', TASKS, STATE, ...ours])).split('\0').filter(Boolean).map((line) => {
    const [mode, oid, stage] = line.split('\t')[0].split(' ')
    return { mode, oid, stage, path: line.slice(line.indexOf('\t') + 1) }
  })
  const at = (file) => entries.filter((entry) => entry.path === file)
  const written = [], removed = [], lines = []
  const remove = (file, oid) => lines.push(`0 ${'0'.repeat(oid.length)}\t${file}`)
  const write = (file, mode, oid) => { remove(file, oid); lines.push(`${mode} ${oid} 0\t${file}`); written.push(file) }
  for (const { open, done, archived } of settled) {
    const now = at(done), left = at(open)
    if (archived && (now.length !== 1 || now[0].stage !== '0' || now[0].oid !== archived.oid || now[0].mode !== archived.mode)) write(done, archived.mode, archived.oid)
    if (left.length) { remove(open, left[0].oid); removed.push(open) }
  }
  for (const file of ours) {
    const { mode, oid } = at(file).find((entry) => entry.stage === '2') ?? at(file).find((entry) => entry.stage === '3') ?? at(file)[0]
    write(file, mode, oid)
  }
  const state = at(STATE), text = state.length ? await settledState(root, state, settled.map(({ id }) => id)) : null
  if (text !== null) write(STATE, state[0].mode, await writeBlob(root, text))
  if (lines.length) await run(['update-index', '-z', '--index-info'], `${lines.join('\0')}\0`)
  return { written, removed }
}

// `git merge <args> <ref>` in this checkout, STATE merged by section and done tasks kept done. With
// --no-commit in args the settled result stays uncommitted. A refusal puts the checkout back and
// throws; error.conflicts names the files (empty when Git failed for another reason).
// rewritten: files the caller writes anew after the merge, so their conflicts stop nothing.
// keepConflicts: conflicts that remain stay in the checkout, the done tasks settled already, for a
// person to resolve and commit there (error.kept).
export async function mergeCheckout(root, runtime, args, ref, { rewritten = [], keepConflicts = false } = {}) {
  const commitOf = async (name) => (await git(root, ['rev-parse', '--verify', `${name}^{commit}`])).trim()
  const ours = await commitOf('HEAD'), theirs = await commitOf(ref), bases = await basesOf(root, ours, theirs)
  const { settled, clashes, duplicates } = bases.includes(ours) || bases.includes(theirs) ? { settled: [], clashes: [] } : await compareTasks(root, ours, theirs, bases)
  if (clashes.length) throw Object.assign(new SkillPackageError(`태스크 ID 충돌: 같은 번호의 서로 다른 태스크가 양쪽에 있습니다. 한쪽을 다시 채번한 뒤 합치세요. ${duplicates.join(', ')}`), { conflicts: clashes.flatMap(({ paths }) => paths) })
  const run = indexed(root)
  try {
    const stopped = await git(root, [...await stateMergeArgs(root, runtime), 'merge', ...args, ref]).then(() => null, (error) => error)
    const unmerged = stopped ? await unmergedIn(run) : []
    const mine = rewritten.filter((file) => unmerged.includes(file))
    if (stopped && !(unmerged.length && (settled.length || mine.length))) throw stopped
    if (!settled.length && !mine.length) return
    const { written, removed } = await settleIndex(root, run, settled, mine)
    // Files before the verdict: an abort restores only what the index still matches.
    if (written.length) await run(['checkout-index', '-f', '-u', '--', ...written])
    for (const file of removed) await rm(path.join(root, file), { force: true })
    if (stopped && (await unmergedIn(run)).length) throw stopped
    if (args.includes('--no-commit')) return
    // Both sides' commits passed their hooks; this only finishes the merge Git began.
    if (stopped) await git(root, ['commit', '--quiet', '--no-edit', '--no-verify', '--cleanup=strip'])
    else if (written.length || removed.length) await git(root, ['commit', '--quiet', '--amend', '--no-edit', '--no-verify'])
  } catch (error) {
    error.conflicts = await unmergedIn(run)
    if (keepConflicts && error.conflicts.length) throw Object.assign(error, { kept: true })
    await git(root, ['merge', '--abort'], [1, 128])
    if (await commitOf('HEAD') !== ours) await git(root, ['reset', '--quiet', '--merge', ours])
    throw error
  }
}

// The tree of merging two commits, without a checkout: { tree, conflicts, duplicates }. tree is null
// on a refusal; duplicates has one line per task number both sides gave to different tasks. `base`
// replaces the merge base (one commit replayed onto another).
export async function mergeTree(root, runtime, ours, theirs, { base } = {}) {
  const { settled, clashes, duplicates } = await compareTasks(root, ours, theirs, base ? [base] : await basesOf(root, ours, theirs))
  if (clashes.length) return { tree: null, conflicts: clashes.flatMap(({ paths }) => paths), duplicates }
  let output, stopped = false
  try {
    output = await indexed(root)([...await stateMergeArgs(root, runtime), 'merge-tree', '--write-tree', '-z', '--no-messages', ...(base ? [`--merge-base=${base}`] : []), ours, theirs])
  } catch (error) {
    if (error.code !== 1 || !error.stdout) throw error
    output = error.stdout; stopped = true
  }
  const [tree, ...stages] = output.split('\0').filter(Boolean)
  const files = [...new Set(stages.map((line) => line.slice(line.indexOf('\t') + 1)))]
  if (!settled.length || (stopped && !files.length)) return { tree: stopped ? null : tree, conflicts: files, duplicates }
  return withIndex(root, runtime, tree, async (run) => {
    // The conflicted files as a stopped merge leaves them in an index.
    if (stages.length) await run(['update-index', '-z', '--index-info'], `${[...files.map((file) => `0 ${'0'.repeat(tree.length)}\t${file}`), ...stages].join('\0')}\0`)
    await settleIndex(root, run, settled)
    const conflicts = await unmergedIn(run)
    return { tree: conflicts.length ? null : (await run(['write-tree'])).trim(), conflicts, duplicates }
  })
}

// The planning part of a spec commit: every task it closes is again as the parent has it, with its STATE
// row and next. Land learns that a task is done from its code alone (ARCH-28). An archive new in the
// commit is what closes a task: its open file may have gone in an earlier commit, or stayed. Returns
// { tree, closed }: closed has { id, files } per task, the parent's paths or, where it has none, the
// commit's; tree is null when there is none.
export async function planningPart(root, runtime, parent, commit) {
  const [before, after] = await Promise.all([parent, commit].map((side) => taskFiles(root, side)))
  const paths = (names) => [...names].flatMap(([name, { open, done }]) => [[`${TASKS}/${name}`, open], [`${DONE}/${name}`, done]].filter(([, entry]) => entry))
  const closed = [], lines = []
  for (const [id, names] of after) {
    const past = before.get(id) ?? new Map()
    if (![...names].some(([name, { done }]) => done && !past.get(name)?.done)) continue
    // Done before this commit, which only renames the record.
    if (past.size && ![...past.values()].some(({ open }) => open)) continue
    const now = paths(names), was = paths(past)
    lines.push(...now.map(([file, { oid }]) => `0 ${'0'.repeat(oid.length)}\t${file}`), ...was.map(([file, { mode, oid }]) => `${mode} ${oid} 0\t${file}`))
    closed.push({ id, files: (was.length ? was : now).map(([file]) => file) })
  }
  if (!closed.length) return { tree: null, closed }
  const stateAt = (side) => git(root, ['show', `${side}:${STATE}`], [128])
  const [past, state] = await Promise.all([parent, commit].map(stateAt))
  if (past && state) lines.push(`100644 ${await writeBlob(root, reopenTasks(state, past, closed.map(({ id }) => id)))} 0\t${STATE}`)
  return withIndex(root, runtime, commit, async (run) => {
    await run(['update-index', '-z', '--index-info'], `${lines.join('\0')}\0`)
    return { tree: (await run(['write-tree'])).trim(), closed }
  })
}
