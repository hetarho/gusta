// One reading of whether a branch's work is in the land branch, and of whether a worktree is clean.
// `git(cwd, args)` is the caller's runner: it resolves with stdout and rejects when Git fails, with
// the exit status as `code` when it knows it. Nothing here fetches or touches a worktree.

const UNKNOWN = Object.freeze({ state: 'unknown', empty: false, commits: 0 })
// What the closing of a run can commit to its branch after the branch's work landed.
const isRecord = name => name === 'spec/STATE.md' || name.startsWith('spec/reports/')

// { state, empty, commits }: `commits` counts what `branch` holds beyond `land`, `empty` is none.
// landed: land holds every commit, or the same changes after a rebase (patch for patch) or a squash
// (merging the branch into land changes nothing). A Git failure is `unknown`, never landed.
// `recordsOnly: true` stands on an `ahead` answer when merging would change records alone (reports, STATE).
export async function landedState({ cwd, branch, land, git }) {
  if (!branch || !land) return UNKNOWN
  const run = async args => String(await git(cwd, args)).trim()
  const commit = name => run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  try {
    const [tip, base] = await Promise.all([commit(branch), commit(land)])
    const commits = Number(await run(['rev-list', '--count', `${base}..${tip}`]))
    if (!tip || !base || !Number.isInteger(commits)) return UNKNOWN
    if (commits === 0) return { state: 'landed', empty: true, commits }
    const answer = state => ({ state, empty: false, commits })
    // `git cherry` leaves merge commits out: an empty answer proves nothing, and a merge on the branch
    // can hold a change of its own (a conflict resolution), which only the merged tree below shows.
    const merges = Number(await run(['rev-list', '--count', '--merges', `${base}..${tip}`]))
    if (!Number.isInteger(merges)) return UNKNOWN
    if (merges === 0) {
      const patches = (await run(['cherry', base, tip])).split('\n').filter(Boolean)
      if (patches.length && patches.every(line => line.startsWith('-'))) return answer('landed')
    }
    // A conflict exits 1 and still prints the tree, then the conflicted paths.
    const merged = await run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', base, tip]).then(
      output => ({ output, clean: true }),
      error => {
        if (error?.code === 1) return { output: String(error.stdout ?? ''), clean: false }
        throw error
      })
    const [tree, ...conflicted] = merged.output.split('\0')
    if (!/^[0-9a-f]{40,64}$/.test(tree)) return answer('ahead')
    if (merged.clean && tree === await run(['rev-parse', '--verify', `${base}^{tree}`])) return answer('landed')
    const paths = conflicted.filter(Boolean)
    if (!merged.clean && !paths.length) return answer('ahead')
    // The tree alone can miss a conflicted file (a binary one, one deleted on one side), so both lists count.
    // No rename detection: a file moved into reports/ would show under its new name alone.
    const differing = await git(cwd, ['diff', '--no-renames', '--no-relative', '--ignore-submodules=none', '--name-only', '-z', base, tree]).catch(() => null)
    if (differing === null) return answer('ahead')
    const names = [...String(differing).split('\0').filter(Boolean), ...paths]
    return names.length && names.every(isRecord) ? { ...answer('ahead'), recordsOnly: true } : answer('ahead')
  } catch {
    return UNKNOWN
  }
}

// False for a changed tracked file, for an untracked one and when Git cannot say. Ignored files do not count.
export async function worktreeClean({ cwd, git }) {
  try {
    return String(await git(cwd, ['status', '--porcelain', '--untracked-files=all'])).trim() === ''
  } catch {
    return false
  }
}
