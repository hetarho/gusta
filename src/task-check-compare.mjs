// Whether a failed task check is the task's own failure (ARCH-41): each failed command runs once more on
// the commit before the task, in a worktree of its own, and the two runs are compared by the tests that
// failed. No model runs here, and the unit's worktree is only read.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { git, inspectWorkspace } from './workspace.mjs'
import { canonicalDestination, runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { prepareFailure, prepareWorkspace } from './workspace-prepare.mjs'
import { recordedCheck, runCheck } from './vibe-check.mjs'

const COMPARE_MS = 60 * 60000, ANSWER_LIMIT = 200
const COMMAND_NOT_FOUND = 127
const reasonOf = (error) => [error.message, ...(error.details ?? []), error.stderr].filter(Boolean).join('\n').trim().slice(-1000)

// How the earlier commit answered, kept in the clone-wide runtime. Advisory like the cache of passes:
// a lost or unreadable answer costs one more run.
export function answerStore(runtime) {
  const file = path.join(runtime, 'task-check-answers.json')
  const entries = async () => {
    try {
      const stored = JSON.parse(await readFile(file, 'utf8'))
      return stored?.schemaVersion === 2 && stored.entries && typeof stored.entries === 'object' ? stored.entries : {}
    } catch { return {} }
  }
  return {
    read: async (key) => (await entries())[key] ?? null,
    write: async (key, answer) => {
      const { [key]: _, ...kept } = await entries()
      const temporary = `${file}.${randomUUID()}.tmp`
      await mkdir(runtime, { recursive: true })
      try {
        await writeFile(temporary, `${JSON.stringify({ schemaVersion: 2, entries: Object.fromEntries([...Object.entries(kept), [key, answer]].slice(-ANSWER_LIMIT)) })}\n`)
        await rename(temporary, file)
      } finally { await rm(temporary, { force: true }) }
    },
  }
}

// run: the failed last run after the task. earlier: { ok, failedNames } on the commit before it.
// newFile(words): whether one of the words is a file only the task's side holds.
// One { test, added } per failed test, or one with test null where the later output names none: that is
// the earlier failure only when the earlier output named none either. Pure.
export function compareRuns(run, earlier, newFile = () => false) {
  if (!run.failedNames.length) return [{ test: null, added: earlier.ok || earlier.failedNames.length > 0 || newFile(run.command.split(/[\s'"=;&|()]+/)) }]
  const before = new Set(earlier.ok ? [] : earlier.failedNames)
  // A runner names a file that did not load, or the file before its test: `a.test.ts > total`, `a.py::test_x`.
  return run.failedNames.map((test) => ({ test, added: !before.has(test) || newFile([test.split(/::|\s|:\d/)[0]]) }))
}

// runs: the failed last runs of the task (lastTaskRuns of vibe-check.mjs). before: the commit before the
// task. targetRoot: the unit's worktree. Never throws for a check, a workspace or a commit that fails:
//   added: [{ command, test }]          failures of the task (test null: the output named none)
//   older: [{ command, test, commit }]  failures the earlier commit shows too
//   notCompared: [{ command, reason }]  no answer, so nothing here is called older
export async function compareTaskChecks({ targetRoot, runs, before, timeoutMs = COMPARE_MS, signal }, injected = {}) {
  const answer = { before, added: [], older: [], notCompared: [] }
  const failed = runs.filter((run) => !run.ok)
  if (!failed.length) return answer
  const deps = { git, inspect: inspectWorkspace, prepare: prepareWorkspace, check: runCheck, now: Date.now, exists: existsSync, ...injected }
  const deadline = deps.now() + timeoutMs
  const open = new Set(failed)
  let root, place = null
  const removePlace = async () => {
    if (!place) return
    await deps.git(root, ['worktree', 'remove', '--force', place]).catch(() => {})
    // What an interrupted add or a leftover file kept, then Git's record of it.
    await rm(place, { recursive: true, force: true }).catch(() => {})
    await deps.git(root, ['worktree', 'prune']).catch(() => {})
  }
  try {
    const workspace = await deps.inspect({ targetRoot })
    root = workspace.git.root
    const resolve = async (ref) => (await deps.git(root, ['rev-parse', '--verify', `${ref}^{commit}`])).trim()
    const commit = answer.before = await resolve(before), head = workspace.git.head
    const store = deps.store ?? answerStore(runtimeRoot(workspace))
    const held = new Set((await deps.git(root, ['ls-tree', '-r', '--name-only', '-z', commit])).split('\0'))
    const newFile = (words) => words.some((word) => {
      const file = word && path.relative(root, path.resolve(root, word)).split(path.sep).join('/')
      return Boolean(file) && !file.startsWith('../') && /\.\w+$/.test(file) && !held.has(file) && deps.exists(path.join(root, file))
    })
    // One workspace serves every command of the question; it is made when the first one has to run.
    const workspaceOf = async () => {
      if (place) return place
      place = await canonicalDestination(path.join(worktreeHome(workspace, root), `task-check-${randomUUID().slice(0, 8)}`))
      await deps.git(root, ['worktree', 'add', '--quiet', '--detach', place, commit])
      const prepared = await deps.prepare(place, undefined, { deadline, signal })
      if (!prepared.ok) throw new Error(`the workspace of the earlier commit was not prepared: ${prepareFailure(prepared).join('\n')}`)
      return place
    }
    for (const run of failed) {
      // The earlier run gets the diff base the failed run had. Where that is the earlier commit itself, a
      // command that picks its tests from the diff would find none and pass: it gets the task's commit,
      // whose diff names the same files.
      const base = await resolve(run.diffBase ?? commit), diffBase = base === commit ? head : base
      // A script can read GUSTA_DIFF_BASE without its command saying so, so the base is always in the key.
      const key = [commit, run.command, diffBase].join('\u0000')
      let earlier = await store.read(key)
      if (!earlier) {
        const directory = await workspaceOf()
        const { command, plan } = recordedCheck(run.command)
        let ran
        try {
          ran = await deps.check({ targetRoot: directory, tier: 'task', diffBase, ...(plan ? { plan } : {}), signal, timeoutMs: Math.max(1, deadline - deps.now()) }, command)
        } catch (error) { ran = { refused: reasonOf(error) } }
        const { result, failedNames, refused } = ran
        const unanswered = refused ?? (result.cancelled ? 'the run on the earlier commit was stopped' : result.timedOut ? 'the run on the earlier commit ran out of time'
          : result.status === 'skipped' ? 'nothing ran on the earlier commit'
          : result.exitCode === COMMAND_NOT_FOUND && run.exitCode !== COMMAND_NOT_FOUND ? 'the workspace of the earlier commit does not have the command' : null)
        if (unanswered) {
          answer.notCompared.push({ command: run.command, reason: unanswered }); open.delete(run)
          continue
        }
        earlier = { ok: result.ok, failedNames }
        await store.write(key, earlier).catch(() => {})
      }
      for (const { test, added } of compareRuns(run, earlier, newFile)) {
        if (added) answer.added.push({ command: run.command, test })
        else answer.older.push({ command: run.command, test, commit })
      }
      open.delete(run)
    }
  } catch (error) {
    for (const run of open) answer.notCompared.push({ command: run.command, reason: reasonOf(error) })
  } finally { await removePlace() }
  return answer
}
