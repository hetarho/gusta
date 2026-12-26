// Side-by-side version installation. The running version and the owner's repository stay untouched.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { homedir, uptime } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { checkUpdate, newer } from './cli-update.mjs'
import { MIGRATIONS } from './hyper-catalog-migrations.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT, hyperStateDir } from './hyper-contract.mjs'
import { startDev, stopDev } from './hyper-dev.mjs'
import { openOwner } from './hyper-owner.mjs'
import { CATALOG, parseScreenFile, validateDefinition, validateTheme } from './hyper-screens.mjs'
import { selectedVersion, stableCommand, versionRoot } from './hyper-service.mjs'
import { handToServiceUser } from './hyper-users.mjs'
import { processAlive } from './loop-control.mjs'
import { getPackageInfo } from './package-info.mjs'

export const UPGRADE = { checkMs: 6 * 60 * 60_000 }
const execute = promisify(execFile)
export const upgradeCandidateFile = env => path.join(hyperStateDir(env), 'upgrade-candidate.json')
export const upgradeReportFile = env => path.join(hyperStateDir(env), 'upgrade-report.json')
export const upgradeBackupFile = env => path.join(hyperStateDir(env), 'upgrade-backup.json')
export const upgradeRunFile = env => path.join(hyperStateDir(env), 'upgrade-run.json')
export const previousVersionFile = env => path.join(hyperStateDir(env), 'owner-previous-version.json')
export { versionRoot }
const versionOK = value => value === '0.0.0' || newer(value, '0.0.0')

// Its message is this module's own text, so the owner may read it. Any other error's text can hold anything.
export class UpgradeRefusal extends Error { statusCode = 409 }

async function readIfPresent(files, file) {
  try { return await files.readFile(file, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

// Readers see the previous record or the whole new one, never a part of it.
export async function writeRecord(file, value, files = fs) {
  const temp = `${file}.${process.pid}.tmp`
  try {
    await files.writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 })
    await files.rename(temp, file)
  } finally { await files.rm(temp, { force: true }) }
}

const STATES = ['idle', 'running', 'waiting', 'moving', 'done', 'failed']

// What the client gets: the record without the fields that only find its writer.
function publicState(record) {
  if (!STATES.includes(record?.state)) return { state: 'idle', from: null, to: null, step: null }
  const { state, from = null, to = null, step = null } = record
  // `waits: 'answer'`: the move starts when the open answers end (HYPER-20). It means nothing in another state.
  // `unremoved`: the older version folders that could not be removed after the move (HYPER-21).
  const extra = ['reason', 'report', 'address', ...(state === 'moving' ? ['waits'] : []), ...(state === 'done' ? ['unremoved'] : [])].filter(key => record[key] !== undefined).map(key => [key, record[key]])
  return { state, from, to, step, ...Object.fromEntries(extra) }
}

export async function readUpgradeRun(env, files = fs) {
  // A torn record names nothing.
  try { return JSON.parse(await readIfPresent(files, upgradeRunFile(env))) }
  catch (error) { if (error instanceof SyntaxError) return null; throw error }
}

async function saveUpgradeRun(env, files, state) {
  if (JSON.stringify(publicState(await readUpgradeRun(env, files))) === JSON.stringify(publicState(state))) return
  await files.mkdir(hyperStateDir(env), { recursive: true, mode: 0o700 })
  await writeRecord(upgradeRunFile(env), { ...publicState(state), pid: process.pid, at: new Date().toISOString() }, files)
}

// How a command reports. The running server reads the record at once, so the lobby follows a terminal's upgrade too.
export const recordReporter = ({ env, files = fs, call = callLocal }) => async state => {
  await saveUpgradeRun(env, files, state)
  try { await call(CONTRACT.localRoutes.upgrade, undefined, { env, signal: AbortSignal.timeout(2000) }) } catch { /* No server runs, or an older one. */ }
}

// A state that cannot be written never stops an upgrade.
export const teller = report => async state => {
  try { await report(state) } catch (error) { process.emitWarning(`The upgrade state could not be recorded (${error?.code ?? error?.name}).`) }
}

const returnedReason = ({ from, to }) => `prod did not start on ${to} and returned to ${from}`

function failureReason(error, step) {
  const code = /^[A-Z][A-Z0-9_]{1,40}$/.test(error?.code) ? ` (${error.code})` : ''
  if (error instanceof UpgradeRefusal) return error.message
  const reason = `The upgrade ended with an error${step ? ` in the step ${step}` : ' before its first step'}${code}.`
  return error?.cleanup ? `${reason} ${error.cleanup}` : reason
}

// The move restarts prod and can end this process. The next server then settles the state from the record.
export async function reportMove({ tell, env, files = fs, from, to, report, address }, move) {
  const { transactionFile, resultFile } = await import('./hyper-promote.mjs')
  // The result an earlier move left would be read as the result of this one.
  await files.rm(resultFile(env), { force: true })
  await tell({ state: 'moving', from, to, report })
  let result
  try { result = await move() } catch (error) {
    // With a transaction left, the watcher still ends the move.
    if (await readIfPresent(files, transactionFile(env)) === null) await tell({ state: 'waiting', from, to, report, address, reason: 'The move to prod could not start.' })
    throw error
  }
  if (result.state === 'held') await tell({ state: 'moving', from, to, report, waits: 'answer' })
  else await tell(result.state === 'kept' ? { state: 'done', from, to, report } : { state: 'failed', from, to, report, reason: returnedReason({ from, to }) })
  return result
}

// What a record means now: its writer may be gone, and a move ends in another process than it began.
async function settleRun(record, { env, files, version, writerAlive }) {
  const state = publicState(record)
  const failed = reason => ({ ...state, state: 'failed', step: null, reason })
  if (state.state === 'running') return writerAlive(record) ? state : failed(`The upgrade stopped in the step ${state.step}.`)
  if (!['moving', 'done'].includes(state.state)) return state
  if (version === state.to) return { ...state, state: 'done' }
  const { transactionFile, resultFile } = await import('./hyper-promote.mjs')
  // In this order: the watcher writes the result before it removes the transaction.
  const move = JSON.parse(await readIfPresent(files, transactionFile(env)))
  if (move) {
    if (!move.undo && move.toVersion === state.to && move.phase === 'restoring') return failed(returnedReason(state))
    if (state.state === 'moving') return state
  }
  const result = JSON.parse(await readIfPresent(files, resultFile(env)))
  if (['returned', 'failed'].includes(result?.state) && result.version === state.from) return failed(returnedReason(state))
  // The owner undid it, or another version was installed since.
  if (state.state === 'done') return publicState(null)
  return writerAlive(record) ? state : failed(`The move to ${state.to} did not start.`)
}

// `baseOnly` is true until the start that wrote the record has finished.
export async function readUpgradeCandidate(env, files = fs) {
  const content = await readIfPresent(files, upgradeCandidateFile(env))
  if (content === null) return null
  let candidate
  // A record cut short names nothing. Drop, or the next start, clears it.
  try { candidate = JSON.parse(content) } catch { return { baseOnly: true } }
  if (!versionOK(candidate?.version) || candidate.directory !== path.join(versionRoot(env), candidate.version)
      || typeof candidate.executable !== 'string' || !candidate.executable.startsWith(candidate.directory + path.sep)) throw new Error('The version candidate record is invalid.')
  return candidate
}

async function removeInstallFolders(env, files) {
  let names
  try { names = await files.readdir(versionRoot(env)) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  for (const name of names.filter(name => name.startsWith('.install-'))) await files.rm(path.join(versionRoot(env), name), { recursive: true, force: true })
}

export async function discardUpgradeCandidate(env, files = fs, owner = null) {
  const candidate = await readUpgradeCandidate(env, files)
  if (!candidate) return false
  const backup = await readIfPresent(files, upgradeBackupFile(env))
  if (backup !== null) {
    if (!owner?.restoreMigration) throw new Error('The owner migration backup cannot be restored.')
    await owner.restoreMigration(JSON.parse(backup))
    await owner.clearCandidate()
    await files.rm(upgradeBackupFile(env), { force: true })
  }
  await removeInstallFolders(env, files)
  if (candidate.directory) await files.rm(candidate.directory, { recursive: true, force: true })
  await files.rm(upgradeCandidateFile(env), { force: true })
  return true
}

// The running version and the one an undo returns to are never replaced.
const unitFile = (home, name) => path.join(home, '.config', 'systemd', 'user', name)

async function versionsInUse(env, files, home) {
  const used = [
    await readIfPresent(files, previousVersionFile(env)),
    await readIfPresent(files, unitFile(home, 'gusta-hyper.service')),
  ]
  try { used.push(await files.readlink(stableCommand(env))) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  return directory => used.some(text => text?.includes(directory + path.sep))
}

async function devRunning(env, files, alive = processAlive) {
  let record
  try { record = JSON.parse(await readIfPresent(files, path.join(hyperStateDir(env), 'server-dev.json'))) } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
  // A record from before the last boot is stale, even when its pid is in use again.
  return alive(record?.pid) && !(Date.parse(record.startedAt) < Date.now() - uptime() * 1000)
}

// Once prod runs a version, its folder and the one a return goes to stay, and every older one goes (HYPER-21).
// The caller knows that the move was kept. Returns the names of the folders that could not be removed.
export async function removeOlderVersions({ env, files = fs, home = homedir(), alive }) {
  const root = versionRoot(env)
  let names
  try { names = await files.readdir(root) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
  // A kept upgrade wrote the record of the previous version. Without it nothing says where a return goes.
  if (await readIfPresent(files, previousVersionFile(env)) === null) return []
  const inUse = await versionsInUse(env, files, home), candidate = await readUpgradeCandidate(env, files)
  const dev = await devRunning(env, files, alive) ? await readIfPresent(files, unitFile(home, 'gusta-hyper-dev.service')) : ''
  // Dev runs, and what it runs from is unknown.
  if (dev === null) return []
  const unremoved = []
  for (const name of names) {
    const directory = path.join(root, name)
    if (name.startsWith('.install-') || directory === candidate?.directory || dev.includes(directory + path.sep) || inUse(directory)) continue
    try { await files.rm(directory, { recursive: true, force: true }) } catch { unremoved.push(name) }
  }
  return unremoved
}

const migrationError = (kind, name, expected) => ({ kind, name: String(name), where: '', expected })

// Plan every addition before writing, so a failed addition never loses or changes any of its files.
export async function migrateAdditions({ owner, catalog = CATALOG, migrations = MIGRATIONS }) {
  const data = await owner.migrationData()
  const themeFile = data.files['theme.json']
  const beforeDisabled = [...new Set(data.disabledThemeTokens ?? [])].sort()
  let disabled = beforeDisabled, themeMissing = []
  if (themeFile) {
    const parsed = parseScreenFile(themeFile)
    if (parsed.missing) themeMissing = parsed.missing
    else if (!parsed.document?.values || typeof parsed.document.values !== 'object' || Array.isArray(parsed.document.values)) themeMissing = [migrationError('theme', 'values', 'theme values')]
    else {
      const values = parsed.document.values
      disabled = Object.keys(values).filter(name => !catalog.themeTokens.some(token => token.name === name)).sort()
      const enabled = Object.fromEntries(Object.entries(values).filter(([name]) => !disabled.includes(name)))
      // Missing target tokens stay disabled. Defaults from this validator keep contrast checking defined
      // for a removed colour role; they do not make a removed owner value active again.
      const fallback = CATALOG.themeTokens.filter(token => !catalog.themeTokens.some(item => item.name === token.name))
      themeMissing = validateTheme(enabled, { ...catalog, themeTokens: [...catalog.themeTokens, ...fallback] }).errors
    }
  }
  const themeChanged = JSON.stringify(beforeDisabled) !== JSON.stringify(disabled)
  const themeNotes = [...disabled.map(name => `Disabled theme token ${name}.`), ...beforeDisabled.filter(name => !disabled.includes(name)).map(name => `Restored theme token ${name}.`)]
  const plans = []
  for (const entry of data.additions) {
    const plan = { entry, files: Array.isArray(entry.files) ? entry.files : [], changes: {}, notes: [], missing: [] }
    if (!Number.isInteger(entry.catalog) || entry.catalog < 1 || entry.catalog > catalog.catalog) plan.missing.push(migrationError('catalog', entry.catalog, `a catalog from 1 to ${catalog.catalog}`))
    if (!Array.isArray(entry.files)) plan.missing.push(migrationError('files', entry.name, 'a list of addition files'))
    if (plan.missing.length) { if (plan.files.includes('theme.json')) plan.notes.push(...themeNotes); plans.push(plan); continue }
    for (const file of plan.files) {
      if (file === 'theme.json') { plan.missing.push(...themeMissing); plan.notes.push(...themeNotes); continue }
      const bytes = data.files[file]
      if (!bytes) { plan.missing.push(migrationError('file', file, 'an existing addition file')); continue }
      const parsed = parseScreenFile(bytes)
      if (parsed.missing) { plan.missing.push(...parsed.missing); continue }
      let definition = structuredClone(parsed.document)
      try {
        for (let from = entry.catalog; from < catalog.catalog; from++) {
          if (!migrations[from]) continue
          const migrated = await migrations[from](definition)
          if (!migrated || !Array.isArray(migrated.changes) || !migrated.changes.every(change => typeof change === 'string')) throw new Error('The migration step returned no definition and changes.')
          definition = migrated.definition
          plan.notes.push(...migrated.changes)
        }
        const checked = validateDefinition(definition, catalog)
        plan.missing.push(...checked.missing)
        if (definition?.id !== path.posix.basename(file, '.json')) plan.missing.push(migrationError('id', definition?.id, `the file id ${path.posix.basename(file, '.json')}`))
        if (JSON.stringify(definition) !== JSON.stringify(parsed.document)) {
          plan.changes[file] = `${JSON.stringify(definition, null, 2)}\n`
          if (!plan.notes.length) plan.notes.push(`Updated ${file} for catalog ${catalog.catalog}.`)
        }
      } catch { plan.missing.push(migrationError('migration', file, 'a successful catalog migration')) }
    }
    plans.push(plan)
  }
  // A shared file cannot be changed if any addition using it failed, or if two migrations disagree.
  let changed = true
  while (changed) {
    changed = false
    const names = new Set(plans.flatMap(plan => plan.files.filter(file => file !== 'theme.json')))
    for (const file of names) {
      const users = plans.filter(plan => plan.files.includes(file))
      const writers = users.filter(plan => !plan.missing.length && Object.hasOwn(plan.changes, file))
      const desired = users.filter(plan => !plan.missing.length).map(plan => plan.changes[file] ?? data.files[file]?.toString('utf8'))
      if (!writers.length || (!users.some(plan => plan.missing.length) && new Set(desired).size === 1)) continue
      for (const plan of writers) { plan.missing.push(migrationError('shared-file', file, 'a compatible migration for every addition using this file')); changed = true }
    }
  }
  let wrote = false
  const report = []
  if (themeChanged) { await owner.setDisabledThemeTokens(disabled); wrote = true }
  for (const plan of plans) {
    const { entry, missing, notes, changes } = plan
    if (missing.length) {
      const reason = missing.map(item => `${item.name}: ${item.expected}`).join('; ')
      if (!entry.off || entry.reason !== reason) { await owner.switchOff(entry.name, reason); wrote = true }
      report.push({ name: entry.name, result: 'not-possible', missing, ...(notes.length && { changes: notes }) })
      continue
    }
    if (Object.keys(changes).length || entry.catalog !== catalog.catalog) { await owner.saveMigratedAddition(entry.name, changes, catalog.catalog); wrote = true }
    if (entry.off) { await owner.switchOn(entry.name); wrote = true }
    report.push(notes.length ? { name: entry.name, result: 'changed', changes: notes } : { name: entry.name, result: 'kept' })
  }
  if ((themeNotes.length || themeMissing.length) && !plans.some(plan => plan.files.includes('theme.json'))) {
    report.push(themeMissing.length ? { name: 'theme.json', result: 'not-possible', missing: themeMissing } : { name: 'theme.json', result: 'changed', changes: themeNotes })
  }
  return { additions: report, changed: wrote, backup: data.backup }
}

// checkUpdate already owns the registry lookup. Capture its metadata and skip its optional tarball HEAD.
async function published({ info, env, request = fetch }) {
  let latest = null
  await checkUpdate({ current: info.version, env, request: async (url, options) => {
    if (options?.method === 'HEAD') return { ok: true }
    const response = await request(url, options)
    if (!response.ok) return response
    const body = await response.json()
    if (body?.name === info.name && versionOK(body.version)) latest = body.version
    return { ok: true, json: async () => body }
  } })
  return latest
}

export async function create(context) {
  const info = await (context.deps?.getPackageInfo ?? getPackageInfo)()
  const now = context.clock ?? Date.now
  const readLatest = context.deps?.readLatest ?? (() => published({ info, env: context.env, request: context.deps?.registryRequest }))
  let last = -Infinity, value = null, pending
  async function version() {
    if (now() - last >= UPGRADE.checkMs) {
      pending ??= Promise.resolve().then(readLatest).catch(() => null).then(result => { value = result ?? null; last = now() }).finally(() => { pending = null })
      await pending
    }
    return { current: info.version, latest: value }
  }

  const { env, journal } = context, own = context.deps?.upgrade ?? {}, files = own.fs ?? fs
  let active = false // an upgrade of this process
  // A record from before the last boot, or of an earlier process with this pid, has no writer.
  const writerAlive = record => record.pid === (own.pid ?? process.pid) ? active
    : (own.alive ?? processAlive)(record.pid) && !(Date.parse(record.at) < Date.now() - uptime() * 1000)
  let shown = null, turn = Promise.resolve()
  // One at a time, so a change is written once and becomes one event.
  function inTurn(work) {
    const next = turn.then(work)
    turn = next.catch(() => {})
    return next
  }
  async function change(state) {
    await saveUpgradeRun(env, files, state)
    const next = publicState(state), text = JSON.stringify(next)
    if (text !== shown) { shown = text; journal.append('system', 'upgrade', next) }
    return next
  }
  // The move ended this process's predecessor, or waited for an answer: the server it started removes the older folders.
  let cleared = context.instance === 'dev'
  async function clearOlder(done) {
    try {
      const { transactionFile, resultFile } = await import('./hyper-promote.mjs')
      if (await readIfPresent(files, transactionFile(env)) !== null) return done
      const result = JSON.parse(await readIfPresent(files, resultFile(env)))
      if (result?.state !== 'kept' || result.version !== info.version) return done
      const unremoved = await removeOlderVersions({ env, files, home: own.home, alive: own.alive })
      cleared = true
      const { unremoved: _earlier, ...rest } = done
      return unremoved.length ? { ...rest, unremoved } : rest
    } catch (error) {
      process.emitWarning(`The older version folders could not be removed (${error?.code ?? error?.name}).`)
      return done
    }
  }
  const state = () => inTurn(async () => {
    const record = await readUpgradeRun(env, files)
    shown ??= JSON.stringify(publicState(record))
    const settled = await settleRun(record, { env, files, version: info.version, writerAlive })
    return change(settled.state === 'done' && !cleared ? await clearOlder(settled) : settled)
  })
  const report = next => inTurn(() => change(next))

  async function start() {
    if (context.instance === 'dev') throw new UpgradeRefusal('The dev instance never starts an upgrade.')
    if (active) throw new UpgradeRefusal('An upgrade is already running.')
    active = true
    let run
    try {
      const before = await state()
      if (['running', 'moving'].includes(before.state)) throw new UpgradeRefusal('An upgrade is already running.')
      if (before.state === 'waiting') throw new UpgradeRefusal(`Version ${before.to} waits on dev. Answer keep or drop in the lobby first.`)
      const { current, latest } = await version()
      if (!latest || !newer(latest, current)) throw new UpgradeRefusal('There is no newer published version.')
      let begun = false, begin
      const first = new Promise(resolve => { begin = resolve })
      run = upgradeCLI('upgrade', ['start', '--to', latest], { root: context.root, ...own, env, skipServiceUser: true, output: () => {}, getPackageInfo: async () => info,
        report: async next => { begun = true; try { await report(next) } finally { begin() } } })
        .catch(async error => {
          if (!begun && error instanceof UpgradeRefusal) throw error
          process.emitWarning(`The upgrade stopped (${error?.code ?? error?.name}).`)
          if (!begun) await teller(report)({ state: 'failed', from: current, to: latest, reason: failureReason(error) })
        })
        .finally(() => { active = false })
      // The answer waits for the checks before the first step only.
      await Promise.race([first, run])
    } catch (error) { if (!run) active = false; throw error }
    return state()
  }

  // The start after a move tells its result.
  if (journal) await state().catch(error => process.emitWarning(`The upgrade state could not be read (${error?.code ?? error?.name}).`))
  // The watcher ends the move after this server started, and nobody may ask for the state then.
  async function afterMove() {
    const { transactionFile, PROMOTE } = await import('./hyper-promote.mjs')
    const sleep = own.sleep ?? (ms => new Promise(resolve => { setTimeout(resolve, ms).unref() }))
    for (let left = 2 * PROMOTE.startCheckMs; left > 0 && !cleared; left -= PROMOTE.pollMs) {
      if (await readIfPresent(files, transactionFile(env)) === null) return state()
      await sleep(PROMOTE.pollMs)
    }
  }
  if (journal && !cleared) afterMove().catch(error => process.emitWarning(`The end of the move could not be read (${error?.code ?? error?.name}).`))
  return { version, state, start }
}

export function routes(_context, service) {
  const { version, upgrade, startUpgrade } = CONTRACT.routes
  return [
    { ...version, handler: () => service.version() },
    { ...upgrade, handler: () => service.state() },
    { ...startUpgrade, handler: () => service.start() },
    { method: 'GET', path: CONTRACT.localRoutes.upgrade, local: true, handler: () => service.state() },
  ]
}

// The version was published moments ago: npm asks the registry instead of trusting its cached package list.
export function installArguments({ prefix, name, version }) {
  return ['install', '--prefix', prefix, '--prefer-online', '--no-audit', '--no-fund', `${name}@${version}`]
}

async function installPackage({ prefix, name, version, env }) {
  await execute('npm', installArguments({ prefix, name, version }), { cwd: prefix, env, timeout: 120_000 })
}

function reportText(report) {
  return `${report.from} → ${report.to}\n${report.additions.map(item => `${item.name}: ${item.result}${item.changes?.length ? ` — ${item.changes.join('; ')}` : ''}${item.missing?.length ? ` — ${item.missing.map(missing => `${missing.name}: ${missing.expected}`).join('; ')}` : ''}`).join('\n')}\n`
}

export async function upgradeCLI(_command, args = [], deps = {}) {
  const [action, ...rest] = args, env = deps.env ?? process.env, files = deps.fs ?? fs
  if (!['status', 'start', 'report'].includes(action) || (action === 'status' && rest.length) || (action === 'report' && rest.length && (rest.length !== 1 || rest[0] !== '--json')) || (action === 'start' && rest.length && (rest.length !== 2 || rest[0] !== '--to'))) throw new Error('gusta hyper upgrade status | start [--to <version>] | report [--json]')
  if (!deps.skipServiceUser && await (deps.handToServiceUser ?? handToServiceUser)(['upgrade', ...args], { ...deps.serviceUser, env, cwd: deps.root })) return
  const output = deps.output ?? (text => process.stdout.write(text))
  if (action === 'report') {
    const report = JSON.parse(await files.readFile(upgradeReportFile(env), 'utf8'))
    output(rest.includes('--json') ? `${JSON.stringify(report)}\n` : reportText(report))
    return report
  }
  const info = await (deps.getPackageInfo ?? getPackageInfo)()
  const service = await create({ env, clock: deps.now, deps: { getPackageInfo: async () => info, readLatest: deps.readLatest, registryRequest: deps.registryRequest } })
  // This command may run from an older copy than the version prod was upgraded to.
  const current = (await selectedVersion(env, files.readlink))?.version ?? info.version
  if (action === 'status') {
    const status = { ...await service.version(), current }
    output(`Current: ${status.current}\nNewest: ${status.latest ?? 'unavailable'}\n`)
    return status
  }
  const version = rest[1] ?? (await service.version()).latest
  if (!versionOK(version) || !newer(version, current)) throw new UpgradeRefusal('Choose a newer published version as major.minor.patch.')
  const { keepVersion, transactionFile, withMove } = await import('./hyper-promote.mjs')
  const tell = teller(deps.report ?? recordReporter({ env, files, call: deps.callLocal }))
  let step
  const enter = name => { step = name; return tell({ state: 'running', from: current, to: version, step }) }
  return withMove(env, files, async () => {
    if (await readIfPresent(files, transactionFile(env)) !== null) throw new UpgradeRefusal('An earlier owner move awaits recovery.')
    const owner = deps.owner ?? await openOwner({ env })
    const stop = () => (deps.stopDev ?? stopDev)({ ...deps, env })
    const earlier = await readUpgradeCandidate(env, files)
    if (earlier && !earlier.baseOnly) throw new UpgradeRefusal('A version candidate is already being checked. Keep or drop it first.')
    if (earlier) {
      await stop()
      await discardUpgradeCandidate(env, files, owner)
    }
    if ((await owner.candidate()).commit) throw new UpgradeRefusal('Keep or drop the existing owner candidate before upgrading.')
    if (await devRunning(env, files, deps.alive)) throw new UpgradeRefusal('A dev instance is already being checked. Keep or drop it first.')
    const candidateFile = upgradeCandidateFile(env), versions = versionRoot(env), destination = path.join(versions, version)
    if ((await versionsInUse(env, files, deps.home ?? homedir()))(destination)) throw new UpgradeRefusal(`Version ${version} is still in use as the running or return version.`)
    await files.mkdir(path.dirname(candidateFile), { recursive: true, mode: 0o700 })
    await files.mkdir(versions, { recursive: true, mode: 0o700 })
    // Without a record, a backup or an install folder is left over.
    await files.rm(upgradeBackupFile(env), { force: true })
    await removeInstallFolders(env, files)
    const executable = path.join(destination, 'node_modules', ...info.name.split('/'), 'bin', 'gusta.mjs')
    const candidate = { version, from: current, executable, directory: destination, baseOnly: true }
    await writeRecord(candidateFile, candidate, files)
    let temporary, installed = false, dev, report
    await enter('install')
    try {
      temporary = await files.mkdtemp(path.join(versions, '.install-'))
      await (deps.installPackage ?? installPackage)({ prefix: temporary, name: info.name, version, env })
      const packageDir = path.join(temporary, 'node_modules', ...info.name.split('/'))
      const metadata = JSON.parse(await files.readFile(path.join(packageDir, 'package.json'), 'utf8'))
      if (metadata.name !== info.name || metadata.version !== version) throw new UpgradeRefusal('The installed package has the wrong name or version.')
      await files.access(path.join(packageDir, 'bin', 'gusta.mjs'))
      await files.rm(destination, { recursive: true, force: true })
      await files.rename(temporary, destination)
      installed = true
      await enter('dev')
      dev = await (deps.startDev ?? startDev)({ ...deps, env, executable })
      await enter('migrate')
      const before = await owner.migrationData()
      await writeRecord(upgradeBackupFile(env), before.backup, files)
      const target = deps.loadMigration ? await deps.loadMigration(executable) : await import(pathToFileURL(path.join(path.dirname(path.dirname(executable)), 'src/hyper-upgrade.mjs')).href)
      if (typeof target.migrateAdditions !== 'function') throw new UpgradeRefusal('The new version cannot migrate owner additions.')
      const migration = await target.migrateAdditions({ owner })
      report = { from: current, to: version, at: new Date((deps.now ?? Date.now)()).toISOString(), additions: migration.additions }
      await files.writeFile(upgradeReportFile(env), `${JSON.stringify(report)}\n`, { mode: 0o600 })
      // Kept in the record: a returned promotion removes the candidate ref, and a second keep needs it.
      if (migration.changed) candidate.commit = await owner.commitCandidate()
      else await files.rm(upgradeBackupFile(env), { force: true })
      candidate.baseOnly = false
      await writeRecord(candidateFile, candidate, files)
    } catch (error) {
      try {
        if (installed) {
          await stop()
          await discardUpgradeCandidate(env, files, owner)
        } else {
          if (temporary) await files.rm(temporary, { recursive: true, force: true })
          await files.rm(candidateFile, { force: true })
        }
      } catch {
        error.cleanup = 'Cleanup did not finish: run gusta hyper owner drop.'
        error.message += ` ${error.cleanup}`
      }
      await tell({ state: 'failed', from: current, to: version, reason: failureReason(error, step) })
      throw error
    }
    // From here a failure keeps the candidate: the version works on dev and the owner can still keep or drop it.
    const done = { ...candidate, address: dev.address, report }
    if (!report.additions.every(item => item.result === 'kept')) {
      await tell({ state: 'waiting', from: current, to: version, report, address: dev.address })
      output(`${reportText(report)}Check ${dev.address}\n`)
      return { ...done, moved: false }
    }
    // Said first: the restart of prod can end this command.
    output(`${reportText(report)}Prod moves to ${version} now. If it does not start, it returns to ${current} by itself.\n`)
    const waits = 'The candidate waits for gusta hyper owner keep or drop.'
    try {
      const result = await reportMove({ tell, env, files, from: current, to: version, report, address: dev.address },
        () => (deps.keepVersion ?? keepVersion)({ candidate, owner, env, files, deps }))
      const moved = result.state === 'kept'
      output(`${result.message}\n${moved || result.state === 'held' ? '' : `${waits}\n`}`)
      if (moved) {
        // Never a failure of the upgrade: prod already runs the new version.
        const unremoved = await removeOlderVersions({ env, files, home: deps.home, alive: deps.alive }).catch(error => {
          process.emitWarning(`The older version folders could not be removed (${error?.code ?? error?.name}).`)
          return []
        })
        if (unremoved.length) {
          await tell({ state: 'done', from: current, to: version, report, unremoved })
          output(`These older version folders could not be removed: ${unremoved.join(', ')}\n`)
        }
      }
      return { ...done, moved }
    } catch (error) {
      output(`The move to prod failed: ${error.message}\n${waits} Check ${dev.address}\n`)
      return { ...done, moved: false }
    }
  })
}
