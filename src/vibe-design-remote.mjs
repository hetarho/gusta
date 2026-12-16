import { rm } from 'node:fs/promises'
import path from 'node:path'
import { git } from './workspace.mjs'
import { runRemote } from './session-publish.mjs'
import { workingTree } from './check-cache.mjs'
import { heldSecrets, leakedCommits, leakedFiles, refuseSecrets } from './secret-guard.mjs'
import { hostName } from './vibe-coord.mjs'
import { SkillPackageError } from './errors.mjs'

// The remote copy of an open design: what another device needs to go on from where this one stopped.
// One ref, refs/gusta/design/<tag>, holds a snapshot commit: its tree is the working tree (tracked and
// untracked, never ignored files), its parents the snapshot before and the commit the edits sit on, its
// message the design record. It is not a branch, so a save at every round starts no branch CI, and no
// commit lands on a code branch before the design ends. A push only fast-forwards: a remote another
// device moved is never overwritten. What only this device can use (dev server, installs) stays here.
const MARK = 'gusta-design: '
const SAME = ['tag', 'scope', 'since', 'branch', 'head', 'ended']
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const reason = (error) => String(error.stderr || error.message).trim().slice(-400)
const has = async (root, ref) => Boolean((await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim())
const ancestor = async (root, older, newer) => (await git(root, ['merge-base', '--is-ancestor', older, newer], [1])) !== null
export const designRef = (tag) => `refs/gusta/design/${tag}`
const tracking = (remote, tag) => `refs/gusta/remotes/${remote}/design/${tag}`
export const copies = (context) => Boolean(context.remote && context.branches.sessionPush)

// { commit, tree, email, record } of a snapshot ref, or null (no ref, or not a design snapshot).
async function read(root, ref) {
  if (!(await has(root, ref))) return null
  const [commit, tree, email, body] = (await git(root, ['log', '-1', '--format=%H%x00%T%x00%ae%x00%B', ref, '--'])).split('\0')
  const line = body.split('\n').findLast((entry) => entry.startsWith(MARK))
  try { return { commit, tree, email, record: JSON.parse(line.slice(MARK.length)) } } catch { return null }
}
export const localDesign = (root, tag) => read(root, designRef(tag))

// tag → snapshot of every design the remote holds. Throws when the remote does not answer.
export async function fetchDesigns(context) {
  const { root, remote } = context, home = tracking(remote, '')
  await runRemote(context, ['fetch', '--quiet', '--no-tags', '--prune', remote, `+${designRef('*')}:${tracking(remote, '*')}`])
  const found = new Map()
  for (const ref of (await git(root, ['for-each-ref', '--format=%(refname)', home])).split('\n').filter(Boolean)) {
    const entry = await read(root, ref)
    if (entry) found.set(ref.slice(home.length), entry)
  }
  return found
}

// An end the remote never heard of (it was unreachable then) is told now.
export async function flushEnded(context) {
  const { root, remote } = context
  for (const ref of (await git(root, ['for-each-ref', '--format=%(refname)', designRef('')])).split('\n').filter(Boolean)) {
    const entry = await read(root, ref)
    if (!entry?.record.ended) continue
    if (await runRemote(context, ['push', '--quiet', '--no-follow-tags', remote, `${entry.commit}:${ref}`]).then(() => true, () => false)) await git(root, ['update-ref', '-d', ref])
  }
}

// Open designs of this person the remote holds and this clone does not: another device's. An ended
// design keeps its last snapshot for a week (the edits may not be committed anywhere yet), then goes.
export async function designsElsewhere(context, designs) {
  const { root, remote } = context, mine = (await git(root, ['config', 'user.email'], [1]))?.trim(), open = []
  for (const [tag, entry] of designs) {
    if (entry.record.ended) {
      if (Date.now() - Date.parse(entry.record.at) > WEEK_MS) await runRemote(context, ['push', '--quiet', `--force-with-lease=${designRef(tag)}:${entry.commit}`, remote, `:${designRef(tag)}`]).catch(() => {})
    } else if (entry.email === mine && !(await has(root, designRef(tag)))) open.push(entry.record)
  }
  return open
}

export function refuseMoved(tag, theirs) {
  const who = `${theirs.record.host}, ${theirs.record.at}`
  if (theirs.record.ended) fail(`이 디자인은 다른 기기에서 끝났습니다(${who}). 이 checkout에 남은 디자인 편집을 치우고 vibe design end를 실행하세요.`)
  fail(`다른 기기가 이 디자인을 이어 갔습니다(${who}). vibe design start --tag ${tag}로 받아서 이어 가세요.`)
}

// Snapshots the working tree and pushes it. Returns { commit, changed, published }: published is
// { pushed: true, remote, ref } or { pushed: false, reason, ... }; { pushed: false, moved } when the remote
// holds a snapshot this one does not continue (the local ref then stays where it was).
// ended: the design's last snapshot — it stops being an open design everywhere.
export async function publishDesign(context, design, { ended = false } = {}) {
  const { root, remote } = context, ref = designRef(design.tag)
  const secrets = await heldSecrets(root), leaked = await leakedFiles(root, secrets)
  // A snapshot carries uncommitted files off this device: none of them may hold a toolkit secret's value.
  if (leaked.length && !ended) fail('커밋하지 않은 파일에 secret 값이 있어 디자인을 저장하지 않았습니다 — 그 값을 파일에서 지우세요.', leaked.map(({ file, ids }) => `${file} (secret ${ids.join(', ')})`))
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim(), previous = await read(root, ref)
  const tree = leaked.length ? previous?.tree ?? (await git(root, ['rev-parse', `${head}^{tree}`])).trim() : await workingTree(root)
  const record = { schemaVersion: 1, tag: design.tag, scope: design.scope, since: design.since, branch: context.branch ?? null, head, host: hostName(), at: new Date().toISOString(), ...(ended ? { ended: true } : {}) }
  const changed = !(previous && previous.tree === tree && SAME.every((key) => previous.record[key] === record[key]))
  let commit = previous?.commit
  if (changed) {
    const message = `design ${design.tag}: ${design.scope}\n\n${MARK}${JSON.stringify(record)}\n`
    await refuseSecrets(root, message, '디자인 기록')
    const parents = [...(previous ? [previous.commit] : []), ...(previous && await ancestor(root, head, previous.commit) ? [] : [head])]
    commit = (await git(root, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message])).trim()
  }
  let published
  if (!remote) published = { pushed: false, reason: 'no-remote' }
  else if (!context.branches.sessionPush) published = { pushed: false, reason: 'push-disabled', remote }
  else if ((await leakedCommits(root, null, head, secrets, { remote })).length) published = { pushed: false, reason: 'secret-leak', remote }
  else {
    try {
      await runRemote(context, ['push', '--quiet', '--no-follow-tags', remote, `${commit}:${ref}`])
      published = { pushed: true, remote, ref }
    } catch (error) {
      const theirs = /rejected|non-fast-forward|fetch first|stale info/i.test(error.stderr ?? '') ? (await fetchDesigns(context).catch(() => new Map())).get(design.tag) : null
      if (theirs && !(await ancestor(root, theirs.commit, commit))) return { commit, changed, published: { pushed: false, moved: theirs } }
      published = { pushed: false, reason: 'push-failed', remote, error: reason(error) }
    }
  }
  await git(root, ['update-ref', ref, commit])
  return { commit, changed, published }
}

// Puts a snapshot into this checkout: the design's branch at the commit its edits sit on, the edits
// uncommitted in the working tree. base: the tree the working files equal now (default: that commit's),
// so a file the snapshot dropped goes too.
export async function restoreDesign(context, theirs, { protectedBranches = [], base = null } = {}) {
  const { root, remote } = context, { record, commit } = theirs
  const branch = record.branch && !protectedBranches.includes(record.branch) ? record.branch : `design/${record.tag}`
  const tip = context.branch === branch ? 'HEAD' : await has(root, `refs/heads/${branch}`) ? `refs/heads/${branch}` : null
  if (tip && !(await ancestor(root, tip, record.head))) fail(`이 clone의 ${branch} 브랜치가 디자인이 놓인 커밋(${record.head.slice(0, 12)})과 갈라져 있어 받지 못했습니다. 그 브랜치를 정리한 뒤 다시 실행하세요.`)
  try {
    if (context.branch !== branch) await git(root, ['switch', '--quiet', ...(tip ? [branch] : ['-c', branch, record.head])])
    await git(root, ['merge', '--ff-only', '--quiet', record.head])
    await git(root, ['restore', `--source=${commit}`, '--worktree', '--', ':/'])
  } catch (error) { fail('원격 디자인을 이 checkout에 받지 못했습니다.', [reason(error)]) }
  const names = async (...args) => (await git(root, ['diff', '--name-only', '--no-renames', '-z', ...args])).split('\0').filter(Boolean)
  for (const file of await names('--diff-filter=D', base ?? record.head, commit)) await rm(path.join(root, file), { force: true })
  await git(root, ['update-ref', designRef(record.tag), commit])
  return { remote, commit, branch, head: record.head, host: record.host, at: record.at, files: (await names(record.head, commit)).length }
}

// A design open here whose remote copy another device moved on: this checkout follows when it holds
// nothing the remote lacks (its files are its last save, which the remote continues, or it is clean), and
// is refused otherwise — two sets of edits are never merged silently.
// Returns what was restored, or null when this device is not behind.
export async function followDesign(context, design, options = {}) {
  const { root } = context
  const theirs = (await fetchDesigns(context)).get(design.tag), mine = await localDesign(root, design.tag)
  if (!theirs) {
    if (design.published) fail('이 디자인의 원격 사본이 없습니다 — 다른 기기에서 끝낸 디자인입니다. 이 checkout에 남은 디자인 편집을 치우고 vibe design end를 실행하세요.')
    return null
  }
  if (mine && await ancestor(root, theirs.commit, mine.commit)) return null
  if (theirs.record.ended) refuseMoved(design.tag, theirs)
  const tree = await workingTree(root), clean = tree === (await git(root, ['rev-parse', 'HEAD^{tree}'])).trim()
  const saved = Boolean(mine) && tree === mine.tree && await ancestor(root, mine.commit, theirs.commit)
  if (!clean && !saved) {
    const differs = (await git(root, ['diff', '--name-only', '--no-renames', theirs.commit, tree])).split('\n').filter(Boolean)
    fail(`이 checkout에는 원격에 없는 디자인 편집이 있고 원격 디자인은 다른 기기(${theirs.record.host}, ${theirs.record.at})가 이어 갔습니다 — 두 편집을 자동으로 합치지 않습니다. 이 checkout의 편집을 따로 보관하고 버린 뒤(git status가 깨끗해야 합니다) 다시 실행하세요. 원격과 다른 파일:`, differs.slice(0, 50))
  }
  return restoreDesign(context, theirs, { ...options, base: clean ? null : mine.tree })
}
