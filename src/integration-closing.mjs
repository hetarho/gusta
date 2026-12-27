// The end of a session on the integration branch, and the closing by the one that ends last (ARCH-30).
// Both are one write to the shared integration record. Every attempt reads the record first and the
// branch after it: whoever the record says has ended merged before, so the tip read here holds its work.
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { git as runGit, gitInput as runInput } from './workspace.mjs'
import { openIntegration, newGate, releaseGone, releaseQuiet, gateQuiet, gateSilent, gateExpired, gateObserving, replaceWaiting, executorGone, stillWorks, pulledCommits, wait } from './integration-gate.mjs'
import { openIntegrationBranch, OUTSIDE_KINDS, MERGE_ATTEMPTS } from './integration-branch.mjs'
import { mergeTree } from './git-merge.mjs'
import { commitTree } from './commit-tree.mjs'
import { TASK_ID } from './spec-format.mjs'
import { heldSecrets, leakedCommits } from './secret-guard.mjs'
import { runRemote } from './session-publish.mjs'
import { parseReleases, formatReleases, addWaiting } from './release-doc.mjs'
import { BOOKKEEPING, RELEASES_FILE, prepareRelease } from './version-bump.mjs'
import { SkillPackageError } from './errors.mjs'

// Both lists by id; where both name a check, the later one counts.
const restated = (known = [], later = []) => [...known.filter(({ id }) => !later.some((check) => check.id === id)), ...later]

// How many repairs in a row left as many failures as before. The rounds of the gate decide it, so a
// restarted run and another device count the same. A round compares with the best one before it: fewer
// failed checks or fewer failed tests is progress.
export const STALLED_REPAIRS = 2
export function stalledRepairs(rounds = []) {
  let best = null, stalled = 0
  for (const { checks } of rounds) {
    const failed = checks.filter((entry) => !entry.ok).flatMap((entry) => entry.checks ?? [entry]).filter((entry) => !entry.ok && !['not-run', 'skipped'].includes(entry.status))
    if (!failed.length) continue
    const count = { checks: failed.length, tests: failed.reduce((sum, entry) => sum + Math.max(1, entry.failedTests?.length ?? 0), 0) }
    if (best && count.checks >= best.checks && count.tests >= best.tests) stalled++
    else {
      stalled = 0
      best = best ? { checks: Math.min(best.checks, count.checks), tests: Math.min(best.tests, count.tests) } : count
    }
  }
  return stalled
}
// Why a failed gate gets no further repair, or null while one can help. now: milliseconds.
export function closingEnd(gate, now) {
  const failed = (gate.checks ?? []).filter((entry) => !entry.ok), some = (fact) => failed.some((entry) => entry[fact])
  if (some('cancelled')) return 'cancelled'
  if (some('timedOut') || gate.deadline && Date.parse(gate.deadline) <= now) return 'no-time'
  if (some('environment')) return 'environment'
  return stalledRepairs(gate.rounds) >= STALLED_REPAIRS ? 'no-progress' : null
}
// The longest check of a closing: what another one needs.
export const closingMs = (gate) => Math.max(0, ...(gate.rounds ?? []).map(({ checks }) => checks.reduce((sum, { ms }) => sum + (Number.isFinite(ms) ? ms : 0), 0)))

// The sessions of the integration branch. owner: a branch that stays in this clone has this clone's alone.
const sessionsOf = (state, { land, owner = null }) => Object.values(state.participants).filter((entry) => entry.land === land && !OUTSIDE_KINDS.includes(entry.kind) && (!owner || entry.owner === owner))

// The commits the shared record calls landed, newest first: what landed, then the tip of the integration
// branch it was made of. With push: false they are on the land of the device that closed and on no other
// one. A landing that --no-push still holds back is not one of them: only its own device can publish it.
// A squash merge of a pull request leaves the checked commit out of land's history; bridge joins them.
export const landedCommits = (state) => state.history.filter((entry) => entry.phase === 'landed' && (!entry.held || entry.published))
  .flatMap((entry) => [entry.landed ?? entry.candidate, entry.bridge, entry.candidate, entry.closing?.tip]).filter(Boolean)

// The commits of tip that neither land, as this clone knows it, nor the shared record holds as landed or
// in the open pull request, merges left out: { held, times }. Nothing is fetched.
async function missing({ root, remote, branches }, state, tip, git) {
  const sha = async (name) => (await git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], [1, 128]))?.trim() || null
  const shas = async (names) => (await Promise.all(names.map(sha))).filter(Boolean)
  // The land this clone advances counts beside the remote one only where landings stay on their device.
  const lands = remote ? await shas([`refs/remotes/${remote}/${branches.land}`]) : []
  if (!lands.length || !branches.push && branches.via !== 'pr') lands.push(...await shas([`refs/heads/${branches.land}`]))
  if (!lands.length) return { held: [], times: [] }
  const held = [...new Set([...lands, ...await shas([...landedCommits(state), ...pulledCommits(state)])])]
  return { held, times: (await git(root, ['log', '--no-merges', '--format=%cI', tip, '--not', ...held])).split('\n').filter(Boolean) }
}
export const holdsUnlanded = async (context, state, tip, { git = runGit } = {}) => (await missing(context, state, tip, git)).times.length > 0

// Whether tip holds work a waiting closing was made without. Planning alone is none: it needs no check.
async function goesPast(root, git, gate, tip) {
  const known = []
  for (const commit of [gate.closing.tip, gate.candidate]) if (commit && (await git(root, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], [1, 128]))?.trim()) known.push(commit)
  return Boolean((await git(root, ['rev-list', '--no-merges', '--full-history', '--max-count=1', tip, '--not', ...known, '--', ':(top,exclude)spec/'])).trim())
}
// Whether the next closing takes the place of this gate: it waits for an observation, and work it lacks
// is merged at tip. One without closing holds nothing that is merged, also when it waits for its own
// pull request: that merge arrives with land. now: milliseconds.
const givesWay = async (root, git, gate, tip, now, isAlive) => gate?.phase === 'verified' && gate.via === 'pr' && !gate.closing || gate?.phase === 'waiting-agent' && !gateObserving(gate, now, isAlive) && (!gate.closing || await goesPast(root, git, gate, tip))

// The finished tasks a commit holds: [{ id, file }].
const finishedTasks = async (root, git, commit) => (await git(root, ['ls-tree', '--name-only', '-z', commit, 'spec/tasks/done/'])).split('\0')
  .map((file) => ({ id: file.split('/').at(-1).split('.')[0], file })).filter(({ id }) => TASK_ID.test(id))

// The merged work land lacks, for a status, or null: { branch, tasks, commits, since, sessions, closing }.
// since: the time of its oldest commit. closing: the gate somebody still answers for. It reads the
// branches as this clone fetched them last.
export async function mergedWork(context, state, injected = {}) {
  const { root, remote, branches } = context, { integration: branch, land } = branches, git = injected.git ?? runGit
  if (!branch || !land) return null
  const shared = Boolean(remote && branches.coordPush && context.settings.values['session-push'] !== false)
  const store = await openIntegration(shared ? context : { ...context, remote: null }, injected)
  // A branch of this name that GUSTA did not create is somebody's own.
  if (!(shared ? state : (await store.read({ fetch: false })).state)?.branches?.[branch]) return null
  const tip = (await git(root, ['rev-parse', '--verify', '--quiet', `refs/${shared ? `remotes/${remote}` : 'heads'}/${branch}^{commit}`], [1, 128]))?.trim()
  if (!tip) return null
  const { held, times } = await missing(context, state, tip, git)
  if (!times.length) return null
  const done = async (commit) => (await finishedTasks(root, git, commit)).map(({ id }) => id)
  const landed = new Set((await Promise.all(held.map(done))).flat())
  const now = (injected.now ?? (() => new Date().toISOString()))(), at = Date.parse(now), { gate } = state
  // An open observation is told by its own item, however long its session is quiet.
  const quiet = gateSilent(gate, at) && gate.phase !== 'waiting-agent'
  const runs = gate && !quiet && !gateExpired(gate, at) && !executorGone(gate, injected.alive) && !await givesWay(root, git, gate, tip, at, injected.alive)
  return { branch, tasks: new Set((await done(tip)).filter((id) => !landed.has(id))).size, commits: times.length, since: new Date(Math.min(...times.map((time) => Date.parse(time)))).toISOString(),
    sessions: sessionsOf(state, { land, owner: shared ? null : await store.ownerId() }).filter((entry) => stillWorks(entry, now)).map(({ tag, host }) => `${tag}@${host}`),
    ...(runs ? { closing: { owner: gate.owner, phase: gate.phase } } : {}) }
}

// store: openIntegration's, of the same context and injected.
export function openClosing(context, store, injected = {}) {
  const { root, branches } = context, { land } = branches, git = injected.git ?? runGit
  // A commit this clone lacks is held by nothing it has.
  const ancestor = async (old, next) => (await git(root, ['merge-base', '--is-ancestor', old, next], [1, 128])) !== null
  const heldBy = async (head, commits) => {
    for (const commit of commits) if (commit && await ancestor(head, commit)) return true
    return false
  }

  // What is merged at this moment: { branch, scope, tip, base, upstream }, or why that is unknown.
  async function mergedNow() {
    const seen = await openIntegrationBranch(context, injected, { create: false })
    if (!seen) return { ok: false, reason: 'no-integration-branch' }
    if (seen.reason === 'absent') return { ok: false, reason: 'nothing-merged', branch: seen.name }
    if (!seen.tip) return wait('coordination-unknown', { error: seen.error ?? seen.reason })
    try {
      const { base, upstream } = await store.landBase(land)
      return base ? { branch: seen.name, scope: seen.scope, tip: seen.tip, base, upstream } : wait('land-base-unavailable', { land })
    } catch (error) { return wait('coordination-unknown', { error: String(error?.stderr || error?.message || error).slice(-1500) }) }
  }

  const sessions = async (state, { scope }) => sessionsOf(state, { land, owner: scope === 'remote' ? null : await store.ownerId() })

  const others = async (state, merged, self, at) => (await sessions(state, merged)).filter((other) => other.id !== self && stillWorks(other, at.now)).map(({ id, tag, host, branch, at }) => ({ id, tag, host, branch, at }))

  // The claim of this very process, when the answer to its write never arrived.
  const unanswered = (gate, id) => gate.closing && gate.ownerId === id && gate.phase === 'preparing' && gate.executor.host === os.hostname() && gate.executor.pid === process.pid

  // { gate } fixed on the merged work, or { nothing: true } when land holds all of it, here or by the
  // record, or the open pull request does (pull).
  // waiting: the gate there gives way to this one.
  async function claim(state, at, merged, { id, tag, deadline, waiting = false }) {
    const { branch, tip, base, upstream } = merged
    if (state.planning?.phase === 'publishing') return wait('planning-in-progress', { planning: state.planning })
    const landed = [base, upstream, ...landedCommits(state)]
    if (await heldBy(tip, landed)) return { nothing: true }
    const pulled = pulledCommits(state)
    if (await heldBy(tip, pulled)) return { nothing: true, pull: state.pull }
    const cohort = []
    for (const entry of await sessions(state, merged)) {
      if (['landed', 'withdrawn'].includes(entry.status)) continue
      // Its last merge is part of this candidate and not on land yet: the checks of that work come along.
      const { merged: last } = entry, due = Boolean(last) && await heldBy(last.head, [tip]) && !await heldBy(last.head, [...landed, ...pulled])
      // What the open pull request holds was checked and observed there, and lands with it.
      if (!due && await heldBy(entry.head, pulled)) continue
      // The registered head can be older than that merge or the same, so what the merge recorded joins it.
      if (await heldBy(entry.head, [tip, base, upstream])) cohort.push(due ? { ...entry, agentChecks: restated(last.agentChecks, entry.agentChecks) } : entry)
      // It went on after the merge: its newer head and what it recorded since belong to a later closing.
      else if (due) cohort.push({ ...entry, ...last })
    }
    if (waiting) {
      // An open check comes along also when the record of its session no longer names it: a repair added it, or its session was withdrawn.
      const named = new Set(cohort.flatMap((entry) => (entry.agentChecks ?? []).map((check) => check.id)))
      for (const member of replaceWaiting(state, at.now)) {
        const agentChecks = member.agentChecks.filter((check) => !named.has(check.id)), index = cohort.findIndex((entry) => entry.id === member.id)
        if (!agentChecks.length) continue
        if (index < 0) cohort.push({ ...member, agentChecks })
        else cohort[index] = { ...cohort[index], agentChecks: [...(cohort[index].agentChecks ?? []), ...agentChecks] }
      }
    }
    state.gate = newGate({ token: (injected.uuid ?? randomUUID)(), owner: tag, ownerId: id, via: branches.via === 'pr' ? 'pr' : 'merge', land, base, ...(upstream ? { upstream } : {}), closing: { branch, tip }, cohort, at: at.now, deadline })
    return { gate: state.gate }
  }

  // A session that goes on merged this head. Its record names the head with the observations and commands
  // of the work up to there, because its own head moves on and a closing may take the merged work before
  // the session ends (finish --now, a run cut off or ended inside a task).
  async function recordMerged({ tag, head, agentChecks = [] }) {
    const id = await store.participantId(tag)
    return store.transaction((state) => {
      const entry = state.participants[id]
      if (!entry) return { absent: true }
      const checks = restated(entry.agentChecks, agentChecks), commands = entry.verificationCommands ?? []
      // A check on the session's own record takes the latest report too, so that record is never the older one.
      if (entry.agentChecks) entry.agentChecks = entry.agentChecks.map((known) => agentChecks.find(({ id }) => id === known.id) ?? known)
      if (checks.length || commands.length || entry.merged) entry.merged = { head, agentChecks: checks, verificationCommands: commands }
      return { id }
    })
  }

  // This session merged its head and ends. The value is { id, working } with the sessions that still
  // work, and for the last one { gate } (it closes) or { nothing } (land has all of it). closing: the
  // one that runs already or waits for an observation, past: and its candidate lacks merged work. After
  // ok: false nothing is recorded and the session asks again.
  // session: what register takes, such as agentChecks and verificationCommands.
  async function endMerged({ tag, deadline = null, ...session }) {
    const recorded = await store.register({ ...session, tag })
    if (!recorded.ok) return recorded
    const id = recorded.participant, { head } = recorded.state.participants[id]
    return store.transaction(async (state, at) => {
      const entry = state.participants[id]
      if (entry?.head !== head) return wait('session-head-moved')
      const merged = await mergedNow()
      if (merged.ok === false) return merged
      if (!await heldBy(head, [merged.tip, merged.base, merged.upstream])) return { ok: false, reason: 'head-not-merged', branch: merged.branch, tip: merged.tip, head }
      releaseGone(state, at.now, injected.alive)
      if (entry.status !== 'landed') Object.assign(entry, { status: 'paused', reason: 'merged', at: at.now })
      const working = await others(state, merged, id, at)
      const ended = { id, working }, { gate } = state, now = Date.parse(at.now), quiet = gateQuiet(gate, now)
      const waiting = await givesWay(root, git, gate, merged.tip, now, injected.alive)
      if (gate && !quiet && (!waiting || working.length)) return unanswered(gate, id) ? { ...ended, gate } : { ...ended, closing: { token: gate.token, owner: gate.owner, phase: gate.phase }, ...(waiting ? { past: true } : {}) }
      if (working.length) return ended
      if (quiet) releaseQuiet(state, at.now)
      const claimed = await claim(state, at, merged, { id, tag, deadline, waiting })
      return claimed.ok === false ? claimed : { ...ended, ...claimed }
    })
  }

  // The owner closes what is merged so far while other sessions go on: { gate } or { nothing }.
  // whenIdle: only when nobody else works; { working } names who does, and nothing is claimed.
  // replace: the token of a quiet closing whose checked candidate cannot be had here.
  async function closeNow({ tag, deadline = null, whenIdle = false, replace = null }) {
    const id = await store.participantId(tag)
    return store.transaction(async (state, at) => {
      const merged = await mergedNow()
      if (merged.ok === false) return merged
      releaseGone(state, at.now, injected.alive)
      const { gate } = state, now = Date.parse(at.now), quiet = gateQuiet(gate, now) || Boolean(gate) && gate.token === replace && gateSilent(gate, now)
      const waiting = !quiet && await givesWay(root, git, gate, merged.tip, now, injected.alive)
      if (gate && !quiet && !waiting) return unanswered(gate, id) ? { gate } : wait('integration-owned', { gate })
      const working = whenIdle ? await others(state, merged, id, at) : []
      if (working.length) return { working }
      if (quiet) releaseQuiet(state, at.now)
      return claim(state, at, merged, { id, tag, deadline, waiting })
    })
  }

  return { recordMerged, endMerged, closeNow }
}

// After a landing the integration branch takes the landed commit in: a version bump, a repair and planning
// are on land and not on the branch yet. No checkout is needed, and what other sessions merged during
// the closing stays. Returns { ok: true, branch, head } or { ok: false, branch, reason, ... }: the
// landing stands either way, and the next session that takes land in brings the commit along.
// A repair of a closing comes in the same way before it lands (message: its merge commit).
export async function takeLanding(context, landed, { advance, message = `Merge the landed ${context.branches.land} into ${context.branches.integration}` }, injected = {}) {
  const { root, runtime, remote } = context, git = injected.git ?? runGit, name = context.branches.integration
  const remoteGit = injected.remote ?? ((args) => runRemote(context, args))
  const holds = async (commit, other) => (await git(root, ['merge-base', '--is-ancestor', other, commit], [1])) !== null
  const refused = (reason, extra = {}) => ({ ok: false, branch: name, reason, ...extra })
  let error = null
  try {
    for (let attempt = 1; attempt <= MERGE_ATTEMPTS; attempt++) {
      const seen = await openIntegrationBranch(context, injected, { create: false })
      if (!seen?.tip) return refused(seen?.reason ?? 'absent', seen?.error ? { error: seen.error } : {})
      const { tip, scope } = seen
      if (await holds(tip, landed)) return { ok: true, branch: name, head: tip }
      let next = landed
      if (!await holds(landed, tip)) {
        const { tree, conflicts, duplicates } = await mergeTree(root, runtime, tip, landed)
        if (!tree) return refused('conflict', { conflicts: duplicates.length ? duplicates : conflicts })
        next = await commitTree(root, tree, [tip, landed], message)
      }
      if (scope === 'clone') {
        const moved = await advance(name, next)
        if (['ff', 'current'].includes(moved)) return { ok: true, branch: name, head: next }
        if (moved !== 'moved') return refused(moved)
        error = moved
        continue
      }
      if ((await leakedCommits(root, null, next, await (injected.secrets ?? heldSecrets)(root), { remote })).length) return refused('secret-leak')
      try {
        await remoteGit(['push', '--quiet', '--no-follow-tags', remote, `${next}:refs/heads/${name}`])
        await git(root, ['update-ref', `refs/remotes/${remote}/${name}`, next])
        return { ok: true, branch: name, head: next }
      } catch (caught) { error = String(caught?.stderr || caught?.message || caught).trim().slice(-400) }
    }
    return refused('push-failed', { error })
  } catch (caught) { return refused('error', { error: String(caught?.stderr || caught?.message || caught).trim().slice(-400) }) }
}

// The waiting entries of the release record (ARCH-37). A session hands the text of an entry, the shared
// record keeps it (releaseNotes: { T###: text }), and the landing writes the file. Code that lands
// without a task (a design-mode closing, a selected Yammy candidate) is named by its commit
// (codeNotes: { <sha>: text or '' }) and gets one entry without a task.
const oneLine = (text) => String(text ?? '').split(/\s+/).filter(Boolean).join(' ')
// The entries of the named commits that commit holds and no base does: [{ commit, text }]. Without a
// handed text the entry is the commit's subject.
async function codeBeyond(root, git, notes, commit, bases) {
  const within = async (inner, outer) => await here(root, git, outer) && await git(root, ['merge-base', '--is-ancestor', inner, outer], [1]) !== null
  const entries = []
  for (const [sha, text] of Object.entries(notes ?? {})) {
    if (!await here(root, git, sha) || !await within(sha, commit)) continue
    let landed = false
    for (const base of bases) landed ||= await within(sha, base)
    if (!landed) entries.push({ commit: sha, text: text || oneLine(await git(root, ['show', '-s', '--format=%s', sha])) || sha.slice(0, 12) })
  }
  return entries
}
const here = async (root, git, commit) => Boolean(commit && (await git(root, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], [1, 128]))?.trim())
// The finished tasks commit holds and no base does, with their titles: [{ id, title }].
async function tasksBeyond(root, git, commit, bases) {
  const held = new Set()
  for (const base of bases) if (await here(root, git, base)) for (const { id } of await finishedTasks(root, git, base)) held.add(id)
  const tasks = []
  for (const { id, file } of await finishedTasks(root, git, commit)) {
    if (held.has(id)) continue
    const heading = (await git(root, ['show', `${commit}:${file}`])).split('\n').find((line) => line.startsWith('# ')) ?? ''
    tasks.push({ id, title: heading.slice(2).replace(new RegExp(`^${id}\\s+`), '').trim() || id })
  }
  return tasks
}

// One entry text of a session for a finished task of the candidate: the work the closing checks, the
// merged work, or what this checkout merges next. With a commit instead of a task: the entry of code
// that lands without a task. With neither: the tasks and the texts handed so far.
// store: openIntegration's, of the same context and injected.
export async function handEntry(context, store, { task, text, commit } = {}, injected = {}) {
  const { root, branches } = context, git = injected.git ?? runGit
  const seen = await store.read()
  if (!seen.ok) return seen
  const { base, upstream } = await store.landBase(branches.land)
  const commits = [seen.state.gate?.candidate, (await openIntegrationBranch(context, injected, { create: false }))?.tip, 'HEAD']
  const tasks = new Map()
  for (const commit of commits) if (await here(root, git, commit)) for (const entry of await tasksBeyond(root, git, commit, [base, upstream])) tasks.set(entry.id, entry)
  const listed = (notes) => [...tasks.values()].map(({ id, title }) => ({ task: id, title, text: notes[id] ?? null }))
  const code = (notes) => Object.entries(notes ?? {}).map(([sha, handed]) => ({ commit: sha, text: handed || null }))
  if (task === undefined && text === undefined && commit === undefined) return { ok: true, value: { tasks: listed(seen.state.releaseNotes ?? {}), code: code(seen.state.codeNotes) } }
  const line = oneLine(text)
  if (commit !== undefined) {
    if (task !== undefined) throw new SkillPackageError("vibe integration note takes --task T### or --commit <sha>, not both: a commit names code that lands without a task.")
    const sha = (await git(root, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], [1, 128]))?.trim()
    if (!sha) throw new SkillPackageError(`${commit} is not a commit of this checkout, so it takes no release entry.`)
    for (const landed of [base, upstream]) if (await here(root, git, landed) && await git(root, ['merge-base', '--is-ancestor', sha, landed], [1]) !== null) throw new SkillPackageError(`${sha.slice(0, 12)} has landed already, so it takes no waiting release entry.`)
    return store.transaction((state) => {
      state.codeNotes = { ...state.codeNotes, [sha]: line }
      return { commit: sha, text: line || null, code: code(state.codeNotes) }
    })
  }
  if (!TASK_ID.test(task ?? '') || !line) throw new SkillPackageError("vibe integration note --task T### --text '<one line>', or for code without a task --commit <sha> [--text '<one line>']")
  if (!tasks.has(task)) throw new SkillPackageError(`${task} is not a finished task of the candidate, so it takes no release entry. The candidate holds: ${[...tasks.keys()].join(' ') || 'no finished task'}.`)
  return store.transaction((state) => {
    state.releaseNotes = { ...state.releaseNotes, [task]: line }
    return { task, text: line, tasks: listed(state.releaseNotes) }
  })
}

// The one writer of the release record: a commit on parent that replaces spec/RELEASES.md alone.
async function recordCommit(root, git, input, parent, text, tasks, code, released = null) {
  const write = async (args, data) => (await input(root, args, data)).toString().trim()
  const entries = async (tree) => (await git(root, ['ls-tree', '-z', tree])).split('\0').filter(Boolean)
  const replaced = async (tree, name, line) => write(['mktree', '-z'], [...(await entries(tree)).filter((entry) => entry.split('\t')[1] !== name), line].map((entry) => `${entry}\0`).join(''))
  const blob = await write(['hash-object', '-w', '--stdin'], text)
  const spec = await replaced(`${parent}:spec`, 'RELEASES.md', `100644 blob ${blob}\tRELEASES.md`)
  const subjects = [...tasks.map(({ id }) => id), ...(code.length ? ['code without a task'] : [])]
  const message = released ? `Record release ${released}` : `Enter the waiting release entries of ${subjects.join(', ')}`
  return commitTree(root, await replaced(`${parent}^{tree}`, 'spec', `040000 tree ${spec}\tspec`), [parent], message)
}

// What lands for a verified gate: { head, tasks }. head is the candidate with one waiting entry per
// finished task entered in spec/RELEASES.md, a commit that changes that file alone, so it lands by the
// rule of a planning commit (ARCH-26) and the candidate stays the checked one. The gate keeps it
// (landings): a repeated finish lands the same commit, unless a text handed since differs from its
// entry: the entries are then written again. A task without a handed text stands with its title, and
// one the record names already is not entered again. A named commit of the candidate that no base
// holds adds one entry without a task. With nothing to enter or release the candidate lands as it
// is. A record that cannot be read or a failed write returns { error } and no head: the caller lands
// nothing and keeps the verified gate and the handed texts, so the finish can be repeated.
// releaseDate: this landing moves the release branch, so the same commit turns the
// waiting part, the new entries included, into a release (ARCH-37) and the result names it
// ({ release: { name, date, entries } }). A candidate of bookkeeping alone is no release, as on vibe push.
export async function enterWaiting(context, store, gate, injected = {}, releaseDate = null) {
  const { root } = context, git = injected.git ?? runGit, input = injected.gitInput ?? runInput, { candidate } = gate
  try {
    const record = async (commit) => parseReleases(await git(root, ['show', `${commit}:${RELEASES_FILE}`], [128]))
    const seen = await store.read()
    if (!seen.ok) return { error: seen.reason }
    const notes = seen.state?.releaseNotes ?? {}
    const code = await codeBeyond(root, git, seen.state?.codeNotes, candidate, [gate.base, gate.upstream])
    const doc = await record(candidate)
    if (doc.errors.length) return { error: `${RELEASES_FILE}: ${doc.errors[0]}` }
    if (releaseDate && gate.base) {
      const paths = await git(root, ['diff', '--name-only', '--no-renames', '-z', gate.base, candidate])
      if (paths.split('\0').filter(Boolean).every((file) => BOOKKEEPING.test(file))) releaseDate = null
    }
    const known = new Set([doc.waiting, ...doc.releases.map(({ entries }) => entries)].flat().map(({ task }) => task))
    const tasks = (await tasksBeyond(root, git, candidate, [gate.base, gate.upstream])).filter(({ id }) => !known.has(id))
    if (!tasks.length && !code.length && !releaseDate) return { head: candidate, tasks: [] }
    const entered = addWaiting(doc, [...tasks.map(({ id, title }) => ({ task: id, text: notes[id] ?? title })), ...code.map((entry) => ({ text: entry.text }))])
    const { record: released, text } = releaseDate ? prepareRelease(entered, gate.version, releaseDate) : { text: formatReleases(entered) }
    // Retry the same landing only while the entries, release name and date still match.
    for (const commit of (gate.landings ?? []).toReversed()) {
      if (!await here(root, git, commit) || await git(root, ['merge-base', '--is-ancestor', candidate, commit], [1]) === null) continue
      if (await git(root, ['show', `${commit}:${RELEASES_FILE}`], [128]) !== text) break
      return { head: commit, tasks: [], ...(released ? { release: released } : {}) }
    }
    const head = await recordCommit(root, git, input, candidate, text, tasks, code, released?.name)
    const saved = await store.transaction((state) => {
      const owned = state.gate
      if (owned?.token !== gate.token || owned.candidate !== candidate) return wait('integration-owner-changed')
      owned.landings = [...(owned.landings ?? []), head].slice(-20)
      return { head }
    })
    return saved.ok ? { head, tasks: [...tasks.map(({ id }) => id), ...code.map(() => '-')], ...(released ? { release: released } : {}) } : { error: saved.reason }
  } catch (error) { return { error: String(error?.stderr || error?.message || error).trim().slice(-400) } }
}
// The waiting entries of a branch that lands by a pull request no closing opens (ARCH-37): its head
// has to hold them before the request is opened. Enters, on this checkout's branch, one entry per
// finished task and per named commit HEAD holds and land does not, with the texts handed so far, and
// moves the branch to that commit. A task entered already is written again only where a text handed
// since differs. The texts entered are used up. The result names what the new head's record holds.
export async function enterHere(context, store, injected = {}) {
  const { root, branches, branch } = context, git = injected.git ?? runGit, input = injected.gitInput ?? runInput
  if (!branches.land) throw new SkillPackageError('Set land in SETTINGS first: waiting release entries are those of what land lacks.')
  if (!branch || [branches.land, branches.integration, branches.deploy].includes(branch)) throw new SkillPackageError(`vibe integration note --enter writes on the branch of a pull request, not on ${branch || 'a detached HEAD'}: the closing enters the entries of what lands there.`)
  if ((await git(root, ['status', '--porcelain', '--', RELEASES_FILE])).trim()) throw new SkillPackageError(`${RELEASES_FILE} has uncommitted changes. The CLI writes that file: restore it, then run the command again.`)
  const seen = await store.read()
  if (!seen.ok) return seen
  const { base, upstream } = await store.landBase(branches.land)
  const parent = (await git(root, ['rev-parse', 'HEAD'])).trim(), notes = seen.state?.releaseNotes ?? {}
  const doc = parseReleases(await git(root, ['show', `${parent}:${RELEASES_FILE}`], [128]))
  if (doc.errors.length) throw new SkillPackageError(`${RELEASES_FILE}: ${doc.errors[0]}`)
  const waiting = new Map(doc.waiting.filter(({ task }) => task).map(({ task, text }) => [task, text]))
  const released = new Set(doc.releases.flatMap(({ entries }) => entries).map(({ task }) => task))
  const tasks = (await tasksBeyond(root, git, parent, [base, upstream])).filter(({ id }) => !released.has(id) && (waiting.has(id) ? notes[id] && notes[id] !== waiting.get(id) : true))
  // A named commit whose text waits already was entered by an earlier call that could not use its note up.
  const code = (await codeBeyond(root, git, seen.state?.codeNotes, parent, [base, upstream])).filter(({ text }) => !doc.waiting.some((entry) => !entry.task && entry.text === text))
  const entries = [...tasks.map(({ id, title }) => ({ task: id, text: notes[id] ?? title })), ...code.map(({ text }) => ({ task: null, text }))]
  if (!entries.length) return { ok: true, value: { head: parent, branch, entered: [], waiting: doc.waiting } }
  const head = await recordCommit(root, git, input, parent, formatReleases(addWaiting(doc, entries)), tasks, code)
  await git(root, ['merge', '--quiet', '--ff-only', head])
  const held = parseReleases(await git(root, ['show', `HEAD:${RELEASES_FILE}`])).waiting
  const missing = entries.filter((entry) => !held.some(({ task, text }) => task === entry.task && text === oneLine(entry.text)))
  if ((await git(root, ['rev-parse', 'HEAD'])).trim() !== head || missing.length) throw new SkillPackageError(`The release record of ${branch} does not hold the entries just written. Nothing counts as entered: inspect ${RELEASES_FILE} at HEAD.`, missing.map(({ task, text }) => `${task ?? '-'} ${text}`))
  const used = await store.transaction((state) => {
    for (const { id } of tasks) delete state.releaseNotes?.[id]
    for (const { commit } of code) delete state.codeNotes?.[commit]
    return {}
  })
  return { ok: true, value: { head, branch, entered: entries, waiting: held, ...(used.ok ? {} : { notesKept: used.reason }) } }
}
// The handed texts of the tasks and the named commits a landed commit holds are used up.
export async function dropEntered(context, store, landed, injected = {}) {
  const git = injected.git ?? runGit
  const ids = (await finishedTasks(context.root, git, landed)).map(({ id }) => id)
  const seen = await store.read({ fetch: false })
  const commits = []
  for (const sha of Object.keys(seen.state?.codeNotes ?? {})) if (await here(context.root, git, sha) && await git(context.root, ['merge-base', '--is-ancestor', sha, landed], [1]) !== null) commits.push(sha)
  if (!ids.some((id) => seen.state?.releaseNotes?.[id]) && !commits.length) return
  await store.transaction((state) => {
    for (const id of ids) delete state.releaseNotes?.[id]
    for (const sha of commits) delete state.codeNotes?.[sha]
    return {}
  })
}
