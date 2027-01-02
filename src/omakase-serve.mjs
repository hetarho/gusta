// The landed product of an omakase project on this machine while it is looked at (ARCH-59). It is served as `vibe showcase`
// serves a branch, so what a killed server leaves is ended by its watcher and its records are taken by the removal. The
// always-on host runs each of these functions as the user of the project (ARCH-18).
import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { BRANCH_SERVE, running, serveSteps, SHOWCASE_STEPS } from './branch-serve.mjs'
import { productTrial } from './omakase-looks.mjs'
import { MAX_PICTURE_PATHS, PICTURE_TIME, isPath } from './page-pictures.mjs'
import { branchPlan, readSetting, readSettings } from './settings.mjs'
import { git } from './workspace.mjs'

// readyMs: the longest a build and the first answer may take. limitMs: the longest the product runs, whatever became of the look.
export const LOOK_SERVE = { tryMs: 5 * 60_000, lineLimit: 64 * 1024, readyMs: 8 * 60_000, limitMs: 15 * 60_000, pages: MAX_PICTURE_PATHS }
const CHECK = { refused: null }

// What the architecture says of building, serving and looking at the product: { build, serve, look, try, pages }, the sub-lines of
// a decision that the orchestrator has written (SEAT_STEPS of src/yammy-planner.mjs). The first publishing names the same
// `build` and `serve`. `look` serves the product filled with example data. `/` is the first page where it is listed.
export function servingOf(architecture) {
  const listed = (name) => [...(new RegExp(`^\\s+- ${name}: (.*)$`, 'm').exec(architecture)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map(([, text]) => text.trim()).filter(Boolean)
  const [build = null] = listed('build'), [serve = null] = listed('serve'), [look = null] = listed('look')
  const [trial] = listed('try')
  const named = [...new Set(listed('pages').filter(isPath))]
  const pages = [...named.filter((page) => page === '/'), ...named.filter((page) => page !== '/')].slice(0, LOOK_SERVE.pages)
  return { build, serve, look, ...(trial && { try: trial }), pages: pages.length ? pages : ['/'] }
}

// The product is ready once a page of the look answers without a server error. A page that fails or stays silent costs its
// own address alone (`takePictures`). With nothing listening yet, no other page is asked.
const readyBy = (pages) => async (url, ms) => {
  const { probeView } = await import('./vibe-ab.mjs'), until = Date.now() + ms
  let answer
  for (const page of new Set(['/', ...pages])) {
    const left = until - Date.now()
    if (answer && left <= 0) break
    answer = await probeView(`${url.slice(0, -1)}${page}`, Math.min(Math.max(left, 1), PICTURE_TIME.pageMs))
    if (answer.ok || (answer.error && answer.error !== 'timeout')) break
  }
  return answer
}

const treesOf = async (root) => (await git(root, ['worktree', 'list', '--porcelain'])).split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))
const landOf = async (root) => branchPlan((await readSettings({ root })).values).land ?? (await git(root, ['symbolic-ref', '--short', 'HEAD'])).trim()

// Serves the tip of the land branch by the `look` command, without one by `serve`, with no DATA_DIR: a look never reads
// the data of the product. Also returns the checkout and its identity for trials, or null where the project names neither command.
// before: the worktrees there were, for `endLanded`. searchPath: the PATH of the project user's sessions, where there is one.
export async function serveLanded(root, { takenPorts = [], searchPath = null } = {}) {
  const branch = await landOf(root), { build, serve, look, pages } = servingOf(await git(root, ['show', `${branch}:spec/ssot/ARCH.md`]).catch(() => ''))
  const run = look ?? serve
  if (!run) return null
  // This runs in a process of its own then.
  if (searchPath) process.env.PATH = searchPath
  const before = await treesOf(root)
  try {
    const { port, path, commit, pid, startedAt } = await SHOWCASE_STEPS.serve({ targetRoot: root, branch, command: `unset DATA_DIR\n${build ? `{ ${build}\n} && { ${run}\n}` : run}`, readyTimeoutMs: LOOK_SERVE.readyMs }, { check: CHECK, limitMs: LOOK_SERVE.limitMs, takenPorts, probe: readyBy(pages) })
    return { port, pages, before, path, commit, pid, startedAt }
  } catch (error) {
    await endLanded(root, { before }).catch(() => {})
    throw error
  }
}

// Ends it. Its worktree goes too, also with what a build changed there: nobody works in it. One that was there `before`
// is left to its own rules, and without `before` every one that holds a change is.
export async function endLanded(root, { before = null } = {}) {
  const { kept = [] } = await SHOWCASE_STEPS.stop({ targetRoot: root, branch: await landOf(root) }, { check: CHECK })
  if (!before || !(await readSetting({ root }, 'prune-branches'))) return
  for (const { path: tree } of kept) if (!before.includes(tree)) await git(root, ['worktree', 'remove', '--force', tree])
}

// Copies the pictures `names` of the look from the folder `from` to where the sessions of the project read them.
export async function keepPictures(runtime, look, from, names) {
  const folder = path.join(runtime, 'looks', look)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  for (const name of names) await copyFile(path.join(from, name), path.join(folder, name))
}

// A shell also returns 126/127 when a running script fails internally. Only an unavailable
// launcher itself is a machine failure. Leave compound commands to the shell.
async function unavailableProgram(command, cwd, env) {
  const program = /^([\w./+-]+)(?:\s|$)/.exec(command)?.[1]
  if (!program || /[;&|]/.test(command)) return false
  // An explicit path inside the checkout is the product's responsibility, even if it doesn't exist.
  if (program.includes('/')) {
    const relative = path.relative(cwd, path.resolve(cwd, program))
    if (relative !== '..' && !relative.startsWith('..' + path.sep)) return false
  }
  const probe = 'p=$(command -v "$1") || exit 1; case "$p" in */*) test -f "$p" && test -x "$p";; esac'
  return promisify(execFile)('/bin/sh', ['-c', probe, 'trial', program], { cwd, env, timeout: BRANCH_SERVE.stopMs })
    .then(() => false, error => error.code === 1)
}

// Read from the exact revision served, even if land has moved since the build. A separate invocation as the
// project user gives the build and the trials independent time limits.
export async function tryLanded({ path: cwd, commit, pid, startedAt }, { questions, searchPath }, {
  start = spawn, stop = serveSteps(CHECK).stopGroup, read = git, alive = running, missing = unavailableProgram, env = process.env,
} = {}) {
  const failure = reason => productTrial(questions, commit, null, reason)
  const { try: command } = servingOf(await read(cwd, ['show', `${commit}:spec/ssot/ARCH.md`]))
  if (!command) return failure('no-command')
  const variables = { ...env, GUSTA_TRIAL_QUESTIONS: JSON.stringify(questions) }
  if (searchPath) variables.PATH = searchPath
  delete variables.PORT
  delete variables.DATA_DIR
  const unavailable = error => failure(['ENOENT', 'EACCES', 'EPERM'].includes(error.code) ? 'machine' : 'failed')
  let child
  try {
    child = start(command, { cwd, env: variables, shell: true, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (error) { return unavailable(error) }

  return new Promise(resolve => {
    let ended = false, last = '', partial = ''
    const finish = async result => {
      if (ended) return
      ended = true
      clearTimeout(limit)
      clearInterval(watch)
      if (child.pid > 1) await stop(child.pid).catch(() => {})
      resolve(result)
    }
    const limit = setTimeout(() => finish(failure('time')), LOOK_SERVE.tryMs)
    // Stop ends the showcase from another process, including when the host runs under a different account.
    const watch = setInterval(async () => {
      if (!await alive({ pid, startedAt }).catch(() => false)) finish(failure('failed'))
    }, BRANCH_SERVE.watchMs)
    child.once('error', error => finish(unavailable(error)))
    child.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (partial + chunk).split('\n')
      partial = lines.pop()
      if (lines.length) last = lines.at(-1)
      if (last.length > LOOK_SERVE.lineLimit) last = ''
      if (partial.length > LOOK_SERVE.lineLimit) partial = partial.slice(0, LOOK_SERVE.lineLimit + 1)
    })
    child.once('close', async code => {
      if (ended) return
      if ([126, 127].includes(code) && await missing(command, cwd, variables)) return finish(failure('machine'))
      if (code !== 0) return finish(failure('failed'))
      const line = partial || last
      if (line.length > LOOK_SERVE.lineLimit) return finish(failure('bad-output'))
      try { finish(productTrial(questions, commit, JSON.parse(line)?.results)) }
      catch { finish(failure('bad-output')) }
    })
  })
}
