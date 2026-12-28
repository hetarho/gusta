import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, archiveTask } from './vibe-fixture.mjs'
import { vibeLoop } from '../../src/vibe-loop.mjs'

export const COMMAND = 'node --test "a b.test.mjs" | cat', DECLARED = 'node --version'
export const run = (ok, command = COMMAND) => ({ command, ok, exitCode: ok ? 0 : 1, commit: null, failedNames: ok ? [] : ['adds two numbers'] })
const added = ({ runs, before }) => ({ before, added: runs.map(({ command }) => ({ command, test: 'adds two numbers' })), older: [], notCompared: [] })
// Every failure is one the commit before the task shows too.
export const older = ({ runs, before }) => ({ before, added: [], older: runs.flatMap(({ command, failedNames }) => (failedNames.length ? failedNames : [null]).map((test) => ({ command, test, commit: before }))), notCompared: [] })

async function replan(cwd, id, dep) {
  const state = path.join(cwd, 'spec/STATE.md'), file = path.join(cwd, `spec/tasks/${id}.example.md`)
  await writeFile(state, (await readFile(state, 'utf8')).replace(new RegExp(`^\\| ${id} \\|.*$`, 'm'), `| ${id} | example | ARCH | ${dep} | todo |`))
  await writeFile(file, (await readFile(file, 'utf8')).replace(/st:[^\s|]+/, 'st:todo').replace('dep:-', `dep:${dep}`))
}

// A project with an integration branch in this clone. units: per task, what each of its units does in turn:
// { last, file, outcome, blocker, behind }. behind: the unit replans its task to todo behind that one.
// compare: the answer of the comparison, which no test here runs for real. plan: a planning branch apart from
// land. injected: more of the loop's outside world to replace.
export async function project(t, count, units, compare = added, { plan, injected = {} } = {}) {
  const { root } = await fixture(t, count)
  await writeFile(path.join(root, 'spec/SETTINGS.md'), `# SETTINGS\n- land: delivery\n- push: false\n${plan ? `- plan: ${plan}\n` : ''}`)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), `# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: \`${DECLARED}\`.\n  - batch: \`${DECLARED}\`.\n  - CI: workflow.\n\n## chg\n- r1 261101 initial\n`)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project'); await git(root, 'branch', 'delivery')
  if (plan) await git(root, 'branch', plan)
  const jobs = [], compared = [], turns = {}
  const deps = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null,
    compare: async (asked) => { compared.push(asked); return compare(asked) },
    execute: async (options, job) => {
      const id = job.brief.taskId, cwd = job.workspace, turn = turns[id] = (turns[id] ?? 0) + 1
      const { last = [], file = `${id}.txt`, outcome = 'completed', blocker, behind } = units[id][turn - 1]
      jobs.push({ id, job, head: await git(cwd, 'rev-parse', 'HEAD'), next: await shows('delivery-next', 'T001.txt'), open: (await readdir(path.join(cwd, 'spec/tasks'))).some((name) => name.startsWith(id)) })
      if (behind) await replan(cwd, id, behind)
      else if (outcome === 'completed') assert.equal(await archiveTask(cwd, id), true, `${id} is open when its unit starts`)
      await writeFile(path.join(cwd, file), `${id} ${turn}`)
      await git(cwd, 'add', '-A'); await git(cwd, 'commit', '-qm', `${id} unit ${turn}`)
      return { exitCode: 0, checks: { runs: last.length, cached: 0, ms: 1, last }, result: { kind: behind ? 'planning' : 'task', id, outcome, pushed: false, next: 'the rest', ...(blocker ? { blocker } : {}) } }
    }, ...injected }
  const shows = (ref, file) => git(root, 'show', `${ref}:${file}`).catch(() => null)
  const loop = (options = {}) => vibeLoop({ targetRoot: root, tag: 'gate0001', provider: 'codex', integrationWait: false, ...options }, deps)
  return { root, jobs, compared, loop, shows, report: (result) => readFile(path.join(result.cwd, result.report), 'utf8') }
}
