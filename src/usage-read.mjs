import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { accountUsageReport, agentCatalog, asksUsage } from './agent-catalog.mjs'
import { ENV, readEnv } from './env-names.mjs'
import { accountKey, activeLimits, limitsRuntime, markReadDay, readLimits, recordUsage, recordUsages, usageStatement } from './provider-limits.mjs'

// The read of every account's usage and reset time (ARCH-16): once a day, when the owner asks for a refresh, on the
// always-on server every 30 minutes of the accounts whose tool has a command that calls no model, and of the accounts
// with an older figure for a coordinator's briefing.

// How a tool without a command that calls no model is read: one session on the account with the tool's cheapest
// model and the shortest prompt, as `async (tool, label) => reportedUsage answer or null`, keyed by tool.
export const SESSION_READS = {}

// What a record says of one account: usageStatement, and as `groups` ({ id, families, usage, usageAt, usageResetAt? })
// the windows of single groups of models that still count.
export function accountStatement(state, tool, account, now) {
  const key = accountKey(tool, account), seen = state?.usage?.[key]
  const groups = (seen?.groups ?? []).map(({ id, families, ...figure }) => ({ id, families,
    ...usageStatement({ usage: { [key]: { ...figure, at: seen.at } } }, tool, { account, now }) })).filter((group) => group.usage !== null)
  return { ...usageStatement(state, tool, { account, now }), ...(groups.length ? { groups } : {}) }
}

// One row per account of every installed tool: { tool, label, state, usage, usageAt?, usageResetAt, usageReason?, groups? }.
// state: `read` (the tool answered), `failed` (it did not, the earlier figure is kept), `none` (the tool reports no
// figure), `signed-out` (not asked), `fresh` (its figure is no older than maxAgeMs, not asked), `at-limit` or
// `excluded` (the one session that could read it must not run).
// catalog: what agentCatalog answers. limits: the limits record it was built from. policy: the `agents` interpretation.
// maxAgeMs: absent = every account is asked, whatever the age of its figure.
// deps: report(tool, label) asks the tool's own command, record(seen) keeps one figure, now() is the clock,
// asks(tool) tells whether the tool has such a command and sessions replaces SESSION_READS.
export async function readAllUsage({ catalog, limits = null, policy = null, maxAgeMs = null, deps = {} }) {
  const { report, record = async () => null, now = Date.now, asks = asksUsage, sessions = SESSION_READS } = deps
  const at = now(), stamp = new Date(at).toISOString()
  const held = new Set(activeLimits(limits ?? { entries: [] }, at).filter((entry) => !entry.family).map((entry) => accountKey(entry.tool, entry.account)))
  const excluded = new Set(policy?.excludedAccounts ?? [])
  const accounts = (catalog?.tools ?? []).filter((tool) => tool.installed).flatMap(({ tool, accounts: rows = [] }) => rows.map((row) => ({ tool, label: row.label, loggedIn: row.loggedIn })))
  const asked = await Promise.all(accounts.map(async ({ tool, label, loggedIn }) => {
    if (loggedIn === false) return { state: 'signed-out' }
    const { usageAt } = usageStatement(limits, tool, { account: label, now: at })
    if (maxAgeMs !== null && usageAt && at - Date.parse(usageAt) <= maxAgeMs) return { state: 'fresh' }
    const key = accountKey(tool, label), session = Object.hasOwn(sessions, tool) ? sessions[tool] : null
    let read
    if (asks(tool)) read = () => report(tool, label)
    else if (!session) return { state: 'none' }
    else if (held.has(key)) return { state: 'at-limit' }
    else if (excluded.has(key)) return { state: 'excluded' }
    else read = () => session(tool, label)
    const seen = await Promise.resolve().then(read).catch(() => null)
    return seen ? { state: 'read', seen: { ...seen, at: stamp } } : { state: 'failed' }
  }))
  // One at a time: each is a read and a write of the same file.
  for (const [index, { seen }] of asked.entries()) if (seen) await Promise.resolve(record({ tool: accounts[index].tool, account: accounts[index].label, ...seen })).catch(() => null)
  return accounts.map(({ tool, label }, index) => {
    const { state, seen } = asked[index]
    return { tool, label, state, usageResetAt: null, ...accountStatement(seen ? { usage: { [accountKey(tool, label)]: seen } } : limits, tool, label, at) }
  })
}

// `gusta accounts refresh`: the read of this checkout's clone, recorded in its limits record. Outside Git the
// figures are shown and not kept. maxAgeMs: only accounts without a figure of that age or younger are asked.
export async function refreshUsage({ cwd = process.cwd(), env = process.env, maxAgeMs = null } = {}, deps = {}) {
  const runtime = await (deps.runtime ?? limitsRuntime)(cwd)
  const limits = runtime ? await readLimits(runtime) : null
  const catalog = await (deps.catalog ?? (() => agentCatalog({ targetRoot: cwd, env }, { limits: () => limits })))()
  return readAllUsage({ catalog, limits, policy: catalog.policy, maxAgeMs, deps: {
    report: (tool, label) => accountUsageReport(tool, label, { env, cwd }),
    record: (seen) => runtime ? recordUsage(runtime, seen) : null, ...deps.read } })
}

// Figures read elsewhere, written into the limits record this checkout's clone routes by (ARCH-16): the always-on
// server passes what it read. { runtime, written }: outside Git runtime is null and nothing is written.
// deps: runtime(cwd) and fs replace the defaults.
export async function shareUsage({ cwd = process.cwd() } = {}, figures = [], deps = {}) {
  const runtime = await (deps.runtime ?? limitsRuntime)(cwd)
  if (!runtime) return { runtime: null, written: [] }
  return { runtime, written: await recordUsages(runtime, figures, deps.fs ? { fs: deps.fs } : {}) }
}

const pad = (value) => String(value).padStart(2, '0')
// The local date a daily read counts for.
export function localDay(now = Date.now()) {
  const date = new Date(now)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Whether the always-on server reads for this session: a session it started, or a machine where it has run. The server
// starts the daily read there.
export async function webServes({ env }) {
  if (readEnv(env, ENV.mark)) return true
  // The former name: this copy can have been replaced by an older version's under a run (WEB-59).
  const { serverFile } = await import('./web-contract.mjs').catch(() => import('./hyper-contract.mjs'))
  return access(serverFile(env)).then(() => true, () => false)
}

const CLI = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))

// The first routing of a local day starts one detached `gusta accounts refresh` and does not wait for it. The day is
// marked in the limits record before the read starts, so a second routing or session starts none. true = started.
// Nothing here stops or redirects the routing that called it.
// store: the limits record the caller just read. deps: served, mark(runtime, day) and spawner replace the defaults.
export async function startDailyRead({ runtime, store = null, now = Date.now(), cwd = process.cwd(), env = process.env }, deps = {}) {
  const { served = webServes, mark = markReadDay, spawner = spawn } = deps
  try {
    const day = localDay(now)
    if (!runtime || store?.readDay === day) return false
    if (await served({ cwd, env })) return false
    if (!await mark(runtime, day)) return false
    const child = spawner(process.execPath, [CLI, 'accounts', 'refresh'], { cwd, env, detached: true, stdio: 'ignore' })
    child.on?.('error', () => {})
    child.unref()
    return true
  } catch { return false }
}
