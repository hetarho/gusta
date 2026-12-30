import { git } from './workspace.mjs'

// What the units of a loop task committed, as ranges { base, head } in order (ARCH-55): the review of the task
// reads all of them and nothing of others.

const SHA = /^[0-9a-f]{40,64}$/
const lines = (text) => (text ?? '').split('\n').filter(Boolean)
const contains = async (root, tip, commit) => await git(root, ['merge-base', '--is-ancestor', commit, tip], [1, 128]) !== null

// The parts a run record holds: Map of task → { parts, decided }. decided: a unit filed an inbox decision.
export function savedParts(record) {
  return new Map(Object.entries(record ?? {}).filter(([id, entry]) => /^T\d+$/.test(id) && Array.isArray(entry?.parts))
    .map(([id, entry]) => [id, { parts: entry.parts.filter((part) => SHA.test(part?.base) && SHA.test(part?.head)).map(({ base, head }) => ({ base, head })), decided: Boolean(entry.decided) }]))
}

// Two parts are one only when the first ends where the second starts.
export function joinParts(parts) {
  const joined = []
  for (const { base, head } of parts) {
    if (joined.at(-1)?.head === base) joined.at(-1).head = head
    else joined.push({ base, head })
  }
  return joined
}

// The refs that hold the work of others: the project's shared branches, never the branch the unit works on.
async function sharedRefs({ root, branches, remote, branch }) {
  const names = [...new Set([branches.land, branches.integration, branches.plan, branches.deploy])].filter((name) => name && name !== branch)
  if (!names.length) return []
  return lines(await git(root, ['for-each-ref', '--format=%(refname)', ...names.flatMap((name) => [`refs/heads/${name}`, ...(remote ? [`refs/remotes/${remote}/${name}`] : [])])]))
}

// What a unit that started at `from` committed up to `to`. The branch's own line is followed: a merge of others
// and commits taken by a fast-forward end one part, and the next starts after them. A merge of a branch the unit
// made from its own work stays inside. Read right after the unit, before its work reaches a shared branch.
export async function unitParts(context, from, to) {
  const { root } = context
  if (from === to) return []
  // The unit rewrote commits from before it: its work starts where the two histories part.
  const start = await contains(root, to, from) ? from : (await git(root, ['merge-base', from, to], [1, 128]))?.trim()
  if (!start) return []
  const line = lines(await git(root, ['rev-list', '--first-parent', '--reverse', '--parents', `${start}..${to}`])).map((row) => row.split(' '))
  const shared = await sharedRefs(context)
  const own = new Set(lines(await git(root, ['rev-list', to, `^${start}`, ...shared.map((ref) => `^${ref}`)])))
  const foreign = async ([commit, first, ...sides]) => {
    if (!own.has(commit)) return true
    for (const side of sides) {
      if (!await contains(root, side, start)) return true
      if (lines(await git(root, ['rev-list', side, `^${first}`])).some((entry) => !own.has(entry))) return true
    }
    return false
  }
  const parts = []
  let base = start, head = start
  for (const row of line) {
    if (await foreign(row)) {
      if (base !== head) parts.push({ base, head })
      base = row[0]
    }
    head = row[0]
  }
  if (base !== head) parts.push({ base, head })
  return parts
}

// Which parts the branch at `tip` still holds. lost: those that a rewritten branch dropped.
export async function heldParts(root, parts, tip) {
  const held = [], lost = []
  for (const part of parts) (await contains(root, tip, part.head) && await contains(root, tip, part.base) ? held : lost).push(part)
  return { held, lost }
}

// The files outside spec/ that the parts changed, with the sum of their lines: [{ file, lines }].
export async function partFiles(root, parts) {
  const files = new Map()
  for (const { base, head } of parts) {
    for (const row of lines(await git(root, ['-c', 'core.quotePath=false', 'diff', '--numstat', base, head, '--', '.', ':(exclude)spec/']))) {
      const [added, deleted, ...name] = row.split('\t'), file = name.join('\t')
      files.set(file, (files.get(file) ?? 0) + (Number(added) || 0) + (Number(deleted) || 0))
    }
  }
  return [...files].map(([file, count]) => ({ file, lines: count }))
}

export const partsText = (parts) => parts.map(({ base, head }) => `${base.slice(0, 12)}..${head.slice(0, 12)}`).join(', ')
