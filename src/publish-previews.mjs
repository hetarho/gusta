// The registry of open previews and the listener in front of them.
// Local route: GET /local/preview?project=<id> lists. POST takes one of
//   {open: {project, kind, name, port, stop?, conversation?, keepPrevious?}}  stop = {pid} (a process group leader) or {command}
//     conversation = the one whose session opens it: the line of its closing stands there (WEB-6)
//     keepPrevious = true: this open closes none of the conversation's earlier landed showcases
//   {close: {id} | {project, kind?, name?}}
//   {closeLanded: {project}}  closes the project's finished branch showcases and answers {closed: [ids]}. A key of its own: a
//     server that does not know it refuses, where it would read an unknown filter of `close` as the whole project
//   {failed: {project, name, reason, kind?}}
// Project route: GET /project/preview and POST with the same bodies. The project is the token's and stop takes a pid only.
// Events on stream `system`, kind `previews`: {opened: preview}, {failed: {project, name, reason}} and
// {closed: {id, project, kind, name, reason}} with reason `closed`, `gone` or `chosen`. A branch preview whose
// branch is gone or landed, or that nobody opened for PREVIEW_IDLE_MS, is `closed`. One whose server no longer
// runs is `gone`. A landed branch preview is `closed` too when its conversation opens another branch. A variant or
// sketch preview whose comparison has a recorded choice, or was dropped, is `chosen`.
// `openSaved` is the one preview nobody asks for: the exhibits have a saved sketch opened that nothing serves (WEB-6).
// What a conversation opens is handed to its room as a topic, which links it after the answer (`rooms.shows`).
import { exec } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { isMarked, running } from './branch-serve.mjs'
import { ENV, envNames, underBothNames } from './env-names.mjs'
import { CONTRACT, PROJECT_ENV, webStateDir } from './web-contract.mjs'
import { landedState, worktreeClean } from './landed.mjs'
import { createPreviewServer, previewAddress, productAddress, PRODUCT_LABEL } from './publish-preview-server.mjs'
import { projectAccess } from './host-users.mjs'
import { atomicJSON, controlTransaction, readJSON } from './loop-control.mjs'
import { branchPlan, readSetting, readSettings } from './settings.mjs'
import { runtimeRoot, worktreeHome } from './work-runtime.mjs'
import { git, inspectWorkspace } from './workspace.mjs'

// `titleMs`: how long an open waits for the saved title of its topic. The command that opens gives up after 15 s.
export const PREVIEW = { touchMs: 60_000, connectMs: 1000, stopMs: 2000, commandMs: 30_000, branchCheckMs: 60_000, retryMs: 60_000, titleMs: 5000, maxLabel: 63 }
// How long a preview of a branch that never lands stays open after its address was last opened.
export const PREVIEW_IDLE_MS = 24 * 60 * 60 * 1000
// Why a preview closed by itself, as the room reads it.
const WHY = { branchGone: 'its branch is gone', landed: 'its branch landed', serverGone: 'server gone', idle: 'not opened for 24 hours', replaced: 'the conversation opened another showcase' }
// Why the room reads that a preview closed when it was asked to: by the owner, or by the session that served it.
const ASKED = 'closed on request'
const ASKED_LANDED = 'closed on request after landing'
const ROOM = 'room:'
// What the owner reads of a preview: a sketch, or a showcase for a variant and for a branch's working screen (WEB-6).
const shownWord = kind => kind === 'sketch' ? 'sketch' : 'showcase'
// 'sketch home, showcases cart-a, cart-b': the names of the closed entries under what each is to the owner.
const shownAs = entries => [...new Set(entries.map(({ kind }) => shownWord(kind)))].map(word => {
  const names = entries.filter(({ kind }) => shownWord(kind) === word).map(({ name }) => name)
  return `${word}${names.length > 1 ? word === 'sketch' ? 'es' : 's' : ''} ${names.join(', ')}`
}).join(', ')

const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode })
const isText = value => typeof value === 'string' && value.trim() !== '' && value.length <= 300
export const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

// Only a refused connection proves that nobody listens. A busy server can be slow to accept.
const connects = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1')
  const done = answer => { socket.destroy(); resolve(answer) }
  socket.once('connect', () => done(true)).once('error', () => done(false)).setTimeout(PREVIEW.connectMs, () => done(true))
})

// {gone}, or {state, empty} as `landedState` reads the branch against the project's `land` branch, here or on a
// remote: one copy that holds its work is enough. A branch that differs in records alone (`recordsOnly`) reads as
// landed and empty: its closing report does not keep a preview open, and one with only an opening report never lands.
export async function branchState(root, name, land) {
  const refsOf = async branch => (await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', `refs/heads/${branch}`, `refs/remotes/*/${branch}`]))
    .split('\n').map(line => line.split(' ')).filter(([, ref]) => ref === `refs/heads/${branch}` || ref?.startsWith('refs/remotes/') && ref.split('/').slice(3).join('/') === branch)
  const [tip] = await refsOf(name)
  if (!tip) return { gone: true }
  const bases = land ? [...new Set((await refsOf(land)).map(([commit]) => commit))] : []
  const states = await Promise.all(bases.map(base => landedState({ cwd: root, branch: tip[0], land: base, git })))
  const landed = states.filter(({ state, recordsOnly }) => state === 'landed' || recordsOnly)
  if (landed.length) return { state: 'landed', empty: landed.some(({ empty, recordsOnly }) => empty || recordsOnly) }
  return { state: states.some(({ state }) => state === 'ahead') ? 'ahead' : 'unknown', empty: false }
}

// How the worktrees that `gusta web preview start` makes are named, and the mark in each one's own Git folder. Other work can
// sit beside them under a name that starts the same way (a work group named preview…), so a worktree no record names is a
// preview's only with this mark. Running hosts have both on disk, so neither changes.
export const PREVIEW_TREES = { prefix: 'preview-', mark: 'gusta-preview' }
const recordsOf = workspace => path.join(runtimeRoot(workspace), 'previews')
const isOurs = (workspace, tree) => path.dirname(tree) === worktreeHome(workspace) && path.basename(tree).startsWith(PREVIEW_TREES.prefix)
  && workspace.git.worktrees.some(other => other.path === tree)

// Removes a preview's worktree unless it is kept (ARCH-33): one not shown to be a preview's (`recorded`: a
// preview record names it), one with a changed or untracked file, and every one under SETTINGS prune-branches
// false. Returns why it stays, or undefined.
async function removeWorktree(root, tree, workspace, { recorded = false } = {}) {
  if (!isOurs(workspace, tree) || !recorded && !(await isMarked(tree, PREVIEW_TREES.mark))) return 'not made for a preview'
  if (!(await readSetting({ root }, 'prune-branches'))) return 'prune-branches: false'
  if (!(await worktreeClean({ cwd: tree, git }))) return 'it holds changed or untracked files'
  // Not forced: Git refuses when a file was written there meanwhile.
  await git(root, ['worktree', 'remove', tree])
}

// Removes a preview's record and log files and its worktree. The caller holds the lock of the record `file`.
// Returns { kept: why } for a worktree that stays.
export async function dropTree(root, { file, tree }, workspace) {
  workspace ??= await inspectWorkspace({ targetRoot: root })
  const kept = tree ? await removeWorktree(root, tree, workspace, { recorded: true }) : undefined
  await rm(file, { force: true })
  await rm(file.replace(/json$/, 'log'), { force: true })
  return kept ? { kept } : {}
}

// Removes the worktree `gusta web preview start` made for this preview, found by the record it keeps there.
// Returns [{ path, why }] of the worktrees that stay.
export async function removeTree(root, { name, port }) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  const records = recordsOf(workspace)
  const files = await readdir(records).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  const kept = []
  for (const file of files.filter(file => file.endsWith('.json')).map(file => path.join(records, file))) {
    const own = async () => { const record = await readJSON(file); return record?.branch === name && record.port === port ? record : null }
    if (!(await own())) continue
    // A start holds this lock. The one that comes first replaces the record, and the worktree is its own then.
    await controlTransaction(`${file}.lock`, async () => {
      const record = await own()
      const why = record && (await dropTree(root, { file, tree: record.path }, workspace)).kept
      if (why) kept.push({ path: record.path, why })
    })
  }
  return kept
}

// Removes the preview worktrees whose process is over or that no record names: a server that ended unseen, a start that
// was cut, or a close that lost its worktree's record or kept the worktree for the files it held. A record whose process
// is over goes too, also when its worktree stays or is gone already. Returns how many worktrees went.
export async function removeOrphans(root) {
  const workspace = await inspectWorkspace({ targetRoot: root })
  const records = recordsOf(workspace)
  let removed = 0
  const drop = async file => { await rm(file, { force: true }); await rm(file.replace(/json$/, 'log'), { force: true }) }
  for (const { path: tree } of workspace.git.worktrees.filter(({ path: tree }) => isOurs(workspace, tree))) {
    // A start serves from `preview-<record name>`, or from `.<n>` beside a worktree that was kept there.
    const file = path.join(records, `${path.basename(tree).slice(PREVIEW_TREES.prefix.length).split('.')[0]}.json`)
    // A start makes the worktree before its record, under this lock.
    await controlTransaction(`${file}.lock`, async () => {
      const record = await readJSON(file)
      const recorded = record?.path === tree
      if (record && (!record.path || recorded && await running(record))) return
      if (!(await removeWorktree(root, tree, workspace, { recorded }))) removed++
      if (recorded) await drop(file)
    })
  }
  // What is left names a worktree that is gone.
  const files = await readdir(records).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  for (const file of files.filter(file => file.endsWith('.json')).map(file => path.join(records, file))) {
    await controlTransaction(`${file}.lock`, async () => {
      const record = await readJSON(file)
      if (record?.path && !workspace.git.worktrees.some(({ path: tree }) => tree === record.path) && !await running(record)) await drop(file)
    })
  }
  return removed
}

// The comparison kind of the choice catalog behind a preview kind.
const COMPARISON = { variant: 'showcase', sketch: 'sketch' }

// For each {kind, name} of a project's comparison previews: {slug, chosen, dropped, at} of the choice recorded for its
// comparison, or null when no comparison of the project has that preview or no record decides the comparison as it
// is now (none, one of another source, one that names an option it lacks). `settle`: a comparison settled by its
// planning record or the landing of its variants gets that choice stored first (ARCH-38), so it is read here and by every
// later read. `byRecord` marks both, and `landed` the second.
export async function choiceStates(root, previews, { settle = false } = {}) {
  const [{ recordedChoice, settleByRecord }, { previewVariant }] = await Promise.all([import('./choices.mjs'), import('./vibe-ab.mjs')])
  if (settle && previews.some(({ kind }) => kind === 'variant')) await settleByRecord({ targetRoot: root }).catch(() => [])
  const read = new Map()
  return Promise.all(previews.map(async ({ kind, name }) => {
    const slug = kind === 'sketch' ? name : (await previewVariant({ targetRoot: root }, name))?.slug
    if (!slug) return null
    const key = `${kind}:${slug}`
    if (!read.has(key)) read.set(key, recordedChoice(root, COMPARISON[kind], slug))
    const choice = await read.get(key)
    return choice && { slug, chosen: choice.selected, dropped: choice.discarded, at: choice.at, ...(choice.by ? { byRecord: true } : {}), ...(choice.by === 'landed' ? { landed: true } : {}) }
  }))
}

// The slug of the comparison that a variant preview belongs to, or null.
export async function variantSlug(root, name) {
  return (await (await import('./vibe-ab.mjs')).previewVariant({ targetRoot: root }, name))?.slug ?? null
}

// The saved title of a topic of the Sketch or Showcase view, or null for one that is not saved.
export async function topicTitle(root, view, slug) {
  const topics = await (await import('./exhibits.mjs')).readExhibits(root)
  return topics.find(topic => topic.kind === view && topic.slug === slug)?.title || null
}

// What a comparison leaves once its choice is recorded: the variants not chosen with their worktrees and branches
// (kept under SETTINGS prune-branches false), and a sketch's server record. `keepBranches`: a showcase its planning
// record dropped loses its worktrees only (prune takes the branches later), and so does one whose variants landed. Returns the variants removed.
export async function removeUnchosen(root, { kind, slug, chosen, keepBranches = false }) {
  if (kind === 'sketch') {
    await (await import('./vibe-sketch.mjs')).sketchForget({ targetRoot: root, slug })
    return []
  }
  return (await import('./vibe-ab.mjs')).abClose({ targetRoot: root, slug, chosen, keepBranches })
}

// The sketch command announces what it serves, and here the server registers it itself: to the announcement, the
// environment of another project's session makes it send nothing (`send` in src/publish-preview-sources.mjs).
const UNANNOUNCED = underBothNames({ [ENV.token]: '-', [ENV.project]: '-' })

// Whether `folder` holds a wireframe, at any depth.
const holdsPage = folder => readdir(folder, { recursive: true })
  .then(names => names.some(name => name.endsWith('.html')), error => { if (error.code === 'ENOENT') return false; throw error })

// Serves a saved sketch from the checkout `root` as `gusta vibe sketch serve` does: { port, pid }. `mark`: the project's
// id, given only where this runs in a process of its own as the project user. The sketch server inherits it, and by
// it the registry knows that it may stop that process.
export async function serveSketch(root, name, { mark } = {}) {
  const { sketchDir, sketchServe } = await import('./vibe-sketch.mjs')
  // Asked before serving: an empty folder would answer every wireframe with 404.
  if (!(await holdsPage(path.join(root, 'spec', 'ideation', name))) && !(await holdsPage(sketchDir(root, name)))) {
    throw new Error('Its saved wireframes are not in the project folder yet. The folder has to get the planning branch.')
  }
  if (mark) Object.assign(process.env, underBothNames({ [ENV.project]: mark }))
  const { port, pid } = await sketchServe({ targetRoot: root, slug: name, env: UNANNOUNCED })
  return { port, pid }
}

const DEFAULTS = {
  branchState, removeTree, removeOrphans, connects, choiceStates, removeUnchosen, serveSketch, variantSlug, topicTitle,
  environ: pid => readFile(`/proc/${pid}/environ`, 'utf8'),
  kill: (pid, signal) => process.kill(pid, signal),
  run: promisify(exec),
}

// The first free label for `name` of a project, both slugs. `taken` holds labels in use.
export function labelFor(name, project, taken) {
  const full = `${name}--${project}`
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`
    const label = full.slice(0, PREVIEW.maxLabel - suffix.length).replace(/-+$/, '') + suffix
    if (!taken.has(label)) return label
  }
}

function checkInput({ project, kind, name, port, stop, keepPrevious } = {}) {
  if (!isText(project) || !isText(name)) throw refusal(400, 'A preview needs a project and a name.')
  if (!CONTRACT.previewKinds.includes(kind)) throw refusal(400, `A preview kind is one of: ${CONTRACT.previewKinds.join(', ')}.`)
  if (`${slug(name)}--` === PRODUCT_LABEL) throw refusal(400, `A sketch or a showcase cannot be named ${name}: that address belongs to the project's hosted product.`)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw refusal(400, 'A preview port is an integer from 1024 to 65535.')
  if (keepPrevious !== undefined && typeof keepPrevious !== 'boolean') throw refusal(400, 'keepPrevious is true or false.')
  if (stop === undefined || stop === null) return { project, kind, name, port }
  if (Number.isSafeInteger(stop.pid) && stop.pid > 1 && stop.pid !== process.pid) return { project, kind, name, port, stop: { pid: stop.pid } }
  if (stop.pid === undefined && typeof stop.command === 'string' && stop.command.trim()) return { project, kind, name, port, stop: { command: stop.command } }
  throw refusal(400, 'A preview stops by {pid} or {command}.')
}

/** @param {import('./web-contract.mjs').WebContext} context */
export async function create({ env, root, settings: initial, journal, services, clock, deps: injected }) {
  // Other services share `deps`, so the overrides of this one sit under its own name.
  const deps = { ...DEFAULTS, ...injected?.previews }
  // On a server with the two users everything in a project, its processes included, is the project user's.
  let users
  async function access() {
    if (users === undefined) users = await (injected?.projectAccess ?? projectAccess)({ env }).catch(() => undefined)
    return users
  }
  const inProject = async (name, ...args) => {
    const other = await access()
    return other ? other.invoke('./publish-previews.mjs', name, ...args) : deps[name](...args)
  }
  let base = initial['publish-preview-base']
  const settings = { ...initial, get 'publish-preview-base'() { return base } }
  const file = path.join(webStateDir(env), 'previews.json')
  const entries = new Map((await readJSON(file) ?? []).map(entry => [entry.id, entry]))
  const now = () => new Date(clock()).toISOString()
  let listenPort
  let saving = Promise.resolve()

  function save() {
    const saved = saving.then(() => atomicJSON(file, [...entries.values()]))
    saving = saved.catch(() => {})
    return saved
  }

  const isOwnPort = port => port === listenPort || ['web-port', 'host-dev-port', 'publish-preview-port', 'publish-external-port'].some(key => port === Number(settings[key]))
  // A hosted product answers paths that a preview refuses, so its port is never a preview's.
  const isProductPort = port => Boolean(services.live?.holdsPort?.(port))
  // The group when `pid` leads one, else the process. null = neither runs, or it is not ours to signal.
  // A project's own session can run as another user (ARCH-18): for its pid, "not permitted" still means alive.
  function processOf(pid, channel) {
    for (const id of [-pid, pid]) try { deps.kill(id, 0); return id } catch (error) { if (channel && error.code === 'EPERM') return id }
    return null
  }
  // Another program can take the port of a server that ended, and must not become public.
  const usable = entry => !entry.label.startsWith(PRODUCT_LABEL) && !isOwnPort(entry.port) && !isProductPort(entry.port) && (!entry.stop?.pid || processOf(entry.stop.pid, entry.channel) !== null)
  // A session of the project started it: its environment names the project, under the former name alone when that session
  // is of an older version.
  async function startedBy(pid, project) {
    const text = await deps.environ(pid).catch(async () => (await (await access())?.as(['cat', `/proc/${pid}/environ`]))?.stdout ?? '')
    const variables = text.split('\0')
    return envNames(PROJECT_ENV.project).some(name => variables.includes(`${name}=${project}`))
  }

  // The project's conversation of this id, or null. A session can name any (ARCH-18): the name only places a line.
  async function conversationOf(project, asked) {
    if (!isText(asked) || !services.conversations) return null
    return services.conversations.resolve(ROOM + project, asked).then(() => asked, error => { if (error.statusCode !== 404) throw error; return null })
  }

  // Not the conversation: that is no part of what the web client reads of a preview.
  const view = ({ id, project, kind, name, port, label, openedAt, lastSeenAt }) =>
    ({ id, project, kind, name, url: previewAddress(settings, label, listenPort), port, openedAt, lastSeenAt })

  function remove(entry, reason) {
    entries.delete(entry.id)
    server.drop(entry.id)
    const { id, project, kind, name } = entry
    services.rooms?.unshows?.(project, `${kind}:${name}`)
    journal.append('system', 'previews', { closed: { id, project, kind, name, reason } })
  }

  // Never signals a pid whose preview no longer answers: the number may belong to someone else by now.
  async function stopProcess({ project, label, port, stop, channel }) {
    if (!stop || isProductPort(port) || !(await deps.connects(port))) return
    // A project session names this pid, so it must not reach a process of the server's user or of another project.
    if (channel && !(await startedBy(stop.pid, project))) {
      process.emitWarning(`The process of preview ${label} was not stopped: it is not shown to belong to the project.`)
      return
    }
    if (stop.command) {
      const cwd = (await services.projects?.find(project))?.root ?? root
      try { await deps.run(stop.command, { cwd, env, timeout: PREVIEW.commandMs }) }
      catch (error) { process.emitWarning(`The stop command of preview ${label} failed (${error.code ?? error.signal}).`) }
      return
    }
    const other = channel ? await access() : null
    const signal = async name => {
      const target = processOf(stop.pid, other)
      if (target === null) return
      try { deps.kill(target, name) } catch (error) {
        // Any other error: it ended by itself.
        if (error.code === 'EPERM') await other?.as(['kill', '-s', name.slice(3), '--', String(target)])
      }
    }
    await signal('SIGTERM')
    for (const until = Date.now() + PREVIEW.stopMs; Date.now() < until && processOf(stop.pid, other) !== null;) await sleep(50)
    await signal('SIGKILL')
  }

  // What `branchState` reads, with `isLand` for the land branch itself. null when it is no branch preview or Git cannot
  // tell: such a preview stays open.
  async function branchOf({ kind, project, name }) {
    const root = kind === 'branch' && (await services.projects?.find(project))?.root
    if (!root) return null
    try {
      // The owner's global settings are the server's, so the land branch is read here.
      const { land } = branchPlan((await readSettings({ root })).values)
      const state = await inProject('branchState', root, name, land)
      return state && { ...state, isLand: name === land }
    } catch { return null }
  }

  // Work that goes on after a preview left the registry. `dispose` waits for it.
  const ending = new Set()
  function later(work, warning) {
    const done = work.catch(error => process.emitWarning(`${warning} (${error.code ?? error.message}).`)).finally(() => ending.delete(done))
    ending.add(done)
    return done
  }

  // Removes the worktree of a branch preview that left the registry, once `after` settled. Not awaited by callers:
  // a start that is opening its preview holds the lock this waits for.
  const dropTreeOf = (entry, after = Promise.resolve()) => later(after.then(async () => {
    const root = entry.kind === 'branch' && (await services.projects?.find(entry.project))?.root
    for (const { path: tree, why } of (root && await inProject('removeTree', root, entry)) || []) process.emitWarning(`The worktree of preview ${entry.label} stays at ${tree}: ${why}.`)
  }), `The worktree of preview ${entry.label} was not removed`)

  // A preview that closed by itself: stopped unless its server is gone, then its worktree goes.
  function end(entry, reason, { stop = true } = {}) {
    remove(entry, reason)
    return dropTreeOf(entry, stop ? stopProcess(entry) : undefined)
  }

  // Before `emptyAtOpen` an entry carried `ahead`: seen with commits that are not landed.
  const emptyAtOpen = entry => entry.emptyAtOpen ?? entry.ahead === false

  // Entry → the choice that closes it, for the comparison previews among `checked`. A project whose choices cannot
  // be read closes none. A choice older than the preview was made before it was served again, so it stays open.
  // `settle`: what a planning record or a landing settled is stored as a choice first.
  async function choicesOf(checked, settle) {
    const found = new Map()
    const projects = new Map()
    for (const entry of checked.filter(entry => COMPARISON[entry.kind])) projects.set(entry.project, [...projects.get(entry.project) ?? [], entry])
    await Promise.all([...projects].map(async ([project, own]) => {
      try {
        const root = (await services.projects?.find(project))?.root
        if (!root) return
        const states = await inProject('choiceStates', root, own.map(({ kind, name }) => ({ kind, name })), ...(settle ? [{ settle }] : []))
        own.forEach((entry, at) => {
          const state = states?.[at]
          const decided = state && (state.dropped || state.chosen?.length > 0) && state.at >= Math.floor(Date.parse(entry.servedAt ?? entry.openedAt) / 1000) * 1000
          if (decided) found.set(entry, { root, kind: entry.kind, slug: state.slug, chosen: state.dropped ? [] : state.chosen, dropped: state.dropped, landed: state.landed, keepBranches: Boolean(state.landed || (state.dropped && state.byRecord)) })
        })
      } catch { /* It stays open. */ }
    }))
    return found
  }

  // Every preview of a comparison closes together. Returns the work that goes on, as `end`.
  function endComparison(closing, { root, kind, slug, chosen, keepBranches }) {
    for (const entry of closing) remove(entry, 'chosen')
    return later(Promise.all(closing.map(stopProcess)).then(() => inProject('removeUnchosen', root, { kind, slug, chosen, ...(keepBranches ? { keepBranches } : {}) })),
      `What the comparison ${slug} left was not removed`)
  }

  // Why a checked preview closes by itself, or undefined. A preview that never lands closes only when it idles.
  function closes({ entry, ok, branch }) {
    const neverLands = emptyAtOpen(entry) && branch?.empty
    if (branch?.gone) return WHY.branchGone
    if (branch?.state === 'landed' && !neverLands) return WHY.landed
    if (!ok) return WHY.serverGone
    if (neverLands && clock() - Date.parse(entry.lastSeenAt) >= PREVIEW_IDLE_MS) return WHY.idle
  }

  // Whether a branch showcase is finished work that may be retired, also one that was empty at its opening. The land branch
  // itself stays as the reference to compare with. `branch`: what `branchOf` reads now.
  const isRetirable = (entry, branch) => entry.kind === 'branch' && branch?.state === 'landed' && !branch.isLand

  // Those of `candidates` that are finished as Git reads them now.
  async function finishedOf(candidates) {
    const checked = await Promise.all(candidates.map(async entry => ({ entry, branch: await branchOf(entry) })))
    // An entry opened again during the check is a new object.
    return checked.filter(({ entry, branch }) => entries.get(entry.id) === entry && isRetirable(entry, branch)).map(({ entry }) => entry)
  }

  // What the list says of an entry that stands after a check: whether its work landed, and what closes it next. `idleUntil`
  // only where idling closes it, `replaceable` when a later showcase of its conversation does. `branch`: what that check read.
  function closingOf(entry, branch) {
    const answer = (landing, closesOn, more) => ({ landing, closesOn, replaceable: isRetirable(entry, branch) && Boolean(entry.conversation), ...more })
    if (entry.kind !== 'branch') return answer('not-applicable', 'settlement')
    if (branch?.state === 'ahead') return answer('ahead', 'landing')
    // `closes` has closed any landed one that is not idling towards its end.
    if (branch?.state !== 'landed') return answer(branch?.isLand ? 'land-branch' : 'unknown', 'unknown')
    return answer(branch.isLand ? 'land-branch' : 'landed', 'idle', { idleUntil: new Date(Date.parse(entry.lastSeenAt) + PREVIEW_IDLE_MS).toISOString() })
  }

  // Closes those of `earlier` that are finished and adds them to `closed`. The opening they give way to stands, so a
  // failure here never fails it.
  async function retire(earlier, closed) {
    try {
      const finished = await finishedOf(earlier)
      for (const entry of finished) noteClosed(closed, [entry], WHY.replaced, end(entry, 'closed'))
      if (finished.length) await save()
    } catch (error) { process.emitWarning(`The earlier showcases were not closed (${error.code ?? error.message}).`) }
  }

  // `closed`: project → what closed in one operation: [{ entries, why, done }]. It is told once, when all of it is done.
  const noteClosed = (closed, entries, why, done) => closed.set(entries[0].project, [...closed.get(entries[0].project) ?? [], { entries, why, done }])

  // `alive: false` leaves out the check that a server still answers. `settle`: see choicesOf.
  // `closed`: what closes is added to it and the caller tells it. Without one it is told here.
  // Returns entry → what `branchOf` read of it.
  async function prune(keep = () => false, { alive = true, settle = false, closed: gathered } = {}) {
    const all = [...entries.values()].filter(entry => !keep(entry))
    const [checked, choices] = await Promise.all([Promise.all(all.map(async entry => {
      const [ok, branch] = await Promise.all([!alive || (usable(entry) && deps.connects(entry.port)), branchOf(entry)])
      return { entry, ok, branch }
    })), choicesOf(all, settle)])
    let changed = false
    const closed = gathered ?? new Map()
    const comparisons = new Map()
    for (const [entry, choice] of choices) {
      if (entries.get(entry.id) !== entry) continue
      const key = `${entry.project} ${choice.kind}:${choice.slug}`
      if (!comparisons.has(key)) comparisons.set(key, { closing: [], choice })
      comparisons.get(key).closing.push(entry)
    }
    for (const { closing, choice } of comparisons.values()) {
      const why = choice.landed ? `the variants of ${choice.slug} landed` : choice.dropped ? `the comparison ${choice.slug} was dropped` : `the choice for ${choice.slug} was recorded`
      noteClosed(closed, closing, why, endComparison(closing, choice))
    }
    for (const { entry, ok, branch } of checked) {
      // An entry opened again during the check is a new object.
      if (entries.get(entry.id) !== entry) continue
      const why = closes({ entry, ok, branch })
      if (why) noteClosed(closed, [entry], why, end(entry, why === WHY.serverGone ? 'gone' : 'closed', { stop: why !== WHY.serverGone }))
      // It holds work now, and closes when that lands.
      else if (emptyAtOpen(entry) && branch?.state === 'ahead') entry.emptyAtOpen = false
      else continue
      changed = true
    }
    if (!gathered) tellClosed(closed)
    if (changed || closed.size) await save()
    return new Map(checked.map(({ entry, branch }) => [entry, branch]))
  }

  // Tells each conversation that opened some of them once, in one line, which of its sketches and showcases closed and why, when
  // all of that is done. A preview that names no conversation is told in none (WEB-6): `rooms.tell` without one
  // would use the conversation used last. `closed`: project → [{ entries, why, done }].
  function tellClosed(closed) {
    for (const [project, parts] of closed) {
      const conversations = new Set(parts.flatMap(({ entries }) => entries.map(entry => entry.conversation)).filter(Boolean))
      for (const conversation of conversations) {
        const own = parts.map(({ entries, why, done }) => ({ shown: entries.filter(entry => entry.conversation === conversation), why, done }))
          .filter(({ shown }) => shown.length)
        const reasons = [...new Set(own.map(({ why }) => why))]
        const line = `Closed: ${reasons.map(why => `${shownAs(own.filter(part => part.why === why).flatMap(({ shown }) => shown))} — ${why}`).join('; ')}.`
        later(Promise.all(own.map(({ done }) => done)).then(() => services.rooms?.tell(project, line, conversation)), `The conversation was not told what closed: ${line}`)
      }
    }
  }

  // Closes the entries someone asked to close.
  async function closeAsked(asked, why = ASKED) {
    const closed = new Map()
    const stopping = asked.filter(entry => entries.get(entry.id) === entry).map(entry => {
      remove(entry, 'closed')
      const stopped = stopProcess(entry)
      closed.set(entry.project, [...closed.get(entry.project) ?? [], { entries: [entry], why, done: dropTreeOf(entry, stopped) }])
      return stopped
    })
    tellClosed(closed)
    await Promise.all([save(), ...stopping])
  }

  // The topic a preview shows, as {kind, slug, title}: a branch's screen is a showcase under the branch's name. null
  // for a variant of no comparison.
  async function topicOf({ project, kind, name }) {
    if (kind === 'branch') return { kind: 'showcase', slug: name, title: name }
    const root = (await services.projects?.find(project))?.root
    if (!root) return null
    const view = COMPARISON[kind], slug = kind === 'sketch' ? name : await inProject('variantSlug', root, name)
    if (!slug) return null
    let timer
    const late = new Promise(resolve => { timer = setTimeout(resolve, PREVIEW.titleMs) })
    const title = await Promise.race([inProject('topicTitle', root, view, slug), late]).catch(() => null).finally(() => clearTimeout(timer))
    return { kind: view, slug, title: title || slug }
  }

  // Hands what a conversation opened to its room (WEB-6). It never fails the open.
  async function link(entry) {
    const { project, kind, name, conversation } = entry
    if (!conversation || !services.rooms?.shows) return
    try {
      const topic = await topicOf(entry)
      // It can have closed or been opened again meanwhile.
      if (topic && entries.get(entry.id) === entry) services.rooms.shows(project, conversation, `${kind}:${name}`, topic)
    } catch (error) { process.emitWarning(`The preview ${entry.label} gets no link (${error.code ?? error.message}).`) }
  }

  const noHost = 'A sketch or a showcase needs a host name. Set publish-preview-base or web-hostnames: gusta config --global'
  // By project and sketch: the open that is going on, and the last one that failed.
  const opening = new Map()
  const failed = new Map()

  async function serveAndOpen(project, name) {
    const root = (await services.projects?.find(project))?.root
    if (!root) throw refusal(404, `This server has no project ${project}.`)
    // Not `access`, which goes on as the server's user when it fails: nothing is served with the server's rights.
    const other = await (injected?.projectAccess ?? projectAccess)({ env })
    const { port, pid } = other ? await other.invoke('./publish-previews.mjs', 'serveSketch', root, name, { mark: project }) : await deps.serveSketch(root, name)
    // A process of the second user is known and stopped as one that a project session announced.
    await service.open({ project, kind: 'sketch', name, port, stop: { pid } }, { channel: Boolean(other) })
  }

  async function openSketch(project, name, key) {
    // An entry whose server ended stays until the next check, so its port is asked. One that answers, also one that a
    // session opened since a failure, is all that is wanted.
    const known = [...entries.values()].find(entry => entry.project === project && entry.kind === 'sketch' && entry.name === name)
    if (known && usable(known) && await deps.connects(known.port)) return void failed.delete(key)
    const last = failed.get(key)
    if (last && clock() - last.at < PREVIEW.retryMs) throw last.error
    try { await serveAndOpen(project, name) } catch (error) {
      failed.set(key, { at: clock(), error })
      throw error
    }
    failed.delete(key)
  }

  // Checks and registers a preview. What closes on the way is added to `closed`.
  async function register(input, { channel = false, closed }) {
    const preview = checkInput(input ?? undefined)
    if (isOwnPort(preview.port)) throw refusal(400, `Port ${preview.port} belongs to the server.`)
    if (isProductPort(preview.port)) throw refusal(409, `Port ${preview.port} serves a hosted product.`)
    if (!previewAddress(settings, 'preview', listenPort)) throw refusal(409, noHost)
    const project = services.projects ? await services.projects.find(preview.project) : { id: preview.project, name: preview.project }
    if (!project) throw refusal(404, `This server has no project ${preview.project}.`)
    if (!(await deps.connects(preview.port))) throw refusal(409, `Nothing answers on 127.0.0.1:${preview.port}.`)
    // A restarted server leaves its entry behind. Keeping it keeps the address.
    const isSame = entry => entry.project === project.id && entry.kind === preview.kind && entry.name === preview.name
    const [branch, conversation] = await Promise.all([branchOf({ ...preview, project: project.id }), conversationOf(project.id, input.conversation)])
    if (branch?.gone) throw refusal(409, `The project has no branch ${preview.name}.`)
    await prune(isSame, { closed })

    // No await until the new entry is set, so calls at the same time see each other's port and label.
    const others = [...entries.values()]
    const same = others.findIndex(isSame)
    const [known] = same < 0 ? [] : others.splice(same, 1)
    // Over the channel a port cannot take over, and so close, another project's preview.
    if (channel && others.some(entry => entry.port === preview.port && entry.project !== project.id)) throw refusal(409, `Port ${preview.port} serves a sketch or a showcase of another project.`)
    // The port answers for this preview now, so the server registered there before is gone.
    for (const entry of others.filter(entry => entry.port === preview.port)) end(others.splice(others.indexOf(entry), 1)[0], 'gone', { stop: false })
    const entry = {
      id: known?.id ?? randomBytes(6).toString('hex'),
      ...preview,
      project: project.id,
      ...(channel && { channel }),
      // Of this request, also for a preview that was open: the newest one places the line.
      conversation,
      label: known?.label ?? labelFor(slug(preview.name) || preview.kind, slug(project.name) || project.id, new Set(others.map(other => other.label))),
      openedAt: known?.openedAt ?? now(),
      lastSeenAt: now(),
      servedAt: now(),
      // It held nothing beyond the land branch, as the land branch itself: it never lands, and closes when it idles.
      emptyAtOpen: Boolean(branch?.empty),
    }
    entries.set(entry.id, entry)
    if (known && known.port !== entry.port) server.drop(entry.id)
    journal.append('system', 'previews', { opened: view(entry) })
    // A new branch showcase takes the place of the finished ones that its conversation opened before.
    const replaces = !known && entry.kind === 'branch' && conversation && !input.keepPrevious
    const earlier = replaces ? others.filter(other => other.kind === 'branch' && other.project === project.id && other.conversation === conversation) : []
    await save()
    await link(entry)
    await retire(earlier, closed)
    return view(entry)
  }

  const service = {
    get port() { return listenPort },

    // Sees to it that a preview answers for a saved sketch: an open one stays, else the saved wireframes are served and
    // registered without a conversation (WEB-6). Calls at the same time share one open. Rejects with why none could
    // be opened, and answers a failure again for PREVIEW.retryMs without another try.
    openSaved(project, name) {
      // Nothing would be started, so nothing is remembered: a domain that gets connected counts at once.
      if (!previewAddress(settings, 'preview', listenPort)) return Promise.reject(refusal(409, noHost))
      const key = `${project} ${name}`
      if (opening.has(key)) return opening.get(key)
      const work = openSketch(project, name, key).finally(() => opening.delete(key))
      opening.set(key, work)
      // A read may stop waiting for it: `dispose` waits, and the failure is kept above.
      const done = work.catch(() => {}).finally(() => ending.delete(done))
      ending.add(done)
      return work
    },

    // `channel`: the project's own session asks, over the project route.
    async open(input, options) {
      // What this open closes is told in one line, also when it is refused after the check of the others.
      const closed = new Map()
      try { return await register(input, { ...options, closed }) } finally { tellClosed(closed) }
    },

    async close(id) {
      const entry = entries.get(id)
      if (entry) await closeAsked([entry])
    },

    async list(project) {
      const branches = await prune()
      return [...entries.values()].filter(entry => !project || entry.project === project)
        .map(entry => ({ ...view(entry), ...closingOf(entry, branches.get(entry)) }))
    },

    // The registry as it is, for a reader that must change nothing: no check, so nothing closes and no room is told.
    // With the conversation that opened each, which `open` resolved: the exhibits name it for a change request (WEB-53).
    standing(project) {
      return [...entries.values()].filter(entry => !project || entry.project === project)
        .map(entry => ({ ...view(entry), ...(entry.conversation && { conversation: entry.conversation }) }))
    },

    // Reads the registry as it is: a stop command that calls back must not wait for this service.
    async closeMatching({ id, project, kind, name } = {}) {
      if (!isText(id) && !isText(project)) throw refusal(400, 'Name the preview to close by id or by project.')
      const wanted = Object.entries({ id, project, kind, name }).filter(([, value]) => value !== undefined)
      const found = [...entries.values()].filter(entry => wanted.every(([key, value]) => entry[key] === value))
      await closeAsked(found)
      return { closed: found.map(entry => entry.id) }
    },

    // Every branch showcase of the project whose work has landed, whichever conversation opened it, also none.
    async closeLanded({ project: asked } = {}) {
      if (!isText(asked)) throw refusal(400, 'Name the project whose landed showcases close.')
      const project = services.projects ? (await services.projects.find(asked))?.id : asked
      if (!project) throw refusal(404, `This server has no project ${asked}.`)
      const finished = await finishedOf([...entries.values()].filter(entry => entry.kind === 'branch' && entry.project === project))
      await closeAsked(finished, ASKED_LANDED)
      return { closed: finished.map(({ id }) => id) }
    },

    // `kind` says which the owner reads that it was. A sender that names none failed to open one or the other.
    async failed({ project, name, kind, reason } = {}) {
      if (![project, name].every(isText) || typeof reason !== 'string') throw refusal(400, 'A failed preview needs a project, a name and a reason.')
      // No room would show it.
      if (services.projects && !(await services.projects.find(project))) throw refusal(404, `This server has no project ${project}.`)
      const what = CONTRACT.previewKinds.includes(kind) ? `The ${shownWord(kind)}` : 'The sketch or showcase'
      journal.append('system', 'previews', { failed: { project, name, reason: `${what} did not open${reason.trim() ? `: ${reason}` : '.'}` } })
    },

    // For the listener: the preview behind a host label.
    route(label) {
      for (const entry of entries.values()) if (entry.label === label) return usable(entry) ? { id: entry.id, port: entry.port } : undefined
    },

    // The URL of the hosted product with that label, or null while no public base is connected.
    productAddress: label => productAddress(settings, label),

    touch(id) {
      const entry = entries.get(id)
      if (!entry || clock() - Date.parse(entry.lastSeenAt) < PREVIEW.touchMs) return
      entry.lastSeenAt = now()
      save().catch(error => process.emitWarning(`The preview registry was not saved (${error.code}).`))
    },

    // Serves the previews under another public base, `-` for none, without a restart. A new base that cannot
    // be served leaves the previous one. The public names are refused after `-` even when it throws.
    async rebase(next) {
      const previous = base
      base = next
      try { await server.rebind() } catch (error) {
        if (next !== '-') base = previous
        throw error
      }
    },

    // Preview processes keep running: their addresses come back with the next start.
    async dispose() {
      clearInterval(branchCheck)
      await server.close()
      await Promise.all(ending)
      await saving
    },
  }

  const server = createPreviewServer({ previews: service, product: async asked => services.live?.route?.(asked), settings, deps })
  listenPort = await server.listen()
  // Branches and choices change without a visit, also while the server is down.
  const check = options => prune(entry => entry.kind !== 'branch' && !COMPARISON[entry.kind], options)
    .catch(error => process.emitWarning(`The previews were not checked (${error.code ?? error.name}).`))
  const branchCheck = setInterval(check, PREVIEW.branchCheckMs)
  branchCheck.unref()
  // A restarted server keeps the address of a preview whose server answers later, so the first check asks no port.
  // A planning record or a landing can settle a comparison while the server is down: its choice is stored at the start (ARCH-38).
  await check({ alive: false, settle: true })
  // A start that was cut leaves a worktree no record names.
  later(Promise.resolve(services.projects?.list?.()).then(projects => Promise.all((projects ?? []).map(async ({ root, name }) => {
    try { await inProject('removeOrphans', root) }
    catch (error) { process.emitWarning(`The preview worktrees of ${name} that no record names were not removed (${error.code ?? error.message}).`) }
  }))), 'The preview worktrees that no record names were not removed')
  return service
}

/** @returns {import('./web-contract.mjs').WebRoute[]} */
export function routes(context, service) {
  const { previews, openPreview, closePreview } = CONTRACT.routes
  const list = ({ query }) => service.list(query.get('project') ?? undefined)
  const local = { path: CONTRACT.localRoutes.preview, local: true }
  const channel = { path: CONTRACT.projectRoutes.preview, project: true }
  const change = (body, options) => {
    if (body?.open) return service.open(body.open, options)
    if (body?.close) return service.closeMatching(body.close)
    if (body?.closeLanded) return service.closeLanded(body.closeLanded)
    if (body?.failed) return service.failed(body.failed)
    throw refusal(400, 'Send one of open, close, closeLanded or failed.')
  }
  // The project is the token's, whatever the body names. A stop command would run with the server's rights.
  const own = (body, project) => {
    const pid = body?.open?.stop?.pid
    return {
      open: body?.open && { ...body.open, project, stop: pid === undefined ? undefined : { pid } },
      close: body?.close && { ...body.close, project },
      closeLanded: body?.closeLanded && { project },
      failed: body?.failed && { ...body.failed, project },
    }
  }
  return [
    { ...previews, handler: list },
    // A stop descriptor runs or signals something on this machine, so only the local route takes one.
    { ...openPreview, handler: ({ body }) => service.open({ ...body, stop: undefined }) },
    { ...closePreview, handler: ({ params }) => service.close(params.id) },
    { ...local, method: 'GET', handler: list },
    { ...local, method: 'POST', handler: ({ body }) => change(body) },
    { ...channel, method: 'GET', handler: ({ project }) => service.list(project) },
    { ...channel, method: 'POST', handler: ({ project, body }) => change(own(body, project), { channel: true }) },
  ]
}
