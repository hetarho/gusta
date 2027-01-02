import { git, gitInput } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { heldSecrets, leakedCommits, refuseSecrets } from './secret-guard.mjs'

// The remote copy of an A/B comparison: what another device needs to go on from where this one stopped.
// The variant branches (and the scaffold branch the comparison made) go up as they are. The record and the
// hub feedback go up as one parentless commit on ab/<slug>/record: it holds no project file, so it starts
// no code CI. What only this device can use (worktree paths, ports, server and hub processes, log paths)
// stays here.
const RECORD = 'record'
export const recordBranch = (slug) => `ab/${slug}/${RECORD}`
const heads = (slug) => `refs/heads/ab/${slug}/*`
const RUN = ['design', 'at', 'provider', 'model', 'outcome', 'summary', 'view', 'path', 'commit', 'changed', 'ms', 'usage', 'followUp', 'transfers']
const take = (value, keys) => Object.fromEntries(keys.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]))
const text = (value) => `${JSON.stringify(value, null, 2)}\n`
const reason = (error) => String(error.stderr || error.message).trim().slice(-400)

// The part of a record every device shares.
export function portable(record) {
  const run = (entry) => take(entry, RUN)
  return {
    ...take(record, ['schemaVersion', 'slug', 'base', 'origin', 'scaffold', 'createdAt', 'mode', 'context', 'shared', 'prep', 'route', 'difficulty', 'closed']),
    ...(record.scaffoldTree ? { scaffoldTree: { branch: record.scaffoldTree.branch } } : {}),
    ...(record.scaffoldRun ? { scaffoldRun: run(record.scaffoldRun) } : {}),
    variants: Object.fromEntries(Object.entries(record.variants).map(([name, variant]) => [name, {
      branch: variant.branch, ...take(variant, ['approach', 'exec', 'tip', 'finish']), runs: (variant.runs ?? []).map(run),
      ...(variant.bench ? { bench: take(variant.bench, ['at', 'repeat', 'processedInput', 'ms', 'completed', 'passed']) } : {}),
    }])),
  }
}

// { <branch>: <sha> } of the comparison's branches on the remote.
async function listRemote(context, slug) {
  const listed = await runRemote(context, ['ls-remote', '--heads', context.remote, heads(slug)])
  return Object.fromEntries(listed.split('\n').filter(Boolean).map((line) => { const [sha, ref] = line.split('\t'); return [ref.slice('refs/heads/'.length), sha] }))
}
// The remote's record commit, or null: also when the remote does not answer or copies are off.
export async function remoteRecord(context, slug) {
  if (!context.remote || !context.copy) return null
  return (await listRemote(context, slug).catch(() => ({})))[recordBranch(slug)] ?? null
}

async function recordTree(root, files) {
  const entries = []
  for (const [name, body] of Object.entries(files)) entries.push(`100644 blob ${String(await gitInput(root, ['hash-object', '-w', '--stdin'], body)).trim()}\t${name}`)
  return String(await gitInput(root, ['mktree'], `${entries.join('\n')}\n`)).trim()
}

// Pushes what the remote lacks: branches fast-forward only, the record only over the commit this device
// last saw there. A remote that moved on (another device published) is not overwritten: resume merges first.
// Returns { pushed: true, remote, state, tree, refs } or { pushed: false, reason, ... }; never throws.
export async function publishComparison(context, { slug, record, feedback, branches }) {
  const { root, remote } = context
  if (!remote) return { pushed: false, reason: 'no-remote' }
  if (!context.copy) return { pushed: false, reason: 'push-disabled', remote }
  const name = recordBranch(slug), retry = `vibe ab publish ${slug}`
  try {
    const theirs = await listRemote(context, slug), expected = record.published?.remote === remote ? record.published.state : null
    const ahead = (theirs[name] ?? null) === (expected ?? null) ? [] : [name]
    const secrets = await heldSecrets(root), pushes = [], tips = {}
    for (const branch of branches) {
      const tip = (await git(root, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).trim()
      tips[branch] = tip
      if (theirs[branch] === tip) continue
      if (theirs[branch] && (await git(root, ['merge-base', '--is-ancestor', theirs[branch], tip], [1, 128])) === null) { ahead.push(branch); continue }
      if ((await leakedCommits(root, null, tip, secrets, { remote })).length) return { pushed: false, reason: 'secret-leak', remote, ref: branch }
      pushes.push(`${tip}:refs/heads/${branch}`)
    }
    if (ahead.length) return { pushed: false, reason: 'remote-ahead', remote, refs: ahead, next: `vibe ab resume ${slug}` }
    const files = { 'record.json': text(portable(record)), 'feedback.json': text(feedback), 'tips.json': text(tips) }
    if (await refuseSecrets(root, Object.values(files).join('\n'), 'record').then(() => false, () => true)) return { pushed: false, reason: 'secret-leak', remote, ref: name }
    const tree = await recordTree(root, files)
    let state = theirs[name] ?? null
    if (!state || record.published?.tree !== tree) {
      state = (await git(root, ['commit-tree', tree, '-m', `ab ${slug}: comparison record`])).trim()
      pushes.push(`${state}:refs/heads/${name}`)
    }
    if (pushes.length) await runRemote(context, ['push', '--quiet', '--no-follow-tags', `--force-with-lease=refs/heads/${name}:${theirs[name] ?? ''}`, remote, ...pushes])
    return { pushed: true, remote, state, tree, refs: pushes.map((spec) => spec.slice(spec.indexOf(':') + 1 + 'refs/heads/'.length)) }
  } catch (error) { return { pushed: false, reason: 'push-failed', remote, error: reason(error), next: retry } }
}

// The remote's comparison, fetched into this clone's tracking refs: its record, feedback and branch tips.
// null when the remote has none (never published, or its closed record was removed: prune, or stop --remove after the end).
export async function fetchComparison(context, slug) {
  const { root, remote } = context, tracking = `refs/remotes/${remote}/ab/${slug}`
  await runRemote(context, ['fetch', '--quiet', '--no-tags', '--prune', remote, `+${heads(slug)}:${tracking}/*`])
  const state = (await git(root, ['rev-parse', '--verify', '--quiet', `${tracking}/${RECORD}^{commit}`], [1]))?.trim()
  if (!state) return null
  const read = async (file) => JSON.parse(await git(root, ['show', `${state}:${file}`]))
  const refs = (await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', `${tracking}/`])).split('\n').filter(Boolean).map((line) => line.split(' '))
  return { state, tree: (await git(root, ['rev-parse', `${state}^{tree}`])).trim(), record: await read('record.json'), feedback: await read('feedback.json'),
    tips: Object.fromEntries(refs.map(([sha, ref]) => [`ab/${slug}/${ref.slice(tracking.length + 1)}`, sha])) }
}

// When a comparison ends its remote copy goes too, the branches under the same rule as the local ones. A remote
// record this device has not seen is another device's newer work and stays. So does a branch that is not at the tip
// last published: the one this device last published or received, for a closed variant the one its closing saw
// published (closed.tips; without that, it stays). Such a branch is `kept` with the scaffold branch it may stand on,
// and the record is replaced by one of what is left: the kept variants stand, the others are closed, so another
// device resumes that work. Each deletion holds only while the remote is at the tip read here. A record of what is
// left that holds a secret value is refused as a publish is (secret-leak): the remote stays as it is. Returns what
// was removed, or null when this device never published. `closed` (keep, stop --remove after a recorded choice): the
// record is never removed, it is replaced by the closed one, and `state` names the commit that went up.
export async function dropRemote(context, slug, record, { branches, closed = false }) {
  const { root, remote } = context
  if (!remote || record.published?.remote !== remote) return null
  try {
    const theirs = await listRemote(context, slug), name = recordBranch(slug)
    if (theirs[name] && theirs[name] !== record.published.state) return { removed: [], reason: 'remote-ahead' }
    const known = await publishedTips(context, record)
    for (const tree of Object.values(record.variants ?? {})) if (tree.tip && record.closed?.tips?.[tree.branch]) known[tree.branch] = record.closed.tips[tree.branch]
    const others = Object.keys(theirs).filter((branch) => branch !== name)
    const moved = branches ? others.filter((branch) => theirs[branch] !== known[branch]) : []
    const kept = others.filter((branch) => moved.includes(branch) || (moved.length && branch === record.scaffoldTree?.branch))
    const removed = Object.keys(theirs).filter((branch) => branch === name ? !kept.length && !closed : branches && !kept.includes(branch))
    const pushes = removed.map((branch) => `:refs/heads/${branch}`)
    const stays = kept.length > 0 || (closed && Boolean(theirs[name]))
    const left = stays ? await remainder(root, slug, record, theirs, known, kept) : null
    if (stays && !left) return { removed: [], reason: 'secret-leak', ref: name }
    if (left) pushes.push(`${left}:refs/heads/${name}`)
    if (pushes.length) await runRemote(context, ['push', '--quiet', ...[...removed, ...(stays ? [name] : [])].map((branch) => `--force-with-lease=refs/heads/${branch}:${theirs[branch] ?? ''}`), remote, ...pushes])
    return { removed, ...(kept.length ? { kept } : {}), ...(left ? { state: left } : {}) }
  } catch (error) { return { removed: [], reason: 'push-failed', error: reason(error) } }
}

// The record commit of an ended comparison that left branches on the remote: a kept variant stands at the remote's
// tip, every other one is closed at the tip it was removed at (one without a known tip is left out). null when it
// holds a secret value: it carries runs this device may never have published.
async function remainder(root, slug, record, theirs, known, kept) {
  const left = portable(record)
  for (const [variant, entry] of Object.entries(left.variants)) {
    if (kept.includes(entry.branch)) delete entry.tip
    else entry.tip ??= theirs[entry.branch] ?? known[entry.branch]
    if (!kept.includes(entry.branch) && !entry.tip) delete left.variants[variant]
  }
  const feedback = await git(root, ['show', `${record.published.state}:feedback.json`]).then(JSON.parse).catch(() => ({ notes: {}, chosen: null }))
  const files = { 'record.json': text(left), 'feedback.json': text(feedback), 'tips.json': text(Object.fromEntries(kept.map((branch) => [branch, theirs[branch]]))) }
  if (await refuseSecrets(root, Object.values(files).join('\n'), 'record').then(() => false, () => true)) return null
  const tree = await recordTree(root, files)
  return (await git(root, ['commit-tree', tree, '-m', `ab ${slug}: comparison record`])).trim()
}

// { <branch>: <sha> } as this device last published or received them: the tips.json of the record commit it last saw.
export async function publishedTips(context, record) {
  if (!context.remote || record.published?.remote !== context.remote) return {}
  return git(context.root, ['show', `${record.published.state}:tips.json`]).then(JSON.parse).catch(() => ({}))
}

// Once the choice is recorded the variants not chosen leave the remote too. `tips` is { <branch>: <sha> } as last
// published (publishedTips, read before the record without them went up): a remote branch that moved since is
// someone's newer work and stays, whatever this device's own branch holds. Returns { removed }, or null when this
// device never published.
export async function dropRemoteBranches(context, record, tips) {
  const { remote } = context
  if (!remote || record.published?.remote !== remote) return null
  try {
    const theirs = await listRemote(context, record.slug)
    const removed = Object.keys(tips).filter((branch) => tips[branch] && theirs[branch] === tips[branch])
    if (removed.length) await runRemote(context, ['push', '--quiet', ...removed.map((branch) => `--force-with-lease=refs/heads/${branch}:${tips[branch]}`), remote, ...removed.map((branch) => `:refs/heads/${branch}`)])
    return { removed }
  } catch (error) { return { removed: [], reason: 'push-failed', error: reason(error) } }
}

const time = (entry) => Date.parse(entry?.at ?? '') || 0
const newer = (mine, theirs) => time(theirs) > time(mine) ? theirs : mine
// Both devices may have gone on since they last met. Runs are kept from both in time order; the approach
// follows the latest run; a measurement, a note and the choice are each the newer one.
export function mergeRecord(mine, theirs) {
  for (const [name, variant] of Object.entries(theirs.variants)) {
    const local = mine.variants[name]
    if (!local) continue
    const known = new Set(local.runs.map((run) => run.at))
    if (variant.approach !== undefined && time(variant.runs.at(-1)) >= time(local.runs.at(-1))) local.approach = variant.approach
    local.runs = [...local.runs, ...variant.runs.filter((run) => !known.has(run.at))].sort((first, second) => time(first) - time(second))
    for (const key of ['exec', 'bench', 'finish']) { const kept = newer(local[key], variant[key]); if (kept) local[key] = kept }
  }
  return mine
}
export function mergeFeedback(mine, theirs) {
  const notes = { ...mine.notes }
  for (const [name, note] of Object.entries(theirs.notes ?? {})) notes[name] = newer(notes[name], note)
  return { notes, chosen: newer(mine.chosen, theirs.chosen) ?? null }
}
