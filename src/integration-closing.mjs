// The end of a session on the integration branch, and the closing by the one that ends last (ARCH-30).
// Both are one write to the shared integration record. Every attempt reads the record first and the
// branch after it: whoever the record says has ended merged before, so the tip read here holds its work.
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { git as runGit } from './workspace.mjs'
import { newGate, releaseGone, stillWorks, wait } from './integration-gate.mjs'
import { openIntegrationBranch, OUTSIDE_KINDS } from './integration-branch.mjs'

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

  // The sessions of this integration branch. A branch that stays in this clone has this clone's alone.
  const sessions = async (state, { scope }) => {
    const owner = await store.ownerId()
    return Object.values(state.participants).filter((entry) => entry.land === land && !OUTSIDE_KINDS.includes(entry.kind) && (scope === 'remote' || entry.owner === owner))
  }

  // The claim of this very process, when the answer to its write never arrived.
  const unanswered = (gate, id) => gate.closing && gate.ownerId === id && gate.phase === 'preparing' && gate.executor.host === os.hostname() && gate.executor.pid === process.pid

  // { gate } fixed on the merged work, or { nothing: true } when land holds all of it.
  async function claim(state, at, merged, { id, tag, deadline }) {
    const { branch, tip, base, upstream } = merged
    if (state.planning?.phase === 'publishing') return wait('planning-in-progress', { planning: state.planning })
    if (await heldBy(tip, [base, upstream])) return { nothing: true }
    const cohort = []
    for (const entry of await sessions(state, merged)) if (!['landed', 'withdrawn'].includes(entry.status) && await heldBy(entry.head, [tip, base, upstream])) cohort.push(entry)
    state.gate = newGate({ token: (injected.uuid ?? randomUUID)(), owner: tag, ownerId: id, agentExpiry: store.agentExpiry, via: branches.via === 'pr' ? 'pr' : 'merge', land, base, ...(upstream ? { upstream } : {}), closing: { branch, tip }, cohort, at: at.now, deadline })
    return { gate: state.gate }
  }

  // This session merged its head and ends. The value is { id, working } with the sessions that still
  // work, and for the last one { gate } (it closes) or { nothing } (land has all of it). closing: the
  // one that runs already. After ok: false nothing is recorded and the session asks again.
  // session: what register takes, such as agentChecks and verificationCommands.
  async function endMerged({ tag, deadline = null, ...session }) {
    const recorded = await store.register({ ...session, tag, rejoin: true })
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
      const working = (await sessions(state, merged)).filter((other) => other.id !== id && stillWorks(other, at.now)).map(({ id, tag, host, branch, at }) => ({ id, tag, host, branch, at }))
      const ended = { id, working }, { gate } = state
      if (gate) return unanswered(gate, id) ? { ...ended, gate } : { ...ended, closing: { token: gate.token, owner: gate.owner, phase: gate.phase } }
      if (working.length) return ended
      const claimed = await claim(state, at, merged, { id, tag, deadline })
      return claimed.ok === false ? claimed : { ...ended, ...claimed }
    })
  }

  // The owner closes what is merged so far while other sessions go on: { gate } or { nothing }.
  async function closeNow({ tag, deadline = null }) {
    const id = await store.participantId(tag)
    return store.transaction(async (state, at) => {
      const merged = await mergedNow()
      if (merged.ok === false) return merged
      releaseGone(state, at.now, injected.alive)
      if (state.gate) return unanswered(state.gate, id) ? { gate: state.gate } : wait('integration-owned', { gate: state.gate })
      return claim(state, at, merged, { id, tag, deadline })
    })
  }

  return { endMerged, closeNow }
}
