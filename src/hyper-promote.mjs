// Fixed owner commands: only the owner's snapshot moves, never memory or project work.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { homedir, uptime } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT, hyperStateDir, serverFile } from './hyper-contract.mjs'
import { devAddress, startDev, stopDev } from './hyper-dev.mjs'
import { openOwner } from './hyper-owner.mjs'
import { writeHyperUnit } from './hyper-service.mjs'
import { discardUpgradeCandidate, readUpgradeCandidate, upgradeBackupFile, upgradeCandidateFile, versionRoot } from './hyper-upgrade.mjs'
import { handToServiceUser, run, servicePath } from './hyper-users.mjs'
import { processAlive } from './loop-control.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'

export const PROMOTE = { startCheckMs: 60_000, pollMs: 1000 }
const WATCHER = 'gusta-hyper-promote.service'
const PROD_UNIT = 'gusta-hyper.service'
const transactionFile = env => path.join(hyperStateDir(env), 'owner-transaction.json')
const resultFile = env => path.join(hyperStateDir(env), 'owner-transaction-result.json')
const previousVersionFile = env => path.join(hyperStateDir(env), 'owner-previous-version.json')
const execute = promisify(execFile)

async function setPreviousRef(owner, commit) {
  const args = ['-C', owner.dir, 'update-ref', ...(commit ? ['refs/gusta/previous', commit] : ['-d', 'refs/gusta/previous'])]
  await execute('git', args)
}

async function writeRecord(file, value, files) {
  const temp = `${file}.${process.pid}.tmp`
  try {
    await files.writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 })
    await files.rename(temp, file)
  } finally { await files.rm(temp, { force: true }) }
}

async function systemctl(call, args) {
  const result = await call('systemctl', ['--user', ...args])
  if (result.code !== 0) throw new Error(`systemctl ${args.join(' ')} failed: ${result.stderr}`)
}

async function replaceLink(files, file, target) {
  if (target === null) { await files.rm(file, { force: true }); return }
  await files.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  try { await files.rm(temp, { force: true }); await files.symlink(target, temp); await files.rename(temp, file) }
  finally { await files.rm(temp, { force: true }) }
}

// The transaction is durable before the independent user unit is started; replay is safe after a restart.
export async function runVersionWatcher({ env, owner, files = fs, callSystem, callLocal: call, check = checkPromotion, now, sleep, stop = stopDev, setPrevious = setPreviousRef }) {
  let tx
  try { tx = JSON.parse(await files.readFile(transactionFile(env), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return { state: 'idle' }; throw error }
  const persist = async phase => { tx.phase = phase; await writeRecord(transactionFile(env), tx, files) }
  const restart = async () => { await systemctl(callSystem, ['daemon-reload']); await systemctl(callSystem, ['restart', PROD_UNIT]) }
  const ownerAt = async () => (await owner.candidate()).prod
  const setCommit = async commit => {
    const current = await ownerAt()
    if (current === commit) return
    if (current !== tx.fromCommit && current !== tx.toCommit) throw new Error('The production owner commit changed during promotion.')
    await owner.promote(commit)
  }
  let success = false
  if (tx.phase !== 'restoring') {
    try {
      await persist('switching')
      await setCommit(tx.toCommit)
      await replaceLink(files, tx.stable, tx.toLink)
      await files.writeFile(tx.unitFile, tx.toUnit)
      await restart()
      await persist('checking')
      success = await check({ commit: tx.toCommit, version: tx.toVersion, previousPid: tx.previousPid, call, env, now, sleep })
    } catch { success = false }
  }
  let result
  if (success) {
    if (tx.undo) { await setPrevious(owner, null); await files.rm(previousVersionFile(env), { force: true }) }
    else {
      const backup = path.join(hyperStateDir(env), `upgrade-backup-${tx.toVersion}-${randomUUID()}.json`)
      try { await files.rename(upgradeBackupFile(env), backup); tx.backup = backup } catch (error) { if (error.code !== 'ENOENT') throw error }
      await writeRecord(previousVersionFile(env), tx, files)
    }
    await files.rm(upgradeCandidateFile(env), { force: true })
    result = { state: 'kept', commit: tx.toCommit, version: tx.toVersion, message: `Kept version ${tx.toVersion}.` }
  } else {
    await persist('restoring')
    await setCommit(tx.fromCommit)
    await setPrevious(owner, tx.fromPrevious ?? null)
    await replaceLink(files, tx.stable, tx.fromLink)
    await files.writeFile(tx.unitFile, tx.fromUnit)
    await restart()
    const restored = await check({ commit: tx.fromCommit, version: tx.fromVersion, call, env, now, sleep })
    if (!restored) throw new Error('The previous version was restored, but prod is still unavailable.')
    await call(CONTRACT.localRoutes.owner, { returned: 'The new version did not pass its start check.' }, { env })
    result = { state: 'returned', commit: tx.fromCommit, version: tx.fromVersion, message: 'The start check failed; prod returned to the previous version.' }
  }
  await stop({ env })
  await writeRecord(resultFile(env), result, files)
  await files.rm(transactionFile(env), { force: true })
  return result
}

async function versionMove({ candidate, previous, undo, owner, env, files, call, deps }) {
  const home = deps.home ?? homedir(), root = deps.root ?? process.cwd()
  const callSystem = deps.callSystem ?? ((command, args) => run(command, args, { env, timeout: PROMOTE.startCheckMs * 3 + 30_000 }))
  const PATH = deps.PATH ?? await servicePath({ uid: deps.uid ?? process.getuid?.(), home }, { call: callSystem })
  const unitFile = path.join(home, '.config', 'systemd', 'user', PROD_UNIT)
  const fromUnit = await files.readFile(unitFile, 'utf8')
  const stable = path.join(path.dirname(versionRoot(env)), 'bin', 'gusta')
  let fromLink = null
  try { fromLink = await files.readlink(stable) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const state = await owner.candidate()
  const previousPid = JSON.parse(await files.readFile(serverFile(env), 'utf8')).pid
  if (!Number.isInteger(previousPid) || previousPid <= 0) throw new Error('The running production server cannot be identified.')
  let toUnit, toLink, toVersion, toCommit
  if (undo) {
    toUnit = previous.fromUnit; toLink = previous.fromLink; toVersion = previous.fromVersion; toCommit = previous.fromCommit
  } else {
    toLink = candidate.executable; toVersion = candidate.version; toCommit = state.commit ?? state.prod
    await writeHyperUnit({ name: PROD_UNIT, root, home, env, PATH: `${path.dirname(stable)}:${PATH}`, executable: toLink, fs: { mkdir: async () => {}, writeFile: async (_file, text) => { toUnit = text } } })
  }
  await writeHyperUnit({ name: WATCHER, root, home, env, PATH, executable: fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)), instance: 'watcher', fs: files })
  await systemctl(callSystem, ['daemon-reload'])
  await systemctl(callSystem, ['enable', WATCHER])
  const tx = { phase: 'prepared', undo, unitFile, stable, fromUnit, toUnit, fromLink, toLink, fromCommit: state.prod, toCommit,
    fromPrevious: state.previous, fromVersion: undo ? previous.toVersion : candidate.from, toVersion, previousPid }
  await files.rm(resultFile(env), { force: true })
  await writeRecord(transactionFile(env), tx, files)
  if (deps.startWatcher) await deps.startWatcher({ env, owner, files, callSystem, callLocal: call, check: deps.checkPromotion, now: deps.now, sleep: deps.sleep, stop: deps.stopDev, setPrevious: deps.setPrevious })
  else await systemctl(callSystem, ['start', WATCHER])
  return JSON.parse(await files.readFile(resultFile(env), 'utf8'))
}

async function settingsFor(deps) {
  if (deps.settings) return deps.settings
  const { settings, errors } = effectiveSettings(null, null, await readGlobalSettings())
  if (errors.length) throw new Error('The global settings have invalid values.')
  return Object.fromEntries(settings.map(({ key, value }) => [key, value]))
}

// The local control plane must actually answer and serve the expected owner commit.
export async function checkPromotion({ commit, version, previousPid, readFile = fs.readFile, call, env, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const deadline = now() + PROMOTE.startCheckMs
  do {
    try {
      const options = { env, signal: AbortSignal.timeout(Math.max(1, deadline - now())) }
      if (previousPid !== undefined) {
        const pid = JSON.parse(await readFile(serverFile(env), 'utf8')).pid
        if (!Number.isInteger(pid) || pid <= 0 || pid === previousPid) throw new Error('The previous server is still running.')
      }
      await call(CONTRACT.localRoutes.status, undefined, options)
      const result = await call(CONTRACT.localRoutes.owner, { check: true, ...(version && { version: true }) }, options)
      if (result?.commit === commit && (!version || result.version === version) && Array.isArray(result.skipped) && result.skipped.length === 0) return true
    } catch { /* A restarting or not-yet-ready server is checked again until the deadline. */ }
    if (now() >= deadline) break
    await sleep(Math.min(PROMOTE.pollMs, deadline - now()))
  } while (true)
  return false
}

// An exclusive file serializes keep and undo across commands as well as within a process.
export async function withMove(env, files, fn) {
  const dir = hyperStateDir(env), file = path.join(dir, 'owner-move.lock')
  await files.mkdir(dir, { recursive: true, mode: 0o700 })
  let handle
  for (let attempt = 0; attempt < 2; attempt++) {
    try { handle = await files.open(file, 'wx', 0o600); break }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      let record
      try { record = JSON.parse(await files.readFile(file, 'utf8')) } catch { /* A creator may still be writing it. */ }
      const alive = record && Number.isInteger(record.pid) && Date.parse(record.startedAt) >= Date.now() - uptime() * 1000 && processAlive(record.pid)
      const recentIncomplete = !record && Date.now() - (await files.stat(file)).mtimeMs < PROMOTE.startCheckMs
      if (recentIncomplete || alive) throw new Error('An earlier owner move is still being checked.')
      try { await files.access(transactionFile(env)); throw new Error('An earlier owner move awaits recovery.') }
      catch (problem) { if (problem.code !== 'ENOENT') throw problem }
      await files.rm(file, { force: true })
    }
  }
  if (!handle) throw new Error('An earlier owner move is still being checked.')
  const token = randomUUID()
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), token }))
    return await fn()
  } finally {
    await handle.close()
    try { if (JSON.parse(await files.readFile(file, 'utf8')).token === token) await files.rm(file, { force: true }) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function candidateProblems(candidate) {
  const problems = []
  if (candidate.theme === null) problems.push('The theme is invalid.')
  for (const item of candidate.skipped ?? []) {
    if (item.id === 'theme' && candidate.theme === null) continue
    problems.push(`${item.id}: ${(item.missing ?? []).map(({ name, expected }) => `${name}: ${expected}`).join(', ')}`)
  }
  if (candidate.unlisted?.length) problems.push(`Changed screen files have no addition: ${candidate.unlisted.join(', ')}`)
  return problems
}

// A screen-only move does not restart prod, so the command itself watches and returns it if needed.
async function moveOwner({ owner, env, call, settings, deps, undo }) {
  const before = await owner.candidate()
  const target = undo ? before.previous : before.commit
  if (!target) return { state: 'none', message: undo ? 'There is nothing to undo.' : 'There is no candidate to keep.' }
  if (undo) await owner.returnToPrevious()
  else await owner.promote()
  try { await call(CONTRACT.localRoutes.owner, { changed: true }, { env }) } catch { /* Readiness below decides. */ }
  const checked = await (deps.checkPromotion ?? checkPromotion)({ commit: target, call, env, now: deps.now, sleep: deps.sleep })
  if (checked) {
    if (!undo) {
      await (deps.stopDev ?? stopDev)({ ...deps, env, settings })
      await (deps.fs ?? fs).rm(previousVersionFile(env), { force: true })
    }
    return { state: 'kept', commit: target, message: undo ? `Returned to ${target}.` : `Kept ${target}.` }
  }
  if (undo) await owner.promote(before.prod)
  else await owner.returnToPrevious()
  try { await call(CONTRACT.localRoutes.owner, { changed: true }, { env }) } catch { /* The old server may still be returning. */ }
  const restored = await (deps.checkPromotion ?? checkPromotion)({ commit: before.prod, call, env, now: deps.now, sleep: deps.sleep })
  if (!restored) throw new Error('The previous owner commit was restored, but prod is still unavailable.')
  await call(CONTRACT.localRoutes.owner, { returned: 'The new state did not pass its start check.' }, { env })
  if (!undo) await (deps.stopDev ?? stopDev)({ ...deps, env, settings })
  return { state: 'returned', commit: before.prod, message: 'The start check failed; prod returned to the previous state.' }
}

export async function ownerCLI(_command, args = [], deps = {}) {
  const [action, ...rest] = args
  if (!['status', 'candidate', 'keep', 'drop', 'undo', '_watch'].includes(action) || rest.some(value => value !== '--json') || (rest.length && (action !== 'status' || rest.length !== 1))) {
    throw new Error('gusta hyper owner status [--json] | candidate | keep | drop | undo')
  }
  const env = deps.env ?? process.env, files = deps.fs ?? fs, call = deps.callLocal ?? callLocal
  if (action === '_watch') {
    try { await files.access(transactionFile(env)) } catch (error) { if (error.code === 'ENOENT') return { state: 'idle' }; throw error }
  }
  if (!deps.owner && await (deps.handToServiceUser ?? handToServiceUser)(['owner', ...args], { ...deps.serviceUser, env, cwd: deps.root })) return
  const owner = deps.owner ?? await openOwner({ env })
  if (action === '_watch') {
    const callSystem = deps.callSystem ?? ((command, argv) => run(command, argv, { env, timeout: PROMOTE.startCheckMs + 30_000 }))
    return runVersionWatcher({ env, owner, files, callSystem, callLocal: call, check: deps.checkPromotion, now: deps.now, sleep: deps.sleep, stop: deps.stopDev, setPrevious: deps.setPrevious })
  }
  if (action !== 'status') {
    let pending = false
    try { await files.access(transactionFile(env)); pending = true } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (pending) {
      const callSystem = deps.callSystem ?? ((command, argv) => run(command, argv, { env, timeout: PROMOTE.startCheckMs * 3 + 30_000 }))
      if (deps.startWatcher) await deps.startWatcher({ env, owner, files, callSystem, callLocal: call, check: deps.checkPromotion, now: deps.now, sleep: deps.sleep, stop: deps.stopDev, setPrevious: deps.setPrevious })
      else await systemctl(callSystem, ['start', WATCHER])
    }
  }
  const settings = await settingsFor(deps)
  const output = deps.output ?? (text => process.stdout.write(text))
  let result
  if (action === 'status') {
    const state = await owner.candidate()
    const versionCandidate = await readUpgradeCandidate(env, files)
    let previousVersion = null
    try { previousVersion = JSON.parse(await files.readFile(previousVersionFile(env), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    let running = false
    try { running = Boolean(JSON.parse(await files.readFile(path.join(hyperStateDir(env), 'server-dev.json'), 'utf8')).control) } catch { /* No dev instance. */ }
    const candidate = state.commit ?? versionCandidate?.version ?? null
    result = { prod: state.prod, previous: previousVersion?.fromVersion ?? state.previous, candidate, dev: Boolean(candidate && running), address: candidate && running ? devAddress(settings) : null }
    output(rest.includes('--json') ? `${JSON.stringify(result)}\n` : `prod: ${result.prod}\ncandidate: ${result.candidate ?? 'none'}\ndev: ${result.address ?? 'not running'}\nreturn: ${result.previous ?? 'none'}\n`)
    return result
  }
  if (action === 'candidate') {
    return withMove(env, files, async () => {
      if (await readUpgradeCandidate(env, files)) throw new Error('A version candidate is already being checked.')
      const state = await owner.candidate(), problems = candidateProblems(state)
      if (problems.length) throw new Error(problems.join('\n'))
      const commit = await owner.commitCandidate()
      const started = await (deps.startDev ?? startDev)({ ...deps, env, settings })
      result = { state: 'candidate', commit, address: started.address ?? devAddress(settings) }
      output(`Check ${result.address}\n`)
      return result
    })
  }
  if (action === 'drop') {
    result = await withMove(env, files, async () => {
      const versionCandidate = await readUpgradeCandidate(env, files)
      await (deps.stopDev ?? stopDev)({ ...deps, env, settings })
      if (versionCandidate) await discardUpgradeCandidate(env, files, owner)
      else await owner.drop()
      return { state: 'dropped', message: 'The candidate was dropped.' }
    })
  } else {
    result = await withMove(env, files, async () => {
      const candidate = await readUpgradeCandidate(env, files)
      let previous = null
      try { previous = JSON.parse(await files.readFile(previousVersionFile(env), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (action === 'undo' && candidate) throw new Error('Keep or drop the version candidate before undoing.')
      if (action === 'keep' && candidate || action === 'undo' && previous) return versionMove({ candidate, previous, undo: action === 'undo', owner, env, files, call, deps })
      return moveOwner({ owner, env, call, settings, deps, undo: action === 'undo' })
    })
  }
  output(`${result.message}\n`)
  return result
}
