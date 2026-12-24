// The integration branch every session of a project starts from (SETTINGS `integration`, ARCH-27).
// The shared integration record lists the branches GUSTA created. It is written before the branch
// exists, so a branch of that name the record does not list is somebody's own and is never used.
import { git as runGit } from './workspace.mjs'
import { openIntegration } from './integration-gate.mjs'
import { integrationClash } from './settings.mjs'
import { mergeTree } from './git-merge.mjs'
import { commitTree } from './commit-tree.mjs'
import { heldSecrets, leakedCommits } from './secret-guard.mjs'
import { runRemote } from './session-publish.mjs'
import { SkillPackageError } from './errors.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const detail = (error) => String(error?.stderr || error?.message || error).trim().slice(-400)
const FETCH_ATTEMPTS = 3

// Where the branch lives. On the remote it is created and read there. In this clone it is a local
// branch and no call reaches the remote. Both: tip() → sha or null, land() → the commit to create
// it from or null, create(base) → creates it only while it is absent.
function remoteSide({ context, git, remoteGit, sha, name, land }) {
  const { root, remote } = context
  const tracking = (branch) => `refs/remotes/${remote}/${branch}`
  const fetched = async (branch) => {
    const ref = `refs/heads/${branch}`
    if (!(await remoteGit(['ls-remote', '--heads', remote, ref])).trim()) return null
    for (let attempt = 1; ; attempt++) {
      try { await remoteGit(['fetch', '--quiet', '--no-tags', remote, `+${ref}:${tracking(branch)}`]); break } catch (error) {
        // Another worktree of this clone is moving the same tracking ref.
        if (attempt === FETCH_ATTEMPTS || !/cannot lock ref/i.test(detail(error))) throw error
      }
    }
    return sha(tracking(branch))
  }
  return {
    tip: () => fetched(name),
    async land() {
      const published = await fetched(land)
      if (published) return published
      // The first branch pushed to an empty remote would become its default branch.
      const local = await sha(`refs/heads/${land}`)
      if (!local || !(await remoteGit(['ls-remote', '--heads', remote])).trim()) return null
      if ((await leakedCommits(root, null, local, await heldSecrets(root), { remote })).length) fail(`${land}의 커밋에 secret 값이 있어 통합 브랜치 ${name}를 원격에 만들지 않았습니다.`)
      return local
    },
    // The empty lease means "only if absent". It can never replace a commit.
    async create(base) {
      await remoteGit(['push', '--quiet', '--no-follow-tags', `--force-with-lease=refs/heads/${name}:`, remote, `${base}:refs/heads/${name}`])
      await git(root, ['update-ref', tracking(name), base])
    },
  }
}

const cloneSide = ({ context, git, sha, name, land }) => ({
  tip: () => sha(`refs/heads/${name}`),
  land: async () => await sha(`refs/heads/${land}`) ?? (context.remote ? sha(`refs/remotes/${context.remote}/${land}`) : null),
  create: (base) => git(context.root, ['update-ref', `refs/heads/${name}`, base, '0'.repeat(base.length)]),
})

// The integration branch of this project, created from land when there is none. context: vibeSession.
// null: the project has none (no land branch). { name, scope, tip, created } otherwise; tip is null
// with a reason when it could not be read or created now, for example while the remote is away.
// Throws for a name that is not GUSTA's to use.
export async function openIntegrationBranch(context, injected = {}) {
  const { branches, root } = context, { integration: name, land } = branches
  if (!name) return null
  const clash = integrationClash(branches)
  if (clash) fail(`통합 브랜치 ${name}가 ${clash} 브랜치와 같은 이름입니다. spec/SETTINGS.md integration에 다른 브랜치 이름을 정하세요(/gusta config).`, [`integration: ${name}`])
  const git = injected.git ?? runGit, remoteGit = injected.remote ?? ((args) => runRemote(context, args))
  const sha = async (ref) => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1, 128]))?.trim() || null
  const shared = Boolean(context.remote && branches.coordPush && context.settings.values['session-push'] !== false)
  const scope = shared ? 'remote' : 'clone'
  const side = (shared ? remoteSide : cloneSide)({ context, git, remoteGit, sha, name, land })
  const record = (remote) => openIntegration({ ...context, remote }, injected)
  const missing = (reason, error) => ({ name, scope, tip: null, created: false, reason, ...(error ? { error: detail(error) } : {}) })
  try {
    // The tip is read before the record: a branch GUSTA created is listed by then.
    let tip = await side.tip()
    const base = tip ? null : await side.land()
    if (!tip && !base) return missing('land-missing')
    // A branch of this name in this clone alone is somebody's too, unless GUSTA made it before the project shared one.
    let foreign = Boolean(tip)
    if (!tip && shared && await sha(`refs/heads/${name}`)) foreign = !(await (await record(null)).read()).state?.branches?.[name]
    const listed = await (await record(shared ? context.remote : null)).transaction((state, { now }) => {
      if (state.branches?.[name]) return {}
      if (foreign) return { ok: false, reason: 'foreign-branch' }
      state.branches = { ...state.branches, [name]: { land, from: base, at: now } }
      return {}
    })
    if (listed.reason === 'foreign-branch') fail(`${name} 브랜치가 이미 있고 GUSTA가 만든 기록이 없어 통합 브랜치로 쓰지 않습니다. 이 브랜치에는 아무것도 쓰지 않았습니다. spec/SETTINGS.md integration에 다른 브랜치 이름을 정하세요(/gusta config).`, [`integration: ${name}`])
    if (!listed.ok) return missing(listed.reason, listed.error)
    if (tip) return { name, scope, tip, created: false }
    try { await side.create(base) } catch (error) {
      // Another session created it first: its branch is the one.
      tip = await side.tip()
      return tip ? { name, scope, tip, created: false } : missing('not-created', error)
    }
    return { name, scope, tip: base, created: true }
  } catch (error) {
    if (error instanceof SkillPackageError) throw error
    return missing('unavailable', error)
  }
}

// The commit a session starts from: the integration tip with what the checkout has committed beyond
// it. When the two conflict, the checkout's own commit, and conflicts names the files.
export async function startCommit(context, tip, head, injected = {}) {
  const { root, runtime } = context, git = injected.git ?? runGit
  const holds = async (commit, other) => (await git(root, ['merge-base', '--is-ancestor', other, commit], [1])) !== null
  if (await holds(head, tip)) return { start: head }
  if (await holds(tip, head)) return { start: tip }
  try {
    const { tree, conflicts } = await mergeTree(root, runtime, tip, head)
    if (!tree) return { start: head, conflicts }
    return { start: await commitTree(root, tree, [tip, head], `Merge the opening checkout into a session from ${context.branches.integration}`) }
  } catch (error) { return { start: head, conflicts: [], error: detail(error) } }
}
