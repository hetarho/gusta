// The hosted product of each project (ARCH-32, WEB-48): publishing a commit of the release branch, returning to a
// kept version, stopping and starting the product, and bringing it back when the server starts.
// The changes of a product take a project id and answer `{ ok: true, … }` or `{ ok: false, reason }` without throwing.
// `refused: true` marks a request that changed nothing, such as one made during a publishing.
// No answer and no event holds a secret value: reasons, commit subjects, build records and output are masked by the
// store, and only the two values routes answer an open one. The state, the routes and the `live` event are described at
// LiveState in src/web-contract.mjs.
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { CONTRACT, notHosting } from './web-contract.mjs'
import { createLiveHosts } from './publish-live-hostnames.mjs'
import { createLiveRequests } from './publish-live-requests.mjs'
import { createLiveStore, LIVE } from './publish-live-store.mjs'
import { createLiveUnits, unitName, unitPrefix } from './publish-live-units.mjs'
import { freePort } from './publish-preview-cli.mjs'
import { PRODUCT_LABEL } from './publish-preview-server.mjs'
import { labelFor, slug } from './publish-previews.mjs'
import { openHosts } from './publish-sites.mjs'
import { HOST_USERS, projectAccess } from './host-users.mjs'
import { atomicJSON, readJSON } from './loop-control.mjs'
import { branchPlan, readSettings } from './settings.mjs'
import { probeView } from './vibe-ab.mjs'
import { runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { inspectWorkspace } from './workspace.mjs'

// `pollMs`: the pause between two requests to a version that has not answered. `probeMs`: the time one request gets.
// `removeMs`: the pause of a removal between two tries. `proxyMs`: how long it waits for the proxy, which one change at
// a time may hold for minutes while a certificate is issued.
const WAIT = { pollMs: 500, probeMs: 2000, removeMs: 5000, proxyMs: 600_000 }
// `freshMs`: how long the answer of a remote about its release branch counts for the state. `stateMs`: how long the
// state waits for one. `requestMs`: how long a request of a session does, less than its command waits. `publishMs`: how
// long a publishing does.
const ASK = { freshMs: 15_000, stateMs: 10_000, requestMs: 15_000, publishMs: 300_000 }
// How often the server asks whether a published version was left stopped, which nothing else tells it.
const WATCH_MS = 30_000
// The newest lines of a version's output that one read answers.
const OUTPUT_LINES = 200
const PUBLISHING = 'being published', STOPPING = 'being stopped', STARTING = 'being started', REMOVING = 'being removed'
// What stands before the project in a product's label, as a preview's name does.
const PRODUCT_NAME = PRODUCT_LABEL.replace(/-+$/, '')
// What a `live` event calls the end of a change, done or failed. Removing a project tells nothing.
const ENDS = { [PUBLISHING]: ['published', 'failed'], [STOPPING]: ['stopped', 'stop-failed'], [STARTING]: ['started', 'start-failed'] }
const HASH = /^[0-9a-f]{7,64}$/
// The build record of a publishing that failed. Version ids never have a dot.
const FAILED = 'failed.attempt'
const NO_USERS = `This server has no ${HOST_USERS.project} user, so it hosts nothing. Run gusta vps.`
const NOTHING = 'Nothing is published yet.'

// Git as the project user from its first call (ARCH-18). `git` of src/workspace.mjs is not used here: it asks as the
// server's own user first, and Git runs the hooks and filters of a project with the rights of whoever calls it.
// Answers stdout, or null for an exit code in `allowed`. `limitMs` ends a call that takes longer.
const projectGit = users => async (cwd, args, allowed = [], { limitMs } = {}) => {
  // `timeout` runs as the project user too: the server may not end a process of another user.
  const limit = limitMs ? ['timeout', '-k', '5', String(limitMs / 1000)] : []
  const { code, stdout, stderr } = await users.as(['env', 'LC_ALL=C', 'GIT_OPTIONAL_LOCKS=0', 'GIT_TERMINAL_PROMPT=0', ...limit, 'git', '-C', cwd, ...args], { timeout: 0 })
  if (code === 0) return stdout
  if (allowed.includes(code)) return null
  throw Object.assign(new Error(`git ${args[0]} failed: ${String(stderr ?? '').trim().slice(-500) || `exit code ${code}`}`), { code, stderr })
}

// `git` is projectGit unless it is injected.
export const DEFAULTS = {
  freePort, sleep: pause,
  // Calls `work` again and again, and returns the function that ends it.
  every: (ms, work) => {
    const timer = setInterval(work, ms)
    timer.unref()
    return () => clearInterval(timer)
  },
  // Whether the version on that port answers `/` with a status below 500.
  probe: async port => (await probeView(`http://127.0.0.1:${port}/`, WAIT.probeMs)).ok,
  settings: async root => (await readSettings({ root })).values,
  // Where the worktrees of a project are, a preview's included. Pruning takes the worktrees of session branches
  // alone (src/prune.mjs), and a version's is detached.
  treeHome: async (root, git) => worktreeHome(await inspectWorkspace({ targetRoot: root }, git)),
  // Where the product of a project keeps its data (WEB-48): one folder for every version, in the project's runtime folder.
  dataDir: async (root, git) => path.join(runtimeRoot(await inspectWorkspace({ targetRoot: root }, git)), 'live-data'),
  log: line => process.stderr.write(`${line}\n`),
}

const refuse = message => Object.assign(new Error(message), { refused: true })
// The refusal of a route.
const answerWith = (statusCode, message) => Object.assign(new Error(message), { statusCode })
const isCommand = value => typeof value === 'string' && value.trim() !== ''
const warn = (what, error) => process.emitWarning(`${what} (${error?.code ?? error?.message ?? error}).`)

// The end of `text`, LIVE.recordBytes at most, from the start of a line when it is longer.
function capped(text) {
  const bytes = Buffer.from(text)
  if (bytes.length <= LIVE.recordBytes) return text
  const tail = bytes.subarray(bytes.length - LIVE.recordBytes)
  return tail.subarray(tail.indexOf(10) + 1 || tail.length).toString('utf8')
}

/** @param {import('./web-contract.mjs').WebContext} context */
export async function create({ env, settings, services, clock, journal, deps: injected }) {
  // Other services share `deps`, so the overrides of this one sit under its own name.
  const deps = { ...DEFAULTS, ...injected?.live }
  const store = deps.store ?? createLiveStore({ env })
  const units = deps.units ?? createLiveUnits({ env, deps: { projectAccess: injected?.projectAccess, folder: store.folder } })
  // Without the two users nothing here runs as another user than the server's (ARCH-18).
  const users = await (injected?.projectAccess ?? projectAccess)({ env }).catch(() => null)
  const hosting = Boolean(users)
  const git = deps.git ?? projectGit(users)
  const now = () => new Date(clock()).toISOString()
  // A reason is told even when the values that would be masked in it cannot be read.
  const masked = (project, text) => { try { return store.mask(project, text) } catch { return 'The saved values of the product could not be read.' } }
  // project → {what, step, commit, overtakes, stopped}: one change of a product at a time. `overtakes` is the id of the request that
  // waited when a publishing began. The one a press on a card publishes does not wait any more by then.
  // `stopped`, of a stop or a start: the flag of the record before it, which the state tells until the change has ended.
  // `ended` resolves when the change has.
  const busy = new Map()
  // Projects whose product is being removed. No change of one begins.
  const removing = new Set()
  // ref of a project → {at, answered}: the last fetch of its release branch, and whether the remote answered it.
  const fetches = new Map()
  // Projects whose published version was told to keep ending.
  const ending = new Set()
  // Why the port of a product could not be checked, as told last.
  let unchecked

  // A journal that cannot be written does not end a change of a product.
  function tell(project, change, data = {}) {
    try { journal.append(`room:${project}`, 'live', { change, ...data }) } catch (error) { warn('A change of a product was not told', error) }
  }
  function stepTo(project, progress, step) {
    progress.step = step
    // Past the first step the publishing is not refused any more.
    if (step !== 'prepare' && progress.overtakes) {
      try { requests.overtake(project, progress.overtakes) } catch (error) { warn('A waiting publish request was not ended', error) }
      progress.overtakes = null
    }
    tell(project, 'publishing', { step, commit: progress.commit })
  }

  const buildFile = (project, name) => path.join(store.folder(project), 'build', `${name}.json`)
  const saveBuild = (project, name, { output, reason, ...record }) => atomicJSON(buildFile(project, name),
    { ...record, reason: reason && store.mask(project, reason), output: capped(store.mask(project, output)) })
  const readBuild = (project, name) => readJSON(buildFile(project, name)).catch(() => null)
  const dropBuild = (project, name) => rm(buildFile(project, name), { force: true })

  async function projectOf(id) {
    const found = await services.projects?.find(id)
    if (found?.id !== id) throw refuse('The server has no project of that id.')
    return found
  }
  const rootOf = async project => (await projectOf(project)).root

  // Whether the remote answered a fetch of `branch` into `ref` made `freshMs` ago at most. One fetch of a ref runs at a
  // time, because two would lock each other out.
  function fetched(root, { remote, branch, ref }, { freshMs, limitMs }) {
    const key = `${root}\0${ref}`, last = fetches.get(key)
    if (last && clock() - last.at < freshMs) return last.answered
    const answered = Promise.resolve(last?.answered)
      .then(() => git(root, ['fetch', '--quiet', remote, `+refs/heads/${branch}:${ref}`], [], { limitMs })).then(() => true, () => false)
    fetches.set(key, { at: clock(), answered })
    return answered
  }

  // The branch a product is published from and its tip: the remote's when the project has a remote.
  async function release(root, ask) {
    const plan = branchPlan(await deps.settings(root))
    const branch = plan.deploy ?? plan.land
    if (!branch) throw refuse('The project has no release branch. Set deploy or land in its settings.')
    const remotes = (await git(root, ['remote'])).split('\n').filter(Boolean)
    const remote = remotes.includes('origin') ? 'origin' : remotes[0]
    const ref = remote ? `refs/remotes/${remote}/${branch}` : `refs/heads/${branch}`
    // Git's own message can quote the address of the remote.
    if (remote && !await fetched(root, { remote, branch, ref }, ask)) throw refuse(`The release branch ${branch} could not be fetched from ${remote}.`)
    const tip = (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim()
    if (!tip) throw refuse(`The release branch ${branch} has no commit${remote ? ` on ${remote}` : ''}.`)
    return { branch, tip }
  }

  // Why no change of the product can begin now, or null.
  const busyReason = project => {
    const what = removing.has(project) ? REMOVING : busy.get(project)?.what
    return what ? `The product is ${what} now. Try again when that has ended.` : null
  }

  // Runs one change of a product. A second one of the same project is refused until the first has ended.
  async function alone(project, what, work) {
    if (!hosting) return { ok: false, refused: true, reason: NO_USERS }
    const running = busyReason(project)
    if (running) return { ok: false, refused: true, reason: running }
    const progress = { what, step: 'prepare', commit: null, overtakes: null }
    let finish
    progress.ended = new Promise(resolve => { finish = resolve })
    busy.set(project, progress)
    ending.delete(project)
    if (what === PUBLISHING) {
      try { progress.overtakes = requests.waiting(project) } catch (error) { warn('The publish requests could not be read', error) }
      stepTo(project, progress, 'prepare')
    }
    const answer = await work(progress)
      .catch(error => ({ ok: false, ...(error.refused ? { refused: true } : {}), reason: masked(project, error.message) }))
    // Before the event: a client reads the state when it gets one.
    busy.delete(project)
    finish()
    const { ok, refused, ...told } = answer, [done, failed] = ENDS[what] ?? []
    if (refused ? what === PUBLISHING : done) tell(project, refused ? 'refused' : ok ? done : failed, told)
    return answer
  }

  // Every record that can be read. A damaged one must not close the products of other projects.
  const records = () => store.projects().flatMap(project => { try { return [{ project, record: store.read(project) }] } catch { return [] } })
  // Before the first publishing gave it one: the label the project's name asks for.
  const labelOf = (record, { id, name }) => record.label ?? labelFor(PRODUCT_NAME, slug(name) || id, new Set())

  const publishedOf = record => record.versions.find(version => version.id === record.published) ?? null
  const dataDirOf = async project => deps.dataDir(await rootOf(project), git)
  // Made or closed to others right before a unit starts, so that every way to a start shares it. Nothing empties it.
  async function makeDataDir(project) {
    const dir = await dataDirOf(project)
    const { code, stderr } = await users.as(['install', '-d', '-m', '0700', '--', dir])
    if (code !== 0) throw new Error(String(stderr ?? '').trim().slice(-500) || `exit code ${code}`)
    return dir
  }

  // With the version's own command: the project's newest one need not fit an earlier commit.
  async function startUnit(project, version) {
    let dataDir
    try { dataDir = await makeDataDir(project) } catch (error) {
      return { ok: false, reason: `The data folder of the product could not be made: ${error.message}` }
    }
    return units.start({ project, version: version.id, cwd: version.worktree, port: version.port, command: version.serve,
      envFile: store.copyFile(project, version.id), dataDir })
  }

  // Starts `version` beside what runs. Returns why it does not answer, or null once `/` answered below 500.
  async function startBeside(project, version) {
    const started = await startUnit(project, version)
    if (!started.ok) return started.reason
    const unit = unitName(project, version.id)
    for (const until = clock() + LIVE.answerMs; ;) {
      const answers = await deps.probe(version.port)
      const port = answers ? await units.holds(unit, version.port) : null
      if (port?.held) return null
      const state = await units.running(unit)
      if (state.ok && state.keepsEnding) return 'The product kept ending when it was started.'
      if (clock() >= until && port) return port.reason ?? 'What answers on the port of the product is not its own process.'
      if (clock() >= until) return `The product did not answer on its port within ${LIVE.answerMs / 1000} seconds.`
      await deps.sleep(WAIT.pollMs)
    }
  }

  // Everything a version holds except its line in the record.
  async function discard(project, root, { id, worktree }) {
    const stopped = await units.stop(unitName(project, id))
    if (!stopped.ok) warn(`The unit of version ${id} was not stopped`, stopped.reason)
    await git(root, ['worktree', 'remove', '--force', worktree]).catch(error => warn(`The worktree of version ${id} was not removed`, error))
    store.dropCopy(project, id)
    await dropBuild(project, id)
    await rm(units.outputFile(project, id), { force: true })
  }

  // The record names `version` first, and only then does the unit of the one before it stop: a restart between the
  // two is repaired by `restore`. One write changes all of the record, so no restart finds a version with the commands
  // or the stopped flag of another.
  // The first one gives the product its label under the preview base, which then stays.
  async function swap({ id: project, name, root }, before, version, commands) {
    const label = before.label ?? labelFor(PRODUCT_NAME, slug(name) || project, new Set(records().map(({ record }) => record.label)))
    const dropped = store.keep(project, version, { changes: { ...commands, label, stopped: false } })
    if (before.published && before.published !== version.id) {
      const stopped = await units.stop(unitName(project, before.published))
      if (!stopped.ok) warn(`The unit of version ${before.published} was not stopped`, stopped.reason)
    }
    for (const old of dropped) await discard(project, root, old)
  }

  /**
   * Publishes the tip of the release branch, or the commit `commit` names when it is on that branch.
   * `pinned`: the commit was on that branch when it was named, and the branch is not asked again.
   * `commands` {build, serve} are used for this publishing and kept once it has taken over.
   * `onStep({step, commit})` is called when the build and when the start begins. A request is refused before the first.
   */
  const publish = (project, { commit: named, pinned = false, commands, onStep } = {}) => alone(project, PUBLISHING, async progress => {
    const before = store.read(project)
    const build = commands?.build ?? before.build, serve = commands?.serve ?? before.serve
    if (!isCommand(build) || !isCommand(serve)) throw refuse('The product has no build and serve command yet. Ask the coordinator of the project to host it.')
    const step = name => { stepTo(project, progress, name); onStep?.({ step: name, commit: progress.commit }) }
    const found = await projectOf(project), { root } = found
    const { branch, tip } = pinned ? {} : await release(root, { freshMs: 0, limitMs: ASK.publishMs })
    let commit = tip
    if (named !== undefined) {
      if (typeof named !== 'string' || !HASH.test(named)) throw refuse('A commit is named by its hash.')
      commit = (await git(root, ['rev-parse', '--verify', '--quiet', `${named}^{commit}`], [1]))?.trim()
      if (pinned && !commit) throw refuse(`The commit ${named.slice(0, 12)} is not in the project any more.`)
      const onBranch = pinned || commit && await git(root, ['merge-base', '--is-ancestor', commit, tip], [1]) !== null
      if (!onBranch) throw refuse(`The commit ${named.slice(0, 12)} is not on the release branch ${branch}.`)
    }
    const [, committedAt, subject] = (await git(root, ['show', '-s', '--format=%H%n%cI%n%s', commit])).split('\n')
    const at = now(), stamp = `${clock().toString(36)}-${commit.slice(0, 8)}`, taken = new Set(before.versions.map(version => version.id))
    let id = stamp
    for (let n = 2; taken.has(id); n += 1) id = `${stamp}-${n}`
    progress.commit = commit
    const version = { id, commit, worktree: path.join(await deps.treeHome(root, git), `live-${id}`), serve, subject, committedAt, publishedAt: at }
    await git(root, ['worktree', 'prune'])
    await git(root, ['worktree', 'add', '--quiet', '--detach', version.worktree, commit])
    step('build')
    let output = '', reason
    try {
      const envFile = store.copyValues(project, id)
      const built = await units.build({ project, version: id, cwd: version.worktree, command: build, envFile })
      output = built.output ?? ''
      reason = built.ok ? null : built.reason
      if (!reason) {
        step('start')
        // Taken after the build: a port that was free before it may be another's by now.
        progress.port = version.port = await deps.freePort(env)
        reason = await startBeside(project, version)
      }
    } catch (error) { reason = error.message }
    if (reason) {
      // Masked while the copy of the values that the build saw is still there.
      await saveBuild(project, FAILED, { version: id, commit, ok: false, reason, at, output }).catch(error => warn('The build record was not kept', error))
      const told = masked(project, reason)
      await discard(project, root, version)
      return { ok: false, reason: told, version: id, commit }
    }
    await swap(found, before, version, commands && { build, serve })
    await saveBuild(project, id, { version: id, commit, ok: true, reason: null, at, output }).catch(error => warn('The build record was not kept', error))
    await dropBuild(project, FAILED)
    return { ok: true, version: id, commit }
  })

  // Gives the address to a kept version: started on a new port and swapped as a new version is, without a build.
  // It runs with the copy of the values it was built with and its own serve command. The commands kept for the next
  // publishing stay as they are.
  const returnTo = (project, id) => alone(project, PUBLISHING, async progress => {
    const before = store.read(project), kept = before.versions.find(version => version.id === id)
    if (!kept) throw refuse('That version is not kept.')
    if (before.published === id) throw refuse('That version is the published one.')
    const found = await projectOf(project)
    progress.commit = kept.commit
    stepTo(project, progress, 'start')
    const version = { ...kept, port: await deps.freePort(env), publishedAt: now() }
    progress.port = version.port
    const reason = await startBeside(project, version)
    if (reason) {
      await units.stop(unitName(project, id))
      return { ok: false, reason: store.mask(project, reason), version: id, commit: kept.commit }
    }
    await swap(found, before, version)
    await dropBuild(project, FAILED)
    return { ok: true, version: id, commit: kept.commit }
  })

  const stop = project => alone(project, STOPPING, async progress => {
    const record = store.read(project)
    if (!record.published) throw refuse(NOTHING)
    progress.stopped = record.stopped
    // Before the unit: when the server restarts in between, `restore` completes the stop.
    store.write(project, { ...record, stopped: true })
    const stopped = await units.stop(unitName(project, record.published)).catch(error => ({ ok: false, reason: error.message }))
    if (stopped.ok) return { ok: true }
    store.write(project, { ...store.read(project), stopped: record.stopped })
    return { ok: false, reason: store.mask(project, stopped.reason) }
  })

  const start = project => alone(project, STARTING, async progress => {
    const record = store.read(project), version = publishedOf(record)
    if (!version) throw refuse(NOTHING)
    progress.stopped = record.stopped
    store.write(project, { ...record, stopped: false })
    const state = await units.running(unitName(project, version.id))
    if (state.ok && state.running) return { ok: true }
    const started = await startUnit(project, version)
    return started.ok ? { ok: true } : { ok: false, reason: store.mask(project, started.reason) }
  })

  // Stops every unit of the project, builds included. Answers what could not be stopped, in words.
  async function stopUnits(project) {
    const listed = await units.list(unitPrefix(project))
    if (!listed.ok) return [`The units of the product were not listed: ${listed.reason}`]
    const left = []
    for (const unit of listed.units) {
      const stopped = await units.stop(unit)
      if (!stopped.ok) left.push(masked(project, `The unit ${unit} was not stopped: ${stopped.reason}`))
    }
    return left
  }

  // Removes every host name as the owner does, one that is being connected once its run has ended. Answers what could
  // not be removed, in words.
  async function removeHosts(project) {
    const left = [], tried = new Set(), until = clock() + WAIT.proxyMs
    for (;;) {
      const host = (await hosts.list(project)).names.map(name => name.host).find(name => !tried.has(name))
      if (!host) return left
      try {
        const { ok, reason } = await hosts.remove(project, host)
        if (!ok) left.push(masked(project, `${host}: ${reason}`))
      } catch (error) {
        // The proxy takes one change at a time.
        if (error.statusCode === 409 && clock() < until) {
          await deps.sleep(WAIT.removeMs)
          continue
        }
        // 404: the run that was connecting it took it back.
        if (error.statusCode !== 404) left.push(`The host name ${host} was not removed: ${error.message}`)
      }
      tried.add(host)
    }
  }

  // Removing the product leaves the data folder, so the log says where it stayed.
  async function tellData(project) {
    try {
      const dir = await dataDirOf(project)
      if ((await users.as(['test', '-d', dir])).code === 0) deps.log(`The data of the product of the removed project ${project} stays in ${dir}. Only its owner deletes it.`)
    } catch (error) { warn(`The data folder of the removed project ${project} was not looked for`, error) }
  }

  // Takes away all a product holds on the server, for the removal of its project, whose folder may be gone by then. The
  // folder, the product's data in it and the conversations are not touched. A step that fails keeps none of the others
  // from running, and `reason` names what is left.
  async function remove(project, { dataGoes = false } = {}) {
    // Without the two users no unit is stopped and no Git runs, so what an earlier server saved stays.
    if (!hosting) return store.projects().includes(project) ? { ok: false, refused: true, reason: `What the hosted product saved was not removed. ${NO_USERS}` } : { ok: true }
    if (removing.has(project)) return { ok: false, refused: true, reason: busyReason(project) }
    removing.add(project)
    const left = []
    const step = async (what, work) => {
      try { await work() } catch (error) { left.push(`${what}: ${masked(project, error.message)}`) }
    }
    try {
      // A change that runs would start a unit or write the record again afterwards. Its units are stopped until it has
      // ended, so that a build does not run to its end first.
      const running = busy.get(project)
      if (running) {
        const again = deps.every(WAIT.removeMs, () => stopUnits(project))
        try {
          await stopUnits(project)
          await running.ended
        } finally { again() }
      }
      await step('The units of the product were not stopped', async () => left.push(...await stopUnits(project)))
      await step('The host names of the product were not removed', async () => left.push(...await removeHosts(project)))
      // `git worktree remove` takes all that lies in a worktree, a DATA_DIR of the owner's too. The eraser that follows
      // with `dataGoes` deletes the worktrees and alone decides what stays (ARCH-74).
      if (!dataGoes) await step('The worktrees of the kept versions were not removed', async () => {
        const { versions } = store.read(project)
        if (!versions.length) return
        const root = await rootOf(project)
        for (const { worktree } of versions) {
          await step(`The worktree ${worktree} was not removed`, () => git(root, ['worktree', 'remove', '--force', worktree]))
        }
      })
      // The build records, the values with every copy, the output, the publish requests and the record.
      await step('The record and the saved values of the product were not removed', () => store.remove(project))
      if (!dataGoes) await tellData(project)
      ending.delete(project)
    } finally { removing.delete(project) }
    return left.length ? { ok: false, reason: left.join(' ') } : { ok: true }
  }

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
        const started = await startUnit(project, version)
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

  /**
   * For the preview listener: the product with that label under the preview base or that host name of the owner's.
   * `port` is there only while a version is published and the owner has not stopped it. Whatever takes the port of a
   * product that ended must not be reached: a request may be sent only over a connection to it for which
   * `holds(<the connection's local port>)` answered true. It answers false as well when that cannot be told.
   * @param {{ label?: string, host?: string }} asked
   */
  async function route({ label, host }) {
    if (!hosting) return undefined
    const answer = async (project, record) => {
      const version = record.stopped ? null : publishedOf(record)
      if (!version) return { project, stopped: record.stopped }
      const holds = async from => {
        const { held, reason } = await units.holds(unitName(project, version.id), version.port, from)
        // Once for each reason: the requests of visitors must not fill the log.
        if (reason && reason !== unchecked) warn('The port of a product was not checked, so no visitor reaches it', unchecked = reason)
        return held === true
      }
      return { project, stopped: false, port: version.port, holds }
    }
    // A name that failed is refused here too: the proxy may still have its site when it could not be rewritten.
    const found = records().find(({ record }) => label ? record.label === label : openHosts(record).includes(host))
    if (found) return answer(found.project, found.record)
    // A project that has not published yet has a label too, unless another product holds it.
    const project = label && (await services.projects?.list?.())?.find(one => labelOf({}, one) === label)
    const record = project && store.read(project.id)
    return record && !record.label ? answer(project.id, record) : undefined
  }

  // Whether a published version or one that is starting has that port, stopped or not: it starts on it again.
  const holdsPort = port => [...busy.values()].some(change => change.port === port) || records().some(({ record }) => publishedOf(record)?.port === port)

  // The project's folder and the tip of its release branch for the state, or null when it cannot be told.
  async function currentTip(project) {
    // A publishing may wait for the remote longer than a reader should.
    const change = busy.get(project)
    if (change?.what === PUBLISHING && change.step === 'prepare') return null
    try {
      const root = await rootOf(project)
      return { root, ...await release(root, { freshMs: ASK.freshMs, limitMs: ASK.stateMs }) }
    } catch { return null }
  }

  // Commits of `to` that `from` lacks, or null when Git cannot tell.
  const aheadOf = (root, from, to) => git(root, ['rev-list', '--count', `${from}..${to}`]).then(count => {
    const number = Number(count.trim())
    return Number.isInteger(number) ? number : null
  }, () => null)

  // What a session asks to publish: the tip of the release branch at this moment.
  async function releaseNow(project) {
    try {
      const root = await rootOf(project), { tip } = await release(root, { freshMs: 0, limitMs: ASK.requestMs })
      const published = publishedOf(store.read(project))
      const subject = (await git(root, ['show', '-s', '--format=%s', tip])).trim()
      return { commit: tip, subject, ahead: published ? await aheadOf(root, published.commit, tip) : null }
    } catch (error) { throw answerWith(error.refused ? 409 : 424, masked(project, error.message)) }
  }

  async function state(project) {
    if (!hosting) return notHosting(NO_USERS)
    // Asked first: the product may change while the remote answers.
    const current = store.read(project).published ? await currentTip(project) : null
    const record = store.read(project), published = publishedOf(record), change = busy.get(project)
    const stopped = change?.stopped ?? record.stopped
    const unit = published && !stopped ? await units.running(unitName(project, published.id)) : null
    const running = Boolean(unit?.ok && unit.running)
    const newest = record.versions.at(-1)
    const last = await readBuild(project, FAILED) ?? (newest ? await readBuild(project, newest.id) : null)
    const commands = isCommand(record.build) && isCommand(record.serve)
    const subjectOf = ({ subject }) => subject && masked(project, subject)
    const ahead = published && current ? await aheadOf(current.root, published.commit, current.tip) : null
    const label = published && (record.label ?? await projectOf(project).then(found => labelOf(record, found), () => null))
    const address = label && services.previews?.productAddress?.(label)
    // The owner's names come before the address under the preview base: the first one is what the card shows and opens.
    const addresses = published ? [...await hosts.addresses(project), ...(address ? [address] : [])] : []
    return {
      hosting: true,
      state: change?.what === PUBLISHING ? 'publishing' : !published && !last ? 'not set up' : published && stopped ? 'stopped'
        // The unit goes down before its stop has ended.
        : last?.ok === false || !running && change?.what !== STOPPING ? 'failed' : 'running',
      running, addresses, commands,
      commit: published && { id: published.commit, subject: subjectOf(published), at: published.committedAt, publishedAt: published.publishedAt, version: published.id },
      ahead,
      versions: record.versions.map(version => ({ id: version.id, commit: version.commit, subject: subjectOf(version), committedAt: version.committedAt,
        publishedAt: version.publishedAt, published: version.id === record.published })),
      lastBuild: last && { version: last.version, commit: last.commit, ok: last.ok, reason: last.reason && masked(project, last.reason), at: last.at },
      valuesNewer: Boolean(published) && !store.copyIsCurrent(project, published.id),
      neededEmpty: neededEmpty(project),
      keepsEnding: Boolean(unit?.ok && unit.keepsEnding),
      publishing: change?.what === PUBLISHING ? { step: change.step, commit: change.commit } : null,
      changing: change?.what === STOPPING ? 'stop' : change?.what === STARTING ? 'start' : null,
    }
  }

  // The record of one build with what it printed, or null. `version` is a kept one or that of the failed publishing.
  // Masked again: a value saved since may stand in an older record.
  async function buildRecord(project, version) {
    const failed = await readBuild(project, FAILED)
    const record = failed?.version === version ? failed : store.read(project).versions.some(kept => kept.id === version) ? await readBuild(project, version) : null
    return record && { ...record, reason: record.reason && store.mask(project, record.reason), output: store.mask(project, String(record.output ?? '')) }
  }

  // The newest lines of what the published version printed, oldest first. A line without its end is left out: a value
  // that is only half written would escape its mask.
  async function output(project) {
    const version = store.read(project).published
    if (!version) return { version: null, lines: [] }
    const text = await readFile(units.outputFile(project, version), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    const lines = text.split('\n').slice(0, -1).slice(-OUTPUT_LINES).map(line => `${line}\n`).join('')
    return { version, lines: store.mask(project, capped(lines)).split('\n').slice(0, -1) }
  }

  const valueNames = project => store.names(project)
  // For the server itself, and it can be secret: no route or channel answers it.
  const chosenData = project => store.chosenData(project)
  // The values the project named, in its order, then the saved ones it does not name. A text about one is the project's
  // (ARCH-18): it is answered as it was written, masked. Only an open value is here, with the change a session made last.
  function values(project) {
    const saved = new Set(valueNames(project)), named = store.needs(project), asked = new Set(named.map(({ name }) => name))
    const told = store.told(project)
    return [
      ...named.map(({ name, needed, about, form, without }) =>
        ({ name, saved: saved.has(name), asked: true, needed, ...told.get(name), about: masked(project, about), form: masked(project, form), without: masked(project, without) })),
      ...[...saved].filter(name => !asked.has(name)).map(name => ({ name, saved: true, asked: false, ...told.get(name) })),
    ]
  }
  // How many values the product needs and the owner has not entered.
  function neededEmpty(project) {
    const saved = new Set(valueNames(project))
    return store.needs(project).filter(({ name, needed }) => needed && !saved.has(name)).length
  }
  // What a session of the project reads: the state with the names that are set up for it and the request made last.
  const channelState = async project => ({ ...await state(project), hosts: store.read(project).hosts, valueNames: valueNames(project), values: values(project),
    request: requests.list(project).at(-1) ?? null })

  // A project session's list replaces the earlier one. It changes and removes no saved value.
  function nameValues(project, list) {
    if (!hosting) throw answerWith(409, NO_USERS)
    const before = JSON.stringify(store.needs(project))
    if (JSON.stringify(store.setNeeds(project, list)) !== before) tell(project, 'values')
    return { values: values(project), neededEmpty: neededEmpty(project) }
  }

  // Each throws a refusal of the store's and answers the names there are then. A `change` that answers false left all
  // as it was, and nothing is told.
  function changeValues(project, change) {
    if (!hosting) throw answerWith(409, NO_USERS)
    if (change() !== false) tell(project, 'values')
    return valueNames(project)
  }
  // The owner's: {name, value, open?} saves, {name, open: false} turns a value secret and {name, undo} takes back the
  // change that a session made at that time.
  const setValue = (project, { name, value, open, undo } = {}) => changeValues(project, () => {
    if (undo !== undefined) {
      if (value !== undefined || open !== undefined) throw answerWith(400, 'A change is taken back with {name, undo} alone.')
      if (!store.undoValue(project, name, undo)) throw answerWith(409, `The value ${name} has changed since, so nothing is taken back.`)
    } else if (value === undefined && open === false) store.setSecret(project, name)
    else if (value === undefined && open === true) throw answerWith(400, 'A value becomes open only with a value sent in the same request.')
    else store.setValue(project, name, value, open)
  })
  // A project session's change of an open value (WEB-48). It answers what naming the values answers.
  function setOpenValue(project, name, value) {
    changeValues(project, () => store.setOpenValue(project, name, value, clock()))
    return { values: values(project), neededEmpty: neededEmpty(project) }
  }
  const removeValue = (project, name) => changeValues(project, () => {
    if (!store.removeValue(project, name)) throw answerWith(404, 'There is no value of that name.')
  })

  // Tells once that the unit of a published version was left stopped after too many starts.
  async function watch() {
    for (const project of store.projects()) {
      try {
        const { published, stopped } = store.read(project)
        if (!published || stopped || busy.has(project) || ending.has(project)) continue
        const unit = await units.running(unitName(project, published))
        // A change that began meanwhile tells its own end.
        if (!unit.ok || !unit.keepsEnding || busy.has(project) || ending.has(project) || store.read(project).published !== published) continue
        ending.add(project)
        tell(project, 'keeps-ending', { version: published, reason: 'The product kept ending when it was started.' })
      } catch (error) { warn(`The product of project ${project} was not checked`, error) }
    }
  }

  const requests = createLiveRequests({ store, services, journal, clock, unavailable: hosting ? null : NO_USERS, release: releaseNow, publishing: busyReason, publish, mask: masked,
    // An omakase project alone has one. Its service starts after this one.
    consent: async (project, commit) => await services.omakase?.consent(project, commit) ?? null,
    // A card is shown even when the list cannot be read.
    neededEmpty: project => { try { return neededEmpty(project) } catch { return 0 } } })
  requests.restore()
  const hosts = createLiveHosts({ env, settings, services, store, unavailable: hosting ? null : NO_USERS, deps: injected?.liveHosts,
    tell: (project, data) => tell(project, 'hosts', data) })

  if (hosting) await restore().catch(error => warn('The hosted products were not restored', error))

  const unwatch = hosting ? deps.every(WATCH_MS, watch) : null

  // For the consent of an omakase project (src/web-omakase.mjs): the commit whose version has the address, or null, and the
  // names of the values that the project says its product needs, saved or not.
  const publishedCommit = project => publishedOf(store.read(project))?.commit ?? null
  const neededNames = project => store.needs(project).filter(({ needed }) => needed).map(({ name }) => name)

  return { hosting, state, channelState, route, release: releaseNow, publishedCommit, neededNames, holdsPort, publish, returnTo, stop, start, remove, buildRecord, output, valueNames, values, chosenData, nameValues, setValue, setOpenValue, removeValue, requests, hosts,
    dispose: () => { requests.dispose(); unwatch?.(); return hosts.dispose() } }
}

/** @returns {import('./web-contract.mjs').WebRoute[]} */
export function routes({ services }, service) {
  const route = (name, answer) => ({ ...CONTRACT.routes[name], handler: async ({ params, body }) => {
    if ((await services.projects?.find(params.id))?.id !== params.id) throw answerWith(404, 'The server has no project of that id.')
    return answer(params.id, params, body)
  } })
  const accept = ({ ok, refused, reason }) => { if (!ok) throw answerWith(refused ? 409 : 424, reason) }
  const change = (name, run) => route(name, async (id, params) => {
    accept(await run(id, params))
    return service.state(id)
  })
  // A build can take longer than a phone keeps a request open.
  const begin = id => new Promise(resolve => {
    service.publish(id, { onStep: () => resolve({ ok: true }) }).then(resolve)
  })
  return [
    route('live', id => service.state(id)),
    change('publishLive', begin),
    change('returnLive', (id, { version }) => service.returnTo(id, version)),
    change('stopLive', id => service.stop(id)),
    change('startLive', id => service.start(id)),
    route('liveValues', id => ({ names: service.valueNames(id), values: service.values(id) })),
    route('setLiveValue', (id, _params, body) => ({ names: service.setValue(id, body ?? {}) })),
    route('removeLiveValue', (id, { name }) => ({ names: service.removeValue(id, name) })),
    route('liveHosts', id => service.hosts.list(id)),
    // Its certificate can take minutes: the end comes as an event.
    route('addLiveHost', async (id, _params, body) => {
      await service.hosts.add(id, body?.host)
      return service.hosts.list(id)
    }),
    route('removeLiveHost', async (id, { host }) => {
      await service.hosts.remove(id, host)
      return service.hosts.list(id)
    }),
    route('liveBuild', async (id, { version }) => {
      const record = await service.buildRecord(id, version)
      if (!record) throw answerWith(404, 'No build record of that version is kept.')
      return record
    }),
    route('liveOutput', id => service.output(id)),
    route('liveRequests', id => ({ requests: service.requests.list(id) })),
    route('answerLiveRequest', (id, { request }, body) => service.requests.answer(id, request, body?.answer)),
    // The project is the token's, whatever the request names (ARCH-32). A session only asks: no route of it publishes.
    { method: 'GET', path: CONTRACT.projectRoutes.live, project: true, handler: ({ project, query }) => {
      const id = query?.get('request')
      return id ? service.requests.get(project, id) : service.channelState(project)
    } },
    { method: 'POST', path: CONTRACT.projectRoutes.live, project: true, handler: async ({ project, body }) => {
      // The list that comes with a request is kept first, so the card counts with it. A refused one makes no request.
      if (body?.values !== undefined) service.nameValues(project, body.values)
      return service.requests.request(project, { build: body?.build, serve: body?.serve, conversation: body?.conversation })
    } },
    { method: 'PUT', path: CONTRACT.projectRoutes.liveValues, project: true, handler: async ({ project, body }) => service.nameValues(project, body?.values) },
    { method: 'POST', path: CONTRACT.projectRoutes.liveValues, project: true, handler: async ({ project, body }) => service.setOpenValue(project, body?.name, body?.value) },
  ]
}
