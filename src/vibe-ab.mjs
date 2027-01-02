import { mkdir, readdir, readFile, writeFile, copyFile, cp, open, access, rm, rmdir, chmod } from 'node:fs/promises'
import { writeSync, constants } from 'node:fs'
import { spawn, execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { inspectWorkspace, git, gitInput } from './workspace.mjs'
import { runtimeRoot, canonicalDestination, worktreeHome } from './work-runtime.mjs'
import { atomicJSON, processAlive, controlTransaction } from './loop-control.mjs'
import { executeAgentAdapter, compactUsage, agentPrompt } from './agent-adapter.mjs'
import { inspectProviders, sessionRoute, providerFlags } from './work-providers.mjs'
import { SETTINGS, readSetting, readSettings, permissionMode } from './settings.mjs'
import { designPreferences, designPrompt, designReport, designRoles, requireFinish } from './ab-design.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { routeAgent, runLabel, startOf } from './agent-route.mjs'
import { EFFORTS } from './spec-format.mjs'
import { minPaceFromSettings, policyFromSettings, preferencesOf, workKindOf } from './agent-policy.mjs'
import { readRanking, scoreLines } from './route-score.mjs'
import { BLOCKING, readLimits, recordLimit, limitBlocks, limitHolds, limitKey, limitTimes, routingLimits } from './provider-limits.mjs'
import { DEFAULT_ACCOUNT } from './accounts.mjs'
import { usageRun, finishUsageRun } from './usage-measurement.mjs'
import { assertVariantBranch, commonContext, planShares, receiveFiles, fileInstructions } from './ab-reuse.mjs'
import { vibeLog } from './vibe-inbox.mjs'
import { SkillPackageError } from './errors.mjs'
import { urlOf, readFeedback, approachLine } from './vibe-ab-hub.mjs'
import { vibeSession } from './vibe-session.mjs'
import { announceFailure, previewFields, withdraw } from './publish-preview-sources.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { publishComparison, fetchComparison, dropRemote, dropRemoteBranches, publishedTips, remoteRecord, recordBranch, portable, mergeRecord, mergeFeedback } from './vibe-ab-remote.mjs'
import { refuseSecrets } from './secret-guard.mjs'
import { conversationIn } from './learned-defaults.mjs'
import { changeYammyRun, heldHere, holdTopics, orchestratorHere, refuseHeld } from './yammy-run.mjs'

// A/B comparison: one problem, 2..6 variants, each on its own branch, sibling worktree and
// port. Sessions build the variants; this host owns the mechanical parts a model should not
// spend turns on: worktrees, commits, servers, side-by-side measurements, the remote copy and cleanup.
// Every step that changes a variant or the record ends by publishing (src/vibe-ab-remote.mjs), so a
// comparison that stops anywhere goes on from another device with `vibe ab resume`.
const fail = (message, details) => { throw new SkillPackageError(message, details) }
const execFileAsync = promisify(execFile)
const NAMES = 'abcdef'
const BASE = 'base' // the scaffold's branch and worktree name; never a variant name
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const exists = (file) => access(file).then(() => true, () => false)
const tailOf = (text) => text.trimEnd().split('\n').slice(-8)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const HUB = fileURLToPath(new URL('../bin/gusta-ab-hub.mjs', import.meta.url))

async function context(options) {
  const workspace = await inspectWorkspace(options)
  if (!workspace.git?.head) fail('커밋이 있는 Git checkout이 필요합니다.')
  const main = workspace.git.worktrees.find((tree) => !tree.bare)?.path ?? workspace.git.root
  const identity = `${path.basename(main)}-${createHash('sha256').update(workspace.git.commonDir).digest('hex').slice(0, 8)}`
  // copy: the comparison is kept on the remote under the rule of every work copy (SETTINGS session-push).
  const session = await vibeSession({ ...options, inspection: workspace })
  return { root: workspace.git.root, main, identity, mode: session.settings.values['ab-mode'], runtime: runtimeRoot(workspace), workspace, remote: session.remote, copy: session.branches.sessionPush }
}
const recordFile = (ctx, slug) => path.join(ctx.runtime, 'ab', `${slug}.json`)
const dirOf = (ctx, slug) => path.join(ctx.runtime, 'ab', slug)
const fileOf = (ctx, slug, name) => path.join(dirOf(ctx, slug), name)
function slugOf(options) {
  if (!SLUG.test(options.slug ?? '')) fail('비교 이름(slug)은 소문자·숫자·하이픈 40자 이내입니다: vibe ab <step> <slug>')
  return options.slug
}
async function load(ctx, slug) {
  // A record that is there and cannot be read is no missing comparison: that failure is thrown as it is.
  const record = await readFile(recordFile(ctx, slug), 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error })
  if (!record) fail(await remoteRecord(ctx, slug) ? `비교 ${slug}는 이 기기에 없고 원격 ${ctx.remote}에 있습니다. vibe ab resume ${slug}로 받아 이어 가세요.` : `비교 ${slug}가 없습니다. vibe ab start ${slug}로 시작하세요.`)
  return record
}
const save = (ctx, record) => atomicJSON(recordFile(ctx, record.slug), record)
// Variant runs and serves change the record from separate processes: every change is a short
// load-change-save under the record's lock, so none drops another's run or server.
const locked = (ctx, slug, run) => controlTransaction(`${recordFile(ctx, slug)}.lock`, run)
const update = (ctx, slug, change) => locked(ctx, slug, async () => {
  const live = await load(ctx, slug)
  await change(live)
  await save(ctx, live)
  return live
})
function pick(record, options) {
  if (ended(record)) fail(`비교 ${record.slug}는 선택이 기록되어 끝났습니다. 같은 이름으로 다시 하려면 vibe ab stop ${record.slug} --remove 뒤 시작하세요.`)
  const names = options.variant ? [options.variant] : Object.keys(record.variants)
  for (const name of names) if (!record.variants[name]) fail(`변형 ${name}이 없습니다: ${Object.keys(record.variants).join(', ')}`)
  return names
}
// The variants a command runs in: the one named, or all that have a worktree. A removal takes the worktree of a variant and
// leaves its name in the record. Without a folder of its own a command would run in the one it was called from.
function runnable(record, options) {
  const names = pick(record, options), here = names.filter((name) => record.variants[name].path)
  if (!here.length) fail(`실행할 작업 공간이 없습니다: 변형 ${names.join(', ')}. 브랜치가 남은 변형은 vibe ab resume ${record.slug}로 작업 공간을 되살린 뒤 다시 실행하세요.`)
  return here
}

// A dev server bound to `localhost` may hold only ::1 (Node 17+ on macOS, Vite by default), so a
// port is checked on both loopbacks. A host without IPv6 cannot bind ::1 at all: that is not "in use".
const LOOPBACKS = ['127.0.0.1', '::1']
const bindable = (port, host) => new Promise((resolve) => {
  const server = net.createServer().once('error', (error) => resolve(['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code))).once('listening', () => server.close(() => resolve(true)))
  server.listen(port, host)
})
const connects = (port, host) => new Promise((resolve) => {
  const socket = net.connect(port, host)
  socket.once('connect', () => { socket.destroy(); resolve(true) }).once('error', () => resolve(false))
  socket.setTimeout(1000, () => { socket.destroy(); resolve(false) })
})
const listening = async (port) => (await Promise.all(LOOPBACKS.map((host) => connects(port, host)))).some(Boolean)
export async function portFree(port) {
  for (const host of LOOPBACKS) if (!(await bindable(port, host))) return false
  return !(await listening(port))
}

// One shell command in a variant worktree; output goes to a log, only a tail is returned.
async function shell(command, cwd, env, log, timeoutMs) {
  await mkdir(path.dirname(log), { recursive: true })
  const file = await open(log, 'w', 0o600)
  const started = Date.now()
  let tail = ''
  try {
    const code = await new Promise((resolve) => {
      const child = spawn(command, { cwd, shell: true, detached: process.platform !== 'win32', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
      const kill = (signal) => { try { process.platform === 'win32' ? child.kill(signal) : process.kill(-child.pid, signal) } catch {} }
      const timer = setTimeout(() => { kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 2000).unref() }, timeoutMs)
      const output = (chunk) => { writeSync(file.fd, chunk); tail = (tail + chunk).slice(-4000) }
      child.stdout.on('data', output); child.stderr.on('data', output)
      child.on('error', () => { clearTimeout(timer); resolve(127) })
      child.on('close', (value) => { clearTimeout(timer); resolve(value ?? 1) })
    })
    return { exitCode: code, ms: Date.now() - started, tail: tailOf(tail), log }
  } finally { await file.close() }
}

// A server or hub runs as its own process group; true when something was running.
function stopProcess(pid) {
  if (!pid || !processAlive(pid)) return false
  const group = process.platform === 'win32' ? pid : -pid
  try { process.kill(group, 'SIGTERM') } catch {}
  setTimeout(() => { try { if (processAlive(pid)) process.kill(group, 'SIGKILL') } catch {} }, 2000).unref()
  return true
}
function stopServer(variant) {
  const stopped = stopProcess(variant.server?.pid)
  variant.server = null
  return stopped
}
function stopAll(record) {
  for (const variant of Object.values(record.variants)) stopServer(variant)
  stopProcess(record.hub?.pid)
  record.hub = null
}

// With the always-on server running, each served variant has a preview address.
export const previewName = (slug, name) => `${slug}-${name}`
// The comparison and variant behind a preview name, among the comparisons this clone records. A slug can hold a hyphen
// itself, so the name is matched against each recorded variant. null when no record names it.
export async function previewVariant(options, name) {
  const ctx = await context(options)
  for (const file of await readdir(path.join(ctx.runtime, 'ab')).catch(() => [])) {
    const slug = file.slice(0, -5)
    if (!file.endsWith('.json') || !SLUG.test(slug) || !name.startsWith(`${slug}-`)) continue
    const record = await readFile(recordFile(ctx, slug), 'utf8').then(JSON.parse).catch(() => null)
    const variant = Object.keys(record?.variants ?? {}).find((id) => previewName(slug, id) === name)
    if (variant) return { slug, variant }
  }
  return null
}
const closePreviews = (ctx, record, options) => Promise.all(Object.keys(record.variants).map((name) =>
  withdraw({ root: ctx.main, kind: 'variant', name: previewName(record.slug, name) }, { env: options.env })))

// The room learns why a variant has no address. The reason leaves out the log tail: a server log can hold secrets.
async function tellNotReady(ctx, slug, name, { exited, status }, readyMs, env) {
  const t = translator(await readUiLanguage())
  const reason = exited ? t('The server command ended before the screen answered.', '화면이 응답하기 전에 서버 명령이 끝났습니다.')
    : status ? t(`The screen answered with status ${status}.`, `화면이 상태 ${status}로 응답했습니다.`)
      : t(`The screen did not answer within ${readyMs} ms.`, `화면이 ${readyMs}ms 안에 응답하지 않았습니다.`)
  await announceFailure({ root: ctx.main, name: previewName(slug, name), reason }, { env })
}

// A worktree on its own branch ab/<slug>/<name>, with the untracked files the run needs copied in. A
// failed copy takes the worktree and branch away again: they are not in the record for stop to clean.
// from null: the branch is there already (resume made it at the remote's tip) and stays.
async function addTree(ctx, slug, name, from, copies) {
  const branch = `ab/${slug}/${name}`
  const destination = await canonicalDestination(path.join(path.dirname(ctx.main), '.gusta-worktrees', ctx.identity, `ab-${slug}-${name}`))
  await git(ctx.root, ['worktree', 'add', ...(from ? ['-b', branch, destination, from] : [destination, branch])])
  try {
    for (const file of copies) {
      if (!(await exists(path.join(ctx.root, file)))) continue
      await mkdir(path.dirname(path.join(destination, file)), { recursive: true })
      await copyFile(path.join(ctx.root, file), path.join(destination, file))
    }
  } catch (error) {
    await git(ctx.root, ['worktree', 'remove', '--force', destination]).catch(() => {})
    if (from) await git(ctx.root, ['branch', '-D', branch]).catch(() => {})
    throw error
  }
  return { branch, path: destination }
}
// The first free port from `port` no variant of the record holds.
async function freePort(record, port) {
  const used = new Set(Object.values(record.variants).map((variant) => variant.port))
  while (used.has(port) || !(await portFree(port))) port++
  return port
}
// A variant: a worktree on ab/<slug>/<name> from `from` and its port.
async function addVariant(ctx, record, name, from, copies, port) {
  const free = await freePort(record, port)
  return { ...(await addTree(ctx, record.slug, name, from, copies)), port: free, server: null, runs: [] }
}
function basePort(value) {
  const port = Number(value ?? 4101)
  if (!Number.isInteger(port) || port < 1024 || port > 65000) fail('base-port는 1024~65000입니다.')
  return port
}
const setupResult = (entry) => entry.exitCode === 0 ? { ok: true, ms: entry.ms } : { ok: false, ms: entry.ms, tail: entry.tail, log: entry.log }
function relative(files = [], flag) {
  return files.map((file) => {
    const normal = path.posix.normalize(String(file).replaceAll('\\', '/')).replace(/\/+$/, '')
    if (path.posix.isAbsolute(normal) || normal === '.' || normal === '..' || normal.startsWith('../')) fail(`${flag}는 checkout 안의 상대 경로입니다: ${file}`)
    return normal
  })
}

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']
const committedBytes = (cwd, spec) => execFileAsync('git', ['-C', cwd, 'show', spec], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 }).then((result) => result.stdout, () => null)
// Only git-ignored dirs: a copy over a tracked dir (src) would replace the variant's own files.
// check-ignore exits 128 for a path it cannot judge (beyond a symlinked dir): not ignored either.
async function ignoredDirs(root, dirs) {
  const tracked = []
  for (const dir of dirs) if ((await git(root, ['check-ignore', '-q', `${dir}/`], [1]).catch(() => null)) === null) tracked.push(dir)
  if (tracked.length) fail(`--reuse는 git이 무시하는 의존성 폴더(node_modules 등)만 받습니다: ${tracked.join(', ')}`)
  return dirs
}
// Every lockfile of the nearest directory at or above `dir` that has one, here or in `base`.
async function lockfilesNear(root, dir, base) {
  for (let parent = path.posix.dirname(dir); ; parent = path.posix.dirname(parent)) {
    const files = await Promise.all(LOCKFILES.map(async (name) => {
      const file = path.posix.join(parent, name)
      return { file, local: await readFile(path.join(root, file)).catch(() => null), committed: await committedBytes(root, `${base}:${file}`) }
    }))
    if (files.some((entry) => entry.local || entry.committed)) return files
    if (parent === '.') return []
  }
}
// A --reuse dir is reusable at `base` when it exists here and each of those lockfiles is byte-identical in
// `base` (or absent from both): the copy is then what they install. Returns why not, or null.
async function reuseBlocker(root, dir, base) {
  if (!(await exists(path.join(root, dir)))) return 'not in this checkout'
  const files = await lockfilesNear(root, dir, base)
  if (!files.length) return 'no lockfile'
  const changed = files.find((entry) => entry.local && entry.committed ? !entry.local.equals(entry.committed) : entry.local || entry.committed)
  return changed ? `${changed.file} differs at base` : null
}
const reuseBlockers = async (root, dirs, base) => Object.fromEntries(await Promise.all(dirs.map(async (dir) => [dir, await reuseBlocker(root, dir, base)])))
// Clone one dependency dir. fs.cp walks the tree in JS (minutes for a real node_modules), so the platform
// cp clones it natively first: macOS `/bin/cp -c` (clonefile; GNU cp first on PATH reads -c as
// --preserve=context), GNU `--reflink=auto`, both keeping relative symlinks as they are. BSD cp nests the
// source inside an existing destination, so that case is fs.cp.
export async function copyTree(source, destination, { platform = process.platform, run = execFileAsync } = {}) {
  await mkdir(path.dirname(destination), { recursive: true })
  const native = { darwin: ['/bin/cp', '-c', '-R'], linux: ['cp', '-R', '--reflink=auto', '--no-dereference'] }[platform]
  if (native && !(await exists(destination))) {
    try { await run(native[0], [...native.slice(1), source, destination]); return } catch { await rm(destination, { recursive: true, force: true }) }
  }
  await cp(source, destination, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true })
}
// Dependencies of one worktree: each reusable --reuse dir is cloned from this checkout. Never a symlink: an
// install in the variant would write into this checkout, and bundlers resolve real paths outside the
// worktree. With --setup, one blocked dir sends the worktree straight to setup (npm ci reinstalls anyway).
async function prepare(ctx, slug, prep, { name, path: cwd, port }, blockers) {
  const dirs = Object.keys(blockers), installs = Boolean(prep.setup) && dirs.some((dir) => blockers[dir])
  const reuse = []
  for (const dir of dirs) {
    let reason = blockers[dir] ?? (installs ? 'setup instead' : null)
    const started = Date.now()
    if (!reason) {
      try { await prep.copy(path.join(ctx.root, dir), path.join(cwd, dir)) } catch (error) { reason = `copy failed: ${error.code ?? error.message}` }
    }
    reuse.push(reason ? { dir, reused: false, reason } : { dir, reused: true, ms: Date.now() - started })
  }
  const install = prep.setup && (!reuse.length || reuse.some((entry) => !entry.reused))
  const setup = install ? await shell(prep.setup, cwd, port ? { PORT: String(port) } : {}, fileOf(ctx, slug, `${name}-setup.log`), Number(prep.timeoutMs ?? 1200000)) : null
  return { reuse, setup }
}
// start/add report: setup per worktree that ran it, reuse per worktree when --reuse was given.
function depsReport(prepared) {
  const entries = Object.entries(prepared)
  const setup = entries.filter(([, entry]) => entry.setup).map(([name, entry]) => [name, setupResult(entry.setup)])
  const reuse = entries.filter(([, entry]) => entry.reuse.length).map(([name, entry]) => [name, entry.reuse])
  return { ok: setup.every(([, entry]) => entry.ok), report: { ...(setup.length ? { setup: Object.fromEntries(setup) } : {}), ...(reuse.length ? { reuse: Object.fromEntries(reuse) } : {}) } }
}

// Only the first session can use the coordinator's choices. Its own options take precedence over start's.
export function firstSessionOptions(record, options) {
  if (!record.route) {
    const kind = workKindOf(options) ?? record.prep?.kind
    return { difficulty: options.difficulty ?? record.difficulty, prefer: options.prefer ?? record.prep?.prefer, ...(kind ? { kind } : {}) }
  }
  for (const key of ['difficulty', 'prefer', 'kind']) {
    if (options[key] !== undefined) fail(`비교 ${record.slug}는 첫 세션의 조합 ${comboLabel(record.route)}이 정해져 있어 --${key}를 받지 않습니다. 모델을 견주려면 --provider·--model을 지정하세요.`)
  }
  return {}
}
const comboLabel = ({ provider, model, effort }) => runLabel({ tool: provider, model, effort })
const STOPPED = { 'not-in-policy': 'SETTINGS agents 정책에서 제외된 도구입니다', 'not-installed': '도구가 설치되어 있지 않습니다', 'not-logged-in': '도구에 로그인되어 있지 않습니다' }

const cannotRun = (slug, combination, reason, details) => new SkillPackageError(`비교 ${slug}의 조합 ${comboLabel(combination)}을 지금 실행할 수 없습니다: ${reason}. 다른 조합은 --provider·--model로 지정하면 그 실행에만 씁니다.`, details)

// The account of its tool that a combination may run on now, or the reason there is none. The combination
// is the only option, so routing picks an account and nothing else, by the figures sessionRoute counts. spent:
// the limits this command's sessions hit, which keep their accounts out whatever the shared record holds.
async function accountRoute(ctx, { provider: tool, model = null, effort = null }, catalog, spent = []) {
  const { settings } = await readSettings({ root: ctx.root }), policy = policyFromSettings(settings)
  const { tools } = await catalog()
  const now = Date.now(), { held, ...figures } = routingLimits(await readLimits(ctx.runtime), policy.tools, now)
  const combination = { tool, model, effort }
  const routed = routeAgent({ role: 'variant', policy, ...figures, minPace: minPaceFromSettings(settings), catalog: { tools, options: [combination] }, explicit: combination,
    blocked: limitBlocks([...held, ...spent.map(({ family, ...entry }) => entry)]) })
  if (routed.chosen) return { chosen: routed.chosen }
  const own = held.filter((entry) => limitHolds(entry, combination))
  const reached = [...new Map([...own, ...spent].map((entry) => [limitKey(entry), entry])).values()]
  return { chosen: null, reason: STOPPED[routed.skipped[0]?.reason] ?? (reached.length ? `사용량 한도 — ${limitTimes(reached, now)}까지` : '쓸 수 있는 로그인 계정이 없습니다') }
}

// The saved combination on a later run: the same tool, model and effort on whichever account of that tool
// may take it. A tool the person names runs past its usage limit; a saved one stops there.
async function savedRoute(ctx, record, options, deps, catalog) {
  const { provider: tool, model, effort, listed } = record.route
  const stop = (reason) => { throw cannotRun(record.slug, record.route, reason) }
  const inspection = await deps.inspect(options)
  if (!inspection.providers.some((entry) => entry.provider === tool && entry.compatible)) stop(`${tool} CLI가 없거나 호환되지 않습니다(gusta work doctor)`)
  const { tools } = await catalog()
  // A model the tool listed at the first session and lists no longer. An unreadable or empty list says nothing.
  const models = tools.find((entry) => entry.tool === tool)?.models ?? []
  if (listed && models.length) {
    const current = models.find((entry) => entry.model === model)
    if (!current) stop('도구가 이 모델을 더는 제공하지 않습니다')
    if (effort && !current.efforts.includes(effort)) stop('모델이 이 에포트를 지원하지 않습니다')
  }
  const { chosen, reason } = await accountRoute(ctx, record.route, catalog)
  if (!chosen) stop(reason)
  return { ...chosen, model, effort }
}

const namesTool = (options) => (options.provider ?? 'auto') !== 'auto'
const isPinned = (options) => namesTool(options) || Boolean(options.model || options.effort)
const knownEffort = (options) => { if (options.effort !== undefined && !EFFORTS.includes(options.effort)) fail(`--effort는 ${EFFORTS.join('|')} 중 하나입니다.`) }
// What a session was given, as a result shows it. kind, scores: how the first session's combination was chosen. ownSetting: no model and no effort, so the tool ran at its own setting.
const givenRoute = ({ provider, model, effort, preference, kind, scores }) => ({ provider, model: model ?? null, effort: effort ?? null,
  ...(model || effort ? {} : { ownSetting: true }), ...(preference ? { preference } : {}), ...(kind ? { kind } : {}), ...(scores ? { scores } : {}) })

// The first session saves the ordinary combination. A later pin applies only to that run.
// Design roles use this combination for explicit choices and as their fallback.
// stored false: start has not written the record yet and saves the combination with it.
async function comparisonRoute(ctx, record, options, deps, stored, catalog) {
  let ranked = null
  const ranking = async () => ranked = await (deps.ranking ?? readRanking)()
  const route = (asked) => sessionRoute(asked, 'variant', { root: ctx.root, runtime: ctx.runtime, inspect: deps.inspect, catalog, ranking })
  if (!record.route && record.prep?.designPin && !namesTool(options) && !options.model) options = { ...options, ...record.prep.designPin }
  const named = namesTool(options), pinned = isPinned(options)
  const first = firstSessionOptions(record, options)
  if (record.route) {
    if (!pinned) return savedRoute(ctx, record, options, deps, catalog)
    if (named) return route(options)
    // An effort named alone changes the effort only: the comparison's tool and model stay.
    if (!options.model) return route({ ...options, provider: record.route.provider, model: record.route.model ?? undefined })
    // A model named alone stays on the comparison's tool, unless only another tool lists it.
    const { tools } = await catalog(), lists = (entry) => entry.models?.some((item) => item.model === options.model)
    const stays = !tools.some(lists) || tools.some((entry) => entry.tool === record.route.provider && lists(entry))
    return route(stays ? { ...options, provider: record.route.provider } : options)
  }
  const made = await route({ ...options, ...first })
  if (made.scores) process.stderr.write([`[vibe ab] ${record.slug} · kind ${made.kind}`, ...scoreLines(made.scores, { ranked: Boolean(ranked) })].join('\n  ') + '\n')
  const combination = { provider: made.tool, model: made.model ?? null, effort: made.effort ?? null }
  if (record.prep?.design && (pinned || first.prefer || first.difficulty)) combination.explicit = true
  if (combination.model && (await catalog()).tools.find((entry) => entry.tool === made.tool)?.models?.some((entry) => entry.model === combination.model)) combination.listed = true
  if (!stored) {
    record.route = combination
    return made
  }
  record.route = (await update(ctx, record.slug, (live) => { live.route ??= combination })).route
  if (comboLabel(record.route) === comboLabel(combination)) return made
  // Another first run saved its combination while this one was routing.
  firstSessionOptions(record, options)
  return pinned ? made : savedRoute(ctx, record, options, deps, catalog)
}

function sessionCatalog(ctx, options, deps) {
  let reading
  return () => reading ??= Promise.resolve((deps.catalog ?? (() => agentCatalog({ targetRoot: ctx.root, env: options.env ?? process.env })))())
}

async function sessionOptions(ctx, record, options, deps, { stored = true, assigned = null } = {}) {
  const timeoutMs = Number(options.timeoutMs ?? 3600000)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) fail('timeout-ms는 양의 정수입니다.')
  knownEffort(options)
  // The ordinary combination also serves as the fallback for design drafts.
  const catalog = sessionCatalog(ctx, options, deps)
  const route = assigned ?? await comparisonRoute(ctx, record, options, deps, stored, catalog)
  const provider = route.tool
  // Optional flags (e.g. Claude's static system prompt) let the variants' shared prefix hit one cache across worktrees.
  const settings = (await readSettings({ root: ctx.root })).values
  return { provider, ...(route.account ? { account: route.account } : {}), pinned: isPinned(options), reached: [], catalog, model: route.model ?? undefined, effort: route.effort ?? null, timeoutMs, allowTools: options.allowTool ?? [], permissionMode: await permissionMode(options, ctx.root), headlessMcp: settings['headless-mcp'],
    preference: route.preference, kind: route.kind, scores: route.scores,
    ...(settings['usage-measurement'] ? { measurementRuntime: ctx.runtime } : {}),
    flags: await (deps.flags ?? providerFlags)(provider, { env: options.env ?? process.env }) }
}

// Keep one ordinary route for the comparison. Resolve the role at launch, after any shared files are ready.
async function variantSessions(ctx, record, options, deps) {
  const roles = record.prep?.design
  if (!roles) {
    const session = await sessionOptions(ctx, record, options, deps)
    return async () => session
  }
  if (options.kind && options.kind !== 'screen') fail('--design은 화면 시안에만 씁니다.')
  firstSessionOptions(record, options)
  let ordinary, inspection, ranks
  const catalog = sessionCatalog(ctx, options, deps)
  const inspect = () => inspection ??= Promise.resolve(deps.inspect(options))
  const ranking = () => ranks ??= Promise.resolve((deps.ranking ?? readRanking)())
  const shared = { ...deps, catalog, inspect, ranking }
  const fallback = () => ordinary ??= sessionOptions(ctx, record, options, shared)
  if (!record.route) await fallback()
  return async name => {
    const role = roles[name]
    let session, reason = 'explicit-choice'
    if (!record.route.explicit && !isPinned(options)) {
      const preferred = designPreferences(role, await catalog())
      const route = await sessionRoute({ env: options.env }, 'variant', { root: ctx.root, runtime: ctx.runtime, inspect,
        catalog, ranking, designPreferences: preferred })
      if (route.source !== 'preference') reason = preferred.length ? route.preference?.passed[0]?.reason ?? 'routing-policy' : 'model-unavailable'
      session = await sessionOptions(ctx, record, options, shared, { assigned: route })
    }
    session ??= await fallback()
    return { ...session, pinned: false, design: designReport(role, session, reason) }
  }
}

// Resolve the selected draft's finishing role against the policy and accounts available now.
async function finishSession(ctx, record, options, deps) {
  const catalog = sessionCatalog(ctx, options, deps), pinned = isPinned(options)
  const route = await sessionRoute(pinned ? options : { env: options.env }, 'variant', {
    root: ctx.root, runtime: ctx.runtime, inspect: deps.inspect, catalog, ranking: deps.ranking ?? readRanking,
    ...(pinned ? {} : { designPreferences: designPreferences('finish', await catalog()) }),
  })
  const reason = pinned ? 'explicit-choice' : route.preference?.passed[0]?.reason
  const design = designReport('finish', { provider: route.tool, model: route.model }, reason)
  if (design.fallback) return { design }
  const session = await sessionOptions(ctx, record, options, { ...deps, catalog }, { assigned: route })
  return { ...session, pinned: false, design }
}

const atLimit = (error) => BLOCKING.includes(error.failure?.kind)
// One session of a comparison, on the account of its tool that may take it when it starts: --all and bench
// start sessions long after the command chose one. An account that reaches its limit during the session is
// recorded for every later run, and the next account takes the session over with the same tool, model and
// effort. With no account left it stops with the reset times (stopped: true). run(session, earlier): earlier
// counts the accounts that reached their limit in this session. session.reached: the limits every session of
// the command hit; the sessions share it, so a later one leaves those accounts alone until their reset.
async function onAccount(ctx, slug, session, run) {
  const spent = [], details = []
  for (;;) {
    const out = session.reached.filter((entry) => spent.includes(entry) || Date.parse(entry.resetAt) > Date.now())
    const { chosen, reason } = await accountRoute(ctx, session, session.catalog, out)
    // Only a command with --provider or --model may start past a limit, and not again once a session of it hit one.
    if (!chosen && (session.reached.length || !session.pinned)) throw Object.assign(cannotRun(slug, session, reason, details), { stopped: true })
    const account = chosen ? chosen.account : session.account
    if (spent.length) process.stderr.write(`비교 ${slug}: 사용량 한도 — ${limitTimes(spent.slice(-1))}까지. 같은 조합을 계정 ${account}로 이어 갑니다.\n`)
    try { return await run({ ...session, account }, spent.length) } catch (error) {
      if (!atLimit(error)) throw error
      const failure = { ...error.failure, tool: session.provider, account: error.failure.account ?? account ?? DEFAULT_ACCOUNT }
      const entry = await recordLimit(ctx.runtime, failure).catch((caught) => { process.stderr.write(`Usage limit not recorded: ${caught.message}\n`) })
      if (!entry) throw error
      spent.push(entry)
      session.reached.push(entry)
      details.push(error.message, ...(error.details ?? []))
    }
  }
}
const attemptLog = (log, earlier) => earlier ? log.replace(/\.log$/, `-${earlier + 1}.log`) : log
const TAKEN_OVER = 'An earlier session of this same request stopped at a usage limit. What it wrote is already in this worktree: check it and go on from there.'
// A scaffold or variant session. The session that takes over goes on in the same worktree.
async function workSession(ctx, slug, execute, session, job) {
  let partial = false
  const result = await onAccount(ctx, slug, session, (current, earlier) => headless(execute, current, { ...job, log: attemptLog(job.log, earlier), ...(earlier ? { prompt: `${job.prompt}\n\n${TAKEN_OVER}` } : {}) })
    .catch((error) => { partial ||= Boolean(error.partial); throw error }))
  return partial ? { ...result, changed: true } : result
}

// One variant worker without a comparison record, publishing or adoption. The coordinator
// takes the branch into its own folder for measurements after the worker releases it.
export async function runTrialWorker(ctx, { trialId, trialLand, deadline }, prompt, { now, env, handoff, ...deps }) {
  const branch = `trial/${trialId}`, slug = `trial-${trialId}`
  if (branch === trialLand) fail('핵심 시험은 반영 브랜치에서 실행할 수 없습니다.')
  const worktree = await canonicalDestination(path.join(worktreeHome(ctx.workspace), slug))
  const tree = { branch, path: worktree }
  const log = path.join(ctx.runtime, 'trials', `${trialId}.log`)
  return controlTransaction(log, async () => {
    const base = (await git(ctx.root, ['rev-list', '--first-parent', '--max-parents=0', `refs/heads/${trialLand}`])).trim()
    const resume = ctx.workspace.git.worktrees.some((entry) => entry.path === worktree && entry.branch === branch)
    const commit = (await git(ctx.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], [1]))?.trim()
    if (resume) await assertVariantBranch(tree)
    if (handoff) {
      if (!commit || commit === base) fail('핵심을 먼저 커밋해야 합니다.')
      if (resume) await git(ctx.root, ['worktree', 'remove', worktree])
      return { ok: true, branch, commit }
    }
    if (commit && commit !== base) fail('이미 커밋한 핵심이 있습니다. vibe yammy run-trial --handoff 후 대화 작업 폴더에서 측정하세요.')
    if (resume) {
      prompt += '\nA previous attempt stopped. Continue from the existing files.'
    }
    const session = await sessionOptions(ctx, { slug }, { env, kind: 'code' }, deps, { stored: false })
    session.timeoutMs = Math.min(session.timeoutMs, Date.parse(deadline) - now())
    if (session.timeoutMs <= 0) fail('핵심 시험 시간이 끝났습니다.')
    if (!resume) {
      await git(ctx.root, ['worktree', 'add', '-b', branch, worktree, base])
    }
    const result = await workSession(ctx, slug, deps.execute ?? executeAgentAdapter, session,
      { role: 'variant', trial: true, tree, prompt, log, subject: branch })
    return { ok: result.outcome === 'completed' && result.commit !== base, branch, worktree, ...result }
  })
}

// One headless session in a worktree. The transcript and the full prompt it got go to runtime files
// (results name their paths, never their content); the host commits, so the session needs no Git permission.
async function headless(execute, session, { role, tree, prompt, log, subject, partial = false, commitBlocked = true, trial = false }) {
  await assertVariantBranch(tree)
  const cwd = tree.path
  const started = Date.now()
  const measurementRun = session.measurementRuntime ? usageRun(true, session.measurementRuntime) : null
  const job = { schemaVersion: 1, role, ...(trial ? { trial } : {}), workspace: cwd, ...(session.account ? { account: session.account } : {}), prompt, timeoutMs: session.timeoutMs, allowTools: session.allowTools, permissionMode: session.permissionMode, headlessMcp: session.headlessMcp, ...(measurementRun ? { usageMeasurement: measurementRun } : {}) }
  await mkdir(path.dirname(log), { recursive: true })
  const promptPath = log.replace(/\.log$/, '.prompt.md')
  const { usageMeasurement, ...promptJob } = job
  await writeFile(promptPath, await agentPrompt(promptJob).catch(() => prompt), { mode: 0o600 })
  await chmod(promptPath, 0o600)
  const file = await open(log, 'w', 0o600)
  let result, measurement, failure
  try { result = await execute({ provider: session.provider, model: session.model, effort: session.effort ?? null, job, log: (text) => { try { writeSync(file.fd, text) } catch {} }, flags: session.flags }) } catch (error) {
    failure = Object.assign(new SkillPackageError(error.message, [...(error.details ?? []).map((detail) => String(detail).slice(-2000)), `log: ${log}`]), error.failure ? { failure: error.failure } : {})
  } finally {
    await file.close()
    if (measurementRun) {
      try { measurement = await finishUsageRun(measurementRun, 1) }
      catch (error) { measurement = { status: 'unavailable', error: error.message }; process.stderr.write(`Usage measurement unavailable: ${error.message}\n`) }
    }
  }
  if (failure) {
    // What a variant session wrote before it died is committed: the next run, here or on another device, goes on from it.
    if (partial && await commitPending(tree, `${subject}: interrupted, partial work`).catch(() => false)) {
      failure.partial = true
      failure.details.push(`partial work committed: ${(await git(cwd, ['rev-parse', '--short', 'HEAD'])).trim()}`)
    }
    if (measurement) { failure.measurement = measurement; failure.details.push(measurement.chatSummary) }
    throw failure
  }
  const changed = (commitBlocked || result.outcome === 'completed') &&
    await commitPending(tree, `${subject}: ${result.summary.split('\n')[0].slice(0, 72)}`)
  const commit = (await git(cwd, ['rev-parse', 'HEAD'])).trim()
  return { at: new Date().toISOString(), ...givenRoute(session), outcome: result.outcome, summary: result.summary, view: result.view, path: result.path ?? '',
    commit, changed, ms: Date.now() - started, usage: compactUsage(result.usage), log, promptPath, ...(measurement ? { measurement } : {}) }
}

const fields = (text) => text.split('\0').filter(Boolean)
const literal = (file) => `:(literal)${file}`
// Where the scaffold's lines sit in its version of a file, from -U0 hunk headers: "7", "4-5", or "after 9"
// where it removed lines. A binary file has none.
async function scaffoldLines(root, record, file) {
  const patch = await git(root, ['diff-tree', '-p', '-U0', '--no-renames', record.origin, record.scaffold, '--', literal(file)])
  return [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map(([, start, count = '1']) => {
    const from = Number(start), size = Number(count)
    return size === 0 ? `after ${from}` : size === 1 ? `${from}` : `${from}-${from + size - 1}`
  })
}
// What the scaffold commit added and which existing files it modified or deleted. A variant may edit a
// modified text file (editable: where the scaffold's lines are) but not those lines; every other scaffold
// path is read-only. Keep removes exactly the scaffold's lines and files.
async function scaffoldFiles(root, record) {
  const added = [], modified = [], edited = [], editable = {}
  if (record.scaffold) {
    const status = fields(await git(root, ['diff', '--name-status', '-z', '--no-renames', record.origin, record.scaffold]))
    for (let index = 0; index < status.length; index += 2) {
      const code = status[index], file = status[index + 1]
      ;(code === 'A' ? added : modified).push(file)
      if (code === 'M') edited.push(file)
      const lines = code === 'M' ? await scaffoldLines(root, record, file) : []
      if (lines.length) editable[file] = lines
    }
  }
  return { all: [...added, ...modified].sort(), added, modified, edited, editable }
}
// A scaffold that edited existing UI files may have edited the target screen itself, which the variants
// redesign: start names them for the coordinator to look at.
const UI_FILE = /\.(?:html|css|scss|jsx|tsx|vue|svelte|astro)$/i, UI_DIRS = new Set(['components', 'pages', 'app', 'routes', 'views'])
export function scaffoldWarnings(modified) {
  const ui = modified.filter((file) => UI_FILE.test(file) || file.toLowerCase().split('/').slice(0, -1).some((dir) => UI_DIRS.has(dir)))
  return ui.length ? [`scaffold modified likely UI files: ${ui.join(', ')} — redo the scaffold if it edited the target screen itself`] : []
}
// Paths whose net content differs between two commits.
const netChanges = async (cwd, from, to) => fields(await git(cwd, ['diff', '--name-only', '-z', '--no-renames', from, to]))

// Records created before comparison priorities had independent parallel sessions.
const priority = record => ({ ...(record.prep?.design ? { design: record.prep.design } : {}), mode: record.mode ?? 'speed', ...(record.context ? { context: record.context } : {}) })

export async function abStart(options = {}, injected = {}) {
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, copy: copyTree, ...injected }
  const ctx = await context(options), slug = slugOf(options)
  if (await exists(recordFile(ctx, slug))) fail(`비교 ${slug}가 이미 있습니다. vibe ab status ${slug} 또는 stop --remove 후 다시 시작하세요.`)
  const mode = options.mode ?? ctx.mode
  if (!SETTINGS['ab-mode'].accepts(mode)) fail(`--mode는 ${SETTINGS['ab-mode'].values} 중 하나입니다.`)
  const count = Number(options.variants ?? 2)
  if (!Number.isInteger(count) || count < 2 || count > NAMES.length) fail(`variants는 2~${NAMES.length}입니다.`)
  if ((await git(ctx.root, ['status', '--porcelain'])).trim()) fail('미커밋 변경이 있습니다. 변형은 커밋된 기준에서 시작합니다 — 사용자 변경을 먼저 정리하세요.')
  const copies = relative(options.copy, '--copy'), reuse = await ignoredDirs(ctx.root, relative(options.reuse, '--reuse'))
  if (options.scaffold && options.scaffoldPrompt) fail('--scaffold(있는 커밋)와 --scaffold-prompt(새로 만들기) 중 하나만 줍니다.')
  const origin = (await git(ctx.root, ['rev-parse', '--verify', `${options.base ?? 'HEAD'}^{commit}`])).trim()
  let scaffold = options.scaffold ? (await git(ctx.root, ['rev-parse', '--verify', `${options.scaffold}^{commit}`])).trim() : null
  if (scaffold && (scaffold === origin || (await git(ctx.root, ['merge-base', '--is-ancestor', origin, scaffold], [1])) === null)) fail(`scaffold ${options.scaffold}는 기준(${options.base ?? 'HEAD'}) 위의 커밋이어야 합니다. --base로 그 기준을 주세요.`)
  if (options.difficulty !== undefined) startOf('variant', options.difficulty)
  knownEffort(options)
  if (options.effort !== undefined && !options.scaffoldPrompt) fail('--effort는 세션을 시작하는 --scaffold-prompt와 함께 주거나 첫 vibe ab run에 지정합니다.')
  const port = basePort(options.basePort)
  if (await remoteRecord(ctx, slug)) fail(`원격 ${ctx.remote}에 비교 ${slug}가 이미 있습니다. vibe ab resume ${slug}로 받아 이어 가세요(새로 하려면 받은 뒤 stop --remove).`)
  // Read now: the coordinator's temporary files may be gone before the variants run.
  const shared = options.sharedFile ? await readFile(path.resolve(options.sharedFile), 'utf8') : ''
  const brief = options.scaffoldPrompt ? await readFile(path.resolve(options.scaffoldPrompt), 'utf8') : null
  // prep: what resume needs to set the variants up again on another device.
  const record = { schemaVersion: 1, slug, base: origin, mode, ...(options.context?.length ? { context: [...new Set(options.context)] } : {}), createdAt: new Date().toISOString(), variants: {}, ...(shared.trim() ? { shared } : {}),
    prep: { ...(options.setup ? { setup: options.setup } : {}), ...(reuse.length ? { reuse } : {}), ...(copies.length ? { copy: copies } : {}), basePort: port } }
  if (options.design !== undefined) {
    record.prep.design = designRoles(options.design, NAMES.slice(0, count), options.kind)
    if (!brief && (namesTool(options) || options.model)) record.prep.designPin = { provider: options.provider, model: options.model }
  }
  // Without a scaffold session, defer routing to the first variant. The remote copy carries prep across devices.
  const session = brief ? await sessionOptions(ctx, record, options, deps, { stored: false }) : null
  if (!brief && options.difficulty !== undefined) record.difficulty = options.difficulty
  if (!brief && options.prefer !== undefined) {
    preferencesOf(options)
    record.prep.prefer = options.prefer
  }
  if (!brief && options.kind !== undefined) record.prep.kind = workKindOf(options)
  const prep = { setup: options.setup, timeoutMs: options.timeoutMs, copy: deps.copy }
  await commonContext(ctx.root, record)
  await holdTopics(ctx.runtime, [slug], options.env)
  // start owns the record until it returns; its writes still take the lock so none interleaves with another command's.
  const store = () => locked(ctx, slug, () => save(ctx, record))
  for (const name of ['feedback.json', 'hub.json']) await rm(fileOf(ctx, slug, name), { force: true })
  if (brief) {
    // One session makes the screen render from fixtures on ab/<slug>/base; every variant starts from its commit.
    const tree = record.scaffoldTree = await addTree(ctx, slug, BASE, origin, copies)
    await store()
    const prepared = depsReport({ [BASE]: await prepare(ctx, slug, prep, { name: BASE, path: tree.path }, await reuseBlockers(ctx.root, reuse, origin)) })
    if (!prepared.ok) return sent(ctx, slug, { schemaVersion: 1, ok: false, slug, origin, ...prepared.report })
    const prompt = [shared.trim() && `Comparison context (the variants build this; you build only the scaffold):\n${shared.trim()}`, brief].filter(Boolean).join('\n\n')
    const run = record.scaffoldRun = await workSession(ctx, slug, deps.execute, session, { role: 'scaffold', tree, prompt, log: fileOf(ctx, slug, `${BASE}-run.log`), subject: `ab ${slug}/${BASE}: scaffold` })
    if (run.outcome !== 'completed' || !run.changed) {
      await store()
      return sent(ctx, slug, { schemaVersion: 1, ok: false, slug, origin, error: 'scaffold가 완료되지 않았거나 변경이 없어 변형을 만들지 않았습니다. 확인 후 stop --remove.', scaffoldRun: run })
    }
    scaffold = run.commit
    await git(ctx.root, ['worktree', 'remove', tree.path])
    record.scaffoldTree = { branch: tree.branch }
  }
  if (scaffold) Object.assign(record, { base: scaffold, origin, scaffold })
  let installed
  try {
    for (const name of NAMES.slice(0, count)) {
      // At work in it from the record's first word of it (working).
      record.variants[name] = { ...await addVariant(ctx, record, name, record.base, copies, port), working: [process.pid] }
      await store()
    }
    // Dependencies go into every worktree at once; a failure keeps the worktrees for a retry.
    const blockers = await reuseBlockers(ctx.root, reuse, record.base)
    installed = depsReport(Object.fromEntries(await Promise.all(Object.entries(record.variants).map(async ([name, variant]) => [name, await prepare(ctx, slug, prep, { name, ...variant }, blockers)]))))
  } finally { await leave(ctx, slug, Object.keys(record.variants)) }
  const run = record.scaffoldRun
  const files = await scaffoldFiles(ctx.root, record), warnings = scaffoldWarnings(files.modified)
  return sent(ctx, slug, { schemaVersion: 1, ok: installed.ok, slug, ...priority(record), base: record.base, ...(scaffold ? { origin, scaffold, scaffoldFiles: { added: files.added, modified: files.modified } } : {}),
    ...(warnings.length ? { scaffoldWarnings: warnings } : {}),
    ...(run ? { scaffoldRun: { ...givenRoute(run), summary: run.summary, view: run.view, path: run.path, ms: run.ms, usage: run.usage, log: run.log, promptPath: run.promptPath, ...(run.measurement ? { measurement: run.measurement } : {}) } } : {}),
    variants: Object.entries(record.variants).map(([name, variant]) => ({ variant: name, branch: variant.branch, path: variant.path, port: variant.port, url: urlOf(variant) })), ...installed.report })
}

// The scaffold rule: read-only paths, editable files with where the scaffold's lines are (not their
// content), the scaffold session's notes and its data states.
function scaffoldRule(record, files) {
  if (!files.all.length) return ''
  const editable = Object.entries(files.editable), readOnly = files.all.filter((file) => !files.editable[file])
  return ['Shared mock scaffold: keeping a variant removes exactly its lines and files.', readOnly.length && `Read-only: ${readOnly.join(', ')}.`,
    editable.length && `You may edit ${editable.map(([file]) => file).join(', ')} except the scaffold's lines and the lines right around them (${editable.map(([file, lines]) => `${file}: ${lines.join(', ')}`).join('; ')}).`,
    record.scaffoldRun?.summary && `Scaffold notes: ${record.scaffoldRun.summary.trim()}`,
    'If it offers data states (e.g. ?mock=empty), design them too and name them in view. If you need different data, say so in summary.'].filter(Boolean).join(' ')
}

// [scaffold rule][shared text] then [variant line][approach][follow-up]: everything before the variant
// line is the same for every variant (one cacheable prefix), and a follow-up repeats the first run's
// prompt before what is new, so a fresh session knows the goal and the approach it continues.
function variantPrompt(record, name, files, { approach, followUp, note, context, instructions }) {
  const variant = record.variants[name], last = variant.runs.at(-1)
  return [scaffoldRule(record, files),
    record.shared?.trim(), context,
    record.mode === 'tokens' && 'Build only what is needed to compare the requested behavior. Preserve the checks. Skip unrelated polish and abstractions.',
    `Variant ${name} of ${record.slug}. $PORT for this variant: ${variant.port}.`, instructions, approach,
    ...(followUp === undefined ? [] : [last && `Your last run's summary: ${last.summary}`, note && `The person's note on this variant: ${note}`,
      `Your branch already contains this work; change only what is asked.\n\nFollow-up request:\n${followUp}`])].filter(Boolean).join('\n\n')
}

function originalFinish(name, selected, design) {
  return { ok: true, variant: name, commit: selected, design, summary: 'Astra 마감 불가. 선택한 원안을 유지합니다.' }
}

// Account takeovers can continue with the pending edits in place. If the pass ends incomplete,
// stash those edits while the variant is still marked busy so its draft remains the branch tip.
async function finishWork(variant, name, session, subject, run) {
  let failure
  const result = await run().catch(error => { failure = error })
  if (result?.outcome === 'completed') return result
  await assertVariantBranch(variant)
  if ((await git(variant.path, ['rev-parse', 'HEAD'])).trim() !== session.selected) fail('마감 중 시안 커밋이 바뀌었습니다. 다시 확인하세요.')
  const partialStash = await dirty(variant) ? `${subject}: unfinished design pass` : null
  if (partialStash) await git(variant.path, ['stash', 'push', '--include-untracked', '--message', partialStash])
  if (failure && !failure.stopped && !atLimit(failure)) {
    if (partialStash) failure.details?.push(`git stash: ${partialStash}`)
    throw failure
  }
  const design = { ...session.design, fallback: failure?.message ?? result.summary }
  return { ...originalFinish(name, session.selected, design), ...givenRoute(session), ...(partialStash ? { partialStash } : {}) }
}

// One variant session: a first run with its approach or a follow-up on the same branch. The result is
// saved under the record lock as soon as the session ends.
async function runVariant(ctx, record, name, session, deps, { approach, followUp, context, outgoing = [], incoming = [] }) {
  const slug = record.slug, variant = record.variants[name], finishing = session.design?.role === 'finish'
  // Only a hub note written after the last run is news to the session.
  const hubNote = followUp === undefined || finishing ? null : (await readFeedback(fileOf(ctx, slug, 'feedback.json'))).notes[name]
  const note = hubNote && Date.parse(hubNote.at) > Date.parse(variant.runs.at(-1).at) ? hubNote.note : null
  const files = await scaffoldFiles(ctx.root, record)
  const run = await busy(ctx, record, [name], async () => {
    if (finishing) {
      await checkClean([[name, variant]])
      if ((await git(variant.path, ['rev-parse', 'HEAD'])).trim() !== session.selected) fail('마감 전에 시안이 바뀌었습니다. 다시 확인하세요.')
    }
    const transfers = incoming.length ? await receiveFiles(ctx.root, record, name, incoming) : []
    const instructions = fileInstructions(outgoing, transfers)
    // Follow-ups rely on the current worktree, never on stale excerpts or a second copy.
    const brief = variantPrompt(record, name, files, { approach: approach ?? variant.approach, followUp, note,
      context: variant.runs.length ? '' : context, instructions })
    const prompt = session.design ? [brief, designPrompt(session.design.role)].join('\n\n') : brief
    const subject = `ab ${slug}/${name}`
    const execute = () => workSession(ctx, slug, deps.execute, session, { role: 'variant', tree: variant, prompt,
      log: fileOf(ctx, slug, `${name}-run-${variant.runs.length + 1}.log`), subject, partial: !finishing, commitBlocked: !finishing })
    const result = finishing ? await finishWork(variant, name, session, subject, execute) : await execute()
    return transfers.length ? { ...result, transfers } : result
  })
  if (finishing && run.design?.fallback) return run
  if (session.design) run.design = session.design
  if (followUp !== undefined) run.followUp = true
  const live = await update(ctx, slug, (current) => { current.variants[name].runs.push(run); if (approach !== undefined) current.variants[name].approach = approach })
  // A scaffold-line edit or copy is caught here, before the person compares: keep could not take the scaffold out cleanly.
  const kept = record.scaffold ? await withoutScaffold(ctx, record, run.commit, files) : {}
  const touched = kept.conflicts ?? [], residue = kept.residue ?? []
  return { ok: run.outcome === 'completed' && !touched.length && !residue.length, variant: name, url: urlOf(live.variants[name]), ...run,
    ...(touched.length ? { scaffoldTouched: touched } : {}), ...(residue.length ? { scaffoldResidue: residue } : {}) }
}

export async function abRun(options = {}, injected = {}) {
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, ...injected }
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  if (options.all) return runAll(ctx, record, options, deps)
  if (options.share) fail('--share는 --all과 함께 사용합니다.')
  if (options.promptDir) fail('--prompt-dir는 --all과 함께 씁니다.')
  if (!options.variant) fail('--variant가 필요합니다(모든 변형을 한 번에: --all --prompt-dir <dir>).')
  const [name] = runnable(record, options), variant = record.variants[name]
  if (Boolean(options.promptFile) === Boolean(options.followUpFile)) fail('--prompt-file(이 변형의 접근) 또는 --follow-up-file(이어 고칠 요청) 중 하나가 필요합니다.')
  if (options.followUpFile && !variant.runs.length) fail(`변형 ${name}은 아직 실행되지 않았습니다. 먼저 --prompt-file로 실행하세요.`)
  const approach = options.promptFile ? await readFile(path.resolve(options.promptFile), 'utf8') : undefined
  const followUp = options.followUpFile ? await readFile(path.resolve(options.followUpFile), 'utf8') : undefined
  const forVariant = await variantSessions(ctx, record, options, deps)
  const session = await forVariant(name)
  const excerpt = variant.runs.length ? '' : await commonContext(ctx.root, record)
  const result = await runVariant(ctx, record, name, session, deps, { approach, followUp, context: excerpt }).catch(async (error) => { throw await unsent(ctx, slug, error) })
  return sent(ctx, slug, { schemaVersion: 1, slug, ...priority(record), ...result })
}

// --all: only recipients wait for their own producers. One process means a background launch wakes
// the coordinator once instead of once per variant. One failed session does not stop or drop the others.
async function runAll(ctx, record, options, deps) {
  if (options.variant || options.promptFile || options.followUpFile) fail('--all은 --prompt-dir의 <v>.md로만 실행합니다(--variant·--prompt-file·--follow-up-file 없이).')
  if (!options.promptDir) fail('--all에는 --prompt-dir <dir>가 필요합니다(변형마다 <v>.md).')
  const names = runnable(record, options)
  const found = await Promise.all(names.map(async (name) => [name, await readFile(path.resolve(options.promptDir, `${name}.md`), 'utf8').catch(() => null)]))
  const approaches = found.filter(([, text]) => text !== null), skipped = Object.keys(record.variants).filter((name) => !approaches.some(([id]) => id === name))
  if (!approaches.length) fail(`${options.promptDir}에 변형 프롬프트가 없습니다: ${names.map((name) => `${name}.md`).join(', ')}`)
  const prompts = new Map(approaches)
  const shares = await planShares(ctx.root, record, prompts, options.share)
  const context = approaches.some(([name]) => !record.variants[name].runs.length) ? await commonContext(ctx.root, record) : ''
  const forVariant = await variantSessions(ctx, record, options, deps)
  // The residue marks once, before the parallel runs that all check against them.
  if (record.scaffold) await scaffoldMarks(ctx, record, await scaffoldFiles(ctx.root, record))
  const jobs = new Map()
  async function build(name) {
    const outgoing = shares.filter(edge => edge.from === name)
    const incoming = await Promise.all(shares.filter(edge => edge.to === name).map(async edge => ({ ...edge, result: await start(edge.from) })))
    let session
    try {
      session = await forVariant(name)
      return await runVariant(ctx, record, name, session, deps, { approach: prompts.get(name), context, incoming, outgoing })
    } catch (error) {
      return { ok: false, variant: name, ...(session ? givenRoute(session) : {}), ...(session?.design ? { design: session.design } : {}),
        error: error.message, ...(error.details?.length ? { details: error.details } : {}) }
    }
  }
  function start(name) {
    if (!jobs.has(name)) jobs.set(name, build(name))
    return jobs.get(name)
  }
  const variants = await Promise.all([...prompts.keys()].map(start))
  return sent(ctx, record.slug, { schemaVersion: 1, ok: variants.every((entry) => entry.ok), slug: record.slug, ...priority(record), variants, skipped })
}

// Ready means the screen answers: after the port listens, one GET of the variant's view path. A 5xx
// or no answer is not ready; 3xx/4xx is (sign-in redirects are normal) and its status is reported.
export async function probeView(url, timeoutMs) {
  const started = Date.now()
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    await response.body?.cancel().catch(() => {})
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
    return { ok: response.status < 500, status: response.status, ms: Date.now() - started, ...(location ? { location } : {}) }
  } catch (error) {
    return { ok: false, error: error.name === 'TimeoutError' ? 'timeout' : String(error.cause?.code ?? error.message), ms: Date.now() - started }
  }
}

async function readiness(variant, deadline, probe) {
  let up = false
  while (!up && Date.now() < deadline && processAlive(variant.server?.pid)) {
    up = await listening(variant.port)
    if (!up) await sleep(500)
  }
  if (!up) return null
  // Some hosts map localhost only to IPv4 even when the dev server binds only ::1.
  // Prefer localhost, then publish the actual reachable loopback in every preview URL.
  delete variant.server.host
  const answer = await probe(urlOf(variant), Math.max(5000, deadline - Date.now()))
  if (!answer?.error) return answer
  for (const host of LOOPBACKS) {
    if (!(await connects(variant.port, host))) continue
    variant.server.host = host
    const alternate = await probe(urlOf(variant), Math.max(5000, deadline - Date.now()))
    if (!alternate?.error) return alternate
  }
  delete variant.server.host
  return answer
}

// The hub is detached like the dev servers and reports its own free port. Its URL uses localhost,
// which the variants also prefer for same-site cookies. The start decision
// is made under the record lock, so two concurrent serves share one hub.
async function ensureHub(ctx, slug) {
  const ready = fileOf(ctx, slug, 'hub.json')
  const hub = await locked(ctx, slug, async () => {
    const live = await load(ctx, slug)
    if (live.hub?.pid && processAlive(live.hub.pid)) return live.hub
    const log = fileOf(ctx, slug, 'hub.log')
    await mkdir(path.dirname(log), { recursive: true })
    await rm(ready, { force: true })
    const file = await open(log, 'a', 0o600)
    const child = spawn(process.execPath, [HUB, recordFile(ctx, slug), fileOf(ctx, slug, 'feedback.json'), ready, ctx.root], { detached: process.platform !== 'win32', stdio: ['ignore', file.fd, file.fd] })
    child.unref()
    await file.close()
    live.hub = { pid: child.pid, log, startedAt: new Date().toISOString() }
    await save(ctx, live)
    return live.hub
  })
  if (hub.url) return hub
  for (const until = Date.now() + 5000; Date.now() < until && processAlive(hub.pid); await sleep(100)) {
    const port = await readFile(ready, 'utf8').then((text) => { const value = JSON.parse(text); return value.pid === hub.pid ? value.port : null }, () => null)
    if (port) return (await update(ctx, slug, (live) => { if (live.hub?.pid === hub.pid) live.hub = { ...live.hub, port, url: `http://localhost:${port}` } })).hub
  }
  stopProcess(hub.pid)
  await update(ctx, slug, (live) => { if (live.hub?.pid === hub.pid) live.hub = null })
  return null
}

export async function abServe(options = {}, injected = {}) {
  const deps = { probe: probeView, spawnServer: spawn, ...injected }
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  if (!options.command) fail('--command가 필요합니다(개발 서버 명령, 포트는 $PORT).')
  const names = runnable(record, options)
  // What ends a comparison stops the servers its record names. One that is starting is not among them yet.
  return working(ctx, record, names, () => serveVariants(ctx, record, names, options, deps))
}
async function serveVariants(ctx, record, names, options, deps) {
  const { slug } = record, readyMs = Number(options.readyTimeoutMs ?? 120000)
  const changed = {}
  try {
    for (const name of names) {
      const variant = record.variants[name]
      // A live server of the same command keeps serving (hot reload shows a rerun); --restart replaces it.
      if (!options.restart && variant.server?.command === options.command && processAlive(variant.server.pid)) continue
      if (stopServer(variant)) for (const until = Date.now() + 5000; Date.now() < until && !(await portFree(variant.port));) await sleep(200)
      changed[name] = null
      if (!(await portFree(variant.port))) fail(`포트 ${variant.port}를 다른 프로세스가 쓰고 있습니다 (변형 ${name}).`)
      const log = fileOf(ctx, slug, `${name}-server.log`)
      await mkdir(path.dirname(log), { recursive: true })
      const file = await open(log, 'a', 0o600)
      try {
        const child = await deps.spawnServer(options.command, { cwd: variant.path, shell: true, detached: process.platform !== 'win32',
          env: { ...process.env, PORT: String(variant.port), GUSTA_AB_VARIANT: name }, stdio: ['ignore', file.fd, file.fd] })
        child.unref()
        changed[name] = variant.server = { pid: child.pid, command: options.command, log, startedAt: new Date().toISOString() }
      } finally { await file.close() }
    }
  } finally {
    // Merge into the live record: a variant run may have finished while servers started.
    if (Object.keys(changed).length) await update(ctx, slug, (live) => { for (const [name, server] of Object.entries(changed)) live.variants[name].server = server })
  }
  const live = await load(ctx, slug), deadline = Date.now() + readyMs
  const results = await Promise.all(names.map(async (name) => {
    const variant = live.variants[name], answer = await readiness(variant, deadline, deps.probe)
    const ready = Boolean(answer?.ok), { ok, ...http } = answer ?? {}
    const preview = ready ? await previewFields({ root: ctx.main, kind: 'variant', name: previewName(slug, name), port: variant.port, stop: { pid: variant.server.pid } }, { env: options.env }) : {}
    const exited = !ready && !processAlive(variant.server?.pid)
    // The screens are served locally either way, so an undelivered report does not fail the command.
    if (!ready) await tellNotReady(ctx, slug, name, { exited, status: http.status }, readyMs, options.env).catch(() => {})
    const tail = ready ? [] : tailOf(await readFile(variant.server?.log ?? '', 'utf8').catch(() => ''))
    return { variant: name, url: urlOf(variant), ...preview, ready, ...(Object.hasOwn(changed, name) ? {} : { kept: true }), ...(answer ? { http } : {}), view: variant.runs.at(-1)?.view ?? null,
      ...(ready ? {} : { exited, tail, log: variant.server?.log ?? null }) }
  }))
  await update(ctx, slug, (current) => {
    for (const name of names) {
      const server = current.variants[name].server, checked = live.variants[name].server
      if (server?.pid !== checked?.pid) continue
      if (checked?.host) server.host = checked.host
      else if (server) delete server.host
    }
  })
  const hub = await ensureHub(ctx, slug)
  return { schemaVersion: 1, ok: Boolean(hub) && results.every((entry) => entry.ready), slug, hub: hub?.url ?? null, ...(hub ? {} : { hubLog: fileOf(ctx, slug, 'hub.log') }), variants: results }
}

// Variants run one after another and alternate per repetition (a b a b ...), so drift in the
// machine's load is spread across them instead of favouring whichever ran first.
export async function abExec(options = {}) {
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  if (!options.command) fail('--command가 필요합니다(측정·검사 명령).')
  const names = runnable(record, options), repeat = Number(options.repeat ?? 1), timeoutMs = Number(options.timeoutMs ?? 1800000)
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) fail('repeat는 1~20입니다.')
  const runs = Object.fromEntries(names.map((name) => [name, []]))
  await working(ctx, record, names, async () => {
    for (let round = 0; round < repeat; round++) {
      for (const name of names) {
        const variant = record.variants[name]
        runs[name].push(await shell(options.command, variant.path, { PORT: String(variant.port), GUSTA_AB_VARIANT: name }, path.join(ctx.runtime, 'ab', slug, `${name}-exec-${round + 1}.log`), timeoutMs))
      }
    }
  })
  const variants = names.map((name) => {
    const times = runs[name].map((entry) => entry.ms).sort((a, b) => a - b)
    const last = runs[name].at(-1)
    return { variant: name, exitCodes: runs[name].map((entry) => entry.exitCode), minMs: times[0], medianMs: times[Math.floor((times.length - 1) / 2)], maxMs: times.at(-1), tail: last.tail, log: last.log }
  })
  // The hub shows the latest measurement under each frame: numbers and the last output line, never the log.
  const at = new Date().toISOString()
  await update(ctx, slug, (live) => { for (const entry of variants) if (live.variants[entry.variant]) live.variants[entry.variant].exec = { at, command: options.command, repeat,
    medianMs: entry.medianMs, minMs: entry.minMs, exitCodes: entry.exitCodes, last: String(entry.tail.at(-1) ?? '').slice(0, 300) } })
  return sent(ctx, slug, { schemaVersion: 1, ok: variants.every((entry) => entry.exitCodes.every((code) => code === 0)), slug, command: options.command, repeat, variants })
}

// bench: one task, the same prompt, run on every variant in turn; the order rotates each round so no
// variant always meets a cold prompt cache first. A run starts from the variant's last commit and the
// host puts the worktree back there afterwards: a bench edit is a measurement, never part of the variant.
const spread = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return null
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length
  const sd = Math.sqrt(sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, sorted.length - 1))
  return { median: sorted[Math.floor((sorted.length - 1) / 2)], min: sorted[0], max: sorted.at(-1), ...(sorted.length > 1 && mean > 0 ? { cv: Number((sd / mean).toFixed(2)) } : {}) }
}
const untracked = async (cwd) => new Set(fields(await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])))
async function restore(cwd, commit, before) {
  await git(cwd, ['reset', '-q', '--hard', commit])
  for (const file of await untracked(cwd)) if (!before.has(file)) await rm(path.join(cwd, file), { force: true })
}
async function benchRun(ctx, record, name, session, deps, { task, command, round, timeoutMs, earlier }) {
  const variant = record.variants[name], cwd = variant.path
  await assertVariantBranch(variant)
  const commit = (await git(cwd, ['rev-parse', 'HEAD'])).trim(), before = await untracked(cwd)
  const log = attemptLog(fileOf(ctx, record.slug, `${name}-bench-${round + 1}.log`), earlier), started = Date.now()
  const measurementRun = usageRun(true, dirOf(ctx, record.slug))
  const job = { schemaVersion: 1, role: 'bench', workspace: cwd, ...(session.account ? { account: session.account } : {}), prompt: task, timeoutMs: session.timeoutMs, allowTools: session.allowTools, permissionMode: session.permissionMode, headlessMcp: session.headlessMcp, usageMeasurement: measurementRun }
  const file = await open(log, 'w', 0o600)
  let outcome = 'failed', error, limited = null, passed = null, measurement = null
  try {
    try { outcome = (await deps.execute({ provider: session.provider, model: session.model, effort: session.effort ?? null, job, log: (text) => { try { writeSync(file.fd, text) } catch {} }, flags: session.flags })).outcome }
    catch (caught) { error = String(caught.message).slice(0, 300); if (atLimit(caught)) limited = caught } finally { await file.close() }
    const ms = Date.now() - started
    if (command && !limited) passed = (await shell(command, cwd, { PORT: String(variant.port), GUSTA_AB_VARIANT: name }, log.replace(/\.log$/, '.check.log'), timeoutMs)).exitCode === 0
    // Quiet: one usage line per run would bury the bench result; the numbers come back in it.
    measurement = await finishUsageRun(measurementRun, 1, { report: () => {} }).catch(() => null)
    // Cut short by the account, so it measured nothing: the next account repeats it from the variant's commit.
    if (limited) throw limited
    const value = (key) => measurement?.totals?.[key]?.known ?? null
    return { round: round + 1, outcome, ...(error ? { error } : {}), passed, ms, processedInput: value('processedInput'), output: value('output'), cacheRead: value('cacheRead'), cacheWrite: value('cacheWrite'), log }
  } finally {
    await assertVariantBranch(variant)
    await restore(cwd, commit, before)
  }
}

export async function abBench(options = {}, injected = {}) {
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, ...injected }
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  if (!options.promptFile) fail('--prompt-file이 필요합니다(모든 변형이 같은 작업을 받습니다).')
  const task = await readFile(path.resolve(options.promptFile), 'utf8')
  if (!task.trim()) fail('--prompt-file이 비었습니다.')
  const names = runnable(record, options), repeat = Number(options.repeat ?? 3), timeoutMs = Number(options.timeoutMs ?? 1800000)
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) fail('repeat는 1~20입니다.')
  // The host resets each worktree between runs: uncommitted work there would be lost.
  for (const name of names) if ((await git(record.variants[name].path, ['status', '--porcelain'])).trim()) fail(`변형 ${name}에 커밋되지 않은 변경이 있습니다. 커밋하거나 치운 뒤 다시 실행하세요: ${record.variants[name].path}`)
  const session = await sessionOptions(ctx, record, options, deps)
  const samples = Object.fromEntries(names.map((name) => [name, []]))
  const commits = Object.fromEntries(await Promise.all(names.map(async (name) => [name, (await git(record.variants[name].path, ['rev-parse', 'HEAD'])).trim()])))
  // With no account left a run is a failed sample without a figure; those measured before it stay.
  const sample = (name, round) => onAccount(ctx, slug, session, (current, earlier) => benchRun(ctx, record, name, current, deps, { task, command: options.command, round, timeoutMs, earlier }))
    .catch((error) => { if (!error.stopped) throw error; return { round: round + 1, outcome: 'failed', error: error.message, passed: null, ms: null } })
  await busy(ctx, record, names, async () => {
    for (let round = 0; round < repeat; round++) {
      const shift = round % names.length
      for (const name of [...names.slice(shift), ...names.slice(0, shift)]) samples[name].push(await sample(name, round))
    }
  })
  const variants = names.map((name) => {
    const runs = samples[name], of = (key) => spread(runs.map((run) => run[key]))
    return { variant: name, commit: commits[name], runs: runs.length, completed: runs.filter((run) => run.outcome === 'completed').length,
      passed: options.command ? runs.filter((run) => run.passed).length : null, processedInput: of('processedInput'), output: of('output'), cacheRead: of('cacheRead'), cacheWrite: of('cacheWrite'), ms: of('ms'), samples: runs }
  })
  const first = variants[0], ratio = (entry, key) => entry[key]?.median && first[key]?.median ? Number((entry[key].median / first[key].median).toFixed(2)) : null
  for (const entry of variants.slice(1)) entry.vsFirst = { processedInput: ratio(entry, 'processedInput'), output: ratio(entry, 'output'), ms: ratio(entry, 'ms') }
  const at = new Date().toISOString()
  await update(ctx, slug, (live) => { for (const entry of variants) if (live.variants[entry.variant]) live.variants[entry.variant].bench = { at, prompt: path.resolve(options.promptFile), repeat,
    processedInput: entry.processedInput, ms: entry.ms, completed: entry.completed, passed: entry.passed } })
  return sent(ctx, slug, { schemaVersion: 1, ok: variants.every((entry) => entry.completed === entry.runs && (entry.passed === null || entry.passed === entry.runs)), slug, repeat, command: options.command ?? null, variants,
    ...(session.preference || session.kind ? givenRoute(session) : {}),
    note: 'Medians of provider-reported main-loop tokens per run; vsFirst compares each median with the first variant. cv above about 0.3 means few runs cannot separate small differences.' })
}

async function described(ctx, record) {
  const variants = []
  for (const [name, variant] of Object.entries(record.variants)) {
    const ahead = Number((await git(ctx.root, ['rev-list', '--count', `${record.base}..${variant.branch}`]).catch(() => '0')).trim())
    const serving = Boolean(variant.server?.pid && processAlive(variant.server.pid))
    const commit = record.prep?.design
      ? variant.tip ?? (await git(ctx.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${variant.branch}^{commit}`], [1]))?.trim()
      : undefined
    variants.push({ variant: name, branch: variant.branch, path: variant.path, url: urlOf(variant), serving, commits: ahead,
      ...(record.prep?.design ? { commit, finish: variant.finish, design: variant.runs.at(-1)?.design } : {}),
      ...(variant.runs[0]?.transfers ? { transfers: variant.runs[0].transfers } : {}), last: variant.runs.at(-1) ? { outcome: variant.runs.at(-1).outcome, summary: variant.runs.at(-1).summary, view: variant.runs.at(-1).view } : null })
  }
  return variants
}
export async function abStatus(options = {}) {
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  // The hub's notes and choice are what the person said; a choice is intent, keeping stays `ab keep`.
  const hub = record.hub?.url && processAlive(record.hub.pid) ? record.hub.url : null
  return { schemaVersion: 1, ok: true, slug, ...priority(record), base: record.base, ...(record.scaffold ? { origin: record.origin, scaffold: record.scaffold } : {}), createdAt: record.createdAt, hub, feedback: await readFeedback(fileOf(ctx, slug, 'feedback.json')), variants: await described(ctx, record) }
}

// The remote copy after a step: one publish at a time per comparison (a hub note may land while a run
// ends). A push that fails is reported with the step's result and never undoes the step.
// While a removal holds the comparison (abHold) none goes: it would put back on the remote what the removal just closed there.
async function publish(ctx, slug) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await controlTransaction(`${recordFile(ctx, slug)}.publish`, async () => {
        const record = await readFile(recordFile(ctx, slug), 'utf8').then(JSON.parse).catch(() => null)
        if (!record) return { pushed: false, reason: 'no-record' }
        if (processAlive(record.closing)) return { pushed: false, reason: 'being-closed', next: `vibe ab publish ${slug}` }
        const { state, tree, ...result } = await publishComparison(ctx, { slug, record, feedback: await readFeedback(fileOf(ctx, slug, 'feedback.json')), branches: standing(record).map(([, entry]) => entry.branch) })
        if (result.pushed) await update(ctx, slug, (live) => { live.published = { remote: result.remote, state, tree, at: new Date().toISOString() } })
        return result
      })
    } catch (error) {
      if (attempt >= 30 || !/transaction is busy/.test(error.message)) return { pushed: false, reason: 'push-failed', ...(ctx.remote ? { remote: ctx.remote } : {}), error: error.message, next: `vibe ab publish ${slug}` }
    }
  }
}
const sent = async (ctx, slug, result) => ({ ...result, published: await publish(ctx, slug) })
// A step that threw still stopped: what it left is published and the error says where it is.
async function unsent(ctx, slug, error) {
  const published = await publish(ctx, slug)
  if (Array.isArray(error.details)) error.details.push(`remote copy: ${published.pushed ? `pushed to ${published.remote}` : `not pushed (${published.reason})`}`)
  return error
}
// A command is about to work in the variants `names` of `record` as it read them. Under the record's lock it is kept out
// by a removal that holds the comparison (abHold), and by one that took or moved a worktree since the reading.
function enter(live, record, names) {
  if (processAlive(live.closing)) fail(beingClosed(live.slug))
  const moved = names.filter((name) => live.variants[name]?.path !== record.variants[name].path)
  if (moved.length) fail(`변형 ${moved.join(', ')}의 작업 공간이 그사이 바뀌었습니다. vibe ab status ${live.slug}로 확인한 뒤 다시 실행하세요.`)
}
const beingClosed = (slug) => `비교 ${slug}를 정리하는 중입니다. 끝난 뒤 vibe ab status ${slug}로 남은 변형을 확인하고 다시 실행하세요.`
// Why a comparison is in use by a command of this machine ('' for no reason), with the first tree one works in.
export function atWork(record) {
  const [name] = made(record).find(([, { active, working = [] }]) => [active, ...working].some((pid) => processAlive(pid))) ?? []
  return name ? `${name === BASE ? 'scaffold' : `변형 ${name}`}의 실행이 진행 중입니다.` : ''
}
// While a host session edits a variant's worktree, publish leaves its uncommitted files alone.
async function busy(ctx, record, names, run) {
  const { slug } = record
  await update(ctx, slug, (live) => {
    enter(live, record, names)
    for (const name of names) {
      const variant = live.variants[name]
      if (variant.active && processAlive(variant.active)) fail(`변형 ${name}은 이미 실행 중입니다.`)
      variant.active = process.pid
    }
  })
  try { return await run() } finally {
    await update(ctx, slug, (live) => { for (const name of names) if (live.variants[name]?.active === process.pid) delete live.variants[name].active }).catch(() => {})
  }
}
// A command works in the worktrees of variants: a measurement, the start of their screens, or start and resume, which make
// and set them up. The record names its process meanwhile (`working`), so that vibe prune --comparisons leaves the
// comparison whole. Unlike `busy` it keeps nothing out: a session or another measurement may work beside it.
async function working(ctx, record, names, run) {
  const { slug } = record
  await update(ctx, slug, (live) => {
    enter(live, record, names)
    for (const name of names) live.variants[name].working = [...(live.variants[name].working ?? []).filter((pid) => processAlive(pid)), process.pid]
  })
  try { return await run() } finally { await leave(ctx, slug, names) }
}
// One mark of this process goes from each: the same process may run a second measurement.
async function leave(ctx, slug, names) {
  if (!(await exists(recordFile(ctx, slug)))) return
  await update(ctx, slug, (live) => {
    for (const variant of names.map((name) => live.variants[name]).filter(Boolean)) {
      const pids = (variant.working ?? []).filter((pid) => processAlive(pid)), own = pids.indexOf(process.pid)
      variant.working = pids.filter((_, index) => index !== own)
      if (!variant.working.length) delete variant.working
    }
  }).catch(() => {})
}
// vibe prune --comparisons takes a comparison whole or not at all. It holds one from its last judgement until all of it
// went: taken under the record's lock and only while no command works in the comparison, the hold keeps each one out that
// would start in a variant (enter). → what `run` returns.
export async function abHold(options, run) {
  const ctx = await context(options), slug = slugOf(options)
  await update(ctx, slug, (live) => {
    const reason = processAlive(live.closing) ? beingClosed(slug) : atWork(live)
    if (reason) fail(reason)
    live.closing = process.pid
  })
  try { return await run() } finally {
    // The comparison may be forgotten by now.
    if (await exists(recordFile(ctx, slug))) await update(ctx, slug, (live) => { delete live.closing }).catch(() => {})
  }
}

// publish by hand: after sessions this host did not run (native sub-sessions) or a push that failed.
// Edits left in a variant's worktree are committed first, except where a host session is at work.
// pending false (the hub, after a note or a choice): nothing is committed.
export async function abPublish(options = {}) {
  const ctx = await context(options), slug = slugOf(options)
  const committed = []
  if (options.pending === false) await load(ctx, slug)
  else await locked(ctx, slug, async () => {
    const record = await load(ctx, slug)
    // Hold the record lock through each commit so a session cannot start after the active check.
    if (processAlive(record.closing)) fail(beingClosed(slug))
    for (const [name, variant] of Object.entries(record.variants)) {
      if (variant.active && processAlive(variant.active)) continue
      if (await commitPending(variant, `ab ${slug}/${name}: pending edits`)) committed.push(name)
    }
  })
  const published = await publish(ctx, slug)
  return { schemaVersion: 1, ok: published.pushed, slug, committed, published }
}

// resume: the comparison as the remote has it, on this device. Without a record here it is rebuilt: branches
// at the remote's tips, then a worktree, a free port and dependencies per variant (as start was told, unless
// told again). With one, each side takes what the other has: branches fast-forward, runs, measurements and
// notes merge. Variants edited apart on both devices are named and nothing is changed. Servers and the hub
// belong to a device: serve starts them here.
export async function abResume(options = {}, injected = {}) {
  const deps = { copy: copyTree, ...injected }
  const ctx = await context(options), slug = slugOf(options)
  if (!ctx.remote) fail('원격이 없습니다. 비교는 원격 사본에서 받아 이어 갑니다.')
  const mine = await readFile(recordFile(ctx, slug), 'utf8').then(JSON.parse).catch(() => null)
  // It writes the record back as it read it, so it is at work in all of the comparison from that reading on.
  if (mine) return working(ctx, mine, Object.keys(mine.variants ?? {}), async () => resumeOver(ctx, await load(ctx, slug), options, deps))
  try { return await resumeOver(ctx, null, options, deps) } finally { await leave(ctx, slug, [...NAMES]) }
}
async function resumeOver(ctx, mine, options, deps) {
  const slug = slugOf(options)
  const theirs = await fetchComparison(ctx, slug).catch((error) => fail(`원격 ${ctx.remote}에서 비교 ${slug}를 가져오지 못했습니다.`, [String(error.stderr || error.message).trim().slice(-400)]))
  if (!theirs) {
    fail(!mine ? `원격 ${ctx.remote}에 비교 ${slug}가 없습니다.`
      : mine.published ? `비교 ${slug}는 다른 기기에서 끝났습니다(keep 또는 stop --remove). 이 기기는 vibe ab stop ${slug} --remove로 정리하세요.`
        : `원격 ${ctx.remote}에 비교 ${slug}가 아직 없습니다. vibe ab publish ${slug}로 올리세요.`)
  }
  if (mine && (mine.base !== theirs.record.base || mine.createdAt !== theirs.record.createdAt)) fail(`원격의 비교 ${slug}는 이 기기의 것과 따로 시작한 다른 비교입니다. 한쪽을 stop --remove로 끝내세요.`)
  const record = mine ?? theirs.record
  const plan = [], apart = []
  // A variant either device closed has no branch to take: this device keeps its own state of it. One closed here that
  // the remote has standing at a commit past that closing (keep or stop --remove on another device left it as someone's
  // newer work) is opened again at the remote's tip.
  const reopened = []
  for (const [name, tree] of standing(theirs.record)) {
    const tip = theirs.tips[tree.branch], shut = mine?.variants[name]?.tip
    if (shut && (!tip || tip === shut || await git(ctx.root, ['merge-base', '--is-ancestor', tip, shut]).then(() => true, () => false))) continue
    if (shut) reopened.push(name)
    if (!tip) fail(`원격 ${ctx.remote}에 ${tree.branch}가 없습니다. 올린 기기에서 vibe ab publish ${slug}를 다시 실행하세요.`)
    const local = (await git(ctx.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${tree.branch}^{commit}`], [1]))?.trim() || null
    const within = async (older, newer) => (await git(ctx.root, ['merge-base', '--is-ancestor', older, newer], [1])) !== null
    const move = !local ? 'create' : local === tip || await within(tip, local) ? null : await within(local, tip) ? 'forward' : 'apart'
    if (move === 'apart') apart.push(name)
    plan.push({ name, branch: tree.branch, tip, move, path: (name === BASE ? mine?.scaffoldTree : mine?.variants[name])?.path ?? null })
  }
  if (apart.length) fail(`이 기기와 원격에서 따로 고쳐 갈라진 변형: ${apart.join(', ')}. 한쪽 브랜치를 정리한 뒤 다시 받으세요.`)
  for (const entry of plan) if (entry.move === 'forward' && await dirty(entry)) fail(`변형 ${entry.name}에 커밋되지 않은 변경이 있어 원격의 새 커밋을 받을 수 없습니다. 치우거나 커밋한 뒤 다시 받으세요: ${entry.path}`)
  const copies = relative(options.copy ?? record.prep?.copy, '--copy'), reuse = await ignoredDirs(ctx.root, relative(options.reuse ?? record.prep?.reuse, '--reuse'))
  const port = basePort(options.basePort ?? record.prep?.basePort)
  const resumed = []
  for (const entry of plan) {
    if (entry.move === 'create') await git(ctx.root, ['branch', '--no-track', entry.branch, entry.tip])
    if (entry.move === 'forward') await (entry.path ? git(entry.path, ['merge', '-q', '--ff-only', entry.tip]) : git(ctx.root, ['branch', '-f', entry.branch, entry.tip]))
    if (entry.name === BASE || entry.path) continue
    const free = await freePort(record, port)
    Object.assign(record.variants[entry.name], await addTree(ctx, slug, entry.name, null, copies), { port: free, server: null })
    if (reopened.includes(entry.name)) delete record.variants[entry.name].tip
    resumed.push(entry.name)
  }
  const { closed, local: localWork } = mine ? await takeClosed(ctx, record, theirs.record) : { closed: [], local: [] }
  if (mine) mergeRecord(record, theirs.record)
  if (theirs.record.closed) record.closed ??= theirs.record.closed
  // The combination the remote has was saved first, so it is the comparison's.
  record.route = theirs.record.route ?? record.route
  record.difficulty ??= theirs.record.difficulty
  for (const key of ['prefer', 'kind', 'design', 'designPin']) if (theirs.record.prep?.[key] !== undefined) {
    record.prep ??= {}
    record.prep[key] ??= theirs.record.prep[key]
  }
  const feedback = mine ? mergeFeedback(await readFeedback(fileOf(ctx, slug, 'feedback.json')), theirs.feedback) : theirs.feedback
  record.published = { remote: ctx.remote, state: theirs.state, tree: theirs.tree, at: new Date().toISOString() }
  await locked(ctx, slug, async () => {
    // What works in a variant by now is what the live record says: a command may have begun or ended beside this one.
    const { variants } = mine ? await load(ctx, slug).catch(() => mine) : {}
    for (const [name, variant] of Object.entries(record.variants)) Object.assign(variant, variants ? { active: variants[name]?.active, working: variants[name]?.working } : { working: [process.pid] })
    await save(ctx, record)
  })
  await atomicJSON(fileOf(ctx, slug, 'feedback.json'), feedback)
  const prep = { setup: options.setup ?? record.prep?.setup, timeoutMs: options.timeoutMs, copy: deps.copy }
  const blockers = await reuseBlockers(ctx.root, reuse, record.base)
  const installed = depsReport(Object.fromEntries(await Promise.all(resumed.map(async (name) => [name, await prepare(ctx, slug, prep, { name, ...record.variants[name] }, blockers)]))))
  const missing = []
  for (const file of resumed.length ? copies : []) if (!(await exists(path.join(ctx.root, file)))) missing.push(file)
  const result = { schemaVersion: 1, ok: installed.ok, slug, ...priority(record), base: record.base, ...(record.scaffold ? { origin: record.origin, scaffold: record.scaffold } : {}), resumed, feedback,
    ...(closed.length ? { closed } : {}), ...(localWork.length ? { localWork } : {}),
    variants: await described(ctx, record), ...installed.report, ...(missing.length ? { copyMissing: missing } : {}) }
  // What another device closed is not put back by taking it: this device's record, with the variants it still holds
  // as work of its own, goes up only when it is published by hand.
  if (closed.length || localWork.length) return { ...result, published: { pushed: false, reason: 'closed-elsewhere', remote: ctx.remote, next: `vibe ab publish ${slug}` },
    next: `다른 기기에서 선택이 기록돼 닫힌 비교다.${localWork.length ? ` 이 기기에서 고친 변형(${localWork.join(', ')})은 그대로 두었다.` : ''} 남은 변형은 vibe ab keep ${slug} --variant <이름>으로 마무리한다.` }
  return sent(ctx, slug, { ...result,
    next: `서버와 hub는 기기마다 따로다: vibe ab serve ${slug} --command '<개발 서버>'로 이 기기에서 다시 띄운다.` })
}

// The variants the remote's record closed (abClose on another device) and this device still holds. One that stands
// here at the tip it was closed at holds nothing of this device: its worktree and branch go as abClose removes them,
// and it is closed in this record too. One at any other commit (ahead or behind) or with an uncommitted file stays as it is, and so
// does every one under SETTINGS prune-branches false. Returns { closed, local }: the names taken over and kept.
async function takeClosed(ctx, record, theirs) {
  const closed = [], local = []
  const prune = await readSetting({ root: ctx.root }, 'prune-branches')
  for (const [name, { tip }] of Object.entries(theirs.variants)) {
    const variant = record.variants[name]
    if (!tip || !variant || variant.tip) continue
    const here = (await git(ctx.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${variant.branch}^{commit}`], [1, 128]))?.trim() || null
    const own = here && here !== tip
    const busy = variant.active && processAlive(variant.active)
    if (!prune || own || busy || await dirty(variant) || (variant.path && await assertVariantBranch(variant).then(() => false, () => true))) { local.push(name); continue }
    stopServer(variant)
    if (variant.path) await git(ctx.root, ['worktree', 'remove', variant.path])
    await pruneBranches(ctx, [[name, variant]])
    Object.assign(variant, { path: null, server: null, tip })
    closed.push(name)
  }
  return { closed, local }
}

// Every worktree and branch the comparison made: the variants and the branch its scaffold session
// made (a reused --scaffold ref belongs to the caller and stays). A removed worktree has no path.
export const made = (record) => [...Object.entries(record.variants), ...(record.scaffoldTree ? [[BASE, record.scaffoldTree]] : [])]
const treeOf = (record, name) => name === BASE ? record.scaffoldTree : record.variants[name]
// The commit a published record (with the `tips` that went up beside it) has a branch at: it stands there, or was closed at it.
export const publishedAt = ({ tips, variants, closed }, name, branch) => tips[branch] ?? variants?.[name]?.tip ?? closed?.tips?.[branch]
// A variant a recorded choice closed (abClose) has no branch or worktree any more: only its last tip is in the record.
const standing = (record) => made(record).filter(([, tree]) => !tree.tip)
// Keep or stop --remove ended it: nothing it made stands, and its closed record names the choice (ARCH-38).
const ended = (record) => made(record).length > 0 && !standing(record).length
const dirty = async (tree) => Boolean(tree.path) && (await git(tree.path, ['status', '--porcelain']).catch(() => '')).trim() !== ''
// A dirty variant worktree may hold unfinished work, so removal refuses. The scaffold's worktree is
// left only when its session failed: that throwaway mock work goes with --force.
async function checkClean(trees) {
  const names = []
  for (const [name, tree] of trees) {
    if (tree.path) await assertVariantBranch(tree)
    if (name !== BASE && await dirty(tree)) names.push(name)
  }
  if (names.length) fail(`커밋되지 않은 변경이 있는 변형: ${names.join(', ')}. vibe ab run으로 끝내거나 직접 커밋·정리하세요.`)
}
async function removeWorktrees(ctx, trees) {
  await checkClean(trees)
  let discarded = false
  for (const [name, tree] of trees) {
    if (!tree.path) continue
    const force = name === BASE && await dirty(tree)
    await git(ctx.root, ['worktree', 'remove', ...(force ? ['--force'] : []), tree.path])
    discarded ||= force
  }
  return discarded
}
async function pruneBranches(ctx, trees) {
  for (const [, tree] of trees) await git(ctx.root, ['branch', '-D', tree.branch]).catch(() => {})
}
// Once a variant is kept or the comparison is dropped no variant branch is used again:
// they go by default (spec/SETTINGS.md prune-branches); --prune-branches forces it when that is false.
const pruning = async (ctx, options) => options.pruneBranches || await readSetting({ root: ctx.root }, 'prune-branches')
// After keep or stop --remove: the sibling folders the worktrees lived in go once empty (rmdir removes only
// an empty one), and under the same pruning rule the comparison's runtime folder (logs, feedback, prompts).
// `closed`: the record stays, and with it the feedback its recorded choice names the comparison by.
async function tidy(ctx, slug, trees, prune, closed = false) {
  for (const dir of new Set(trees.filter(([, tree]) => tree.path).map(([, tree]) => path.dirname(tree.path)))) {
    if (await rmdir(dir).then(() => true, () => false)) await rmdir(path.dirname(dir)).catch(() => {})
  }
  if (!prune) return
  for (const name of closed ? await readdir(dirOf(ctx, slug)).catch(() => []) : []) if (name !== 'feedback.json') await rm(fileOf(ctx, slug, name), { recursive: true, force: true })
  if (!closed) await rm(dirOf(ctx, slug), { recursive: true, force: true })
  else await rmdir(dirOf(ctx, slug)).catch(() => {})
}

// The step that ends a comparison settles it (ARCH-38): its choice is recorded (`selected`: the kept variant, none for a
// drop), then everything it made goes, the branches under the pruning rule, here and on the remote where they stand as
// last published (`remote` false leaves the remote branches; one that moved since stays, standing in the record that
// goes up). The record stays as closed, here and published, so the recorded choice keeps naming the comparison and no
// later read turns it back to waiting: the closed record names the source the choice was made on (closed.source), whatever
// runs it holds that never went up before. A choice or a record the remote does not take stays on this machine. A comparison the catalog does not list has no choice to record: its
// record goes as it always did. Returns { discarded, remoteCopy }.
async function settle(ctx, slug, record, { selected, why, prune, remote = true, env }) {
  const trees = made(record)
  const choice = await (await import('./choices.mjs')).settleChoice({ targetRoot: ctx.root, kind: 'showcase', slug, selected, why, env }).catch(() => null)
  const last = await publishedTips(ctx, record), tips = {}
  for (const [, tree] of trees) tips[tree.branch] = (await git(ctx.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${tree.branch}^{commit}`], [1, 128]))?.trim() || tree.tip || record.base
  const discarded = await removeWorktrees(ctx, trees)
  if (prune) await pruneBranches(ctx, trees)
  if (!choice) {
    await rm(recordFile(ctx, slug), { force: true })
    await tidy(ctx, slug, trees, prune)
    return { discarded, remoteCopy: remote ? await dropRemote(ctx, slug, record, { branches: prune }) : null }
  }
  const live = await update(ctx, slug, (live) => {
    if (live.published?.state) live.closed ??= { state: live.published.state, ...(live.published.state === record.published?.state && Object.keys(last).length ? { tips: last } : {}) }
    if (live.closed) live.closed.source = choice.source
    for (const [name, tree] of trees) Object.assign(treeOf(live, name), { path: null, tip: tips[tree.branch] })
  })
  await tidy(ctx, slug, trees, prune, true)
  // A record that never went up is read from this machine, where the choice names it: publishing it now would rename it.
  if (!live.published?.state) return { discarded, remoteCopy: null }
  // Without the removal of branches (prune-branches false, a reference that did not go up) only the closed record goes up.
  if (!prune || !remote) {
    const published = await publish(ctx, slug)
    return { discarded, remoteCopy: published.pushed ? { removed: [] } : { removed: [], reason: published.reason, ...(published.ref ? { ref: published.ref } : {}) } }
  }
  // The record as it stood before this step tells which remote branches this device last published.
  const { state, ...remoteCopy } = await dropRemote(ctx, slug, { ...record, closed: live.closed, published: live.published }, { branches: true, closed: true }) ?? {}
  if (state) await update(ctx, slug, (live) => { live.published = { remote: ctx.remote, state, at: new Date().toISOString() } })
  return { discarded, remoteCopy: remoteCopy.removed ? remoteCopy : null }
}

// A closed record past its retention (src/prune.mjs decides when): it goes here and on the remote. One that still
// holds a variant or a scaffold is no ended comparison and stays. Returns whether it went.
// `remote` false: it went there already (abRelease).
export async function abForget(options = {}) {
  const ctx = await context(options), slug = slugOf(options)
  const record = await readFile(recordFile(ctx, slug), 'utf8').then(JSON.parse).catch(() => null)
  if (!record || !ended(record)) return false
  await rm(recordFile(ctx, slug), { force: true })
  await rm(dirOf(ctx, slug), { recursive: true, force: true })
  if (options.remote !== false) await dropRemote(ctx, slug, record, { branches: true })
  return true
}

// A choice that is there and cannot be read may name a variant to keep. A drop would be recorded over it, and the
// variants would go. So --remove asks before it stops a screen.
async function refuseUnreadable(ctx, slug) {
  await load(ctx, slug)
  const refs = await (await import('./choices.mjs')).unreadableChoice({ targetRoot: ctx.root, kind: 'showcase', slug })
  if (refs.length) fail(`비교 ${slug}의 선택이 있지만 읽지 못했습니다: ${refs.join(', ')}. 화면과 비교는 그대로 두었습니다. 더 새로운 GUSTA가 쓴 선택일 수 있으니 업데이트한 뒤 다시 실행하세요. 손상된 선택이면 사용자 확인 뒤 그 ref를 지우고 다시 실행하세요.`)
}

export async function abStop(options = {}) {
  const ctx = await context(options), slug = slugOf(options)
  if (options.remove) {
    await refuseHeld(ctx.runtime, options.env, 'choice')
    await refuseUnreadable(ctx, slug)
  }
  const record = await update(ctx, slug, stopAll)
  await closePreviews(ctx, record, options)
  const trees = made(record)
  const prune = options.remove && await pruning(ctx, options)
  let discarded = false, remoteCopy = null
  if (options.remove && ended(record)) {
    // Removing a comparison that already ended takes its closed record away, so the name is free again.
    if (prune) await pruneBranches(ctx, trees)
    await rm(recordFile(ctx, slug), { force: true })
    await tidy(ctx, slug, trees, prune)
    remoteCopy = await dropRemote(ctx, slug, record, { branches: prune })
  } else if (options.remove) {
    // A refusal comes before the drop is recorded.
    await checkClean(trees);
    ({ discarded, remoteCopy } = await settle(ctx, slug, record, { selected: [], prune, env: options.env }))
  }
  return { schemaVersion: 1, ok: true, slug, stopped: Object.keys(record.variants), removed: Boolean(options.remove), branches: prune ? [] : trees.map(([, tree]) => tree.branch),
    ...(remoteCopy ? { remoteCopy } : {}), ...(discarded ? { note: '실패한 scaffold 세션이 남긴 미커밋 mock 변경은 버렸습니다.' } : {}) }
}

// git with a private index file, so a tree is built without touching any worktree or the real index.
function indexGit(cwd, index, args, input) {
  const running = execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', GIT_INDEX_FILE: index } })
  running.child.stdin.on('error', () => {})
  running.child.stdin.end(input)
  return running.then((result) => result.stdout)
}
// The scaffold's reverse patch (scaffold to origin) as bytes; plumbing diff-tree ignores the diff UI config
// (noprefix, color) git apply could not read back.
const reversePatch = async (root, record, file) => (await execFileAsync('git', ['-C', root, 'diff-tree', '-r', '-p', '--binary', '--full-index', '--no-renames',
  record.scaffold, record.origin, ...(file ? ['--', literal(file)] : [])], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 })).stdout
// Git output that may be large (whole-file patches).
const gitOut = async (root, args) => (await execFileAsync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })).stdout
// Added and removed lines of a patch, trimmed; a file's ---/+++ header ends at its first hunk.
function patchLines(patch) {
  const sections = new Map()
  let current = null, hunk = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) { current = sections.get(line) ?? { added: [], removed: [] }; sections.set(line, current); hunk = false }
    else if (line.startsWith('@@')) hunk = true
    else if (hunk && line[0] === '+') current.added.push(line.slice(1).trim())
    else if (hunk && line[0] === '-') current.removed.push(line.slice(1).trim())
  }
  return sections
}
// One -U0 diff between two trees, split by file: { file: { added, removed } }. A path git still quotes
// (control characters, quotes, backslashes) is not found by its header and gets a call of its own.
async function linesByFile(root, from, to, names) {
  const sections = patchLines(await gitOut(root, ['-c', 'core.quotePath=false', 'diff-tree', '-r', '-p', '-U0', '--no-renames', from, to]))
  const result = {}
  for (const name of names) {
    result[name] = sections.get(`diff --git a/${name} b/${name}`)
      ?? [...patchLines(await gitOut(root, ['diff-tree', '-p', '-U0', '--no-renames', from, to, '--', literal(name)])).values()][0] ?? { added: [], removed: [] }
  }
  return result
}
// Blank lines, lone braces or brackets and bare tags say nothing about where a line came from.
const TRIVIAL = /^(?:[\s{}()[\];,]*|<\/?[\w.:-]+>)$/
// The lines origin already has somewhere: common code (an import, a return), not scaffold wiring.
async function inOrigin(root, origin, lines) {
  if (!lines.length) return new Set()
  const running = execFileAsync('git', ['-C', root, 'grep', '-h', '-o', '-I', '-F', '-f', '-', origin], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })
  running.child.stdin.on('error', () => {})
  running.child.stdin.end(`${lines.join('\n')}\n`)
  return new Set((await running.then((result) => result.stdout, (error) => error.code === 1 ? '' : Promise.reject(error))).split('\n').map((line) => line.trim()))
}
const stripExt = (text) => text.replace(/\.[^./]+$/, '')
const endsWithPath = (whole, tail) => whole === tail || whole.endsWith(`/${tail}`)
// What marks scaffold wiring, from origin and the scaffold alone:
// - lines: non-trivial lines the scaffold inserted into files origin had (a script tag, an entry import, an
//   alias line), not lines it moved and none origin has elsewhere. Files it added are its own code: their
//   boilerplate (hooks, returns) is everybody's, so they give path marks only.
// - paths: how code names a file it added. Tails of two or more segments, with and without the extension,
//   whose directory part origin lacks (mocks/handlers, never api/client); a */index.* also names its
//   directory. One-segment names (root files, a bare directory) count only inside a string ('./fixtures',
//   '../mocks'). A mark origin could resolve itself (the end of an origin file or directory path) is dropped.
async function computeMarks(root, record, files) {
  const listing = fields(await git(root, ['ls-tree', '-r', '-z', '--name-only', record.origin]))
  const dirExists = (dir) => listing.some((file) => file.startsWith(`${dir}/`) || file.includes(`/${dir}/`))
  const resolvable = (mark) => dirExists(mark) || listing.some((file) => endsWithPath(file, mark) || endsWithPath(stripExt(file), mark))
  const paths = new Map()
  const offer = (mark, quoted) => {
    if (!mark || paths.has(mark) || resolvable(mark) || (!quoted && dirExists(path.posix.dirname(mark)))) return
    paths.set(mark, { text: mark, quoted })
  }
  for (const file of files.added) {
    const parts = file.split('/')
    if (parts.length === 1) for (const mark of [file, stripExt(file)]) offer(mark, true)
    for (let size = 2; size <= parts.length; size++) for (const mark of [parts.slice(-size).join('/'), stripExt(parts.slice(-size).join('/'))]) offer(mark, false)
    if (parts.length > 1 && /^index\.[^./]+$/.test(parts.at(-1))) {
      const dir = parts.slice(0, -1)
      for (let size = 1; size <= dir.length; size++) offer(dir.slice(-size).join('/'), size === 1)
    }
  }
  const sections = await linesByFile(root, record.origin, record.scaffold, files.all)
  const moved = new Set(Object.values(sections).flatMap((entry) => entry.removed))
  const candidates = [...new Set(files.edited.flatMap((file) => sections[file]?.added ?? []).filter((line) => !TRIVIAL.test(line) && !moved.has(line)))]
  const common = await inOrigin(root, record.origin, candidates)
  return { lines: candidates.filter((line) => !common.has(line)), paths: [...paths.values()] }
}
// Marks depend only on origin and the scaffold: computed on first use and kept in the runtime under both SHAs.
async function scaffoldMarks(ctx, record, files) {
  const file = fileOf(ctx, record.slug, `marks-${record.origin.slice(0, 12)}-${record.scaffold.slice(0, 12)}.json`)
  const cached = await readFile(file, 'utf8').then(JSON.parse, () => null)
  if (cached) return cached
  const marks = await computeMarks(ctx.root, record, files)
  await atomicJSON(file, marks)
  return marks
}
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const markPattern = ({ text, quoted }) => new RegExp(quoted ? `(?<=['"\`/])${escaped(text)}(?=['"\`])` : `(?<![\\w-])${escaped(text)}(?![\\w-])`)
// Scaffold residue in a kept tree: lines it adds over origin that repeat a scaffold wiring line or name a
// file the scaffold added (its mock <script> copied elsewhere, an import of its handlers). Implemented as it
// is, that wiring would ship pointing at a deleted file.
async function scaffoldResidue(ctx, record, files, tree) {
  const marks = await scaffoldMarks(ctx, record, files)
  if (!marks.lines.length && !marks.paths.length) return []
  const lines = new Set(marks.lines), patterns = marks.paths.map(markPattern), found = new Map()
  const sections = await linesByFile(ctx.root, record.origin, tree, await netChanges(ctx.root, record.origin, tree))
  for (const [file, { added }] of Object.entries(sections)) {
    for (const line of added) if (line && (lines.has(line) || patterns.some((pattern) => pattern.test(line)))) found.set(`${file}\0${line}`, { file, line: line.slice(0, 200) })
  }
  return [...found.values()].slice(0, 20)
}
// A scaffold never ships: the kept tree is the variant's with the scaffold's reverse patch applied in a
// private index, so exactly the scaffold's lines go. Its new files are deleted, files it deleted come back,
// and a file it modified keeps the variant's other edits. Direct apply first, then 3-way (an edit a few lines
// away changes the patch's context but still merges; `apply --cached --3way` needs Git 2.32+, and older Git
// refuses such edits too). Returns { tree, residue }, or { conflicts }: the scaffold paths the variant
// changed, or edited too close to the scaffold's lines, whose part of the patch no longer applies.
async function withoutScaffold(ctx, record, commit, files) {
  const index = fileOf(ctx, record.slug, `keep-${randomUUID()}.index`)
  await mkdir(path.dirname(index), { recursive: true })
  const applies = async (patch) => {
    await indexGit(ctx.root, index, ['read-tree', commit])
    if (!patch.length) return true
    for (const mode of [[], ['--3way']]) {
      if (await indexGit(ctx.root, index, ['apply', '--cached', '--binary', '--whitespace=nowarn', ...mode, '-'], patch).then(() => true, () => false)) return true
    }
    return false
  }
  try {
    if (await applies(await reversePatch(ctx.root, record))) {
      const tree = (await indexGit(ctx.root, index, ['write-tree'])).trim()
      return { tree, residue: await scaffoldResidue(ctx, record, files, tree) }
    }
    // Only a scaffold path the variant changed can block its own part (a path's patch holds what lies under it).
    const changed = (await netChanges(ctx.root, record.scaffold, commit)).filter((file) => files.all.includes(file))
    const conflicts = []
    for (const file of changed) if (!(await applies(await reversePatch(ctx.root, record, file)))) conflicts.push(file)
    return { conflicts: conflicts.length ? conflicts : changed.length ? changed : files.all }
  } finally { await rm(index, { force: true }) }
}

const STATE = 'spec/STATE.md'
const commits = async (ctx, record, variant) => Number((await git(ctx.root, ['rev-list', '--count', `${record.base}..${variant.branch}`])).trim())
// Edits left in a variant's worktree, committed to its branch by the host.
async function commitPending(variant, message) {
  if (!variant.path) return false
  await assertVariantBranch(variant)
  if (!(await git(variant.path, ['status', '--porcelain'])).trim()) return false
  await git(variant.path, ['add', '-A'])
  await assertVariantBranch(variant)
  await git(variant.path, ['commit', '-q', '-m', message])
  return true
}

// A choice for the comparison is recorded, or it was dropped: its servers stop and the variants outside `chosen` go with
// their worktrees and branches, here and on the remote where their tip has not moved since it was last published. The
// chosen variants, the scaffold and the record stay for `vibe ab keep`: the record goes up first, naming the closed
// variants, so another device resumes the ones left. A record that does not go up leaves the remote branches too. SETTINGS prune-branches false only stops the servers. A variant with
// uncommitted work refuses the removal and nothing is removed. `only` narrows the removal to the names it lists, and takes
// the scaffold the comparison made when `base` is one of them.
// `keepBranches`: only the worktrees go, whatever prune-branches says, and the variants stand as branches without a
// worktree (a showcase its planning record dropped keeps them for a while, ARCH-38). `left` ({ <branch>: <commit> }): the
// remote let go of them already (abRelease), each at the commit it is closed at. Returns the names removed.
export async function abClose(options = {}) {
  const ctx = await context(options), slug = slugOf(options)
  const record = await readFile(recordFile(ctx, slug), 'utf8').then(JSON.parse).catch(() => null)
  if (!record) return []
  const chosen = new Set(options.chosen ?? [])
  const trees = made(record).filter(([name]) => !chosen.has(name) && (options.only ? options.only.includes(name) : name !== BASE))
  // Closing again after keep or an earlier closing changes nothing.
  if (!trees.some(([, tree]) => !tree.tip && (!options.keepBranches || tree.path))) return []
  await update(ctx, slug, stopAll)
  if (options.keepBranches) {
    const standing = trees.filter(([, tree]) => tree.path)
    await removeWorktrees(ctx, standing)
    await update(ctx, slug, (live) => { for (const [name] of standing) if (treeOf(live, name)) treeOf(live, name).path = null })
    await tidy(ctx, slug, standing, false)
    return standing.map(([name]) => name)
  }
  if (!(await readSetting({ root: ctx.root }, 'prune-branches'))) return []
  const last = await publishedTips(ctx, record), tips = {}
  for (const [, tree] of trees) tips[tree.branch] = (await git(ctx.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${tree.branch}`], [1, 128]))?.trim() || options.left?.[tree.branch]
  await removeWorktrees(ctx, trees)
  // A removed worktree has no path. The tip stays in the record: the recorded choice names the comparison by it, and
  // by the record commit it was made on once the record with the closed variants replaces that on the remote. That
  // commit names the choice only while the variants left stand at the tips it published (closed.tips).
  const live = await update(ctx, slug, (live) => {
    if (live.published?.state) live.closed ??= { state: live.published.state, ...(live.published.state === record.published?.state && Object.keys(last).length ? { tips: last } : {}) }
    for (const [name, tree] of trees) if (treeOf(live, name)) Object.assign(treeOf(live, name), { path: null, ...(tips[tree.branch] ? { tip: tips[tree.branch] } : {}) })
  })
  await pruneBranches(ctx, trees)
  // A record that never went up is read from this machine, where the choice names it: publishing it now would rename it.
  if (options.left || !live.published?.state) return trees.map(([name]) => name)
  if ((await publish(ctx, slug)).pushed) await dropRemoteBranches(ctx, live, Object.fromEntries(trees.map(([, tree]) => [tree.branch, last[tree.branch]])))
  return trees.map(([name]) => name)
}

// The remote part of a removal by vibe prune --comparisons, before anything goes here. `take` (settleByRecord) moves what
// changes there together with the choice the removal goes by. The remote takes all of it or nothing, and what it refuses
// stands here too: that is what the next removal finds. What the caller judged by, from one reading of the remote:
// - `published`: the record there with its commit, `source`: the one the deciding choice names
// - `only`, `left`: the variants that are about to go here, and the commit each branch of them is closed at
// - `drops`, `restores`: [branch, commit] of the branches that go there, and of one that stays but is missing there
// - `again`: the record goes up as this closing leaves it. `forget`: the record goes instead.
export async function abRelease({ published, source, only, left, drops, restores, again, forget, ...options }, take) {
  const ctx = await context(options), slug = slugOf(options), name = recordBranch(slug)
  const next = again ? await closedRecord(ctx, slug, { published, source, only, left }) : null
  const moves = [...drops.map(([branch, from]) => [branch, from, '']), ...restores.map(([branch, to]) => [branch, '', to]),
    ...(next ? [[name, published.state, next.state]] : forget && published.state ? [[name, published.state, '']] : [])]
  await take(moves.map(([branch, from, to]) => ({ ref: `refs/heads/${branch}`, from, to })))
  if (next) await update(ctx, slug, (live) => Object.assign(live, { closed: next.closed, published: { remote: ctx.remote, state: next.state, tree: next.tree, at: new Date().toISOString() } }))
  // Another device closed them there. Its closed record names the choice, also once that record is gone (choices.mjs).
  else if (only.length && published.closed) await update(ctx, slug, (live) => { live.closed = published.closed })
}
// The record commit of a comparison (vibe-ab-remote.mjs) with the variants `only` closed. It names the source of the
// choice (closed.source): it may hold runs the choice never saw, and a choice that no longer decides leaves the comparison
// to its planning record.
async function closedRecord(ctx, slug, { published, source, only, left }) {
  const { root } = ctx, record = await load(ctx, slug), tips = {}, entries = []
  record.closed = { state: published.state, tips: { ...published.closed?.tips, ...published.tips }, source }
  for (const [name, tree] of made(record)) {
    if (only.includes(name)) Object.assign(tree, { path: null, tip: left[tree.branch] })
    else if (!tree.tip) tips[tree.branch] = publishedAt(published, name, tree.branch)
  }
  const files = Object.entries({ 'record.json': portable(record), 'feedback.json': await readFeedback(fileOf(ctx, slug, 'feedback.json')), 'tips.json': tips })
    .map(([file, value]) => [file, `${JSON.stringify(value, null, 2)}\n`])
  await refuseSecrets(root, files.map(([, text]) => text).join('\n'), 'record')
  for (const [file, text] of files) entries.push(`100644 blob ${String(await gitInput(root, ['hash-object', '-w', '--stdin'], text)).trim()}\t${file}`)
  const tree = String(await gitInput(root, ['mktree'], `${entries.join('\n')}\n`)).trim()
  return { closed: record.closed, tree, state: (await git(root, ['commit-tree', tree, '-m', `ab ${slug}: comparison record`])).trim() }
}

async function provisional(ctx, slug, option, { env }) {
  const { ok, message, pick } = await changeYammyRun(ctx.runtime, 'pick', { conversation: conversationIn(env), kind: 'showcase', slug, option })
  if (!ok) fail(message)
  return { schemaVersion: 1, ok: true, slug, provisional: true, pick,
    next: translator(await readUiLanguage())('Recorded as the planning agent\'s provisional pick. Every variant stays. Go on: the owner chooses after the run.',
      '기획 에이전트의 임시 선택으로 기록했습니다. 변형은 모두 그대로 있습니다. 계속 진행하세요. 소유자가 실행이 끝난 뒤 고릅니다.') }
}

// Keep ends a comparison without touching this checkout: the chosen variant, its pending edits committed,
// becomes a reference branch (default sketch/<slug>) that the tasks made from it cite, and the choice is recorded
// with the comparison's record left as closed (settle). With a scaffold the
// reference is the variant without it on top of origin; a scaffold it cannot take out stays in and is
// reported, and so is residue: a reference is read, never merged. The branch is pushed whenever there is a
// remote, whatever SETTINGS push says, since it exists for other devices. A failed push or log is reported, not undone.
// In a conversation the planning agent of a Yammy run holds, keep only records its provisional pick (ARCH-51).
// The pick of the orchestrator of an omakase project is final, so there it is a keep as the owner's (ARCH-59).
export async function abKeep(options = {}) {
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  if (!options.variant) fail('--variant가 필요합니다(참고 브랜치로 남길 변형).')
  const [name] = pick(record, options), trees = made(record), winner = record.variants[name]
  if (await heldHere(ctx.runtime, options.env) && !orchestratorHere(ctx.runtime, options.env)) return provisional(ctx, slug, name, options)
  if (Object.values(record.variants).some((variant) => variant.path === ctx.root)) fail('변형 worktree가 아니라 비교를 시작한 checkout에서 실행하세요.')
  const branch = options.branch ?? `sketch/${slug}`, ref = `refs/heads/${branch}`
  if (await git(ctx.root, ['check-ref-format', '--branch', branch]).then(() => false, () => true)) fail(`브랜치 이름이 올바르지 않습니다: ${branch}`)
  const { remote } = ctx
  if ((await git(ctx.root, ['rev-parse', '--verify', '--quiet', ref], [1]))?.trim()) fail(`브랜치 ${branch}가 이미 있습니다. --branch로 다른 이름을 주세요.`)
  // An unreachable remote is no answer: the create-only push below still never overwrites its branch.
  if (remote && (await git(ctx.root, ['ls-remote', '--heads', remote, ref]).catch(() => '')).trim()) fail(`원격 ${remote}에 브랜치 ${branch}가 이미 있습니다. --branch로 다른 이름을 주세요.`)
  if (!record.prep?.design) await commitPending(winner, `ab ${slug}/${name}: pending edits`)
  // Predictable refusals come before servers and the hub stop, so the comparison stays on screen.
  if (await commits(ctx, record, winner) === 0) fail(`변형 ${name}에 커밋이 없습니다.`)
  await checkClean(trees)
  const tip = (await git(ctx.root, ['rev-parse', `${winner.branch}^{commit}`])).trim(), files = await scaffoldFiles(ctx.root, record)
  if (record.prep?.design) requireFinish(winner.finish, tip, options.approved)
  const kept = record.scaffold ? await withoutScaffold(ctx, record, tip, files) : {}
  if (kept.tree && kept.tree === (await git(ctx.root, ['rev-parse', `${record.origin}^{tree}`])).trim()) fail(`변형 ${name}에 scaffold 밖 변경이 없습니다.`)
  const summary = winner.runs.at(-1)?.summary.split('\n')[0].slice(0, 72) ?? ''
  const commit = kept.tree ? (await git(ctx.root, ['commit-tree', kept.tree, '-p', record.origin, '-m', `ab ${slug}/${name} without its mock scaffold${summary ? `: ${summary}` : ''}`])).trim() : tip
  await git(ctx.root, ['branch', '--no-track', branch, commit])
  await update(ctx, slug, stopAll)
  await closePreviews(ctx, record, options)
  let pushed = false, pushError = null
  if (remote) {
    try { await git(ctx.root, ['push', '--quiet', `--force-with-lease=${ref}:`, remote, `${commit}:${ref}`]); pushed = true }
    catch (error) { pushError = String(error.stderr || error.message).trim().slice(-2000) }
  }
  const prune = await pruning(ctx, options)
  const tracked = await exists(path.join(ctx.root, STATE)), approach = approachLine(options.approach ?? winner.approach ?? winner.runs.at(-1)?.summary)
  // The variants' remote copy goes once the reference is on the remote: until then it is the only copy there.
  const { remoteCopy } = await settle(ctx, slug, record, { selected: [name], why: approach, prune, remote: pushed, env: options.env })
  const logged = !tracked ? null : await vibeLog({ targetRoot: ctx.root, remote: options.remote, text: `ab ${slug}: keep ${name} as ${branch}${approach ? ` — ${approach}` : ''}`.replace(/\s+/g, ' ') }).catch((error) => ({ error: error.message }))
  const residue = kept.residue ?? []
  return { schemaVersion: 1, ok: true, slug, kept: name, ...priority(record),
    ...(winner.runs[0]?.transfers ? { transfers: winner.runs[0].transfers } : {}), branch, commit, base: record.origin ?? record.base, pushed, remote, ...(pushError ? { pushError } : {}), ...(remoteCopy ? { remoteCopy } : {}),
    logLine: logged?.line ?? null, ...(logged?.error ? { logError: logged.error } : {}), summary: winner.runs.at(-1)?.summary ?? null, branches: prune ? [] : trees.map(([, tree]) => tree.branch),
    ...(kept.tree ? { scaffold: record.scaffold, scaffoldFiles: { added: files.added, modified: files.modified } } : {}),
    ...(kept.conflicts ? { scaffoldIncluded: { commit: record.scaffold, files: files.all, conflicts: kept.conflicts } } : {}),
    ...(residue.length ? { scaffoldResidue: residue } : {}),
    next: [`아이디어 문서 ## prototype에 ${branch}를 적고, 4단계 태스크 헤더에 ref:${branch}로 인용한다.`,
      record.scaffold && `mock 데이터 위에서 만든 화면이다${kept.conflicts ? '(scaffold가 브랜치에 남음: scaffoldIncluded 파일은 참고만)' : ''}. 실제 데이터 연결을 태스크에 남긴다.`].filter(Boolean).join(' ') }
}

// --selected names the exact draft the owner saw. Finishing never creates the reference branch.
export async function abFinish(options = {}, injected = {}) {
  const ctx = await context(options), slug = slugOf(options), record = await load(ctx, slug)
  if (!record.prep?.design || !options.variant || options.all || !options.selected) fail('디자인 비교에서 선택한 --variant와 --selected <commit>이 필요합니다.')
  if (await heldHere(ctx.runtime, options.env) && !orchestratorHere(ctx.runtime, options.env)) fail('임시 선택은 마감하지 않습니다.')
  const [name] = runnable(record, options), variant = record.variants[name], last = variant.runs.at(-1)
  await checkClean([[name, variant]])
  const selected = (await git(variant.path, ['rev-parse', 'HEAD'])).trim()
  if (options.selected !== selected || selected === record.base || (last?.commit === selected && last.outcome !== 'completed')) fail('선택한 시안과 최신 완료 커밋이 다릅니다. 다시 확인하세요.')
  if (variant.finish?.commit === selected && !variant.finish.design?.fallback) fail('이미 마감한 시안입니다. status에서 마감 결과를 확인하세요.')
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, ...injected }
  const session = await finishSession(ctx, record, options, deps).catch(error => {
    if (!(error instanceof SkillPackageError) || isPinned(options)) throw error
    return { design: designReport('finish', null, error.message) }
  })
  const result = session.design.fallback
    ? originalFinish(name, selected, session.design)
    : await runVariant(ctx, record, name, { ...session, selected }, deps, { followUp: 'Finish only this selected design. Preserve its original concept.' })
      .catch(async error => { throw await unsent(ctx, slug, error) })
  const finish = { at: new Date().toISOString(), selected, commit: result.commit, changed: result.commit !== selected, design: result.design }
  if (result.ok) await update(ctx, slug, live => { live.variants[name].finish = finish })
  return sent(ctx, slug, { schemaVersion: 1, slug, ...result, finish, needsApproval: finish.changed })
}

export const AB_STEPS = { start: abStart, finish: abFinish, run: abRun, serve: abServe, exec: abExec, bench: abBench, status: abStatus, publish: abPublish, resume: abResume, keep: abKeep, stop: abStop }
