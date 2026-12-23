// Side-by-side version installation. The running version and the owner's repository stay untouched.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { checkUpdate, newer } from './cli-update.mjs'
import { MIGRATIONS } from './hyper-catalog-migrations.mjs'
import { CONTRACT, hyperStateDir, ownerDir } from './hyper-contract.mjs'
import { startDev } from './hyper-dev.mjs'
import { openOwner } from './hyper-owner.mjs'
import { CATALOG, parseScreenFile, validateDefinition, validateTheme } from './hyper-screens.mjs'
import { handToServiceUser } from './hyper-users.mjs'
import { getPackageInfo } from './package-info.mjs'

export const UPGRADE = { checkMs: 6 * 60 * 60_000 }
const execute = promisify(execFile)
export const upgradeCandidateFile = env => path.join(hyperStateDir(env), 'upgrade-candidate.json')
export const upgradeReportFile = env => path.join(hyperStateDir(env), 'upgrade-report.json')
export const upgradeBackupFile = env => path.join(hyperStateDir(env), 'upgrade-backup.json')
export const versionRoot = env => path.join(path.dirname(path.dirname(ownerDir(env))), 'versions')
const versionOK = value => value === '0.0.0' || newer(value, '0.0.0')

export async function readUpgradeCandidate(env, files = fs) {
  let candidate
  try { candidate = JSON.parse(await files.readFile(upgradeCandidateFile(env), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!versionOK(candidate?.version) || candidate.directory !== path.join(versionRoot(env), candidate.version)
      || typeof candidate.executable !== 'string' || !candidate.executable.startsWith(candidate.directory + path.sep)) throw new Error('The version candidate record is invalid.')
  return candidate
}

export async function discardUpgradeCandidate(env, files = fs, owner = null) {
  const candidate = await readUpgradeCandidate(env, files)
  if (!candidate) return false
  try {
    const backup = JSON.parse(await files.readFile(upgradeBackupFile(env), 'utf8'))
    if (!owner?.restoreMigration) throw new Error('The owner migration backup cannot be restored.')
    await owner.restoreMigration(backup)
    await owner.clearCandidate()
    await files.rm(upgradeBackupFile(env), { force: true })
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  await files.rm(candidate.directory, { recursive: true, force: true })
  await files.rm(upgradeCandidateFile(env), { force: true })
  return true
}

const migrationError = (kind, name, expected) => ({ kind, name: String(name), where: '', expected })

// Plan every addition before writing, so a failed addition never loses or changes any of its files.
export async function migrateAdditions({ owner, catalog = CATALOG, migrations = MIGRATIONS }) {
  const data = await owner.migrationData()
  const themeFile = data.files['theme.json']
  let disabled = [], themeMissing = []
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
  const beforeDisabled = [...new Set(data.disabledThemeTokens ?? [])].sort()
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
  if (!themeMissing.length && themeChanged) { await owner.setDisabledThemeTokens(disabled); wrote = true }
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
  return { version }
}

export function routes(_context, service) {
  return [{ ...CONTRACT.routes.version, handler: () => service.version() }]
}

async function installPackage({ prefix, name, version, env }) {
  await execute('npm', ['install', '--prefix', prefix, '--prefer-offline', '--no-audit', '--no-fund', `${name}@${version}`], { cwd: prefix, env, timeout: 120_000 })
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
  if (action === 'status') {
    const status = await service.version()
    output(`Current: ${status.current}\nNewest: ${status.latest ?? 'unavailable'}\n`)
    return status
  }
  const version = rest[1] ?? (await service.version()).latest
  if (!versionOK(version) || !newer(version, info.version)) throw new Error('Choose a newer published version as major.minor.patch.')
  const { withMove } = await import('./hyper-promote.mjs')
  return withMove(env, files, async () => {
    const candidateFile = upgradeCandidateFile(env), versions = versionRoot(env)
    await files.mkdir(path.dirname(candidateFile), { recursive: true, mode: 0o700 })
    await files.mkdir(versions, { recursive: true, mode: 0o700 })
    try {
      await files.access(path.join(hyperStateDir(env), 'server-dev.json'))
      throw new Error('A dev instance is already being checked. Keep or drop it first.')
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    let lock
    try { lock = await files.open(candidateFile, 'wx', 0o600) }
    catch (error) { if (error.code === 'EEXIST') throw new Error('A version candidate is already being checked.'); throw error }
    let temporary, installed, started = false
    try {
      temporary = await files.mkdtemp(path.join(versions, '.install-'))
      await (deps.installPackage ?? installPackage)({ prefix: temporary, name: info.name, version, env })
      const packageDir = path.join(temporary, 'node_modules', ...info.name.split('/'))
      const metadata = JSON.parse(await files.readFile(path.join(packageDir, 'package.json'), 'utf8'))
      if (metadata.name !== info.name || metadata.version !== version) throw new Error('The installed package has the wrong name or version.')
      await files.access(path.join(packageDir, 'bin', 'gusta.mjs'))
      const destination = path.join(versions, version)
      await files.mkdir(destination, { mode: 0o700 })
      installed = destination
      await files.rename(temporary, destination)
      temporary = null
      const executable = path.join(destination, 'node_modules', ...info.name.split('/'), 'bin', 'gusta.mjs')
      const candidate = { version, from: info.version, executable, directory: destination, baseOnly: true }
      await lock.writeFile(`${JSON.stringify(candidate)}\n`)
      await lock.close(); lock = null
      const dev = await (deps.startDev ?? startDev)({ ...deps, env, executable })
      started = true
      const owner = deps.owner ?? await openOwner({ env })
      const existing = await owner.candidate()
      if (existing.commit) throw new Error('Keep or drop the existing owner candidate before upgrading.')
      const before = await owner.migrationData()
      await files.writeFile(upgradeBackupFile(env), `${JSON.stringify(before.backup)}\n`, { flag: 'wx', mode: 0o600 })
      const target = deps.loadMigration ? await deps.loadMigration(executable) : await import(pathToFileURL(path.join(path.dirname(path.dirname(executable)), 'src/hyper-upgrade.mjs')).href)
      if (typeof target.migrateAdditions !== 'function') throw new Error('The new version cannot migrate owner additions.')
      const migration = await target.migrateAdditions({ owner })
      const report = { from: info.version, to: version, at: new Date((deps.now ?? Date.now)()).toISOString(), additions: migration.additions }
      await files.writeFile(upgradeReportFile(env), `${JSON.stringify(report)}\n`, { mode: 0o600 })
      if (migration.changed) await owner.commitCandidate()
      else await files.rm(upgradeBackupFile(env), { force: true })
      candidate.baseOnly = false
      const candidateTemp = `${candidateFile}.${process.pid}.tmp`
      try { await files.writeFile(candidateTemp, `${JSON.stringify(candidate)}\n`, { mode: 0o600 }); await files.rename(candidateTemp, candidateFile) }
      finally { await files.rm(candidateTemp, { force: true }) }
      output(`${reportText(report)}Check ${dev.address}\n`)
      return { ...candidate, address: dev.address, report }
    } catch (error) {
      if (lock) await lock.close()
      if (!started) {
        if (temporary) await files.rm(temporary, { recursive: true, force: true })
        if (installed) await files.rm(installed, { recursive: true, force: true })
        await files.rm(candidateFile, { force: true })
      }
      throw error
    }
  })
}
