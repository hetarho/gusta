// The hosted product of each project (ARCH-32, HYPER-48): publishing a commit of the release branch, returning to a
// kept version, stopping and starting the product, and bringing it back when the server starts.
// This module has no route. Every operation takes a project id and answers `{ ok: true, … }` or `{ ok: false, reason }`
// without throwing. `refused: true` marks a request that changed nothing, such as one made during a publishing.
// No answer holds a saved value: reasons and build records are masked by the store.
//
// The state of a project:
//   hosting      false on a server without the project user, with `reason`
//   state        `publishing`, `stopped`, `failed`, `running` or `not set up`. `failed`: the last publishing failed, or
//                the published version is not up. `running` tells whether the published version is up either way.
//   commands     whether the build and the serve command are kept
//   commit       {id, subject, at, publishedAt, version} of the published version, or null
//   ahead        commits of the release branch that the published one lacks. With a remote its branch as last fetched
//                counts. null when nothing is published or Git cannot tell.
//   versions     the kept ones, oldest first: {id, commit, subject, committedAt, publishedAt, published}
//   lastBuild    {version, commit, ok, reason, at} of the last publishing, or null
//   valuesNewer  the saved values differ from the copy the published version runs with
//   keepsEnding  the published version was left stopped after too many starts
//   publishing   {step, commit} while a version is published or returned to. Steps: prepare, build, start.
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createLiveStore, LIVE } from './hyper-live-store.mjs'
import { createLiveUnits, unitName, unitPrefix } from './hyper-live-units.mjs'
import { freePort } from './hyper-preview-cli.mjs'
import { HYPER_USERS, projectAccess } from './hyper-users.mjs'
import { atomicJSON, readJSON } from './loop-control.mjs'
import { branchPlan, readSettings } from './settings.mjs'
import { probeView } from './vibe-ab.mjs'
import { worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'

// `pollMs`: the pause between two requests to a version that has not answered. `probeMs`: the time one request gets.
const WAIT = { pollMs: 500, probeMs: 2000 }
const HASH = /^[0-9a-f]{7,64}$/
// The build record of a publishing that failed. Version ids never have a dot.
const FAILED = 'failed.attempt'
const NO_USERS = `This server has no ${HYPER_USERS.project} user, so it hosts nothing. Run gusta hyper.`
const NOTHING = 'Nothing is published yet.'

export const DEFAULTS = {
  // Runs as the project user in a folder of that user (src/workspace.mjs).
  git, freePort, sleep: pause,
  // Whether the version on that port answers `/` with a status below 500.
  probe: async port => (await probeView(`http://127.0.0.1:${port}/`, WAIT.probeMs)).ok,
  settings: async root => (await readSettings({ root })).values,
  // Where the worktrees of a project are, a preview's included. Pruning takes the worktrees of session branches
  // alone (src/prune.mjs), and a version's is detached.
  treeHome: async root => worktreeHome(await inspectWorkspace({ targetRoot: root })),
}

const refuse = message => Object.assign(new Error(message), { refused: true })
const isCommand = value => typeof value === 'string' && value.trim() !== ''
const warn = (what, error) => process.emitWarning(`${what} (${error?.code ?? error?.message ?? error}).`)

// The end of `text`, LIVE.recordBytes at most, from the start of a line when it is longer.
function capped(text) {
  const bytes = Buffer.from(text)
  if (bytes.length <= LIVE.recordBytes) return text
  const tail = bytes.subarray(bytes.length - LIVE.recordBytes)
  return tail.subarray(tail.indexOf(10) + 1 || tail.length).toString('utf8')
}

/** @param {import('./hyper-contract.mjs').HyperContext} context */
export async function create({ env, services, clock, deps: injected }) {
  // Other services share `deps`, so the overrides of this one sit under its own name.
  const deps = { ...DEFAULTS, ...injected?.live }
  const store = deps.store ?? createLiveStore({ env })
  const units = deps.units ?? createLiveUnits({ env, deps: { projectAccess: injected?.projectAccess, folder: store.folder } })
  // Without the two users nothing here runs as another user than the server's (ARCH-18).
  const hosting = await (injected?.projectAccess ?? projectAccess)({ env }).then(Boolean, () => false)
  const now = () => new Date(clock()).toISOString()
  // A reason is told even when the values that would be masked in it cannot be read.
  const masked = (project, text) => { try { return store.mask(project, text) } catch { return 'The saved values of the product could not be read.' } }
  // project → {what, step, commit}: one change of a product at a time.
  const busy = new Map()

  const buildFile = (project, name) => path.join(store.folder(project), 'build', `${name}.json`)
  const saveBuild = (project, name, { output, reason, ...record }) => atomicJSON(buildFile(project, name),
    { ...record, reason: reason && store.mask(project, reason), output: capped(store.mask(project, output)) })
  const readBuild = (project, name) => readJSON(buildFile(project, name)).catch(() => null)
  const dropBuild = (project, name) => rm(buildFile(project, name), { force: true })

  async function rootOf(project) {
    const found = await services.projects?.find(project)
    if (found?.id !== project) throw refuse('The server has no project of that id.')
    return found.root
  }

  // The branch a product is published from and its tip: the remote's when the project has a remote.
  async function release(root, { fetch = false } = {}) {
    const plan = branchPlan(await deps.settings(root))
    const branch = plan.deploy ?? plan.land
    if (!branch) throw refuse('The project has no release branch. Set deploy or land in its settings.')
    const remotes = (await deps.git(root, ['remote'])).split('\n').filter(Boolean)
    const remote = remotes.includes('origin') ? 'origin' : remotes[0]
    const ref = remote ? `refs/remotes/${remote}/${branch}` : `refs/heads/${branch}`
    // Git's own message can quote the address of the remote.
    if (remote && fetch) await deps.git(root, ['fetch', '--quiet', remote, `+refs/heads/${branch}:${ref}`]).catch(() => { throw refuse(`The release branch ${branch} could not be fetched from ${remote}.`) })
    const tip = (await deps.git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim()
    if (!tip) throw refuse(`The release branch ${branch} has no commit${remote ? ` on ${remote}` : ''}.`)
    return { branch, tip }
  }

  // Runs one change of a product. A second one of the same project is refused until the first has ended.
  async function alone(project, what, work) {
    if (!hosting) return { ok: false, refused: true, reason: NO_USERS }
    const running = busy.get(project)
    if (running) return { ok: false, refused: true, reason: `The product is ${running.what} now. Try again when that has ended.` }
    const progress = { what, step: 'prepare', commit: null }
    busy.set(project, progress)
    try { return await work(progress) }
    catch (error) { return { ok: false, ...(error.refused ? { refused: true } : {}), reason: masked(project, error.message) } }
    finally { busy.delete(project) }
  }

  const publishedOf = record => record.versions.find(version => version.id === record.published) ?? null
  const startUnit = (project, version, serve) => units.start({ project, version: version.id, cwd: version.worktree,
    port: version.port, command: serve, envFile: store.copyFile(project, version.id) })

  // Starts `version` beside what runs. Returns why it does not answer, or null once `/` answered below 500.
  async function startBeside(project, version, serve) {
    const started = await startUnit(project, version, serve)
    if (!started.ok) return started.reason
    const unit = unitName(project, version.id)
    for (const until = clock() + LIVE.answerMs; ;) {
      if (await deps.probe(version.port)) return null
      const state = await units.running(unit)
      if (state.ok && state.keepsEnding) return 'The product kept ending when it was started.'
      if (clock() >= until) return `The product did not answer on its port within ${LIVE.answerMs / 1000} seconds.`
      await deps.sleep(WAIT.pollMs)
    }
  }

  // Everything a version holds except its line in the record.
  async function discard(project, root, { id, worktree }) {
    const stopped = await units.stop(unitName(project, id))
    if (!stopped.ok) warn(`The unit of version ${id} was not stopped`, stopped.reason)
    await deps.git(root, ['worktree', 'remove', '--force', worktree]).catch(error => warn(`The worktree of version ${id} was not removed`, error))
    store.dropCopy(project, id)
    await dropBuild(project, id)
    await rm(units.outputFile(project, id), { force: true })
  }

  // The record names `version` first, and only then does the unit of the one before it stop: a restart between the
  // two is repaired by `restore`.
  async function swap(project, root, before, version, commands) {
    if (commands || before.stopped) store.write(project, { ...store.read(project), ...commands, stopped: false })
    const dropped = store.keep(project, version)
    if (before.published && before.published !== version.id) {
      const stopped = await units.stop(unitName(project, before.published))
      if (!stopped.ok) warn(`The unit of version ${before.published} was not stopped`, stopped.reason)
    }
    for (const old of dropped) await discard(project, root, old)
  }

  /**
   * Publishes the tip of the release branch, or the commit `commit` names when it is on that branch.
   * `commands` {build, serve} are used for this publishing and kept once it has taken over.
   * `onStep({step, commit})` is called at each step.
   */
  const publish = (project, { commit: named, commands, onStep } = {}) => alone(project, 'being published', async progress => {
    const before = store.read(project)
    const build = commands?.build ?? before.build, serve = commands?.serve ?? before.serve
    if (!isCommand(build) || !isCommand(serve)) throw refuse('The product has no build and serve command yet. Ask the coordinator of the project to host it.')
    const step = name => { progress.step = name; onStep?.({ step: name, commit: progress.commit }) }
    const root = await rootOf(project)
    const { branch, tip } = await release(root, { fetch: true })
    let commit = tip
    if (named !== undefined) {
      if (typeof named !== 'string' || !HASH.test(named)) throw refuse('A commit is named by its hash.')
      commit = (await deps.git(root, ['rev-parse', '--verify', '--quiet', `${named}^{commit}`], [1]))?.trim()
      const onBranch = commit && await deps.git(root, ['merge-base', '--is-ancestor', commit, tip], [1]) !== null
      if (!onBranch) throw refuse(`The commit ${named.slice(0, 12)} is not on the release branch ${branch}.`)
    }
    const [, committedAt, subject] = (await deps.git(root, ['show', '-s', '--format=%H%n%cI%n%s', commit])).split('\n')
    const at = now(), stamp = `${clock().toString(36)}-${commit.slice(0, 8)}`, taken = new Set(before.versions.map(version => version.id))
    let id = stamp
    for (let n = 2; taken.has(id); n += 1) id = `${stamp}-${n}`
    progress.commit = commit
    step('build')
    const version = { id, commit, worktree: path.join(await deps.treeHome(root), `live-${id}`), subject, committedAt, publishedAt: at }
    await deps.git(root, ['worktree', 'prune'])
    await deps.git(root, ['worktree', 'add', '--quiet', '--detach', version.worktree, commit])
    let output = '', reason
    try {
      const envFile = store.copyValues(project, id)
      const built = await units.build({ project, version: id, cwd: version.worktree, command: build, envFile })
      output = built.output ?? ''
      reason = built.ok ? null : built.reason
      if (!reason) {
        step('start')
        // Taken after the build: a port that was free before it may be another's by now.
        version.port = await deps.freePort(env)
        reason = await startBeside(project, version, serve)
      }
    } catch (error) { reason = error.message }
    if (reason) {
      // Masked while the copy of the values that the build saw is still there.
      await saveBuild(project, FAILED, { version: id, commit, ok: false, reason, at, output }).catch(error => warn('The build record was not kept', error))
      await discard(project, root, version)
      return { ok: false, reason: store.mask(project, reason), version: id, commit }
    }
    await swap(project, root, before, version, commands && { build, serve })
    await saveBuild(project, id, { version: id, commit, ok: true, reason: null, at, output }).catch(error => warn('The build record was not kept', error))
    await dropBuild(project, FAILED)
    return { ok: true, version: id, commit }
  })

  // Gives the address to a kept version: started on a new port and swapped as a new version is, without a build.
  // It runs with the copy of the values it was built with.
  const returnTo = (project, id) => alone(project, 'being published', async progress => {
    const before = store.read(project), kept = before.versions.find(version => version.id === id)
    if (!kept) throw refuse('That version is not kept.')
    if (before.published === id) throw refuse('That version is the published one.')
    if (!isCommand(before.serve)) throw refuse('The product has no serve command.')
    const root = await rootOf(project)
    Object.assign(progress, { step: 'start', commit: kept.commit })
    const version = { ...kept, port: await deps.freePort(env), publishedAt: now() }
    const reason = await startBeside(project, version, before.serve)
    if (reason) {
      await units.stop(unitName(project, id))
      return { ok: false, reason: store.mask(project, reason), version: id, commit: kept.commit }
    }
    await swap(project, root, before, version)
    await dropBuild(project, FAILED)
    return { ok: true, version: id, commit: kept.commit }
  })

  const stop = project => alone(project, 'being stopped', async () => {
    const record = store.read(project)
    if (!record.published) throw refuse(NOTHING)
    store.write(project, { ...record, stopped: true })
    const stopped = await units.stop(unitName(project, record.published))
    return stopped.ok ? { ok: true } : { ok: false, reason: store.mask(project, stopped.reason) }
  })

  const start = project => alone(project, 'being started', async () => {
    const record = store.read(project), version = publishedOf(record)
    if (!version) throw refuse(NOTHING)
    store.write(project, { ...record, stopped: false })
    const state = await units.running(unitName(project, version.id))
    if (state.ok && state.running) return { ok: true }
    const started = await startUnit(project, version, record.serve)
    return started.ok ? { ok: true } : { ok: false, reason: store.mask(project, started.reason) }
  })

  // Stops the product and takes its versions, values and record away. The project's folder may be gone by then.
  const remove = project => alone(project, 'being removed', async () => {
    const listed = await units.list(unitPrefix(project))
    if (!listed.ok) return { ok: false, reason: listed.reason }
    for (const unit of listed.units) {
      const stopped = await units.stop(unit)
      if (!stopped.ok) return { ok: false, reason: stopped.reason }
    }
    const root = await rootOf(project).catch(() => null)
    for (const { id, worktree } of store.read(project).versions) {
      if (root) await deps.git(root, ['worktree', 'remove', '--force', worktree]).catch(error => warn(`The worktree of version ${id} was not removed`, error))
    }
    store.remove(project)
    return { ok: true }
  })

  // After a restart one version is up for each product, the recorded one (ARCH-32).
  async function restore() {
    const wanted = new Set()
    for (const project of store.projects()) {
      try {
        const record = store.read(project), version = publishedOf(record)
        if (!version || record.stopped) continue
        const unit = unitName(project, version.id)
        wanted.add(unit)
        const state = await units.running(unit)
        if (!state.ok) throw new Error(state.reason)
        if (state.running) continue
        const started = await startUnit(project, version, record.serve)
        if (!started.ok) throw new Error(started.reason)
      } catch (error) { warn(`The product of project ${project} was not started`, error) }
    }
    const listed = await units.list()
    if (!listed.ok) return warn('The product units were not checked', listed.reason)
    for (const unit of listed.units.filter(name => !wanted.has(name))) {
      const stopped = await units.stop(unit)
      if (!stopped.ok) warn(`The unit ${unit} was not stopped`, stopped.reason)
    }
  }

  async function state(project) {
    const none = { state: 'not set up', running: false, commands: false, commit: null, ahead: null, versions: [], lastBuild: null, valuesNewer: false, keepsEnding: false, publishing: null }
    if (!hosting) return { hosting: false, reason: NO_USERS, ...none }
    const record = store.read(project), published = publishedOf(record), change = busy.get(project)
    const unit = published && !record.stopped ? await units.running(unitName(project, published.id)) : null
    const running = Boolean(unit?.ok && unit.running)
    const newest = record.versions.at(-1)
    const last = await readBuild(project, FAILED) ?? (newest ? await readBuild(project, newest.id) : null)
    const commands = isCommand(record.build) && isCommand(record.serve)
    let ahead = null
    if (published) {
      try {
        const root = await rootOf(project)
        ahead = Number((await deps.git(root, ['rev-list', '--count', `${published.commit}..${(await release(root)).tip}`])).trim())
      } catch { /* Told as unknown. */ }
    }
    return {
      hosting: true,
      state: change?.what === 'being published' ? 'publishing' : !published && !last ? 'not set up' : published && record.stopped ? 'stopped'
        : last?.ok === false || !running ? 'failed' : 'running',
      running, commands,
      commit: published && { id: published.commit, subject: published.subject, at: published.committedAt, publishedAt: published.publishedAt, version: published.id },
      ahead: Number.isInteger(ahead) ? ahead : null,
      versions: record.versions.map(({ id, commit, subject, committedAt, publishedAt }) => ({ id, commit, subject, committedAt, publishedAt, published: id === record.published })),
      lastBuild: last && { version: last.version, commit: last.commit, ok: last.ok, reason: last.reason, at: last.at },
      valuesNewer: Boolean(published) && !store.copyIsCurrent(project, published.id),
      keepsEnding: Boolean(unit?.ok && unit.keepsEnding),
      publishing: change?.what === 'being published' ? { step: change.step, commit: change.commit } : null,
    }
  }

  // The record of one build with what it printed, or null. `version` is a kept one or that of the failed publishing.
  // Masked again: a value saved since may stand in an older record.
  async function buildRecord(project, version) {
    const failed = await readBuild(project, FAILED)
    const record = failed?.version === version ? failed : store.read(project).versions.some(kept => kept.id === version) ? await readBuild(project, version) : null
    return record && { ...record, reason: record.reason && store.mask(project, record.reason), output: store.mask(project, String(record.output ?? '')) }
  }

  if (hosting) await restore().catch(error => warn('The hosted products were not restored', error))

  return { hosting, state, publish, returnTo, stop, start, remove, buildRecord }
}
