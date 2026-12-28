// Fixed owner commands: only the owner's snapshot moves, never memory or project work.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir, uptime } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { callLocal } from './web-cli.mjs'
import { CONTRACT, hyperStateDir, serverFile } from './web-contract.mjs'
import { devAddress, startDev, stopDev } from './host-dev.mjs'
import { checkProjectRuntime } from './host-doctor.mjs'
import { createJournal } from './web-journal.mjs'
import { openOwner } from './web-owner.mjs'
import { stableCommand, writeHyperUnit } from './host-service.mjs'
import { openTurns } from './web-turns.mjs'
import { discardUpgradeCandidate, previousVersionFile, readUpgradeCandidate, readUpgradeRun, recordReporter, reportMove, teller, upgradeBackupFile, upgradeCandidateFile, UpgradeRefusal, writeRecord } from './host-upgrade.mjs'
import { handToServiceUser, HYPER_RUNTIME, projectAccess, run, servicePath } from './host-users.mjs'
import { leaveAsCut } from './web-waiting.mjs'
import { processAlive } from './loop-control.mjs'
import { effectiveSettings, readGlobalSettings } from './settings.mjs'

export const PROMOTE = { startCheckMs: 60_000, pollMs: 1000, askMs: 5000, freezeMs: 5000, freezePollMs: 50, restoreAttempts: 3 }
const WATCHER = 'gusta-hyper-promote.service'
const PROD_UNIT = 'gusta-hyper.service'
export const transactionFile = env => path.join(hyperStateDir(env), 'owner-transaction.json')
export const resultFile = env => path.join(hyperStateDir(env), 'owner-transaction-result.json')
const execute = promisify(execFile)

async function setPreviousRef(owner, commit) {
  const args = ['-C', owner.dir, 'update-ref', ...(commit ? ['refs/gusta/previous', commit] : ['-d', 'refs/gusta/previous'])]
  await execute('git', args)
}

const skippedIds = result => (result?.skipped ?? []).map(item => item.id)

async function systemctl(call, args) {
  const result = await call('systemctl', ['--user', ...args])
  if (result.code !== 0) throw new Error(`systemctl ${args.join(' ')} failed: ${result.stderr}`)
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

// What an earlier version comes to: it does not know the question or counts the lobby alone, and goes on starting turns.
const EARLIER = 'earlier'

// Whether prod says that a conversation of the lobby or of a room answers a message. `move`: what prod tells the clients
// of the move that asks. With it, "no" also means that prod starts no turn any more. A prod that does not run has no
// open answer. EARLIER: prod cannot say it. null: prod runs and does not answer.
async function askProd({ call, env, files, alive, move }) {
  const signal = AbortSignal.timeout(PROMOTE.askMs)
  let said
  try { said = await call(CONTRACT.localRoutes.owner, { answering: true, ...(move && { move }) }, { env, signal }) }
  catch { return await prodRuns({ env, files, alive }) ? null : false }
  if (said?.answering === true) return true
  return said?.answering === false && said.rooms === true ? false : EARLIER
}

// For a command, which only asks. The journal tells for an earlier version, and only the watcher acts on it.
async function answersOpen({ now, ...ask }) {
  const said = await askProd(ask)
  return said === EARLIER ? workInJournal(ask.env, now) : said
}

// Whether this server installs or updates a project's GUSTA: a kill between two files would leave the project half
// changed. A `running` from before its start is what an earlier server that was killed left, and never gets its end.
function kitWorks(events, env) {
  const last = new Map(events.filter(({ kind }) => kind === 'kit').map(event => [event.data?.id, event]))
  const running = [...last.values()].filter(({ data }) => data?.state === 'running')
  if (!running.length) return false
  const { startedAt } = JSON.parse(nodeFs.readFileSync(serverFile(env), 'utf8'))
  return running.some(({ at }) => !(Date.parse(at) < Date.parse(startedAt)))
}

// Whether the journal of the running server has work that a kill would cut: a turn without an end, or a change of a
// project's GUSTA. An answer that ended just now counts too: its engine still saves the conversation, and a message that
// waited starts the next turn. null: it cannot be read now, or the server is in the middle of a line, which can be the
// start of either. Nothing here may cut that line.
function workInJournal(env, now = Date.now) {
  let torn = false
  const fs = { ...nodeFs, mkdirSync() {}, truncateSync() { torn = true } }
  try {
    const events = createJournal({ dir: path.join(hyperStateDir(env), 'events'), fs }).since(0)
    if (openTurns({ since: () => events }, () => true).length || kitWorks(events, env)) return true
    const ended = events.findLast(({ kind, data }) => kind === 'frame' && ['answer', 'fatal'].includes(data?.type))
    const ago = now() - Date.parse(ended?.at)
    if (ago >= 0 && ago < PROMOTE.pollMs) return true
    return torn ? null : false
  } catch (error) { return error.code === 'ENOENT' && error.syscall === 'scandir' ? false : null }
}

// By the record of the server, which a killed one leaves behind.
async function prodRuns({ env, files, alive = processAlive }) {
  try {
    const { pid, startedAt } = JSON.parse(await files.readFile(serverFile(env), 'utf8'))
    return alive(pid) && !(Date.parse(startedAt) < Date.now() - uptime() * 1000)
  } catch (error) { return error.code !== 'ENOENT' && !(error instanceof SyntaxError) }
}

// Waits without a limit: only the owner's word in prod ends it before the answers do (HYPER-20). A prod that runs and
// does not say is asked again: it can have open answers. True when the watcher has ended prod for the move.
async function waitForAnswers({ sleep, waits, earlier, ...ask }) {
  for (;;) {
    if (await earlier.awake()) {
      const said = await askProd(ask)
      if (said === false || said === EARLIER && !await prodRuns(ask)) return false
      if (said === EARLIER && await earlier.ended()) return true
    }
    await waits()
    await sleep(PROMOTE.pollMs)
  }
}

// The state letter of a process: what follows its name, which stands in brackets and can hold any character.
const readProcessState = async pid => (await fs.readFile(`/proc/${pid}/stat`, 'utf8')).replace(/^.*\) /s, '')[0]

// A stop by systemd sends SIGCONT after its signal, and a woken server can start a turn before SIGTERM reaches it. The
// last setting of a unit counts, wherever its section stands.
const killedByStop = unit => `${unit}\n[Service]\nKillSignal=SIGKILL\n`

// Ends a prod that goes on starting turns: its process stands still for the last look at the journal, and is woken when
// a turn or an install is open or anything fails. `tx.frozen` is on disk from before the freeze until prod runs again or
// has ended.
function earlierProd({ tx, persist, env, files, callSystem, alive, now, sleep, processState = readProcessState }) {
  const signal = name => systemctl(callSystem, ['kill', '--kill-whom=main', `--signal=${name}`, PROD_UNIT])
  const useUnit = async unit => {
    await files.writeFile(tx.unitFile, unit)
    await systemctl(callSystem, ['daemon-reload'])
  }
  let told
  const warn = error => {
    if (told !== error.message) process.emitWarning(`The move waits, prod could not be held still: ${error.message}`)
    told = error.message
  }
  // The signal takes hold a moment after systemctl has returned.
  async function standsStill() {
    const { pid } = JSON.parse(await files.readFile(serverFile(env), 'utf8')), until = now() + PROMOTE.freezeMs
    while (await processState(pid) !== 'T') {
      if (now() >= until) throw new Error('its process goes on.')
      await sleep(PROMOTE.freezePollMs)
    }
  }
  // Whether prod runs as before the freeze. False: it can still stand still, and this has to be called again.
  async function awake() {
    if (!tx.frozen) return true
    try {
      try { await signal('SIGCONT') } catch (error) { if (await prodRuns({ env, files, alive })) throw error }
      await useUnit(tx.fromUnit)
    } catch (error) { warn(error); return false }
    delete tx.frozen
    await persist('waiting')
    return true
  }
  return {
    awake,
    // Whether prod has ended, without a turn or an install cut.
    async ended() {
      if (workInJournal(env, now) !== false) return false
      tx.frozen = true
      await persist('waiting')
      try {
        await signal('SIGSTOP')
        await standsStill()
        if (workInJournal(env, now) === false) {
          await useUnit(killedByStop(tx.fromUnit))
          await systemctl(callSystem, ['stop', PROD_UNIT])
          delete tx.frozen
          return true
        }
      } catch (error) { warn(error) }
      await awake()
      return false
    },
  }
}

// Whether the version that `executable` starts delivers what waited over the restart. null starts the server's first copy.
// 'messages': it delivers the waiting messages, and knows no commands and approvals that waited for the agent tools.
export async function deliversWaiting(executable, files, firstCopy = path.join(path.dirname(HYPER_RUNTIME.bin), 'gusta')) {
  const root = executable ? path.dirname(path.dirname(executable)) : firstCopy
  const has = file => files.access(path.join(root, file)).then(() => true, () => false)
  const read = file => files.readFile(path.join(root, file), 'utf8').catch(() => null)
  // After a return the version it starts can be an older one, which has the former name alone (HYPER-59).
  const source = await read('src/web-waiting.mjs') ?? await read('src/hyper-waiting.mjs')
  if (source === null) return !await has('package.json')
  return /^export function heldFrames\b/m.test(source) || 'messages'
}

const watcherDeps = deps => ({ check: deps.checkPromotion, projectAccess: deps.projectAccess, alive: deps.alive, delivers: deps.deliversWaiting,
  now: deps.now, sleep: deps.sleep, stop: deps.stopDev, setPrevious: deps.setPrevious, processState: deps.processState })

// Does not wait for the watcher: the turn that runs this command would wait for a watcher that waits for the turn.
const startAside = callSystem => systemctl(callSystem, ['start', '--no-block', WATCHER])

const heldMove = tx => ({ state: 'held', commit: tx.toCommit, version: tx.toVersion,
  message: `Not yet: a conversation of the lobby or of a room is answering a message. Prod moves to version ${tx.toVersion} when the open answers end. Nothing more needs to run for it, and the lobby has a button to move now.` })

async function replaceLink(files, file, target) {
  if (target === null) { await files.rm(file, { force: true }); return }
  await files.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  try { await files.rm(temp, { force: true }); await files.symlink(target, temp); await files.rename(temp, file) }
  finally { await files.rm(temp, { force: true }) }
}

// The transaction is durable before the independent user unit is started; replay is safe after a restart.
export async function runVersionWatcher({ env, owner, files = fs, callSystem, callLocal: call, check = checkPromotion, projectAccess: access, alive, delivers = deliversWaiting, now = Date.now, sleep = pause, stop = stopDev, setPrevious = setPreviousRef, processState }) {
  let tx
  try { tx = JSON.parse(await files.readFile(transactionFile(env), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return { state: 'idle' }; throw error }
  const persist = async phase => { tx.phase = phase; await writeRecord(transactionFile(env), tx, files) }
  // `ended`: the watcher has already ended the server that ran.
  const restart = async (executable, ended = false) => {
    await systemctl(callSystem, ['daemon-reload'])
    const delivered = await delivers(executable, files)
    if (delivered === true) return systemctl(callSystem, [ended ? 'start' : 'restart', PROD_UNIT])
    // The stopping server writes down what waits, and the journal has one writer at a time.
    await systemctl(callSystem, ['stop', PROD_UNIT])
    try { leaveAsCut({ env, messages: delivered !== 'messages' }) } catch (error) { process.emitWarning(`What waited is not shown by the earlier version: ${error.code ?? error.name}`) }
    await systemctl(callSystem, ['start', PROD_UNIT])
  }
  const ownerAt = async () => (await owner.candidate()).prod
  const setCommit = async commit => {
    const current = await ownerAt()
    if (current === commit) return
    if (current !== tx.fromCommit && current !== tx.toCommit) throw new Error('The production owner commit changed during promotion.')
    await owner.promote(commit)
  }
  // The transaction ends before anything else may fail, so a rerun of the unit never restarts prod for it again.
  const finish = async result => {
    await writeRecord(resultFile(env), result, files)
    await files.rm(transactionFile(env), { force: true })
    try { await stop({ env }) } catch { process.emitWarning('Dev could not be stopped: check systemctl --user status gusta-hyper-dev.service.') }
    return result
  }
  const notify = async reason => {
    try { await call(CONTRACT.localRoutes.owner, { returned: reason }, { env }) }
    catch { process.emitWarning('The lobby notice of the return could not be posted.') }
  }
  // Until `switching` nothing has changed yet, except that an earlier prod can have ended.
  let ended = false
  if (['prepared', 'waiting'].includes(tx.phase)) {
    ended = await waitForAnswers({ call, env, files, alive, sleep, move: { from: tx.fromVersion, to: tx.toVersion, undo: tx.undo },
      waits: async () => { if (tx.phase !== 'waiting') await persist('waiting') },
      earlier: earlierProd({ tx, persist, env, files, callSystem, alive, now, sleep, processState }) })
  }
  let success = tx.phase === 'kept'
  if (!success && tx.phase !== 'restoring') {
    try {
      await persist('switching')
      await setCommit(tx.toCommit)
      await replaceLink(files, tx.stable, tx.toLink)
      await files.writeFile(tx.unitFile, tx.toUnit)
      await restart(tx.toLink, ended)
      await persist('checking')
      success = await check({ commit: tx.toCommit, version: tx.toVersion, executable: tx.toLink, previousPid: tx.previousPid, known: tx.toSkipped,
        call, env, now, sleep, projectAccess: access, refused: why => { tx.reason = why } })
    } catch { success = false }
    if (success) await persist('kept')
  }
  if (success) {
    if (tx.undo) { await setPrevious(owner, null); await files.rm(previousVersionFile(env), { force: true }) }
    else {
      const backup = path.join(hyperStateDir(env), `upgrade-backup-${tx.toVersion}-${randomUUID()}.json`)
      try { await files.rename(upgradeBackupFile(env), backup); tx.backup = backup } catch (error) { if (error.code !== 'ENOENT') throw error }
      await writeRecord(previousVersionFile(env), tx, files)
    }
    await files.rm(upgradeCandidateFile(env), { force: true })
    return finish({ state: 'kept', commit: tx.toCommit, version: tx.toVersion, message: `Kept version ${tx.toVersion}.` })
  }
  const stuck = { state: 'failed', commit: tx.fromCommit, version: tx.fromVersion, message: 'The start check failed and prod has not passed it after the return. Check systemctl --user status gusta-hyper.service.' }
  tx.restores = (tx.restores ?? 0) + 1
  if (tx.restores > PROMOTE.restoreAttempts) return finish(stuck)
  await persist('restoring')
  await setCommit(tx.fromCommit)
  await setPrevious(owner, tx.fromPrevious ?? null)
  await replaceLink(files, tx.stable, tx.fromLink)
  await files.writeFile(tx.unitFile, tx.fromUnit)
  await restart(tx.fromLink)
  const why = tx.reason ? ` ${tx.reason}` : ''
  let still = ''
  if (!await check({ commit: tx.fromCommit, version: tx.fromVersion, executable: tx.fromLink, known: tx.fromSkipped, call, env, now, sleep, projectAccess: access, refused: text => { still = ` ${text}` } })) {
    await notify(`The new version did not pass its start check, and the previous one has not passed it yet.${why}${still}`)
    return finish(stuck)
  }
  await notify(`The new version did not pass its start check.${why}`)
  return finish({ state: 'returned', commit: tx.fromCommit, version: tx.fromVersion, message: `The start check failed; prod returned to the previous version.${why}` })
}

async function versionMove({ candidate, previous, undo, owner, env, files, call, deps }) {
  const home = deps.home ?? homedir()
  const callSystem = deps.callSystem ?? ((command, args) => run(command, args, { env, timeout: PROMOTE.startCheckMs * 3 + 30_000 }))
  const PATH = deps.PATH ?? await servicePath({ uid: deps.uid ?? process.getuid?.(), home }, { call: callSystem })
  const unitFile = path.join(home, '.config', 'systemd', 'user', PROD_UNIT)
  const fromUnit = await files.readFile(unitFile, 'utf8')
  const stable = stableCommand(env)
  let fromLink = null
  try { fromLink = await files.readlink(stable) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const state = await owner.candidate()
  const running = JSON.parse(await files.readFile(serverFile(env), 'utf8'))
  const previousPid = running.pid
  if (!Number.isInteger(previousPid) || previousPid <= 0) throw new Error('The running production server cannot be identified.')
  // Prod keeps its project root, whatever folder this command was run from.
  const root = running.root ?? fromUnit.match(/^WorkingDirectory=(.*)$/m)?.[1].replaceAll('%%', '%')
  if (!root) throw new Error('The project root of the running production server is unknown.')
  // What prod serves now: no start check asks more than this.
  let served
  try { served = await call(CONTRACT.localRoutes.owner, { check: true, version: true }, { env }) } catch { /* Prod does not answer. */ }
  const fromSkipped = skippedIds(served)
  let toUnit, toLink, toVersion, toCommit, toSkipped
  if (undo) {
    toUnit = previous.fromUnit; toLink = previous.fromLink; toVersion = previous.fromVersion; toCommit = previous.fromCommit
    toSkipped = previous.fromSkipped ?? []
  } else {
    toLink = candidate.executable; toVersion = candidate.version; toCommit = candidate.commit ?? state.commit ?? state.prod
    toSkipped = fromSkipped
    await writeHyperUnit({ name: PROD_UNIT, root, home, env, PATH: `${path.dirname(stable)}:${PATH}`, executable: toLink, fs: { mkdir: async () => {}, writeFile: async (_file, text) => { toUnit = text } } })
  }
  await writeHyperUnit({ name: WATCHER, root, home, env, PATH, executable: fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url)), instance: 'watcher', fs: files })
  await systemctl(callSystem, ['daemon-reload'])
  await systemctl(callSystem, ['enable', WATCHER])
  const tx = { phase: 'prepared', undo, unitFile, stable, fromUnit, toUnit, fromLink, toLink, fromCommit: state.prod, toCommit,
    fromPrevious: state.previous, fromVersion: served?.version ?? (undo ? previous.toVersion : candidate.from), toVersion, fromSkipped, toSkipped, previousPid }
  const held = await answersOpen({ call, env, files, alive: deps.alive, now: deps.now }) !== false
  await files.rm(resultFile(env), { force: true })
  await writeRecord(transactionFile(env), tx, files)
  try {
    if (held) await startAside(callSystem)
    else if (deps.startWatcher) await deps.startWatcher({ env, owner, files, callSystem, callLocal: call, ...watcherDeps(deps) })
    else await systemctl(callSystem, ['start', WATCHER])
  } catch (error) {
    // A watcher that never began changed nothing. Its transaction must not run at the next boot or before a drop.
    let left = null
    try { left = JSON.parse(await files.readFile(transactionFile(env), 'utf8')) } catch (problem) { if (problem.code !== 'ENOENT') throw problem }
    if (left?.phase === 'prepared') await files.rm(transactionFile(env), { force: true })
    // A conversation began to answer after the question above, and this command stopped waiting. The move still comes.
    if (left?.phase === 'waiting') return heldMove(tx)
    throw error
  }
  if (held) return heldMove(tx)
  return JSON.parse(await files.readFile(resultFile(env), 'utf8'))
}

// The caller holds withMove.
export function keepVersion({ candidate, owner, env, files = fs, deps = {} }) {
  return versionMove({ candidate, undo: false, owner, env, files, call: deps.callLocal ?? callLocal, deps })
}

async function settingsFor(deps) {
  if (deps.settings) return deps.settings
  const { settings, errors } = effectiveSettings(null, null, await readGlobalSettings())
  if (errors.length) throw new Error('The global settings have invalid values.')
  return Object.fromEntries(settings.map(({ key, value }) => [key, value]))
}

// No call of the start check may outlast it.
const boundedAccess = options => projectAccess({ ...options, call: (command, args, more) => run(command, args, { ...more, timeout: Math.min(more?.timeout ?? PROMOTE.startCheckMs, PROMOTE.startCheckMs) }) })

// The local control plane must actually answer and serve the expected owner commit, and skip nothing that was not
// skipped before the move (`known`). A move to another version also gives `executable`, what starts it: the project
// user must be able to load it (ARCH-19). `refused` hears why that user could not.
export async function checkPromotion({ commit, version, executable, previousPid, known = [], readFile = fs.readFile, call, env, now = Date.now, sleep = pause, projectAccess: access = boundedAccess, refused }) {
  const deadline = now() + PROMOTE.startCheckMs
  let why
  do {
    try {
      const options = { env, signal: AbortSignal.timeout(Math.max(1, deadline - now())) }
      if (previousPid !== undefined) {
        const pid = JSON.parse(await readFile(serverFile(env), 'utf8')).pid
        if (!Number.isInteger(pid) || pid <= 0 || pid === previousPid) throw new Error('The previous server is still running.')
      }
      await call(CONTRACT.localRoutes.status, undefined, options)
      const result = await call(CONTRACT.localRoutes.owner, { check: true, ...(version && { version: true }) }, options)
      if (result?.commit === commit && (!version || result.version === version) && Array.isArray(result.skipped) && skippedIds(result).every(id => known.includes(id))) {
        if (executable !== undefined) {
          try { await checkProjectRuntime({ access, executable, version, env }) }
          catch (error) { why = error.message; throw error }
        }
        return true
      }
    } catch { /* A restarting or not-yet-ready server is checked again until the deadline. */ }
    if (now() >= deadline) break
    await sleep(Math.min(PROMOTE.pollMs, deadline - now()))
  } while (true)
  if (why) refused?.(why)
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
      if (recentIncomplete || alive) throw new UpgradeRefusal('An earlier owner move is still being checked.')
      try { await files.access(transactionFile(env)); throw new UpgradeRefusal('An earlier owner move awaits recovery.') }
      catch (problem) { if (problem.code !== 'ENOENT') throw problem }
      await files.rm(file, { force: true })
    }
  }
  if (!handle) throw new UpgradeRefusal('An earlier owner move is still being checked.')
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
  let served
  try { served = await call(CONTRACT.localRoutes.owner, { check: true }, { env }) } catch { /* Prod does not answer. */ }
  const known = skippedIds(served)
  if (undo) await owner.returnToPrevious()
  else await owner.promote()
  try { await call(CONTRACT.localRoutes.owner, { changed: true }, { env }) } catch { /* Readiness below decides. */ }
  const checked = await (deps.checkPromotion ?? checkPromotion)({ commit: target, known, call, env, now: deps.now, sleep: deps.sleep })
  if (checked) {
    if (!undo) {
      await (deps.stopDev ?? stopDev)({ ...deps, env, settings })
      await (deps.fs ?? fs).rm(previousVersionFile(env), { force: true })
    }
    return { state: 'kept', commit: target, message: undo ? `Returned to ${target}.` : `Kept ${target}.` }
  }
  if (undo) await owner.promote(before.prod)
  else {
    await owner.returnToPrevious()
    // The return point of the last kept change stays.
    if (before.previous) await (deps.setPrevious ?? setPreviousRef)(owner, before.previous)
  }
  try { await call(CONTRACT.localRoutes.owner, { changed: true }, { env }) } catch { /* The old server may still be returning. */ }
  const restored = await (deps.checkPromotion ?? checkPromotion)({ commit: before.prod, known, call, env, now: deps.now, sleep: deps.sleep })
  if (!restored) throw new Error('The previous owner commit was restored, but prod is still unavailable.')
  await call(CONTRACT.localRoutes.owner, { returned: 'The new state did not pass its start check.' }, { env })
  if (!undo) await (deps.stopDev ?? stopDev)({ ...deps, env, settings })
  return { state: 'returned', commit: before.prod, message: 'The start check failed; prod returned to the previous state.' }
}

export async function ownerCLI(_command, args = [], deps = {}) {
  const [action, ...rest] = args
  if (!['status', 'candidate', 'keep', 'drop', 'undo', '_watch'].includes(action) || rest.some(value => value !== '--json') || (rest.length && (action !== 'status' || rest.length !== 1))) {
    throw new Error('gusta vps owner status [--json] | candidate | keep | drop | undo')
  }
  const env = deps.env ?? process.env, files = deps.fs ?? fs, call = deps.callLocal ?? callLocal
  if (action === '_watch') {
    try { await files.access(transactionFile(env)) } catch (error) { if (error.code === 'ENOENT') return { state: 'idle' }; throw error }
  }
  if (!deps.owner && await (deps.handToServiceUser ?? handToServiceUser)(['owner', ...args], { ...deps.serviceUser, env, cwd: deps.root })) return
  const owner = deps.owner ?? await openOwner({ env })
  if (action === '_watch') {
    const callSystem = deps.callSystem ?? ((command, argv) => run(command, argv, { env, timeout: PROMOTE.startCheckMs + 30_000 }))
    return runVersionWatcher({ env, owner, files, callSystem, callLocal: call, ...watcherDeps(deps) })
  }
  if (action !== 'status') {
    let pending = false
    try { await files.access(transactionFile(env)); pending = true } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (pending) {
      const callSystem = deps.callSystem ?? ((command, argv) => run(command, argv, { env, timeout: PROMOTE.startCheckMs * 3 + 30_000 }))
      if (await answersOpen({ call, env, files, alive: deps.alive, now: deps.now }) !== false) {
        await startAside(callSystem)
        throw new UpgradeRefusal('An earlier owner move has not ended. Try again after the open answers end.')
      }
      if (deps.startWatcher) await deps.startWatcher({ env, owner, files, callSystem, callLocal: call, ...watcherDeps(deps) })
      else await systemctl(callSystem, ['start', WATCHER])
    }
  }
  const settings = await settingsFor(deps)
  const output = deps.output ?? (text => process.stdout.write(text))
  const tell = teller(deps.report ?? recordReporter({ env, files, call }))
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
      if (versionCandidate) {
        await discardUpgradeCandidate(env, files, owner)
        await tell({ state: 'idle' })
      } else await owner.drop()
      return { state: 'dropped', message: 'The candidate was dropped.' }
    })
  } else {
    result = await withMove(env, files, async () => {
      const candidate = await readUpgradeCandidate(env, files)
      let previous = null
      try { previous = JSON.parse(await files.readFile(previousVersionFile(env), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (action === 'undo' && candidate) throw new Error('Keep or drop the version candidate before undoing.')
      if (action === 'keep' && candidate?.baseOnly) throw new Error('The upgrade did not finish. Run gusta vps owner drop, then start the upgrade again.')
      if (action === 'keep' && candidate) {
        const { version: to, from } = candidate, run = await readUpgradeRun(env, files)
        const { report, address } = run?.to === to ? run : {}
        return reportMove({ tell, env, files, from, to, report, address }, () => keepVersion({ candidate, owner, env, files, deps }))
      }
      if (action === 'undo' && previous) return versionMove({ previous, undo: true, owner, env, files, call, deps })
      return moveOwner({ owner, env, call, settings, deps, undo: action === 'undo' })
    })
  }
  output(`${result.message}\n`)
  return result
}
