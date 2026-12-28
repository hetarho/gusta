// One branch of a project served on this machine (ARCH-43): `vibe showcase`, which needs no server, and the steps that
// `gusta web preview start` serves with. The branch is the user's: its tip is shown from a detached worktree made for it, and
// nothing here creates, moves or deletes a branch.
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, lstat, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { worktreeClean } from './landed.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { readSetting } from './settings.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'

// limitMs: the longest a served branch runs (ARCH-34). readyMs: the longest its screen may take to answer. stopMs: how long
// what was told to end may take before it is killed. watchMs: how often the watcher looks. lockMs: how long a step waits for
// another one on the same branch, which may be checking out a large tree. ports: where a free one is looked for, below those
// that Linux (from 32768) and macOS and Windows (from 49152) give to a program that asks for any port.
export const BRANCH_SERVE = { limitMs: 12 * 60 * 60 * 1000, readyMs: 120_000, stopMs: 2000, watchMs: 2000, lockMs: 60_000, ports: [20_000, 30_000] }

const WINDOWS = process.platform === 'win32'
const fail = (message, details) => { throw new SkillPackageError(message, details) }
const there = file => access(file).then(() => true, () => false)
// Git says on standard error why it failed.
const reasonOf = error => (error.stderr || error.message).trim().split('\n')[0]
const language = async () => translator(await readUiLanguage())

// `check` is the answer the entry got on who may run project code here: {refused: null}, or {refused: why}. Serving runs the
// project's code, and list and stop run Git in its folder, so every step asks for it before it reads anything (ARCH-43).
function permitted(check) {
  if (check?.refused !== null) fail(check?.refused || 'Nobody asked who may run project code on this machine, so nothing runs.')
}

async function context({ targetRoot }) {
  const t = await language(), workspace = await inspectWorkspace({ targetRoot })
  if (!workspace.git?.head) fail(t('Run this in a project folder with a commit.', '커밋이 있는 프로젝트 폴더에서 실행하세요.'))
  return { t, ...placesOf(workspace) }
}
const placesOf = workspace => ({
  root: workspace.git.worktrees.find(tree => !tree.bare)?.path ?? workspace.git.root,
  records: path.join(runtimeRoot(workspace), 'showcases'),
  // Vite and others refuse files under .git, so the worktrees are not beside the records.
  home: worktreeHome(workspace),
})

// ---- The process ----

// Starts what outlives this command. It leads a process group, so that all it starts is stopped with it.
async function detach(command, args, options) {
  const child = spawn(command, args, { ...options, detached: true, windowsHide: true })
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject))
  child.unref()
  return child.pid
}

// Starts the serve command in a shell, with its port as $PORT and what it prints in the file `log`.
async function launch(command, { cwd, port, log, env = process.env }) {
  const file = await open(log, 'w', 0o600)
  try { return await detach(command, [], { cwd, shell: true, env: { ...env, PORT: String(port) }, stdio: ['ignore', file.fd, file.fd] }) }
  finally { await file.close() }
}

// Signals the group: 'told', 'gone' when nothing of it runs, or 'foreign' when it is another account's.
function tell(pid, signal) {
  try { process.kill(WINDOWS ? pid : -pid, signal); return 'told' }
  catch (error) { return error.code === 'EPERM' ? 'foreign' : 'gone' }
}

// Ends the group and says whether it is over: false for another account's.
async function stopGroup(pid) {
  // Windows has no process groups: its own tool ends a command with all it started.
  if (WINDOWS) await promisify(execFile)('taskkill', ['/pid', String(pid), '/t', '/f']).catch(() => {})
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const answer = tell(pid, signal)
    if (answer !== 'told') return answer === 'gone'
    for (const until = Date.now() + BRANCH_SERVE.stopMs; Date.now() < until;) {
      if (tell(pid, 0) === 'gone') return true
      await sleep(50)
    }
  }
  return true
}

// When Linux started a process, in its own count. null on another platform, and for one that is gone.
const bornAt = pid => readFile(`/proc/${pid}/stat`, 'utf8').then(text => text.slice(text.lastIndexOf(')') + 2).split(' ')[19], () => null)

// Whether the process of a record still runs. After a restart, or with time, its number is another process's.
async function running({ pid, born, startedAt }) {
  // No run has a number below 2, and a signal to -1 reaches every process of the account.
  if (!(pid > 1) || tell(pid, 0) === 'gone') return false
  if (!born) return Date.parse(startedAt) > Date.now() - uptime() * 1000
  // The shell that led the group can be gone before the rest of it. Its number stays taken until then.
  return [born, null].includes(await bornAt(pid))
}

// A free port of 127.0.0.1. The command binds it only once it runs, and one that the system gives out could be another
// program's by then. The search starts at random, because two starts at once would otherwise find the same. `taken` names
// ports that a program holds on another address, which leaves them free here.
export async function freePort(taken) {
  const { portFree } = await import('./vibe-ab.mjs'), [first, end] = BRANCH_SERVE.ports
  let port = first + Math.floor(Math.random() * (end - first))
  while (taken.includes(port) || !await portFree(port)) port++
  return port
}

// Waits until the screen answers. Returns null then, and otherwise {ended: true} or, when the time is over, the last `status`
// it gave. `alive` says whether the command still runs: by default while anything of its group does. The watcher needs none
// of what the probe loads.
async function answered({ pid, port }, readyMs, { alive = pid => tell(pid, 0) !== 'gone', probe } = {}) {
  probe ??= (await import('./vibe-ab.mjs')).probeView
  const until = Date.now() + readyMs
  for (let answer; !answer?.ok;) {
    if (!alive(pid)) return { ended: true }
    const left = until - Date.now()
    if (left <= 0) return { status: answer?.status }
    answer = await probe(`http://127.0.0.1:${port}/`, left)
    if (!answer.ok) await sleep(Math.min(50, left))
  }
  return null
}

// ---- The worktree and the record ----

// The worktrees of one kind have names that start with `prefix`, and each carries the `mark`, a file in its own Git folder.
// Other work can stand beside them under a name that starts the same way, so without the mark a worktree is nobody's to
// check out or remove here.
const TREES = { prefix: 'showcase-', mark: 'gusta-showcase' }
const markOf = async (tree, mark) => path.join((await git(tree, ['rev-parse', '--absolute-git-dir'])).trim(), mark)
export const isMarked = (tree, mark) => markOf(tree, mark).then(there, () => false)

// What a branch is called in the names of its worktrees and records.
export const nameOf = branch => `${branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${createHash('sha256').update(branch).digest('hex').slice(0, 8)}`
const locked = (ctx, branch, run) => controlTransaction(path.join(ctx.records, `${nameOf(branch)}.lock`), run, { wait: BRANCH_SERVE.lockMs })
const logOf = ({ file }) => file.replace(/json$/, 'log')
const save = ({ file, ...run }) => atomicJSON(file, run)

// A worktree has one record, under its own name.
async function filesOf(ctx) {
  const names = await readdir(ctx.records).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  return names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length)).sort().map(name => path.join(ctx.records, `${name}.json`))
}
// The run a record holds, with its `file`. One that is gone or cannot be read names no branch.
const runIn = async file => ({ ...await readJSON(file).catch(() => null), file })

// The recorded runs of one branch, or of all.
async function runsOf(ctx, branch) {
  const runs = await Promise.all((await filesOf(ctx)).map(runIn))
  return runs.filter(run => run.branch && (branch === undefined || run.branch === branch))
}

// Whether the record is still this run's: a later one takes over the worktree with its record.
const recorded = async (ctx, run) => (await runsOf(ctx, run.branch)).some(({ id }) => id === run.id)

// The branch here, or the copy of it a remote has.
async function tipOf(root, branch) {
  if (await git(root, ['check-ref-format', '--branch', branch]).then(() => false, () => true)) return null
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`, `refs/remotes/*/${branch}`])).split('\n')
  const ref = refs.find(name => name === `refs/heads/${branch}`) ?? refs.find(name => name.startsWith('refs/remotes/'))
  return ref ? (await git(root, ['rev-parse', `${ref}^{commit}`])).trim() : null
}

const withFiles = t => t('it holds changed or untracked files', '바뀐 파일이나 추적하지 않는 파일이 있습니다')

// Checks the tip out in the folder `home`, detached so that the branch can stay checked out where it is. A worktree that an
// earlier run left is used again when nothing in it can be lost, `last` before the others. One that holds a changed or
// untracked file is left as it is, and the next free name beside it is taken. With `force` it is `last` that is used again,
// whatever tools changed in it. Returns the worktree and the paths of those that stay for their files.
async function checkOut({ root, home, prefix, mark }, branch, tip, { last, force = false } = {}) {
  if (force && last && path.dirname(last) === home && await there(path.join(last, '.git'))) {
    await git(last, ['checkout', '--quiet', '--force', '--detach', tip])
    return { tree: last, kept: [] }
  }
  await git(root, ['worktree', 'prune'])
  const base = path.join(home, prefix + nameOf(branch)), found = []
  for (const name of (await readdir(home).catch(() => [])).sort()) {
    const tree = path.join(home, name)
    if ((tree === base || tree.startsWith(`${base}.`)) && await isMarked(tree, mark)) found.push({ tree, clean: await worktreeClean({ cwd: tree, git }) })
  }
  const kept = found.filter(({ clean }) => !clean).map(({ tree }) => tree)
  const free = found.filter(({ clean }) => clean).map(({ tree }) => tree)
  let tree = free.includes(last) ? last : free[0]
  if (tree) await git(tree, ['checkout', '--quiet', '--detach', tip])
  else {
    tree = base
    for (let next = 2; await there(tree); next++) tree = `${base}.${next}`
    await mkdir(home, { recursive: true })
    await git(root, ['worktree', 'add', '--quiet', '--detach', tree, tip])
    await writeFile(await markOf(tree, mark), '')
  }
  return { tree, kept }
}

// Removes the worktree of a run that is over, unless it has to stay. Returns {why} for one that does, else its size in
// {bytes}. `here`, `prunes` and `measure` of the context are the removal's (pruneServed).
async function removeTree(ctx, tree) {
  if (!await there(tree)) return { bytes: 0 }
  if (!await isMarked(tree, TREES.mark)) return { why: ctx.t('it is not the worktree of a served branch', '띄운 브랜치의 worktree가 아닙니다') }
  if (path.resolve(tree) === ctx.here) return { why: ctx.t('this command runs in it', '지금 이 worktree에서 실행 중입니다') }
  if (!(ctx.prunes ?? await readSetting({ root: ctx.root }, 'prune-branches'))) return { why: 'SETTINGS prune-branches: false' }
  if (!await worktreeClean({ cwd: tree, git })) return { why: withFiles(ctx.t) }
  const bytes = await ctx.measure?.(tree).catch(() => 0) ?? 0
  // Not forced: Git refuses when a file was written there meanwhile.
  await git(ctx.root, ['worktree', 'remove', tree])
  return { bytes }
}

// What a run leaves once its process is over goes: the worktree, then the record with its log. A worktree that stays keeps its
// record, which names no process any more, and is `kept`: {path, why}. The caller holds the branch's lock.
async function clear(ctx, run) {
  const { why, bytes } = await removeTree(ctx, run.path).catch(error => ({ why: reasonOf(error) }))
  if (why) {
    await save({ ...run, pid: null })
    return { kept: { path: run.path, why } }
  }
  await rm(run.file, { force: true })
  await rm(logOf(run), { force: true })
  return { bytes }
}

const refuseForeign = ({ t }, { branch, pid }) => fail(t(
  `The server of ${branch} still runs: process ${pid} belongs to another account.`, `${branch}의 서버가 계속 돌고 있습니다: 프로세스 ${pid}는 다른 계정의 것입니다.`))

// Ends a run under its branch's lock: the process first, then what it leaves. Returns whether it ran, and what clear() does.
async function end(ctx, run) {
  const ran = await running(run)
  if (ran && !await stopGroup(run.pid)) refuseForeign(ctx, run)
  return { ran, ...await clear(ctx, run) }
}

// ---- The end that nobody types ----

// No server watches a served branch, so a process of its own does. The serve that starts it was permitted, and both run as one account.
const WATCHER = `const [module, watched] = process.argv.slice(1)
await (await import(module)).watchBranch(JSON.parse(watched), { check: { refused: null } })`

const startWatcher = (ctx, run) => detach(process.execPath,
  ['--input-type=module', '-e', WATCHER, import.meta.url, JSON.stringify({ targetRoot: ctx.root, run })], { cwd: ctx.root, stdio: 'ignore' })

// Ends a run at its limit, and leaves when the run is over before.
export async function watchBranch({ targetRoot, run }, { check, now = Date.now, wait = sleep } = {}) {
  permitted(check)
  for (let left; (left = Date.parse(run.endsAt) - now()) > 0;) {
    if (!await running(run)) return
    await wait(Math.min(left, BRANCH_SERVE.watchMs))
  }
  if (!await running(run) || !await stopGroup(run.pid)) return
  const ctx = await context({ targetRoot })
  // A serve or a stop that came meanwhile holds the lock and may have taken the record.
  await locked(ctx, run.branch, async () => { if (await recorded(ctx, run)) await clear(ctx, run) })
}

// The part of `vibe prune` (ARCH-33) that is for served branches: a run past its limit ends, though its watcher is gone, and
// what a run left that is over goes. A run is found by its record and its worktree by the mark: one without the mark, or
// that no record names, is not touched. Who may run project code is not asked again. An account was asked when it served,
// and this goes only by the records of the caller's own (`uid`, none on Windows): who wrote a record chose the process in it.
// `root` is the checkout the removal runs in, which stays, and `prunes` what it read there of SETTINGS prune-branches.
// Returns the worktrees that went (`pruned`), how many runs had only their record left (`records`), the branches whose
// process was `stopped`, and what is `kept` with its reason, `unlanded` where the line of the removal counts it.
export async function pruneServed({ workspace, root, prunes, uid, measure, now = Date.now }) {
  const ctx = { ...placesOf(workspace), t: translator('ko'), here: path.resolve(root), prunes, measure }
  const result = { pruned: [], records: 0, stopped: [], kept: [], freedBytes: 0 }
  const keep = ({ branch, path }, reason, unlanded) => result.kept.push({ ...(branch ? { showcase: branch } : {}), path, reason, ...(unlanded ? { unlanded } : {}) })
  for (const file of await filesOf(ctx)) {
    const owner = await lstat(file).catch(() => null)
    if (uid !== undefined && owner && owner.uid !== uid) { keep({ path: file }, '다른 계정이 띄운 브랜치의 기록입니다', true); continue }
    const found = await runIn(file)
    if (!found.branch) continue
    await locked(ctx, found.branch, async () => {
      // Read again: a serve or a stop that held the lock may have changed the record.
      const run = await runIn(file), stood = await there(run.path)
      if (!run.branch || (stood && !await isMarked(run.path, TREES.mark))) return
      if (await running(run) && !(Date.parse(run.endsAt) <= now())) return keep(run, '시간 한도 안에서 돌고 있습니다', false)
      const { ran, kept, bytes } = await end(ctx, run)
      if (ran) result.stopped.push(run.branch)
      if (kept) return keep(run, kept.why, prunes)
      result.freedBytes += bytes
      if (stood) result.pruned.push(run.path)
      else result.records++
    }).catch(error => keep(found, reasonOf(error), true))
  }
  return result
}

// ---- The steps ----

// What serves a branch, for a command that has a record and ends of its own: a host's preview (HYPER-6). No time limit and no
// watcher come with it.
export function serveSteps(check) {
  permitted(check)
  return { tipOf, checkOut, launch, answered, stopGroup }
}

const shown = ({ branch, port, pid, path, commit, startedAt, endsAt }) => ({ branch, url: `http://127.0.0.1:${port}`, port, pid, path, commit, startedAt, endsAt })

// `limitMs` null sets no limit: another end is the caller's. `takenPorts` are ports to keep clear of.
async function serve(options = {}, { check, limitMs = BRANCH_SERVE.limitMs, takenPorts = [], now = Date.now, probe } = {}) {
  permitted(check)
  const t = await language(), { branch, command } = options, readyMs = Number(options.readyTimeoutMs ?? BRANCH_SERVE.readyMs)
  if (!branch) fail(t('--branch is required.', '--branch가 필요합니다.'))
  if (!command?.trim()) fail(t(
    '--command is required: what serves the screen on 127.0.0.1 at $PORT. It runs in a worktree with tracked files only, so it installs and sets what it needs itself.',
    '--command가 필요합니다. 127.0.0.1의 $PORT에서 화면을 서빙하는 명령입니다. 추적 파일만 있는 worktree에서 돌므로 필요한 설치와 환경 값은 명령이 스스로 마련합니다.'))
  if (!Number.isSafeInteger(readyMs) || readyMs < 1) fail(t('--ready-timeout-ms is a positive integer.', '--ready-timeout-ms는 양의 정수입니다.'))
  const ctx = await context(options), tip = await tipOf(ctx.root, branch)
  if (!tip) fail(t(`There is no branch ${branch}.`, `브랜치 ${branch}가 없습니다.`))

  let run, kept
  try {
    await locked(ctx, branch, async () => {
      let last
      for (const before of await runsOf(ctx, branch)) {
        if (!await running(before)) continue
        if (!await stopGroup(before.pid)) refuseForeign(ctx, before)
        await save({ ...before, pid: null })
        last = before.path
      }
      const place = await checkOut({ ...ctx, ...TREES }, branch, tip, { last })
      kept = place.kept.map(path => ({ path, why: withFiles(t) }))
      run = { schemaVersion: 1, id: randomUUID(), branch, commit: tip, path: place.tree, file: path.join(ctx.records, `${path.basename(place.tree).slice(TREES.prefix.length)}.json`) }
      // From here on the worktree has a record, whatever cuts this start.
      await save(run)
      const port = await freePort(takenPorts), pid = await launch(command, { cwd: run.path, port, log: logOf(run) })
      const start = now(), iso = time => new Date(time).toISOString()
      run = { ...run, port, pid, born: await bornAt(pid), startedAt: iso(start), ...(limitMs ? { endsAt: iso(start + limitMs) } : {}) }
      await save(run)
      if (limitMs) await startWatcher(ctx, run)
    })
    // Outside the lock, so that a stop can end a start that does not answer.
    const missed = await answered(run, readyMs, { probe })
    if (missed) fail(missed.ended
      ? t('the serve command ended before the screen answered.', '화면이 응답하기 전에 서빙 명령이 끝났습니다.')
      : t(`the screen did not answer on 127.0.0.1:$PORT within ${readyMs} ms${missed.status ? ` (last status ${missed.status})` : ''}.`,
        `화면이 ${readyMs}ms 안에 127.0.0.1:$PORT에서 응답하지 않았습니다${missed.status ? `(마지막 상태 ${missed.status})` : ''}.`))
  } catch (error) {
    const details = [...error.details ?? []]
    if (run) {
      details.push(...(await readFile(logOf(run), 'utf8').catch(() => '')).trimEnd().split('\n').filter(Boolean).slice(-8))
      await locked(ctx, branch, async () => {
        // A serve or a stop that came meanwhile ended this run and may have taken the record.
        const left = await recorded(ctx, run) && (await end(ctx, run)).kept
        if (left) details.push(staying(left, t))
      }).catch(failure => details.push(reasonOf(failure)))
    }
    fail(t(`${branch} is not served: ${reasonOf(error)}`, `${branch}를 띄우지 못했습니다: ${reasonOf(error)}`), details)
  }
  return { schemaVersion: 1, ok: true, ...shown(run), ...(kept.length ? { kept } : {}) }
}

// What runs now. A worktree that stays without a process is not a run: the stop named it.
async function list(options = {}, { check } = {}) {
  permitted(check)
  const runs = await runsOf(await context(options)), alive = await Promise.all(runs.map(running))
  return { schemaVersion: 1, ok: true, showcases: runs.filter((_, index) => alive[index]).map(shown) }
}

async function stop({ branch, ...options } = {}, { check } = {}) {
  permitted(check)
  const t = await language()
  if (!branch) fail(t('Name the branch: gusta vibe showcase stop <branch>', '브랜치를 지정하세요: gusta vibe showcase stop <branch>'))
  const ctx = await context(options)
  const ended = await locked(ctx, branch, async () => {
    const answers = []
    for (const run of await runsOf(ctx, branch)) answers.push(await end(ctx, run))
    return answers
  })
  if (!ended.length) fail(t(`No showcase of ${branch} is recorded here.`, `여기에 기록된 ${branch}의 쇼케이스가 없습니다.`))
  const kept = ended.flatMap(answer => answer.kept ?? [])
  return { schemaVersion: 1, ok: true, branch, stopped: ended.some(({ ran }) => ran), ...(kept.length ? { kept } : {}) }
}

export const SHOWCASE_STEPS = { serve, list, stop }

const staying = ({ path, why }, t) => t(`The worktree ${path} stays: ${why}.`, `worktree ${path}를 남겼습니다: ${why}.`)

// What a person reads without --json: `out` is the answer, `note` stands beside it on standard error.
export async function renderShowcase(step, result) {
  const t = await language(), lines = rows => rows.map(row => `${row}\n`).join('')
  const kept = (result.kept ?? []).map(entry => staying(entry, t))
  const until = ({ endsAt }) => endsAt ? t(`until ${new Date(endsAt).toLocaleString('en')}`, `${new Date(endsAt).toLocaleString('ko')}까지`) : ''
  if (step === 'serve') return { out: lines([result.url]), note: lines([t(`It runs ${until(result)}. To end it before: gusta vibe showcase stop <branch>.`, `${until(result)} 돕니다. 먼저 끝내려면 gusta vibe showcase stop <branch>.`), ...kept]) }
  if (step === 'stop') return { out: lines([result.stopped ? t(`Stopped: ${result.branch}`, `정지: ${result.branch}`) : t(`Not running: ${result.branch}`, `실행 중이 아님: ${result.branch}`), ...kept]), note: '' }
  return { out: lines(result.showcases.map(entry => `${entry.branch}  ${entry.url}  ${until(entry)}`)) || lines([t('No showcase runs.', '실행 중인 쇼케이스가 없습니다.')]), note: '' }
}
