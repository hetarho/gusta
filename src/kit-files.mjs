// GUSTA's own files in a project: what a commit holds of them, and their way from the land branch to a work folder (WEB-46).
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { LOCK_FILE, skillRoots } from './constants.mjs'
import { readLock } from './installer.mjs'
import { gitAt } from './project-git.mjs'
import { SEMVER } from './spec-format.mjs'
import { gitOperation } from './workspace.mjs'

const DETAIL_CHARS = 300
// The line of Git that says what is wrong, without a sign-in that an address carries.
export function oneLine(error) {
  const lines = String(error.stderr || error.message).trim().split('\n')
  const line = lines.find(text => /^(?:fatal|error|\s*!)/.test(text)) ?? lines.find(text => !text.startsWith('Command failed')) ?? lines[0]
  return line.trim().replace(/\/\/[^/@\s]+@/g, '//').slice(0, DETAIL_CHARS)
}
// For Git's --pathspec-from-file. A name is never a pattern.
export const FROM_FILE = ['--pathspec-from-file=-', '--pathspec-file-nul']
export const pathspecs = names => names.map(name => `:(top,literal)${name}\0`).join('')

// What the files hold now, and the function that puts it back.
export async function keepFiles(root, names) {
  const kept = await Promise.all(names.map(async name => {
    const file = path.join(root, name)
    try { return { file, mode: (await lstat(file)).mode, bytes: await readFile(file) } } catch (error) {
      if (error.code === 'ENOENT') return { file, bytes: null }
      throw error
    }
  }))
  return async () => {
    for (const { file, mode, bytes } of kept) {
      if (bytes) {
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, bytes)
        await chmod(file, mode)
        continue
      }
      await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error })
      // The folders the install made for it. One that holds something else stays.
      for (let folder = path.dirname(file); folder !== root; folder = path.dirname(folder)) {
        if (!await rmdir(folder).then(() => true, error => error.code === 'ENOENT')) break
      }
    }
  }
}

// Everything under here is where GUSTA's own files can be.
export const OWN_TOPS = [LOCK_FILE, ...new Set(skillRoots().map(folder => folder.split('/')[0]))]
export async function entriesOf(git, commit) {
  const listed = await git(['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', commit, '--', ...OWN_TOPS])
  return new Map(listed.split('\0').filter(Boolean).map(row => {
    const tab = row.indexOf('\t'), [mode, , oid] = row.slice(0, tab).split(' ')
    return [row.slice(tab + 1), { mode, oid }]
  }))
}

// A path that is not there has one name, whatever the repository's hash is.
const idOf = entry => entry && entry.mode !== '000000' ? `${entry.mode} ${entry.oid}` : 'none'

// The lock of a commit, read as readLock reads one in a folder.
async function lockAt(git, commit) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-lock-'))
  try {
    await writeFile(path.join(scratch, LOCK_FILE), await git(['show', `${commit}:${LOCK_FILE}`]))
    return await readLock(scratch)
  } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}) }
}

// The trailer that marks a commit of takeFiles. It names the commit of the land branch that the files came from.
const TAKEN_FROM = 'GUSTA-Land'

// GUSTA's files as the takes on this branch left them: each path with what the newest take had there from the land branch.
// A commit with the same content but without the mark is the workspace's own. So is what an amended take has otherwise,
// also a file that it no longer changes. That is why the paths come from the locks and not from what the commit changed.
// A take from before the last merge of the land branch (`base`) counts no more.
async function takenSince(git, base, land) {
  const marked = await git(['log', '--date-order', '--no-merges', `--format=%H %(trailers:key=${TAKEN_FROM},valueonly,separator=%x20)`, `${base}..HEAD`])
  const takes = marked.split('\n').map(line => line.split(' ')).filter(([, from]) => from), took = new Map()
  if (!takes.length) return took
  const landed = new Set((await git(['rev-list', `${base}..${land}`])).split('\n'))
  for (const [commit, from] of takes) {
    if (!landed.has(from)) continue
    const source = await entriesOf(git, from), before = await entriesOf(git, `${commit}^`)
    const names = [LOCK_FILE]
    if (source.has(LOCK_FILE)) names.push(...Object.keys((await lockAt(git, from)).files))
    if (before.has(LOCK_FILE)) names.push(...Object.keys((await lockAt(git, `${commit}^`)).files))
    for (const name of names) if (!took.has(name)) took.set(name, idOf(source.get(name)))
  }
  return took
}

// Commits GUSTA's own files as the commit `land` has them on the branch a workspace is on, and nothing else of it
// (WEB-46). It answers {commit}, {refused: 'changed', files} for files the workspace changed itself,
// {refused: 'failed', detail} with the folder as before, or false when there is nothing to take. It never throws.
export async function takeFiles(folder, land) {
  const git = gitAt(folder), tops = ['--', ...OWN_TOPS]
  try {
    const theirs = await entriesOf(git, land)
    if (!theirs.has(LOCK_FILE)) return false
    const landLock = await lockAt(git, land), { files } = await readLock(folder)
    if (!SEMVER.test(landLock.packageVersion ?? '')) return false
    const own = [...new Set([LOCK_FILE, ...Object.keys(landLock.files), ...Object.keys(files)])]
    // Either one, or a folder above it.
    const touches = name => own.some(file => `${file}/`.startsWith(`${name.replace(/\/$/, '')}/`) || name.startsWith(`${file}/`))

    const head = await entriesOf(git, 'HEAD'), base = await git(['merge-base', land, 'HEAD'])
    const took = await takenSince(git, base, land)
    const differing = (await git(['--literal-pathspecs', 'diff', '--name-only', '-z', '--no-renames', base, 'HEAD', ...tops])).split('\0').filter(Boolean)
    // What a take left is no change of the workspace, and anything else at its paths is one.
    const committed = [...new Set([...differing, ...took.keys()])].filter(name => took.get(name) !== idOf(head.get(name)))
    // Ignored files too: a checkout would write over them. Only where GUSTA's files can be, since the rest of a tool's
    // folder can hold much that is ignored. A top that is no folder stands in the way itself.
    const odd = await Promise.all(OWN_TOPS.map(name => lstat(path.join(folder, name)).then(stats => stats.isDirectory() ? null : name, () => null)))
    const where = [...new Set([LOCK_FILE, ...skillRoots(), ...odd.filter(Boolean)])]
    const status = await git(['--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored', '--no-renames', '--', ...where])
    const changed = [...new Set([...committed, ...status.split('\0').filter(Boolean).map(row => row.slice(3))].filter(touches))]
    if (changed.length) return { refused: 'changed', files: changed }

    const rows = own.filter(name => idOf(head.get(name)) !== idOf(theirs.get(name)))
    if (!rows.length) return false
    if (await gitOperation(folder)) return { refused: 'failed', detail: 'A merge, rebase, cherry-pick or revert is not finished there.' }
    const restore = await keepFiles(folder, rows)
    const taken = rows.filter(name => theirs.has(name)), gone = rows.filter(name => !theirs.has(name))
    try {
      if (gone.length) await git(['rm', '--quiet', ...FROM_FILE], pathspecs(gone))
      if (taken.length) await git(['checkout', '--quiet', land, ...FROM_FILE], pathspecs(taken))
      await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '--only', '-m', `Update GUSTA to ${landLock.packageVersion}`,
        '-m', `${TAKEN_FROM}: ${land}`, ...FROM_FILE], pathspecs(rows))
    } catch (error) {
      await git(['reset', '--quiet', ...FROM_FILE], pathspecs(rows)).finally(restore)
      throw error
    }
    return { commit: await git(['rev-parse', '--verify', 'HEAD']) }
  } catch (error) {
    return { refused: 'failed', detail: oneLine(error) }
  }
}
