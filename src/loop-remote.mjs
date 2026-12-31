import { git, gitInput } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { settledParts } from './task-parts.mjs'
import { cutUnitOf } from './loop-control.mjs'
import { heldSecrets, leakedCommits, refuseSecrets } from './secret-guard.mjs'

// The remote copy of a loop session beside its work branch: what another device needs to go on from where
// this one stopped. What units left uncommitted (refs/gusta/units/<tag>/*) goes up under the same names,
// and the ladder that says what to do with it as one parentless commit on refs/gusta/loops/<tag> (the
// record). Neither is a branch: no CI runs on them, and wip/<tag> cannot collide with them. A -leak
// snapshot holds a secret value and never leaves the device. The local refs/gusta/loops/<tag> is the
// record this device last saw on the remote: the record is replaced only over that commit, so a device
// that went on meanwhile is never overwritten.
const FILE = 'record.json'
const unitRefs = (tag) => `refs/gusta/units/${tag}/`
export const recordRef = (tag) => `refs/gusta/loops/${tag}`
const leakRef = (ref) => ref.endsWith('-leak')
const reason = (error) => String(error.stderr || error.message).trim().slice(-400)
const commitOf = async (root, name) => (await git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`], [1]))?.trim() || null
const same = (first, second = {}) => Object.keys(first).length === Object.keys(second).length && Object.entries(first).every(([ref, sha]) => second[ref] === sha)

// The mode, preference and kind of work of a run and the tasks it had open, which tell a later run of the tag that it goes
// on with them.
const leftChoices = (run) => run.workMode || run.prefer || run.kind ? { ...(run.workMode ? { workMode: run.workMode } : {}), ...(run.prefer ? { prefer: run.prefer } : {}), ...(run.kind ? { kind: run.kind } : {}), openTasks: run.openTasks ?? [] } : {}

// The part of a loop's state (loop.json) every device shares: where its work branch is, and the ladder —
// the task that goes first, how it is being recovered and from which snapshot, the routes that stalled on
// a task, the spec repairs spent, the queued gate repair, a request's scope, what the owner chose to run, and per
// task its check gate and the commits its units made, and what a restart cut and nobody settled yet. The rest (budget, history, logs, usage limits) belongs to
// the run of one device. Every way to publish the copy goes through here: a closing, a retry and a recovery.
export function portable(state, branch) {
  return { schemaVersion: 1, tag: state.tag, branch, host: state.host ?? null, report: state.report ?? null,
    priorityTask: state.priorityTask ?? null, recovery: state.recovery ?? null, stalled: state.stalled ?? {},
    specRepairs: state.specRepairs ?? {}, specRejected: state.specRejected ?? {}, gateRepair: state.gate?.repair ?? null,
    scope: state.scope ?? null, ...(state.request ? { request: state.request } : {}), requiredVerificationTiers: Boolean(state.requiredVerificationTiers),
    ...leftChoices(state), ...(state.checkGates ? { checkGates: state.checkGates } : {}), ...(state.taskParts ? { taskParts: state.taskParts } : {}),
    ...(cutUnitOf(state) ? { openUnit: cutUnitOf(state) } : {}), ...(state.cutClose ? { cutClose: state.cutClose } : {}) }
}

// { <ref>: <sha> } of the session's snapshots on this device, without the ones that hold a secret.
const localUnits = async (root, tag) => Object.fromEntries((await git(root, ['for-each-ref', '--format=%(refname) %(objectname)', unitRefs(tag)]))
  .split('\n').filter(Boolean).map((line) => line.split(' ')).filter(([ref]) => !leakRef(ref)))
// { <ref>: <sha> } of the session's copy on the remote: its snapshots and its record.
async function listRemote(context, tag) {
  const listed = await runRemote(context, ['ls-remote', context.remote, `${unitRefs(tag)}*`, recordRef(tag)])
  return Object.fromEntries(listed.split('\n').filter(Boolean).map((line) => line.split('\t').reverse()))
}
const recordText = (record) => `${JSON.stringify(record, null, 2)}\n`
async function recordTree(root, record) {
  const blob = String(await gitInput(root, ['hash-object', '-w', '--stdin'], recordText(record))).trim()
  return String(await gitInput(root, ['mktree'], `100644 blob ${blob}\t${FILE}\n`)).trim()
}
// A record never names a snapshot that is not there: has(snapshot) → whether it is.
export function withSnapshots(record, has) {
  const missing = ['recovery', 'cutClose'].filter((key) => record[key]?.snapshot && !has(record[key].snapshot))
  return missing.length ? { ...record, ...Object.fromEntries(missing.map((key) => [key, { ...record[key], snapshot: undefined }])) } : record
}
const withKept = (record, kept) => withSnapshots(record, ({ ref }) => kept[ref])

// Pushes the snapshots the remote lacks, deletes the ones this device dropped (their task is done) and
// replaces the record. last: this function's previous result in the same run — with nothing changed since,
// no network call is made. A snapshot is checked for secret values before it first leaves.
// Returns { pushed: true, remote, state, tree, refs } or { pushed: false, reason, ... }; never throws.
export async function publishLoopCopy(context, { tag, record, last = null }) {
  const { root, remote } = context
  if (!remote) return { pushed: false, reason: 'no-remote' }
  if (!context.branches.sessionPush) return { pushed: false, reason: 'push-disabled', remote }
  const name = recordRef(tag)
  let attempted = last?.attempted ?? null
  try {
    const seen = await commitOf(root, name), local = await localUnits(root, tag)
    if (last?.pushed && last.state === seen) {
      const kept = Object.fromEntries(Object.entries(local).filter(([ref]) => !last.withheld?.includes(ref)))
      if (same(kept, last.refs) && await recordTree(root, withKept(record, kept)) === last.tree) return last
    }
    const theirs = await listRemote(context, tag)
    // Not the record this device last saw or sent: another device went on with the session. One that is
    // gone (a device swept the finished session) leaves the name free.
    if (theirs[name] && theirs[name] !== seen && theirs[name] !== attempted) return { pushed: false, reason: 'remote-ahead', remote, ref: name, next: `vibe loop --tag ${tag}` }
    const secrets = await heldSecrets(root), kept = {}, withheld = []
    // A snapshot brings every commit under it along: all of them the remote lacks are read, not only its own.
    for (const [ref, sha] of Object.entries(local)) {
      if (theirs[ref] !== sha && (await leakedCommits(root, null, sha, secrets, { remote })).length) withheld.push(ref)
      else kept[ref] = sha
    }
    const body = withKept(record, kept)
    if (await refuseSecrets(root, recordText(body), 'record').then(() => false, () => true)) return { pushed: false, reason: 'secret-leak', remote, ref: name }
    const tree = await recordTree(root, body)
    const pushes = Object.entries(kept).filter(([ref, sha]) => theirs[ref] !== sha).map(([ref, sha]) => `${sha}:${ref}`)
    pushes.push(...Object.keys(theirs).filter((ref) => ref !== name && !kept[ref]).map((ref) => `:${ref}`))
    let state = theirs[name] ?? null
    if (!state || (await git(root, ['rev-parse', `${state}^{tree}`])).trim() !== tree) {
      state = (await git(root, ['commit-tree', tree, '-m', `loop ${tag}: session record`])).trim()
      pushes.push(`${state}:${name}`)
    }
    attempted = state
    if (pushes.length) await runRemote(context, ['push', '--quiet', '--no-follow-tags', '--atomic', `--force-with-lease=${name}:${theirs[name] ?? ''}`, remote, ...pushes])
    await git(root, ['update-ref', name, state])
    return { pushed: true, remote, state, tree, refs: kept, ...(withheld.length ? { withheld } : {}) }
  } catch (error) { return { pushed: false, reason: 'push-failed', remote, error: reason(error), ...(attempted ? { attempted } : {}) } }
}

// A loop session's whole work copy as one receipt: the branch's (publishSessionBranch's result), with what
// became of the snapshots and the record beside it as `record` — sent only once the branch is there, with the
// parts of its tasks as that branch holds them.
// Returns { receipt, copy }: copy is publishLoopCopy's result, the caller's next `last`.
export async function withRecord(context, branch, { tag, record, last = null, publish = publishLoopCopy }) {
  if (!branch.pushed) return { receipt: branch, copy: last }
  const send = async () => publish(context, { tag, record: record.taskParts ? { ...record, taskParts: await settledParts(context.root, record.taskParts, branch.head ?? 'HEAD') } : record, last })
  const copy = await send().catch((error) => ({ pushed: false, reason: 'push-failed', error: error.message }))
  const said = copy.pushed ? { pushed: true, ref: recordRef(tag), snapshots: Object.keys(copy.refs ?? {}).length, ...(copy.withheld ? { withheld: copy.withheld } : {}) }
    : { pushed: false, reason: copy.reason, ...(copy.error ? { error: copy.error } : {}), ...(copy.next ? { next: copy.next } : {}) }
  return { receipt: { ...branch, record: said }, copy }
}

// The copy another device left on the remote, when it is not the one this device last saw: its record,
// the tip of the work branch the record names (under refs/remotes) and its snapshots, fetched under their
// own names. null when the remote has none, nothing new, or copies are off; record null when this version
// cannot read it. The caller merges the tip, saves the record as its own and then calls sawCopy; until then
// the next start finds the same copy again.
export async function fetchLoopCopy(context, tag) {
  const { root, remote } = context
  if (!remote || !context.branches.sessionPush) return null
  const name = recordRef(tag), theirs = await listRemote(context, tag), state = theirs[name]
  if (!state || state === await commitOf(root, name)) return null
  const units = Object.keys(theirs).filter((ref) => ref !== name)
  await runRemote(context, ['fetch', '--quiet', '--no-tags', remote, name, ...units.map((ref) => `${ref}:${ref}`)])
  const record = await git(root, ['show', `${state}:${FILE}`]).then(JSON.parse).catch(() => null)
  if (record?.schemaVersion !== 1 || record.tag !== tag || typeof record.branch !== 'string') return { remote, state, record: null }
  const tracking = `refs/remotes/${remote}/${record.branch}`
  const tip = await runRemote(context, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${record.branch}:${tracking}`]).then(() => commitOf(root, tracking), () => null)
  return { remote, state, record, tip, snapshots: units.length }
}
export const sawCopy = (context, tag, state) => git(context.root, ['update-ref', recordRef(tag), state])

// The tags this device holds a seen record for, and the work branch such a record names.
export const recordedTags = async (root) => (await git(root, ['for-each-ref', '--format=%(refname)', 'refs/gusta/loops/'])).split('\n').filter(Boolean).map((ref) => ref.slice('refs/gusta/loops/'.length))
export const recordedBranch = async (root, tag) => git(root, ['show', `${recordRef(tag)}:${FILE}`]).then((text) => JSON.parse(text).branch ?? null, () => null)

// When a session's checkout and branch are gone its copy goes too. Here: the snapshots (never a -leak
// one, the owner's evidence; nor one keep(ref) names) and the seen record. On the remote: the same, only
// over the record this device last saw — a copy another device went on with stays. While a snapshot is
// kept, or the remote could not be reached, the record stays so that a later sweep finds the tag again.
// Returns { pruned: [<ref>], kept: [{ ref, reason }] }.
export async function dropLoopCopy(context, tag, { keep = () => false } = {}) {
  const { root, remote } = context, name = recordRef(tag), pruned = [], kept = []
  const seen = await commitOf(root, name), local = Object.keys(await localUnits(root, tag)), held = local.filter(keep)
  for (const ref of held) kept.push({ ref, reason: '열린 결정함 줄이 이 스냅샷을 가리킵니다.' })
  let later = held.length > 0
  if (remote) {
    try {
      const theirs = await listRemote(context, tag), gone = Object.keys(theirs).filter((ref) => !held.includes(ref) && (ref !== name || !held.length))
      if (theirs[name] && theirs[name] !== seen) kept.push({ ref: `${remote}/${name}`, reason: '다른 기기가 이어 간 세션의 사본입니다.' })
      else if (gone.length) {
        await runRemote(context, ['push', '--quiet', '--atomic', ...(theirs[name] ? [`--force-with-lease=${name}:${theirs[name]}`] : []), remote, ...gone.map((ref) => `:${ref}`)])
        pruned.push(...gone.map((ref) => `${remote}/${ref}`))
      }
    } catch (error) { later = true; kept.push({ ref: `${remote}/${name}`, reason: reason(error) }) }
  }
  for (const ref of local.filter((entry) => !held.includes(entry))) { await git(root, ['update-ref', '-d', ref]); pruned.push(ref) }
  if (seen && !later) await git(root, ['update-ref', '-d', name])
  return { pruned, kept }
}
