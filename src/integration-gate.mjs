// Shared integration is a transaction, not a mergeable presence update. Every contender
// re-evaluates the whole predicate against the remote tip before it may own a candidate.
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git as runGit, gitInput as runInput } from './workspace.mjs'
import { mergeCheckout, mergeTree } from './git-merge.mjs'
import { SkillPackageError } from './errors.mjs'
import { validateAgentAcceptance, summarizeAgentAcceptance, mergeAgentAcceptance, ownerKind } from './agent-acceptance.mjs'
import { canonicalDestination, worktreeHome } from './work-runtime.mjs'
import { STALE_MINUTES } from './coord-doc.mjs'
import { overlaps } from './work-policy.mjs'
import { fetchTracking, publishSessionBranch, runRemote } from './session-publish.mjs'
import { commitTree, SignError } from './commit-tree.mjs'

const FILE = 'INTEGRATION.json'
const VERSION = 1
const terminal = new Set(['landed', 'withdrawn'])
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const empty = () => ({ schemaVersion: VERSION, participants: {}, gate: null, history: [] })
const detail = (error) => String(error?.stderr || error?.message || error).slice(-1500)
// Planning is a change under spec/ alone. It joins a verified candidate without another check (ARCH-26).
const planningPath = (file) => file.startsWith('spec/')
// How often one finish takes in planning that reached land between its merge and its push.
const LAND_RETRIES = 3
const validRef = (name) => typeof name === 'string' && /^[A-Za-z0-9][\w./-]*$/.test(name) && !/\.\.|\/\/|\.lock$|[./]$/.test(name)
const validHead = (head) => /^[0-9a-f]{40,64}$/.test(head ?? '')
export const wait = (reason, extra = {}) => ({ ok: false, waiting: true, reason, ...extra })
// What a waiting session (or its owner) does about the sessions it waits for.
const WAIT_NEXT = `Each listed live session submits from its own worktree with vibe integration ready --tag <tag> (a session doing a task finishes or releases it first). Sessions that ended with work or sent no signal for ${STALE_MINUTES} minutes, and sessions that began after the submitted work was ready, are already deferred to a later integration (deferred), not waited for. Whose work reached land outside the gate (landed: true) or will never submit is closed by its owner with vibe integration withdraw --participant <id>: its branch stays, and ready rejoins it. To land without waiting for live sessions whose work does not overlap this session's changes: vibe integration finish --tag <tag> --solo verifies and lands this session alone.`
const participantKey = ({ owner, tag, branch }) => createHash('sha256').update(`${owner}\n${tag}\n${branch}`).digest('hex').slice(0, 24)
// The machine a participant registers from (device; host is its display label, which --host may set).
export const hostName = () => os.hostname().replace(/\.local$/, '').replace(/[|\s]/g, '-')
// A failed or conflicted gate waits for its owner's repair only until its deadline (repair refuses
// after it). Then it goes to history as expired — at the next claim, finish, withdraw or plan-push —
// and a fresh claim can start. A gate still preparing or checking never expires: elapsed time never
// authorizes replay. History keeps its receipts and the check cache keeps every success.
const RELEASABLE = new Set(['failed', 'conflict'])
// A process works on a gate in these phases.
const CHECKING = new Set(['preparing', 'checking'])
const NO_SIGNAL = 'no-signal'
const REPLACED = 'next-closing'
export const gateExpired = (gate, now = Date.now()) => Boolean(gate && gate.deadline && Date.parse(gate.deadline) <= now && RELEASABLE.has(gate.phase))
const retire = (state, phase, reason, at) => {
  state.history = [{ ...state.gate, phase, from: state.gate.phase, reason, at }, ...state.history].slice(0, 20)
  state.gate = null
  return state.history[0]
}
// One required integration check of a gate as its owner sees it: what stands accepted at the candidate,
// what other sessions observed (proposals) and whether those disagree.
export function acceptanceView(gate) {
  const waived = new Set((gate.waived ?? []).map((entry) => entry.id))
  return (gate.agentChecks ?? []).map((entry) => {
    const proposals = (gate.proposals ?? []).filter((proposal) => proposal.id === entry.id)
    const current = entry.candidate === gate.candidate && entry.status !== 'not-run' ? entry.status : 'not-run'
    const votes = new Set([...proposals.map((proposal) => proposal.status), ...(current === 'not-run' ? [] : [current])])
    const conflict = votes.size > 1
    return { id: entry.id, scenario: entry.scenario, owner: entry.owner, kind: ownerKind(entry.owner), required: entry.required !== false, status: current, ...(waived.has(entry.id) ? { waived: true } : {}),
      ...(current === 'not-run' && entry.reason ? { reason: entry.reason } : {}), proposals: proposals.map(({ status, observed, evidence, by, at }) => ({ status, observed, evidence, by, at })), conflict,
      open: entry.required !== false && (current !== 'pass' || conflict) }
  })
}
const openChecks = (gate) => acceptanceView(gate).filter((entry) => entry.open)
const expire = (state, at) => gateExpired(state.gate, Date.parse(at)) ? retire(state, 'expired', 'deadline-passed', at) : null
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }
// The process that was preparing or checking a candidate on this machine is gone: a fact, not elapsed time.
export const executorGone = (gate, isAlive = alive) => Boolean(gate && CHECKING.has(gate.phase) && gate.executor?.host === os.hostname() && Number.isInteger(gate.executor.pid) && !isAlive(gate.executor.pid))
// Whether the session of a closing gave no signal for STALE_MINUTES. signal: written by the finish that
// checks the candidate, on any device, and by the session's own signals between two checks.
export const gateSilent = (gate, now = Date.now()) => Boolean(gate?.closing && now - Date.parse(gate.signal ?? gate.at) >= STALE_MINUTES * 60000)
// A quiet closing without a verified candidate: the next one takes it over with a gate of its own
// (ARCH-30). A checked candidate goes on under the session that adopts it.
export const gateQuiet = (gate, now) => gateSilent(gate, now) && (CHECKING.has(gate.phase) || RELEASABLE.has(gate.phase))
// To history as abandoned: from here on the token refuses every result of the former session.
export const releaseQuiet = (state, at) => retire(state, 'abandoned', NO_SIGNAL, at)
// Whether the agent-runner works on a waiting gate now (observing: the process that runs it).
export const gateObserving = (gate, now, isAlive = alive) => Boolean(gate?.observing && now - Date.parse(gate.signal ?? gate.at) < STALE_MINUTES * 60000
  && !(gate.observing.host === os.hostname() && !isAlive(gate.observing.pid)))
// To history when the next closing takes a waiting gate's place. Returns the members of that gate with
// their integration checks nobody settled: their work is on the integration branch, so both come along.
export function replaceWaiting(state, at) {
  const { gate } = state, open = new Set(openChecks(gate).map((entry) => entry.id))
  retire(state, 'abandoned', REPLACED, at)
  return gate.closing ? gate.cohort.map((member) => ({ ...member, agentChecks: (member.agentChecks ?? []).filter((entry) => (entry.stage ?? 'integration') === 'integration' && open.has(entry.id)) })).filter((member) => member.agentChecks.length) : []
}
// Release a gate past its deadline, or one whose checker on this machine is gone. Its history entry, or null.
export const releaseGone = (state, at, isAlive) => expire(state, at) ?? (executorGone(state.gate, isAlive) ? retire(state, 'abandoned', 'executor-exited', at) : null)
// A session that has not ended and gave a signal within STALE_MINUTES.
export const stillWorks = (entry, at) => ['working', 'ready'].includes(entry.status) && Date.parse(at) - Date.parse(entry.at) < STALE_MINUTES * 60000
// A gate that runs in this process. closing ({ branch, tip }): its candidate is that tip of the
// integration branch with land taken in, and the cohort names the sessions it holds. Without it the
// candidate is made of the cohort's heads.
export const newGate = ({ cohort, ...gate }) => ({ ...gate, executor: { host: os.hostname(), pid: process.pid }, phase: 'preparing',
  signal: gate.at, cohort: cohort.map(({ id, tag, host, device, branch, head, agentChecks, verificationCommands, publication }) => ({ id, tag, host, device, branch, head, agentChecks, verificationCommands, publication })), candidate: null, checks: [], agentChecks: [], rounds: [] })
// The pull request of the closings (land-via: pr) while it is open: { branch, pr, base, since, heads, gate }.
// heads: every checked commit pushed to it, newest first, each { candidate, tip } with the tip of the
// integration branch it was made of. gate: the newest closing, its cohort that of all of them.
// These commits are checked and need no closing, but land has them only once the owner merges.
export const pulledCommits = (state) => (state.pull?.heads ?? []).flatMap(({ candidate, tip }) => [candidate, tip])
// The members of a gate whose head is still the one that landed. A session that goes on during a
// closing keeps its record: landed would say it stopped working.
function landMembers(state, gate, landed, at) {
  for (const member of gate.cohort) {
    const entry = state.participants[member.id]
    if (entry?.head === member.head && !(gate.closing && stillWorks(entry, at))) Object.assign(entry, { status: 'landed', landed })
  }
}
// The current gate is made of this participant's head, so the head cannot change under it.
const frozen = (state, id) => Boolean(state.gate && !state.gate.closing && state.gate.cohort.some((entry) => entry.id === id))
// Shared records every task session edits: they merge by section (STATE) or are one file per run
// (reports), so two sessions changing them do not make their work overlap.
const SHARED_RECORDS = ['spec/STATE.md', 'spec/reports/']
const sharedRecord = (file) => SHARED_RECORDS.some((entry) => entry.endsWith('/') ? file.startsWith(entry) : file === entry)
// Work land already holds, recorded without the gate: landed outside it, unverified.
const landOutside = (entry, base, reason, at) => Object.assign(entry, { status: 'landed', landed: base, reconciled: { at, from: entry.status, reason, verified: false }, at })
const FROZEN_NEXT = 'It is frozen in the current gate until that gate lands, is repaired, or is released: vibe integration abandon --token <token> for a failed gate (finish does it after the deadline); vibe integration finish --token <token> for a verified one (it lands it, records it landed when land already holds it, or releases it when land moved past it).'

// What a session command reports about its participant: never the whole shared record (its gate
// receipts carry check output), only who it is, where it stands and why not.
export function participantSummary(result) {
  if (!result || typeof result !== 'object' || !('ok' in result)) return result
  const id = result.participant ?? result.value?.id ?? null
  const status = result.value?.status ?? (id ? result.state?.participants?.[id]?.status : undefined)
  return { ok: result.ok, ...(id ? { participant: id } : {}), ...(result.scope ? { scope: result.scope } : {}), ...(status ? { status } : {}),
    ...(result.value?.alreadyLanded ? { alreadyLanded: true } : {}), ...(result.value?.unchanged ? { unchanged: true } : {}), ...(result.ok ? {} : { reason: result.reason, ...(result.error ? { error: result.error } : {}) }) }
}

function checkedPhase(gate) {
  if (gate.checks.some((check) => !check.ok)) return 'failed'
  const required = gate.agentChecks.filter((check) => check.required !== false)
  const acceptance = summarizeAgentAcceptance(required, { stage: 'integration', candidate: gate.candidate })
  if (acceptance.failed) return 'failed'
  // An accepted pass another session's observation contradicts waits for the owner like an unobserved check.
  return acceptance.verified && !openChecks(gate).length ? 'verified' : 'waiting-agent'
}

function parse(text) {
  let value
  try { value = JSON.parse(text) } catch { fail('공유 통합 기록의 JSON을 읽을 수 없습니다.') }
  if (value?.schemaVersion !== VERSION || !value.participants || Array.isArray(value.participants) || typeof value.participants !== 'object' || !Array.isArray(value.history)) fail('공유 통합 기록의 형식을 지원하지 않습니다. 모든 참여 기기의 GUSTA 버전을 함께 맞추세요.')
  // An earlier version held a session out for acceptance nobody observed: it ended, its work not merged.
  for (const entry of Object.values(value.participants)) {
    if (!entry.hold) continue
    delete entry.hold
    if (!terminal.has(entry.status)) Object.assign(entry, { status: 'paused', reason: 'session-ended' })
  }
  // Older accept receipts could update the evidence without updating the active phase.
  if (['waiting-agent', 'verified'].includes(value.gate?.phase)) value.gate.phase = checkedPhase(value.gate)
  return value
}

export const onlyParticipant = (gate, participant) => gate.cohort.length === 1 && gate.cohort[0].id === participant.id && gate.cohort[0].head === participant.head

// push: false with a remote, without pull requests: a landing advances this clone's land alone.
const landsLocally = ({ remote, branches }) => Boolean(remote) && !branches.push && branches.via !== 'pr'
// The finish that closes the merged work here. Without --no-push a local landing stops at waiting-publication.
export const finishCommand = (context) => `vibe integration finish${landsLocally(context) ? ' --no-push' : ''}`

export async function openIntegration(context, injected = {}) {
  if (context.yammy) fail('Yammy 후보는 공동 통합에 제출하지 않습니다. 사용자가 고른 뒤 vibe yammy pick으로 분리하세요.')
  const root = context.root, git = injected.git ?? runGit, input = injected.gitInput ?? runInput
  const now = injected.now ?? (() => new Date().toISOString())
  const uuid = injected.uuid ?? randomUUID
  const branch = `${context.branches.coord}-integration`, ref = `refs/heads/${branch}`
  if (!validRef(branch) || [context.branches.land, context.branches.deploy, context.branches.plan, context.branches.coord, context.branches.integration].includes(branch)) fail('통합 기록 브랜치 이름이 코드·조정 브랜치와 충돌합니다.', [branch])
  const remote = context.remote ?? null
  const ownerFile = path.join(context.runtime, 'integration-owner.json')
  let identity
  const ownerId = async () => identity ??= (async () => {
    if (injected.ownerId) return injected.ownerId
    await mkdir(path.dirname(ownerFile), { recursive: true })
    try { await writeFile(ownerFile, JSON.stringify({ id: randomUUID() }), { flag: 'wx' }) } catch (error) { if (error.code !== 'EEXIST') throw error }
    const owner = JSON.parse(await readFile(ownerFile, 'utf8')).id
    if (typeof owner !== 'string' || !owner) fail('통합 세션의 clone 소유 기록을 읽을 수 없습니다.')
    return owner
  })()
  const shared = Boolean(remote)
  const tracking = remote ? `refs/remotes/${remote}/${branch}` : ref
  const remoteGit = injected.remote ?? ((args) => runRemote(context, args))
  const sha = async (name) => (await git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], [1, 128]))?.trim() || null
  const ancestor = async (old, next) => (await git(root, ['merge-base', '--is-ancestor', old, next], [1])) !== null
  const snapshot = async (commit) => {
    if (!commit) return empty()
    const files = (await git(root, ['ls-tree', '--full-tree', '--name-only', '-z', commit])).split('\0').filter(Boolean)
    if (files.length !== 1 || files[0] !== FILE) fail('통합 기록 브랜치가 다른 용도로 사용 중입니다. 덮어쓰지 않습니다.', [branch])
    return parse(await git(root, ['show', `${commit}:${FILE}`]))
  }
  const fetch = async () => {
    if (!shared) return sha(ref)
    if (!context.branches.coordPush) throw new SkillPackageError('공유 통합 상태를 발행하지 않는 설정에서는 원격 전체 준비를 증명할 수 없습니다.')
    const listed = await remoteGit(['ls-remote', '--heads', remote, ref])
    if (!listed.trim()) return null
    await fetchTracking(remoteGit, remote, ref, tracking)
    return sha(tracking)
  }
  async function read({ fetch: fresh = true } = {}) {
    try {
      const local = await sha(ref)
      if (local) await snapshot(local)
      const commit = fresh ? await fetch() : await sha(tracking)
      return { ok: true, commit, state: await snapshot(commit), scope: shared ? 'remote' : 'clone', fresh: !shared || fresh, branch }
    } catch (error) { return wait('coordination-unknown', { error: detail(error), scope: shared ? 'remote' : 'clone', branch }) }
  }
  async function commitState(state, parent) {
    const blob = (await input(root, ['hash-object', '-w', '--stdin'], `${JSON.stringify(state, null, 2)}\n`)).toString().trim()
    const tree = (await input(root, ['mktree'], `100644 blob ${blob}\t${FILE}\n`)).toString().trim()
    return (await git(root, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'gusta: integration transaction'])).trim()
  }
  async function transaction(change, { attempts = 5, publication = null } = {}) {
    if ((await git(root, ['worktree', 'list', '--porcelain'])).split('\n').includes(`branch ${ref}`)) return wait('integration-branch-checked-out')
    for (let attempt = 0; attempt < attempts; attempt++) {
      const current = await read()
      if (!current.ok) return current
      const state = structuredClone(current.state)
      const value = await change(state, { now: now(), commit: current.commit })
      if (value?.ok === false) return { ...value, scope: current.scope }
      if (JSON.stringify(state) === JSON.stringify(current.state)) return { ok: true, state, value, commit: current.commit, scope: current.scope }
      const commit = await commitState(state, current.commit)
      try {
        if (shared) {
          const args = ['push', '--quiet', '--atomic', `--force-with-lease=${ref}:${current.commit ?? ''}`]
          if (publication) args.push(`--force-with-lease=refs/heads/${publication.land}:${publication.base}`)
          args.push(remote, `${commit}:${ref}`)
          if (publication) args.push(`${publication.candidate}:refs/heads/${publication.land}`)
          await remoteGit(args)
          // Published. A tracking ref another process holds is moved by the next fetch.
          await git(root, ['update-ref', tracking, commit]).catch(() => {})
        } else await git(root, ['update-ref', ref, commit, current.commit ?? '0'.repeat(commit.length)])
        return { ok: true, state, value, commit, scope: current.scope }
      } catch (error) {
        if (!/rejected|non-fast-forward|fetch first|stale info|cannot lock ref|reference already exists/i.test(detail(error))) return wait('coordination-unknown', { error: detail(error), scope: current.scope })
        if (publication) {
          const landed = await remoteLand(publication.land).catch(() => null)
          if (landed !== publication.base) return wait('land-moved', { expected: publication.base, actual: landed, candidate: publication.candidate, automaticRecheck: false })
        }
        // A lost predicate is never merged into the winner's record.
      }
    }
    return wait('coordination-conflict', { automaticRecheck: false })
  }
  const remoteLand = async (land) => {
    if (!shared) return sha(`refs/heads/${land}`)
    return (await remoteGit(['ls-remote', '--heads', remote, `refs/heads/${land}`])).trim().split(/\s/)[0] || null
  }
  // A gate's base is the land it advances (tip). push: false with a remote advances this clone's
  // land branch, which may hold landings the remote lacks; what the remote land gained meanwhile (a
  // planning push) joins the candidate as upstream. Otherwise: the remote (or only) land.
  const localLanding = landsLocally(context)
  const landBase = async (land) => {
    const published = await remoteLand(land)
    if (shared && published && !await sha(published)) await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${land}`])
    if (!localLanding) return { base: published, tip: published }
    const local = await sha(`refs/heads/${land}`)
    if (!local || published && await ancestor(local, published)) return { base: published, tip: local }
    if (!published || await ancestor(published, local)) return { base: local, tip: local }
    return { base: local, upstream: published, tip: local }
  }
  // Every path that differs between two commits; a rename counts as both of its paths.
  const changedPaths = async (from, to) => (await git(root, ['diff-tree', '-r', '--no-renames', '--name-only', '-z', from, to])).split('\0').filter(Boolean)
  // What publishing a range would send to land: every commit in it, even a code change later reverted or a merge resolution.
  const rangePaths = async (from, to) => (await git(root, ['log', '-m', '--format=', '--name-only', '--no-renames', '-z', `${from}..${to}`])).split('\0').filter(Boolean)
  // What tip holds that commit lacks: 'none', 'planning' (changes under spec/ alone) or 'code'. The
  // trees decide, not the range: a merge that takes planning into land lists code commit holds already.
  // After such merges on both sides there are several best common ancestors, and tip gained planning
  // alone when it differs from any of them under spec/ alone.
  const gained = async (commit, tip) => {
    if (await ancestor(tip, commit)) return 'none'
    for (const fork of (await git(root, ['merge-base', '--all', commit, tip], [1]) ?? '').split('\n').filter(Boolean)) {
      const paths = await changedPaths(fork, tip)
      if (paths.length && paths.every(planningPath)) return 'planning'
    }
    return 'code'
  }
  // The last merge recorded for a local landing of this gate (landings) that is here and holds what
  // was verified — and, with tip, that tip holds. null when there is none.
  const landingOf = async (gate, tip = null) => {
    for (const commit of (gate.landings ?? []).toReversed()) if (await sha(commit) && await ancestor(gate.candidate, commit) && (!tip || await ancestor(commit, tip))) return commit
    return null
  }
  // A verified commit merged with land tips that gained planning alone, built without a checkout:
  // { commit }, or { refused, tip } naming the files or spec errors that keep the merge from landing,
  // or { unsigned } with the signer's error. from: an earlier merge of it, taken further, not made twice.
  // Outside spec/ the merge is the verified commit, so only the spec checks run on it.
  async function mergePlanning(verified, tips, land, from = verified) {
    let commit = from
    for (const tip of tips) {
      if (await ancestor(tip, commit)) continue
      const { tree, conflicts, duplicates } = await (injected.mergeTree ?? mergeTree)(root, context.runtime, commit, tip)
      if (!tree) return { tip, refused: `planning conflict: ${(duplicates.length ? duplicates : conflicts).join(', ')}` }
      try { commit = await (injected.commitTree ?? commitTree)(root, tree, [commit, tip], `Merge planning on ${land} into the verified candidate`) } catch (error) {
        if (!(error instanceof SignError)) throw error
        return { unsigned: error.message }
      }
    }
    if (commit === verified) return { commit }
    const tip = tips.at(-1), outside = (await changedPaths(verified, commit)).filter((file) => !planningPath(file))
    if (outside.length) return { tip, refused: `the merge differs from the candidate outside spec/: ${outside.join(', ')}` }
    try { await injected.checkSpec(commit) } catch (error) {
      if (!(error instanceof SkillPackageError)) throw error
      return { tip, refused: [error.message, ...error.details].join('\n').slice(0, 1500) }
    }
    return { commit }
  }
  // The land tip (base or upstream) that already holds commit, or null.
  const holder = async (commit, { base, upstream } = {}) => {
    if (!await sha(commit)) return null
    for (const tip of [base, upstream]) if (tip && await sha(tip) && await ancestor(commit, tip)) return tip
    return null
  }
  // Whether next adds commits of the session itself (not merges, not land's, not spec/ only) to old.
  const newWork = async (old, next, land) => {
    if (!await sha(old) || !await sha(next)) return true
    let held = {}
    try { held = land ? await landBase(land) : {} } catch {}
    const known = [old]
    for (const tip of [held.base, held.upstream]) if (tip && await sha(tip)) known.push(tip)
    return Boolean((await git(root, ['rev-list', '--no-merges', '--full-history', '--max-count=1', next, '--not', ...known, '--', ':(top,exclude)spec/'])).trim())
  }
  const own = (state, token) => {
    if (!state.gate || state.gate.token !== token) {
      const taken = [state.gate, ...state.history].some((entry) => entry && (entry.token === token && entry.reason === NO_SIGNAL || entry.adopted?.some((former) => former.token === token)))
      const replaced = state.history.some((entry) => entry.token === token && entry.reason === REPLACED)
      return wait('integration-owner-changed', { automaticRecheck: false, ...(replaced ? { nextAction: 'A newer closing took the place of this one, with its open checks: vibe integration pending shows what waits now.' } : taken ? { nextAction: `This closing gave no signal for ${STALE_MINUTES} minutes and another one took it over, so nothing of it counts any more. The merged work is still on the integration branch: ${finishCommand(context)} closes what land lacks.` } : {}) })
    }
    return state.gate
  }
  async function register({ tag, host, branch: sessionBranch = context.branch, head, agentChecks, verificationCommands, kind }) {
    if (!tag || !validRef(sessionBranch)) return wait('session-branch-required')
    head ??= await sha('HEAD')
    if (!validHead(head)) return wait('session-head-required')
    if (verificationCommands !== undefined && (!Array.isArray(verificationCommands) || verificationCommands.some((command) => typeof command !== 'string' || !command.trim()))) return wait('invalid-verification-commands')
    const owner = await ownerId(), id = participantKey({ owner, tag, branch: sessionBranch })
    if (kind === undefined && context.workspace?.git.gitDir) kind = await readFile(path.join(context.workspace.git.gitDir, 'gusta-session.json'), 'utf8').then((text) => JSON.parse(text).kind).catch(() => null)
    const result = await transaction(async (state, at) => {
      // A gate past its deadline (or whose checker on this machine is gone) no longer freezes its cohort.
      releaseGone(state, at.now, injected.alive)
      // Between two checks the session that closes answers for its gate (a repair, a wait for the remote).
      // During a check only the process that runs it does.
      if (state.gate?.closing && state.gate.ownerId === id && !CHECKING.has(state.gate.phase)) state.gate.signal = at.now
      const previous = state.participants[id]
      // Landed, and standing on what it submitted or on the commit that landing produced (a local
      // landing fast-forwards the session's checkout to it): nothing new to integrate.
      if (previous?.status === 'landed' && [previous.head, previous.landed].includes(head)) return { id, alreadyLanded: true, landed: previous.landed, ...(previous.reconciled ? { reconciled: true } : {}) }
      // A frozen participant cannot quietly replace the input under an existing gate.
      if (frozen(state, id) && previous?.head !== head) return wait('candidate-frozen', { token: state.gate.token })
      if (previous && previous.owner !== owner) return wait('participant-owner-changed')
      const land = context.branches.land ?? context.branches.landTarget ?? null
      // The session that runs the closing has ended: its signal does not make it work again.
      const closes = state.gate?.closing && state.gate.ownerId === id && previous?.status === 'paused' && previous.reason === 'merged' && previous.head === head
      const status = closes ? 'paused' : previous?.status === 'ready' && previous.head === head ? 'ready' : 'working'
      // since: when this session began, or came back after landing or stopping. readyAt (set in ready)
      // lasts until it comes back or adds work of its own. at moves with every signal, so it is neither.
      const began = !previous || status !== 'paused' && (terminal.has(previous.status) || previous.status === 'paused')
      const times = { since: began ? at.now : previous.since, readyAt: began || previous.readyAt && previous.head !== head && await newWork(previous.head, head, land) ? undefined : previous.readyAt }
      state.participants[id] = { ...previous, ...times, id, owner, tag, kind: kind ?? previous?.kind ?? 'implementation', publication: previous?.publication === 'pr' || kind === 'self-improve-remote' || context.branches.via === 'pr' ? 'pr' : 'merge', host: host ?? previous?.host ?? hostName(), device: hostName(), branch: sessionBranch, head, land,
        status, at: at.now, agentChecks: agentChecks === undefined ? previous?.agentChecks ?? [] : mergeAgentAcceptance(previous?.agentChecks ?? [], agentChecks),
        verificationCommands: [...new Set([...(previous?.verificationCommands ?? []), ...(verificationCommands ?? [])])] }
      return { id }
    })
    return { ...result, participant: id }
  }
  async function ready(options) {
    const recorded = await register(options)
    if (!recorded.ok) return recorded
    if (recorded.value.alreadyLanded) return recorded
    const id = recorded.value.id
    const unitAcceptance = summarizeAgentAcceptance(recorded.state.participants[id].agentChecks ?? [], { stage: 'unit' })
    if (!unitAcceptance.verified) return wait('waiting-unit-agent', { checks: recorded.state.participants[id].agentChecks, candidate: recorded.state.participants[id].head, acceptance: unitAcceptance,
      nextAction: 'A capable host must complete required unit acceptance in this worktree, then submit ready --file <checks JSON>. Integration-stage not-run handoff remains allowed.' })
    const participant = recorded.state.participants[id]
    const sessionBranch = await publishSessionBranch({ ...context, branch: participant.branch }, { remote: remoteGit, head: participant.head })
    if (!sessionBranch.pushed && !['no-remote', 'push-disabled'].includes(sessionBranch.reason)) {
      return wait('session-head-unpublished', { id, sessionBranch, error: sessionBranch.error ?? sessionBranch.reason,
        nextAction: 'Keep this checkout. Check the work branch and remote access, then retry ready from this session. Do not force-push.' })
    }
    const result = await transaction((state, at) => {
      const entry = state.participants[id]
      if (!entry || entry.head !== recorded.state.participants[id].head) return wait('session-head-moved')
      entry.status = 'ready'; entry.at = at.now; entry.readyAt ??= at.now
      return { id }
    })
    return { ...result, sessionBranch }
  }
  async function close({ tag, empty: noWork = false, reason = 'session-stopped' }) {
    const id = participantKey({ owner: await ownerId(), tag, branch: context.branch })
    return transaction((state, at) => {
      const entry = state.participants[id]
      if (!entry || frozen(state, id) || ['ready', 'landed'].includes(entry.status) || entry.status === (noWork ? 'withdrawn' : 'paused')) return { id, unchanged: true }
      entry.status = noWork ? 'withdrawn' : 'paused'; entry.reason = reason; entry.at = at.now
      return { id, status: entry.status }
    })
  }
  // A session of this checkout ends: nothing changed since it opened (committed or not) withdraws
  // it, anything else pauses it — paused still holds the gate until it is ready or withdrawn. Its
  // head is recorded first, so the participant names the work it leaves.
  async function end({ tag, reason = 'session-ended' }) {
    const id = participantKey({ owner: await ownerId(), tag, branch: context.branch }), seen = await read()
    // Only a participant that exists: ending never creates one that would then hold the gate.
    // One that merged its head and ended stays as it is, also after its closing report: a newer head
    // would take its commands and observations out of the closing.
    const entry = seen.ok ? seen.state.participants[id] : null, tip = await sha('HEAD')
    if (entry?.status === 'paused' && entry.reason === 'merged' && (entry.head === tip || await ancestor(entry.head, tip).catch(() => false) && !await newWork(entry.head, tip, entry.land))) return { ok: true, value: { id, unchanged: true, status: entry.status }, state: seen.state, scope: seen.scope }
    if (entry) await register({ tag })
    const marker = context.workspace?.git?.gitDir ? await readFile(path.join(context.workspace.git.gitDir, 'gusta-session.json'), 'utf8').then(JSON.parse).catch(() => null) : null
    const changed = marker?.root === root && marker.tag === tag ? (await git(root, ['diff', '--name-only', marker.sourceHead, 'HEAD'])).trim() : 'unknown'
    return close({ tag, empty: !changed && !(await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim(), reason })
  }
  // The owner's explicit stop for a participant that will not submit ready (its session ended on
  // another device, or its work reached land outside the gate); never inferred from age. Its branch
  // and head stay; ready from its worktree joins again. A head land already holds is recorded
  // landed outside the gate, unverified.
  async function withdraw({ participant, tag, reason = 'withdrawn-by-owner' } = {}) {
    const id = participant ?? (tag ? participantKey({ owner: await ownerId(), tag, branch: context.branch }) : null)
    if (!id) return wait('participant-required')
    const land = context.branches.land ?? context.branches.landTarget
    let held = {}
    try { held = land ? await landBase(land) : {} } catch { held = {} }
    return transaction(async (state, at) => {
      const entry = state.participants[id]
      if (!entry) return wait('participant-unknown', { participant: id })
      const expired = expire(state, at.now)
      if (state.gate?.cohort.some((member) => member.id === id)) return wait('candidate-frozen', { token: state.gate.token, phase: state.gate.phase, nextAction: FROZEN_NEXT.replaceAll('<token>', state.gate.token) })
      if (terminal.has(entry.status)) return { id, status: entry.status, unchanged: true }
      if (!await sha(entry.head) && shared) await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${entry.branch}`]).catch(() => {})
      const base = entry.land === land ? await holder(entry.head, held) : null, contained = Boolean(base)
      if (contained) landOutside(entry, base, reason, at.now)
      else Object.assign(entry, { status: 'withdrawn', reason, withdrawn: { at: at.now, from: entry.status }, at: at.now })
      return { id, tag: entry.tag, branch: entry.branch, head: entry.head, status: entry.status, contained, rejoin: `vibe integration ready --tag ${entry.tag} (from ${entry.branch})`, ...(expired ? { expired: expired.token } : {}) }
    })
  }
  // The files head changed since it forked from other (a commit both already have is no change).
  const changedSince = async (head, other) => {
    const fork = (await git(root, ['merge-base', head, other], [1]))?.trim()
    return fork ? (await git(root, ['diff', '--name-only', fork, head])).split('\n').filter(Boolean) : []
  }
  // solo: { touches(taskId) → declared paths or null }. The candidate is land plus this session only:
  // every other live session is left out (deferred, reason solo) unless what it changed or declares
  // for the task it is doing overlaps this session's changes — then the claim waits (solo-overlap).
  async function claim({ tag, active = [], deadline = null, solo = null } = {}) {
    const seen = await read()
    if (!seen.ok) return seen
    const pending = Object.values(seen.state.participants).filter((entry) => !terminal.has(entry.status))
    // Fetch each explicitly ready head before taking a lease. A head that cannot be fetched (a device
    // that readied without publishing, then went away) is deferred below, not waited for.
    const unavailable = new Set()
    for (const entry of pending.filter((entry) => entry.status === 'ready')) {
      if (!await sha(entry.head) && shared) {
        try { await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${entry.branch}`]) } catch {}
      }
      if (!await sha(entry.head)) unavailable.add(entry.id)
    }
    const land = context.branches.land ?? context.branches.landTarget
    if (!land) return wait('land-unset')
    let held
    try { held = await landBase(land) } catch (error) { return wait('coordination-unknown', { error: detail(error) }) }
    const { base, upstream } = held, inLand = async (head) => Boolean(await holder(head, held))
    if (!base || !await sha(base)) return wait('land-base-unavailable', { land })
    // Another session's ready work that land already holds (it reached land outside the gate) needs
    // no gate: it is recorded landed, unverified, and never joins the cohort, so its commands do not
    // run here. This and an expired gate's release persist even when the claim below still waits.
    const self = participantKey({ owner: await ownerId(), tag, branch: context.branch }), contained = []
    for (const entry of pending) {
      const tip = entry.id !== self && entry.status === 'ready' && entry.land === land && !unavailable.has(entry.id) ? await holder(entry.head, held) : null
      if (tip) contained.push({ id: entry.id, head: entry.head, tip })
    }
    let tidy = {}
    if (contained.length || gateExpired(seen.state.gate) || executorGone(seen.state.gate, injected.alive) || gateQuiet(seen.state.gate, Date.parse(now()))) {
      const tidied = await transaction((state, at) => {
        const expired = releaseGone(state, at.now, injected.alive) ?? (gateQuiet(state.gate, Date.parse(at.now)) ? releaseQuiet(state, at.now) : null), reconciled = []
        for (const { id, head, tip } of contained) {
          const entry = state.participants[id]
          if (entry?.status !== 'ready' || entry.head !== head || state.gate?.cohort.some((member) => member.id === id)) continue
          landOutside(entry, tip, 'head-in-land', at.now)
          reconciled.push({ id, tag: entry.tag, host: entry.host, head, landed: tip })
        }
        return { ...(expired ? { expired: { token: expired.token, from: expired.from, reason: expired.reason } } : {}), ...(reconciled.length ? { reconciled } : {}) }
      })
      if (!tidied.ok) return tidied
      tidy = tidied.value ?? {}
    }
    const claimed = await transaction(async (state, at) => {
      expire(state, at.now)
      if (state.gate) return wait('integration-owned', { gate: state.gate, automaticRecheck: false })
      if (state.planning?.phase === 'publishing') return wait('planning-in-progress', { planning: state.planning })
      // Only live sessions are waited for. A session that ended with work (paused), one with no
      // signal (participant record or session row) for STALE_MINUTES, or a ready one whose head
      // cannot be fetched is deferred: left out of this cohort with its status, branch and claims
      // untouched, to join a later integration once it syncs. Never withdrawn, landed or taken over.
      const now = Date.parse(at.now), recent = (time) => Boolean(time) && now - Date.parse(time) < STALE_MINUTES * 60000
      const rowFor = (entry) => active.find((row) => row.session === entry.id && row.tag === entry.tag && row.branch === entry.branch)
      const deferred = [], cohort = []
      for (const entry of Object.values(state.participants).filter((item) => !terminal.has(item.status) && item.land === land)) {
        const reason = entry.status === 'ready' && unavailable.has(entry.id) ? 'head-unavailable' : entry.status === 'paused' ? entry.reason === 'external-wait' ? 'external-wait' : 'session-ended'
          : entry.status === 'working' && !recent(entry.at) && !recent(rowFor(entry)?.at) ? 'no-signal' : null
        if (reason) deferred.push({ id: entry.id, tag: entry.tag, host: entry.host, branch: entry.branch, status: entry.status, at: rowFor(entry)?.at && recent(rowFor(entry).at) ? rowFor(entry).at : entry.at, reason })
        else cohort.push(entry)
      }
      // Nor is a session that began after the submitted work was ready: the line is the earliest ready
      // time of this candidate's sessions (solo: this session's own). An unknown start counts as earlier.
      const lines = cohort.filter((entry) => entry.status === 'ready' && (!solo || entry.id === self)).map((entry) => Date.parse(entry.readyAt)).filter(Number.isFinite)
      const line = lines.length ? Math.min(...lines) : Infinity
      const later = (entry) => entry.id !== self && Date.parse(entry.since) > line
      const leaveOut = (entry) => {
        const index = cohort.indexOf(entry)
        if (index >= 0) cohort.splice(index, 1)
        deferred.push({ id: entry.id, tag: entry.tag, host: entry.host, branch: entry.branch, status: entry.status, at: entry.at, reason: 'began-later' })
      }
      // A later session that is ready joins a shared candidate; a solo one never takes it.
      for (const entry of cohort.filter((item) => later(item) && (solo || item.status !== 'ready'))) leaveOut(entry)
      const unregistered = [], unregisteredRows = []
      for (const row of active) {
        // A row that went quiet is a session away, not one to wait for; a deferred participant's row goes with it.
        if (!recent(row.at)) { if (!deferred.some((entry) => entry.id === row.session)) deferred.push({ tag: row.tag, host: row.host, branch: row.branch, ...(row.session ? { id: row.session } : {}), at: row.at, reason: 'no-signal' }); continue }
        if (deferred.some((entry) => entry.id && entry.id === row.session)) continue
        const same = (entry) => entry.id === row.session && entry.tag === row.tag && entry.branch === row.branch && entry.host === row.host
        const matches = cohort.filter(same)
        const commit = typeof row.commit === 'string' && row.commit !== '-' ? await sha(row.commit) : null
        const doing = row.doing && row.doing !== '-'
        if (matches.length === 1 && !doing && commit && await ancestor(commit, matches[0].head)) continue
        // A live session whose participant already landed or withdrew, idle and with nothing newer
        // than that record, has nothing to integrate now; its next beat registers new work.
        const settled = Object.values(state.participants).find((entry) => terminal.has(entry.status) && same(entry))
        if (!matches.length && settled && !doing && commit && await ancestor(commit, settled.head)) continue
        // Still working: judged by its participant record, or by the row (start to the minute) without one.
        const record = state.participants[row.session]
        if (record ? later(record) : row.session !== self && Date.parse(row.since) > line) {
          if (record && cohort.includes(record)) leaveOut(record)
          else deferred.push({ tag: row.tag, host: row.host, branch: row.branch, ...(row.session ? { id: row.session } : {}), at: row.at, reason: 'began-later' })
          continue
        }
        unregistered.push({ tag: row.tag, branch: row.branch, ...(row.session ? { participant: row.session } : {}),
          cause: doing ? `doing ${row.doing}` : !commit ? 'commit unavailable here' : matches.length === 1 || settled ? 'commits not submitted ready' : 'no matching participant' })
        unregisteredRows.push({ row, commit, cause: unregistered.at(-1).cause })
      }
      if (solo) {
        const me = cohort.find((entry) => entry.id === self)
        if (me?.status !== 'ready') return wait('solo-not-ready', { nextAction: 'Submit this session first: vibe integration ready --tag <tag>.' })
        // Shared records (STATE, reports) never make two sessions overlap: they merge by section.
        const mine = (await changedSince(me.head, base)).filter((file) => !sharedRecord(file))
        // Everyone else: the other participants (with what their row is doing) and live rows with no participant.
        const doingOf = (entry) => rowFor(entry)?.doing ?? unregisteredRows.find(({ row }) => row.session === entry.id)?.row.doing
        const left = [...cohort.filter((entry) => entry.id !== self).map((entry) => ({ entry: { id: entry.id, tag: entry.tag, branch: entry.branch, host: entry.host, status: entry.status }, head: entry.head, doing: doingOf(entry) })),
          ...unregisteredRows.filter(({ row }) => row.session !== self && !cohort.some((entry) => entry.id === row.session))
            .map(({ row, commit, cause }) => ({ entry: { ...(row.session ? { id: row.session } : {}), tag: row.tag, branch: row.branch, host: row.host, status: cause }, head: commit, doing: row.doing }))]
        const blocking = [], known = []
        for (const { entry, head, doing } of left) {
          const task = doing && doing !== '-' ? doing : null, declared = task ? await solo.touches?.(task) ?? null : null
          // Pairwise: what each side changed since their common commit; a head not here has only its declaration.
          const here = validHead(head) && Boolean(await sha(head))
          const touches = [...new Set([...(here ? await changedSince(head, me.head) : []), ...(declared ?? [])])].filter((file) => !sharedRecord(file))
          const shared = (here ? (await changedSince(me.head, head)).filter((file) => !sharedRecord(file)) : mine).filter((file) => overlaps([file], touches))
          const view = { ...entry, ...(task ? { doing: task, declared } : {}), touches: touches.slice(0, 20) }
          if (shared.length) blocking.push({ ...view, overlap: shared.slice(0, 10) })
          else known.push(view)
        }
        if (blocking.length) return wait('solo-overlap', { changed: mine.slice(0, 20), blocking, ...(deferred.length ? { deferred } : {}),
          nextAction: 'This session changes files the listed live sessions change or declare: it waits for them (vibe integration finish --tag <tag> later, without --solo).' })
        deferred.push(...known.map(({ touches, declared, ...entry }) => ({ ...entry, reason: 'solo' })))
        cohort.splice(0, cohort.length, me)
      }
      const away = deferred.length ? { deferred } : {}
      if (unregistered.length && !solo) return wait('unregistered-sessions', { participants: unregistered, ...away, nextAction: WAIT_NEXT })
      const working = cohort.filter((entry) => entry.status !== 'ready')
      if (working.length) return wait('sessions-working', { participants: await Promise.all(working.map(async ({ id, tag, branch, host, status, head, reason, at }) => ({ id, tag, branch, host, status, ...(reason ? { reason } : {}), at,
        ...(rowFor({ id, tag, branch })?.doing && rowFor({ id, tag, branch }).doing !== '-' ? { doing: rowFor({ id, tag, branch }).doing } : {}),
        landed: await sha(head) ? await inLand(head) : null }))), ...away, nextAction: WAIT_NEXT })
      if (!cohort.length) return wait('no-ready-sessions', away)
      if (cohort.some((entry) => !pending.some((known) => known.id === entry.id && known.head === entry.head))) return wait('participants-changed')
      const again = await landBase(land)
      if (again.base !== base || again.upstream !== upstream) return wait('land-base-moved', { automaticRecheck: false })
      state.gate = newGate({ token: uuid(), owner: tag, ownerId: self, via: context.branches.via === 'pr' || cohort.some((entry) => entry.publication === 'pr') ? 'pr' : 'merge', land, base, ...(upstream ? { upstream } : {}), cohort, ...away, ...(tidy.reconciled ? { reconciled: tidy.reconciled } : {}), at: at.now, deadline })
      return { gate: state.gate }
    })
    return { ...claimed, ...tidy }
  }
  const mutateGate = (token, change) => transaction((state, at) => {
    const gate = own(state, token)
    if (gate.ok === false) return gate
    return change(gate, state, at)
  })
  // The process that works on this gate is alive. Refused once another session took the gate over.
  const signal = (token) => mutateGate(token, (gate, state, at) => { gate.signal = at.now; return { gate } })
  async function candidate(token) {
    const current = await read()
    if (!current.ok) return current
    const gate = own(current.state, token)
    if (gate.ok === false) return gate
    if (gate.candidate) return { ok: true, gate, root: gate.path }
    // Beside the other CLI worktrees, outside .git: a candidate under the Git directory breaks
    // tools that ignore or refuse paths there (Vite's fs.deny), failing checks that pass elsewhere.
    const directory = await canonicalDestination(path.join(worktreeHome(context.workspace, root), `integration-${token}`))
    const candidateBranch = `integration/${token}`
    await git(root, ['worktree', 'add', '--quiet', '-b', candidateBranch, directory, gate.base])
    try {
      // An open pull request moves forward only to a commit that holds what it has.
      const pulled = gate.closing && current.state.pull
      if (pulled) await fetchMissing(pulled.heads[0].candidate, pulled.branch)
      for (const head of [...gate.upstream ? [gate.upstream] : [], ...gate.closing ? [gate.closing.tip] : gate.cohort.map((entry) => entry.head), ...pulled ? [pulled.heads[0].candidate] : []]) if (!await ancestor(head, (await git(directory, ['rev-parse', 'HEAD'])).trim())) await mergeCheckout(directory, context.runtime, ['--no-edit', '--quiet'], head)
      const prepared = await injected.prepareCandidate?.(directory, gate)
      const head = (await git(directory, ['rev-parse', 'HEAD'])).trim()
      const saved = await mutateGate(token, (entry, state, at) => { entry.signal = at.now; if (entry.phase !== 'preparing') return wait('integration-phase-changed'); entry.candidate = head; entry.path = directory; entry.branch = candidateBranch; entry.phase = 'checking'; if (prepared) entry.version = prepared; return { gate: entry } })
      if (saved.ok && shared && (context.branches.push || context.branches.via === 'pr')) await remoteGit(['push', '--quiet', remote, `${head}:refs/heads/${candidateBranch}`])
      return saved.ok ? { ...saved, gate: saved.value.gate, root: directory } : saved
    } catch (error) {
      await git(directory, ['merge', '--abort'], [1, 128]).catch(() => {})
      await mutateGate(token, (entry) => { entry.phase = 'conflict'; entry.error = detail(error); return { gate: entry } })
      return wait('integration-conflict', { token, root: directory, error: detail(error), automaticRecheck: false })
    }
  }
  // notRun: non-portable commands and checks skipped by policy. Neither is a cached success.
  // runner: this process gives open checks to the agent-runner next, so no closing replaces the gate yet.
  async function checked(token, receipt, agentChecks = [], { ciCommands = [], notRun = [], runner = false } = {}) {
    return mutateGate(token, (gate, state, at) => {
      if (gate.phase !== 'checking') return wait('integration-already-checked', { gate, automaticRecheck: false })
      gate.signal = at.now
      gate.checks = receipt
      gate.rounds = [...gate.rounds, { candidate: gate.candidate, checks: receipt, at: now() }]
      gate.agentChecks = validateAgentAcceptance(agentChecks)
      delete gate.proposals; delete gate.waived; delete gate.runner
      gate.ciCommands = ciCommands
      if (notRun.length) gate.notRun = notRun
      else delete gate.notRun
      gate.phase = checkedPhase(gate)
      if (runner && gate.phase === 'waiting-agent') gate.observing = { host: os.hostname(), pid: process.pid }
      else delete gate.observing
      return { gate }
    })
  }
  async function repair({ token, candidate: next, root: checkout = root, expected, reuse, agentChecks }) {
    if (!validHead(next) || (await git(checkout, ['rev-parse', 'HEAD'])).trim() !== next || (await git(checkout, ['status', '--porcelain', '--untracked-files=all'])).trim()) return wait('repair-candidate-not-clean')
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim()
    if ((await git(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim() !== common) return wait('repair-workspace-mismatch')
    return mutateGate(token, async (gate, state, at) => {
      if (gate.phase !== 'failed') return wait('repair-requires-failed-receipt', { gate })
      if (expected && gate.candidate !== expected) return wait('repair-candidate-changed', { gate })
      if (gate.deadline && Date.parse(gate.deadline) <= Date.parse(now())) return wait('integration-deadline', { gate, nextAction: `The deadline passed: vibe integration finish moves this gate to history (expired) and claims a fresh candidate, reusing cached successes; vibe integration abandon --token ${gate.token} releases it explicitly.` })
      if (next === gate.candidate || !await ancestor(gate.candidate, next)) return wait('repair-needs-descendant-change', { gate })
      // A repair unit can add acceptance. Keep the original definitions, and put any
      // new ones on the owner so expiry and the repaired gate see the same obligations.
      if (agentChecks?.length) {
        let owner = gate.cohort.find((entry) => entry.id === gate.ownerId)
        // A session that closes the work of others alone, its own having landed, joins with its repair.
        const closer = !owner && gate.closing ? state.participants[gate.ownerId] : null
        if (closer) { const { id, tag, host, device, branch, head, publication } = closer; gate.cohort.push(owner = { id, tag, host, device, branch, head, agentChecks: [], verificationCommands: [], publication }) }
        if (!owner) return wait('integration-owner-changed', { gate })
        const combined = mergeAgentAcceptance(owner.agentChecks, agentChecks)
        const acceptance = summarizeAgentAcceptance(combined, { stage: 'unit' })
        if (!acceptance.verified) return wait('waiting-unit-agent', { checks: combined, acceptance, gate })
        owner.agentChecks = combined
      }
      // Keep the old SHA's observations with its deterministic receipts when the new round starts.
      if (gate.agentChecks.length) gate.rounds.at(-1).agentChecks = gate.agentChecks
      if (gate.proposals?.length) gate.rounds.at(-1).proposals = gate.proposals
      gate.agentChecks = []; delete gate.proposals; delete gate.waived; delete gate.runner; delete gate.landings
      gate.candidate = next
      if (!reuse) {
        gate.path = checkout
        gate.branch = (await git(checkout, ['symbolic-ref', '--short', 'HEAD'])).trim()
      }
      gate.phase = 'checking'; gate.signal = at.now; gate.executor = { host: os.hostname(), pid: process.pid }
      return { gate }
    })
  }
  // The owner's explicit release of a failed or conflicted gate whose cause its cohort cannot fix
  // (another device's command): to history with its receipts, so a fresh claim can start.
  async function abandon({ token, reason = 'abandoned-by-owner' } = {}) {
    return transaction((state, at) => {
      const past = state.history.find((entry) => entry.token === token && ['expired', 'abandoned'].includes(entry.phase))
      if (past && state.gate?.token !== token) return { gate: past, unchanged: true }
      const gate = own(state, token)
      if (gate.ok === false) return gate
      if (!RELEASABLE.has(gate.phase)) return wait('integration-not-releasable', { phase: gate.phase, automaticRecheck: false })
      return { gate: retire(state, gateExpired(gate, Date.parse(at.now)) ? 'expired' : 'abandoned', reason, at.now) }
    })
  }
  async function accept({ token, candidate: expected, checks }) {
    checks = validateAgentAcceptance(checks)
    if (checks.some((entry) => entry.status !== 'not-run' && entry.candidate !== expected || entry.candidate !== null && entry.candidate !== expected)) return wait('acceptance-candidate-mismatch')
    return mutateGate(token, (gate) => {
      if (!['waiting-agent', 'verified'].includes(gate.phase) || gate.candidate !== expected) return wait('acceptance-candidate-mismatch')
      const values = new Map(checks.map((entry) => [entry.id, entry]))
      for (const check of checks) {
        const original = gate.agentChecks.find((entry) => entry.id === check.id)
        if (!original || ['scenario', 'steps', 'expected', 'replaces', 'stage', 'required'].some((field) => JSON.stringify(original[field]) !== JSON.stringify(check[field]))) return wait('acceptance-contract-mismatch')
      }
      gate.agentChecks = gate.agentChecks.map((entry) => values.has(entry.id) ? { ...entry, ...values.get(entry.id) } : entry)
      gate.phase = checkedPhase(gate)
      return { gate }
    })
  }
  // Any session's own observation of the frozen candidate, offered to the owner: it changes no
  // accepted status. One that contradicts an accepted pass (or another proposal) is a conflict the
  // gate shows and waits on; approve applies what the owner decides.
  async function propose({ token, candidate: expected, checks, by }) {
    if (!by?.tag) return wait('proposer-required')
    if (!Array.isArray(checks) || !checks.length) return wait('proposal-empty')
    return mutateGate(token, (gate, state, at) => {
      if (!['waiting-agent', 'verified'].includes(gate.phase) || gate.candidate !== expected) return wait('acceptance-candidate-mismatch', { phase: gate.phase, candidate: gate.candidate })
      const key = `${by.host ?? ''}/${by.tag}`, added = []
      for (const check of checks) {
        if (!gate.agentChecks.some((entry) => entry.id === check?.id)) return wait('proposal-unknown-check', { id: check?.id ?? null, known: gate.agentChecks.map((entry) => entry.id) })
        if (!['pass', 'fail'].includes(check.status) || typeof check.observed !== 'string' || !check.observed.trim() || !Array.isArray(check.evidence) || !check.evidence.length || check.evidence.some((item) => typeof item !== 'string' || !item.trim())) return wait('proposal-needs-observation', { id: check.id, nextAction: 'A proposal is an actual observation of the candidate: status pass|fail, observed and at least one evidence item.' })
        added.push({ id: check.id, status: check.status, observed: check.observed, evidence: [...check.evidence], by: { tag: by.tag, ...(by.host ? { host: by.host } : {}), ...(by.participant ? { participant: by.participant } : {}),
          ...(gate.cohort.some((member) => member.id === by.participant && (member.agentChecks ?? []).some((entry) => entry.id === check.id)) ? { implementer: true } : {}) }, key, at: at.now })
      }
      gate.proposals = [...(gate.proposals ?? []).filter((entry) => !added.some((next) => next.id === entry.id && next.key === entry.key)), ...added]
      gate.phase = checkedPhase(gate)
      return { gate, proposed: added.map(({ id, status }) => ({ id, status })), conflicts: acceptanceView(gate).filter((entry) => entry.conflict).map((entry) => entry.id) }
    })
  }
  // The owner's one decision over what the gate still waits on: every check whose observations agree
  // takes that result, decide names the side of a conflict (pass|fail), waive demotes a required
  // check to optional (reason recorded), checks are the owner's own exact-candidate observations.
  async function approve({ token, candidate: expected, decide = {}, waive = [], checks = [], reason = 'waived-by-owner' } = {}) {
    checks = validateAgentAcceptance(checks)
    if (checks.some((entry) => entry.status === 'not-run' || entry.candidate !== expected)) return wait('acceptance-candidate-mismatch')
    return mutateGate(token, (gate, state, at) => {
      if (!['waiting-agent', 'verified'].includes(gate.phase) || gate.candidate !== expected) return wait('acceptance-candidate-mismatch', { phase: gate.phase, candidate: gate.candidate })
      const known = new Set(gate.agentChecks.map((entry) => entry.id)), unknown = [...Object.keys(decide), ...waive, ...checks.map((entry) => entry.id)].filter((id) => !known.has(id))
      if (unknown.length) return wait('approval-unknown-check', { ids: unknown, known: [...known] })
      const own = new Map(checks.map((entry) => [entry.id, entry])), applied = [], waived = [], conflicts = [], open = []
      for (const [id, entry] of own) {
        const original = gate.agentChecks.find((item) => item.id === id)
        if (['scenario', 'steps', 'expected', 'replaces', 'stage', 'required'].some((field) => JSON.stringify(original[field]) !== JSON.stringify(entry[field]))) return wait('acceptance-contract-mismatch', { id })
      }
      const view = new Map(acceptanceView(gate).map((entry) => [entry.id, entry]))
      gate.agentChecks = gate.agentChecks.map((entry) => {
        const seen = view.get(entry.id), mine = own.get(entry.id)
        if (waive.includes(entry.id) || decide[entry.id] === 'waive') { waived.push(entry.id); return { ...entry, required: false } }
        if (mine) { applied.push({ id: entry.id, status: mine.status, from: 'owner' }); return { ...entry, ...mine } }
        const pick = decide[entry.id] ?? (seen.conflict ? null : seen.proposals[0]?.status ?? null)
        if (!pick) { if (seen.conflict) conflicts.push(entry.id); else if (seen.open) open.push(entry.id); return entry }
        const source = seen.proposals.find((proposal) => proposal.status === pick)
        if (!source) { if (seen.status !== pick) open.push(entry.id); else applied.push({ id: entry.id, status: pick, from: 'accepted' }); return entry }
        applied.push({ id: entry.id, status: pick, from: source.by.tag })
        return { ...entry, status: pick, observed: source.observed, evidence: [...source.evidence], reason: '', candidate: gate.candidate }
      })
      const settled = new Set([...applied.map((entry) => entry.id), ...waived])
      if (waived.length) gate.waived = [...(gate.waived ?? []), ...waived.map((id) => ({ id, reason, at: at.now }))]
      const resolved = (gate.proposals ?? []).filter((entry) => settled.has(entry.id))
      if (resolved.length) gate.resolved = [...(gate.resolved ?? []), ...resolved.map((entry) => ({ ...entry, resolvedAt: at.now }))].slice(-50)
      gate.proposals = (gate.proposals ?? []).filter((entry) => !settled.has(entry.id))
      if (!gate.proposals.length) delete gate.proposals
      gate.phase = checkedPhase(gate)
      return { gate, applied, waived, conflicts, open }
    })
  }
  // What the gate's runner command did (ARCH agent-runner): the checks it was given are not given again.
  const noteRunner = (token, record) => mutateGate(token, (gate) => { gate.runner = { ...record, attempted: [...new Set([...(gate.runner?.attempted ?? []), ...(record.attempted ?? [])])] }; return { gate } })
  // Before (on) and after the turn of the agent-runner. Nothing is written when the gate says so already.
  const observing = (token, on) => mutateGate(token, (gate, state, at) => {
    if (on) { gate.observing = { host: os.hostname(), pid: process.pid }; gate.signal = at.now } else delete gate.observing
    return { gate }
  })
  // A session that finishes while a waiting or verified gate's owner is gone takes the gate over
  // (same cohort, candidate and receipts): it observes, records and lands as the owner. The token stays,
  // except that of a verified closing whose session is quiet: a landing it still tries is refused.
  async function adopt({ token, tag, participant = null }) {
    return mutateGate(token, (gate, state, at) => {
      if (!['waiting-agent', 'verified'].includes(gate.phase)) return wait('integration-not-adoptable', { phase: gate.phase })
      if (gate.owner === tag) return { gate, unchanged: true }
      const fenced = gate.phase === 'verified' && gateSilent(gate, Date.parse(at.now))
      gate.adopted = [...(gate.adopted ?? []), { from: gate.owner, by: tag, at: at.now, ...(fenced ? { token } : {}) }]
      if (fenced) gate.token = uuid()
      gate.owner = tag; gate.ownerId = participant; gate.signal = at.now
      return { gate }
    })
  }
  // The history entry of a gate another finish recorded landed first, or undefined.
  const landedBefore = (state, token) => state.gate?.token === token ? undefined : state.history.find((entry) => entry.token === token && entry.phase === 'landed')
  // Land already holds a verified candidate (work landed outside the gate, or a landing stopped
  // before its record): its cohort is landed, whoever records it — as the merge that landing made
  // when land holds that.
  async function recordContained(token, expected, tip) {
    return transaction(async (state, at) => {
      const past = landedBefore(state, token)
      if (past) return { gate: past, landed: past.landed ?? expected, contained: past.contained ?? tip, unchanged: true }
      const owned = own(state, token)
      if (owned.ok === false) return owned
      if (owned.phase !== 'verified' || owned.candidate !== expected) return wait('candidate-not-verified')
      const landed = await landingOf(owned, tip) ?? expected
      landMembers(state, owned, landed, at.now)
      state.history = [{ ...owned, phase: 'landed', landed, contained: tip, at: at.now }, ...state.history].slice(0, 20)
      state.gate = null
      return { gate: { ...owned, phase: 'landed', landed, contained: tip }, landed, contained: tip }
    })
  }
  async function settleContained(gate) {
    if (gate?.phase !== 'verified' || !gate.candidate) return { ok: true, value: { none: true } }
    let tip
    try { tip = await holder(gate.candidate, await landBase(gate.land)) } catch (error) { return wait('coordination-unknown', { error: detail(error) }) }
    return tip ? recordContained(gate.token, gate.candidate, tip) : { ok: true, value: { none: true } }
  }
  // hold (--no-push): the verified candidate lands on the local land branch only; the shared record
  // keeps it as a held landing that a later finish publishes (publishHeld). Planning that land gained
  // meanwhile is merged with the candidate and the merge lands (landed; candidate stays the verified
  // SHA). A land that gained code, or planning that cannot be merged, releases the gate to history with
  // its receipts, and the next finish claims a fresh candidate on that land (cached successes stay).
  async function complete({ token, candidate: expected }, options = {}) {
    let result, seen = null
    for (let round = 0; round <= LAND_RETRIES; round++) {
      const current = await read()
      if (!current.ok) return current
      const gate = own(current.state, token)
      if (gate.ok === false) return gate
      if (gate.phase !== 'verified' || gate.candidate !== expected) return wait(gate.phase === 'waiting-agent' ? 'waiting-agent' : 'candidate-not-verified', { gate })
      if (gate.via === 'pr' || context.branches.via === 'pr') return wait('pr-required', { gate, verified: true })
      let land
      try { land = await landBase(gate.land) } catch (error) { return wait('coordination-unknown', { error: detail(error) }) }
      const tip = await holder(expected, land)
      if (tip) return recordContained(token, expected, tip)
      // Refused at a land that did not move since: trying again changes nothing.
      const tips = JSON.stringify(land)
      if (tips === seen) return result
      seen = tips
      result = await landVerified(gate, land, options)
      if (result.ok || result.reason !== 'land-moved' || result.released) return result
    }
    return { ...result, candidate: expected, nextAction: `${result.nextAction ? `${result.nextAction} ` : ''}Land kept moving while this verified candidate was landing. The gate stays verified: run vibe integration finish again. Do not force-push.` }
  }
  // One attempt to land a verified gate on the land just read.
  async function landVerified(gate, land, { localLand, hold = false }) {
    const { token, candidate: expected } = gate
    const release = async (moved, refused = null) => {
      const released = await transaction((state, at) => {
        const owned = own(state, token)
        if (owned.ok === false) return owned
        if (owned.phase !== 'verified' || owned.candidate !== expected) return wait('candidate-not-verified')
        return { gate: Object.assign(retire(state, 'land-moved', refused ?? 'land-moved', at.now), { moved }) }
      })
      if (!released.ok) return released
      return wait('land-moved', { expected: gate.base, actual: moved, candidate: expected, released: token, ...(refused ? { error: refused } : {}), automaticRecheck: false,
        nextAction: refused ? `Planning on ${gate.land} cannot be merged with this verified candidate, so nothing landed: the gate and its receipts are in history. Merge ${gate.land} into the session branch, fix what error names and commit; vibe integration finish then claims a fresh candidate. Do not force-push.`
          : `${gate.land} moved to a commit this verified candidate lacks, so it can never fast-forward: the gate and its receipts are in history. vibe integration finish claims a fresh candidate on the current ${gate.land}, reusing cached successes. Do not force-push.` })
    }
    const publishes = shared && context.branches.push && context.branches.via !== 'pr'
    // The land this landing advances has to be held. What only the remote land has joins a local
    // landing when it is planning; code there is left to the next candidate.
    const gain = land.tip ? await gained(expected, land.tip) : 'none'
    if (gain === 'code' || gain === 'planning' && !injected.checkSpec) return release(land.tip)
    const beyond = localLanding ? land.upstream ?? land.base : null
    const planning = [...(beyond && beyond !== land.tip && injected.checkSpec && await gained(expected, beyond) === 'planning' ? [beyond] : []), ...(gain === 'planning' ? [land.tip] : [])]
    if (!land.tip && publishes) return wait('land-base-unavailable', { land: gate.land })
    if (gate.executor?.host === os.hostname() && ((await git(gate.path, ['rev-parse', 'HEAD'])).trim() !== expected || (await git(gate.path, ['status', '--porcelain', '--untracked-files=all'])).trim())) return wait('candidate-changed', { gate, automaticRecheck: false })
    if (!await ancestor(gate.base, expected)) return wait('candidate-not-fast-forward')
    const merged = await mergePlanning(expected, planning, gate.land, await landingOf(gate) ?? expected)
    if (merged.unsigned) return wait('sign-failed', { gate, verified: true, candidate: expected, error: merged.unsigned, automaticRecheck: false,
      nextAction: `commit.gpgsign is on and the merge of the verified candidate with planning on ${gate.land} could not be signed (error), so nothing landed and the gate stays verified. Make git sign commits in this checkout, then run vibe integration finish again: it does not repeat the checks. Do not turn signing off or force-push.` })
    if (merged.refused) return release(merged.tip, merged.refused)
    const landed = merged.commit
    if (!publishes || hold) {
      if (!localLand) return wait(context.branches.via === 'pr' ? 'pr-required' : 'local-land-required', { gate })
      // Land moves before the shared record says landed. A merge is recorded first, so whoever finds
      // land there names the commit that landed, and a repeated finish lands it instead of another.
      if (landed !== expected) {
        const recorded = await mutateGate(token, (owned) => {
          if (owned.phase !== 'verified' || owned.candidate !== expected) return wait('candidate-not-verified')
          if (!owned.landings?.includes(landed)) owned.landings = [...(owned.landings ?? []), landed].slice(-20)
          return { gate: owned }
        })
        if (!recorded.ok) return recorded
      }
      const moved = await localLand({ ...gate, landed })
      if (moved?.ok === false) return moved
    }
    const held = publishes && hold
    return transaction((state, at) => {
      const past = landedBefore(state, token)
      if (past) return { gate: past, landed: past.landed ?? expected, ...(past.contained ? { contained: past.contained } : {}), ...(past.held ? { held: true } : {}), unchanged: true }
      const owned = own(state, token)
      if (owned.ok === false) return owned
      if (owned.phase !== 'verified' || owned.candidate !== expected) return wait('candidate-not-verified')
      landMembers(state, owned, landed, at.now)
      state.history = [{ ...owned, phase: 'landed', landed, ...(held ? { held: true } : {}), at: now() }, ...state.history].slice(0, 20)
      state.gate = null
      return { gate: { ...owned, phase: 'landed', landed }, landed, ...(held ? { held: true } : {}) }
    }, { publication: publishes && !hold ? { land: gate.land, base: land.tip, candidate: landed } : null })
  }
  // Publish a held landing with any planning that reached the remote in the meantime. The record
  // keeps the original local landing so a failed local fast-forward can be retried after publication.
  async function publishHeld(localTip, solo = null) {
    if (!shared || !context.branches.push || context.branches.via === 'pr' || !localTip) return { ok: true, value: { none: true } }
    const synchronize = async (held, published, result) => {
      if (!published || published === localTip) return result
      try {
        if (!await sha(published)) await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${held.land}`])
        const advanceBranch = injected.advanceBranch ?? (await import('./vibe.mjs')).advanceBranch
        let moved = await advanceBranch(context, held.land, published)
        if (moved === 'self') {
          if ((await git(root, ['status', '--porcelain', '--untracked-files=all'])).trim()) moved = 'dirty'
          else { await git(root, ['merge', '--ff-only', '--quiet', published]); moved = 'ff' }
        }
        if (['ff', 'current'].includes(moved)) return result
        return wait('held-local-land-not-advanced', { land: held.land, candidate: localTip, published, local: moved, automaticRecheck: false,
          nextAction: `The held landing was published at ${published}, but local ${held.land} could not fast-forward (${moved}). Preserve local changes and run vibe integration finish again after resolving them.` })
      } catch (error) {
        return wait('held-local-land-not-advanced', { land: held.land, candidate: localTip, published, error: detail(error), automaticRecheck: false,
          nextAction: `The held landing was published at ${published}, but local ${held.land} could not advance. Resolve the error and run vibe integration finish again.` })
      }
    }
    let last
    for (let round = 0; round <= LAND_RETRIES; round++) {
      const current = await read()
      if (!current.ok) return current
      const held = current.state.history.find((entry) => entry.held && (entry.landed ?? entry.candidate) === localTip && (!entry.published || entry.publishedCommit))
      if (!held) return { ok: true, value: { none: true } }
      if (held.published) return synchronize(held, held.publishedCommit, { ok: true, value: { published: held.publishedCommit, unchanged: true } })
      let base
      try {
        base = await remoteLand(held.land)
        if (base && !await sha(base)) await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${held.land}`])
      } catch (error) { return wait('coordination-unknown', { error: detail(error) }) }
      const mark = (commit, publish = false) => transaction((state, at) => {
        const entry = state.history.find((item) => item.token === held.token)
        if (!entry) return wait('held-landing-missing')
        if (entry.published) return { published: entry.publishedCommit ?? entry.landed ?? entry.candidate, unchanged: true }
        entry.published = at.now
        if (commit !== localTip) entry.publishedCommit = commit
        return { published: commit }
      }, publish ? { publication: { land: held.land, base, candidate: commit } } : {})
      // A newer remote tip may already contain the held input. Record it without updating land.
      if (base && await ancestor(localTip, base)) {
        const recorded = await mark(localTip)
        return recorded.ok ? synchronize(held, recorded.value.published, recorded) : recorded
      }
      if (solo && !onlyParticipant(held, solo)) return wait('solo-other-landing', { candidate: localTip, land: held.land })
      const diverged = (error) => wait('held-land-diverged', { candidate: localTip, remote: base, land: held.land, automaticRecheck: false, ...(error ? { error } : {}),
        nextAction: `The landing held with --no-push (${localTip}) cannot be published on remote ${held.land}. Merge that land into a session branch that contains it, resolve any named spec errors, and submit it with vibe integration ready; do not force-push.` })
      if (!base || !await sha(base)) return diverged()
      let commit = localTip
      if (!await ancestor(base, localTip)) {
        if (!injected.checkSpec || await gained(localTip, base) !== 'planning') return diverged()
        const merged = await mergePlanning(held.candidate, [base], held.land, localTip)
        if (merged.unsigned) return wait('sign-failed', { candidate: localTip, error: merged.unsigned, automaticRecheck: false,
          nextAction: `The held landing could not be signed with planning from ${held.land}; nothing was published. Make git sign commits and run vibe integration finish again.` })
        if (merged.refused) return diverged(merged.refused)
        commit = merged.commit
      }
      last = await mark(commit, true)
      if (last.ok) return synchronize(held, last.value.published, last)
      if (last.reason !== 'land-moved') return last
    }
    return { ...last, nextAction: `Land kept moving while the held landing was published. Run vibe integration finish again; do not force-push.` }
  }
  // The commit is here, fetched from one of these branches when it was not.
  const fetchMissing = async (commit, ...branches) => {
    for (const name of branches) if (name && shared && !await sha(commit)) await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${name}`]).catch(() => {})
    return Boolean(await sha(commit))
  }
  // A verified closing hands its candidate to the pull request on branch and gives its gate back.
  // moves: the pull request was open before. Refused when it ended in the meantime.
  async function handToPull({ token, candidate: expected, branch: pullBranch, pr, moves }) {
    return mutateGate(token, (gate, state, at) => {
      if (gate.phase !== 'verified' || gate.candidate !== expected) return wait('candidate-not-verified')
      const { pull } = state
      if (moves ? pull?.branch !== pullBranch : pull) return wait('pull-request-changed')
      const cohort = [...(pull?.gate.cohort ?? []).filter(({ id }) => !gate.cohort.some((entry) => entry.id === id)), ...gate.cohort]
      state.pull = { branch: pullBranch, pr, base: pull?.base ?? gate.base, since: pull?.since ?? at.now, heads: [{ candidate: expected, tip: gate.closing.tip }, ...(pull?.heads ?? []).filter((head) => head.candidate !== expected)], gate: { ...gate, cohort } }
      state.gate = null
      return { gate, pull: state.pull }
    })
  }
  // The commit of land that holds the content of a checked commit without its history (a squash or
  // rebase merge), or null: merging the checked commit into it changes nothing. Newest first.
  const PULL_SCAN = 50
  async function contentOnLand(commit, base, tip) {
    for (const line of (await git(root, ['log', '--first-parent', `--max-count=${PULL_SCAN}`, '--format=%H %T', `${base}..${tip}`])).split('\n').filter(Boolean)) {
      const [onLand, tree] = line.split(' ')
      if ((await (injected.mergeTree ?? mergeTree)(root, context.runtime, onLand, commit)).tree === tree) return onLand
    }
    return null
  }
  // What became of the open pull request: { none }, { open: pull }, { closed: pull } or
  // { landed: { pull, head, commit, direct } } with the commit of land that has the head. direct: with
  // its history. host(pull): what the Git host says, { state, commit, head }, or null when it cannot tell.
  async function inspectPull(host = async () => null) {
    const current = await read()
    if (!current.ok) return current
    const { pull } = current.state
    if (!pull) return { ok: true, value: { none: true } }
    const { land } = pull.gate
    try {
      const tip = await remoteLand(land)
      if (tip && !await fetchMissing(tip, land)) return wait('land-base-unavailable', { land })
      const heads = []
      for (const head of pull.heads) if (await fetchMissing(head.candidate, pull.branch, context.branches.integration)) heads.push(head)
      for (const head of heads) if (tip && await ancestor(head.candidate, tip)) return { ok: true, value: { landed: { pull, head, commit: tip, direct: true } } }
      const seen = await host(pull).catch(() => null)
      if (seen?.state === 'OPEN') return { ok: true, value: { open: pull } }
      if (tip && await sha(pull.base)) for (const head of heads) {
        const commit = await contentOnLand(head.candidate, pull.base, tip)
        if (commit) return { ok: true, value: { landed: { pull, head, commit, direct: false } } }
      }
      // Merged with other changes, such as a conflict the owner resolved there: the host knows the commit.
      if (seen?.state === 'MERGED' && tip && await sha(seen.commit) && await ancestor(seen.commit, tip)) return { ok: true, value: { landed: { pull, head: pull.heads.find(({ candidate }) => candidate === seen.head) ?? pull.heads[0], commit: seen.commit, direct: false } } }
      return { ok: true, value: seen?.state === 'CLOSED' ? { closed: pull } : { open: pull } }
    } catch (error) { return wait('coordination-unknown', { error: detail(error) }) }
  }
  // The pull request is over. landed (inspectPull's): its work is on land; bridge: the commit that joins
  // both histories. Without landed the owner closed it, and its work is merged but not on land again.
  // A newer head pushed after the merge stays unlanded too.
  async function endPull({ branch: pullBranch, landed = null, bridge = null }) {
    return transaction(async (state, at) => {
      const { pull } = state
      if (pull?.branch !== pullBranch) return { unchanged: true }
      delete state.pull
      const { gate } = pull
      if (!landed) {
        state.history = [{ ...gate, phase: 'closed', reason: 'pull-request-closed', pr: pull.pr, at: at.now }, ...state.history].slice(0, 20)
        return { closed: true }
      }
      const { head, commit } = landed, cohort = []
      for (const member of gate.cohort) if (await sha(member.head) && await ancestor(member.head, head.candidate)) cohort.push(member)
      const entry = { ...gate, candidate: head.candidate, closing: { ...gate.closing, tip: head.tip }, cohort, phase: 'landed', landed: commit, ...(bridge ? { bridge } : {}), pr: pull.pr, at: at.now }
      landMembers(state, entry, commit, at.now)
      state.history = [entry, ...state.history].slice(0, 20)
      return { gate: entry, landed: commit }
    })
  }
  // The pull request of a session outside the integration branch: its gate waits, and a closing takes its place.
  async function settleMergedPR(token) {
    const current = await read()
    if (!current.ok) return current
    const gate = own(current.state, token)
    if (gate.ok === false) return gate
    if (gate.via !== 'pr' || gate.phase !== 'verified') return wait('pr-not-verified', { gate })
    let actual
    try {
      actual = await remoteLand(gate.land)
      if (actual && !await sha(actual) && shared) await remoteGit(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${gate.land}`])
    } catch (error) { return wait('coordination-unknown', { error: detail(error) }) }
    if (!actual || !await ancestor(gate.candidate, actual)) return wait('waiting-pr', { gate, verified: true })
    return transaction((state, at) => {
      const owned = own(state, token)
      if (owned.ok === false || owned.candidate !== gate.candidate || owned.via !== 'pr' || owned.phase !== 'verified') return wait('integration-owner-changed')
      landMembers(state, owned, owned.candidate, at.now)
      state.history = [{ ...owned, phase: 'landed', merged: actual, at: now() }, ...state.history].slice(0, 20)
      state.gate = null
      return { gate: { ...owned, phase: 'landed' }, landed: owned.candidate, merged: actual }
    })
  }
  async function publishPlanning({ land, base, candidate: next }, { localPublish, localOnly = false } = {}) {
    if (!validRef(land) || !validHead(base) || !validHead(next) || !await ancestor(base, next)) return wait('planning-candidate-invalid')
    const outside = [...new Set((await rangePaths(base, next)).filter((file) => !planningPath(file)))]
    if (outside.length) return wait('planning-outside-spec', { paths: outside, automaticRecheck: false })
    const predicate = async (state, at) => {
      expire(state, at.now)
      if (state.planning?.phase === 'publishing') return wait('planning-in-progress', { planning: state.planning })
      if ((localOnly ? await sha(`refs/heads/${land}`) : await remoteLand(land)) !== base) return wait('land-base-moved', { automaticRecheck: false })
      return null
    }
    if (shared && !localOnly) return transaction(async (state, at) => {
      const refused = await predicate(state, at)
      if (refused) return refused
      state.lastPlanning = { land, base, candidate: next, at: at.now }
      return { published: next }
    }, { publication: { land, base, candidate: next } })
    const token = uuid()
    const reserved = await transaction(async (state, at) => {
      const refused = await predicate(state, at)
      if (refused) return refused
      state.planning = { token, phase: 'publishing', land, base, candidate: next, at: at.now }
      return { reserved: true }
    })
    if (!reserved.ok) return reserved
    if (!localPublish) return wait('local-plan-publisher-required', { token })
    let publication
    try {
      publication = await localPublish()
      if (publication?.ok === false) throw new SkillPackageError(publication.error ?? publication.reason ?? 'local plan publication failed')
    } catch (error) {
      // The awaited writer has stopped. Releasing this exact reservation is safe even if the
      // local target was moved by somebody else; no gate could start while it was reserved.
      await transaction((state, at) => {
        if (state.planning?.token !== token) return wait('planning-owner-changed')
        state.lastPlanningFailure = { land, base, candidate: next, at: at.now, error: detail(error) }
        delete state.planning
        return { released: true }
      })
      return wait('planning-publication-failed', { error: detail(error), token })
    }
    return transaction((state, at) => {
      if (state.planning?.token !== token) return wait('planning-owner-changed')
      state.lastPlanning = { land, base, candidate: next, at: at.now }
      delete state.planning
      return { published: next, publication }
    })
  }
  const participantId = async (tag, sessionBranch = context.branch) => participantKey({ owner: await ownerId(), tag, branch: sessionBranch })
  return { branch, ref, scope: shared ? 'remote' : 'clone', ownerId, participantId, landBase, read, transaction, register, ready, close, end, withdraw, claim, candidate, checked, repair, signal, abandon, accept, propose, approve, noteRunner, observing, adopt, complete, publishHeld, handToPull, inspectPull, endPull, settleMergedPR, settleContained, publishPlanning, remoteLand }
}

// What a person must do about the shared gate, first in every status: a gate waiting on acceptance
// nobody is running, a failed gate, an open pull request and merged work nobody closes. Each item
// carries the commands to paste; nothing here is inferred from elapsed time except overdue.
// merged: mergedWork's answer. When nobody closes it, the owner does, with finish (finishCommand).
export function integrationAttention(state, { now = Date.now(), merged = null, finish = 'vibe integration finish' } = {}) {
  const items = [], gate = state?.gate ?? null
  const overdue = (entry) => Boolean(entry.deadline && Date.parse(entry.deadline) <= now)
  if (gate?.phase === 'waiting-agent') {
    const open = openChecks(gate), settled = open.every((entry) => !entry.conflict && entry.proposals.length)
    const approve = `vibe integration approve --token ${gate.token}`
    items.push({ kind: 'gate-waiting-agent', token: gate.token, owner: gate.owner, land: gate.land, candidate: gate.candidate, since: gate.at,
      waiting: gate.cohort.map(({ tag, host }) => `${tag}@${host}`),
      checks: open.map(({ id, owner, kind, scenario, status, reason, proposals, conflict }) => ({ id, owner: kind === 'host' ? owner : kind, scenario, status, ...(reason ? { reason } : {}), ...(conflict ? { conflict: true } : {}),
        ...(proposals.length ? { proposals: proposals.map((proposal) => `${proposal.status} by ${proposal.by.tag}${proposal.by.implementer ? ' (implementer)' : ''}: ${proposal.observed}`) } : {}) })),
      ...(gate.runner ? { runner: { ok: gate.runner.ok, ...(gate.runner.error ? { error: gate.runner.error } : {}), attempted: gate.runner.attempted } } : {}),
      commands: settled ? [`${approve}    # accept the agreeing observations and land`]
        : [`vibe integration pending --token ${gate.token}    # the open checks and an accept file to fill in`, `${approve} --file <accept file>    # your own observations, then land`,
          ...(open.some((entry) => entry.conflict) ? [`${approve} --decide <id>=pass|fail    # choose a side of a conflict`] : []), `${approve} --waive <id>    # demote a required check you accept as not run`] })
  } else if (gate && RELEASABLE.has(gate.phase)) {
    items.push({ kind: 'gate-failed', token: gate.token, phase: gate.phase, owner: gate.owner, land: gate.land, candidate: gate.candidate, deadline: gate.deadline, overdue: overdue(gate),
      failed: (gate.checks ?? []).filter((entry) => !entry.ok).map((entry) => `${entry.command ?? 'check'}${entry.failure ? ` (${entry.failure === 'timeout' ? 'test timeouts only' : entry.failure})` : ''}`).slice(0, 5), ...(gate.error ? { error: String(gate.error).slice(0, 300) } : {}),
      commands: overdue(gate) ? ['vibe integration finish --tag <tag>    # the deadline passed: this releases the gate and claims a fresh candidate']
        : [`vibe integration repair --token ${gate.token} --target <candidate worktree>    # after a fix commit there`, `vibe integration abandon --token ${gate.token}    # this cohort cannot fix it`] })
  }
  if (state?.pull) {
    const { pr, branch, since, heads: [{ candidate }], gate: { land, cohort } } = state.pull
    items.push({ kind: 'pull-request-open', pr, branch, land, candidate, since, sessions: cohort.map(({ tag, host }) => `${tag}@${host}`), commands: [`gh pr view ${pr ?? branch}    # checked and not on ${land} yet: you merge or close it on the Git host`] })
  }
  if (merged && !merged.sessions.length && !merged.closing) {
    const { branch, tasks, commits, since } = merged
    items.push({ kind: 'merged-not-landed', branch, tasks, commits, since, commands: [`${finish}    # nobody works on it: checks this work and lands it`] })
  }
  return items
}

export async function assertIntegrationCandidate(context, options = {}, injected = {}) {
  const store = await openIntegration(context, injected)
  const view = await store.read()
  const gate = view.state?.gate
  const head = (await (injected.git ?? runGit)(context.root, ['rev-parse', 'HEAD'])).trim()
  if (!view.ok || !gate || gate.token !== options.integrationToken || gate.phase !== 'checking' || gate.candidate !== head || gate.executor?.host !== os.hostname() || gate.executor?.pid !== process.pid) fail('전체 검수는 모든 참여 세션이 준비된 고정 통합 후보의 소유자만 실행합니다. vibe integration finish로 통합을 요청하세요.', [view.reason ?? gate?.phase ?? 'integration-required'])
  return { ok: true, token: gate.token, candidate: head, scope: view.scope }
}
