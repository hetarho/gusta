// The release line and record of a room's project (WEB-55): its newest release, what waits, the release that is
// published when the room hosts the product, and every release in pages. It only reads Git: no model, no session, no
// fetch and no write. The answer names no branch and no commit.
import { CONTRACT } from './web-contract.mjs'
import { createLiveStore } from './publish-live-store.mjs'
import { projectAccess } from './host-users.mjs'
import { parseReleases } from './release-doc.mjs'

// `readMs`: how long a read may take. `pageSize`: releases in one answer.
export const RELEASES = { readMs: 20_000, pageSize: 20 }
const REASON_CHARS = 300
const FILE = 'spec/RELEASES.md'

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })

// Runs in the project, as its user on a server with the two users (ARCH-18). The text of the record on the land branch,
// on the release branch and at `commit` (the published one, or null), each null where that has no record. A branch is
// read where it is further: locally, or as the remote had it at the last exchange. Nothing is fetched.
export async function readReleaseTexts(root, commit = null, deps = {}) {
  const [{ branchPlan, readSettings }, { git: projectGit }] = await Promise.all([import('./settings.mjs'), import('./workspace.mjs')])
  const git = deps.git ?? projectGit
  const plan = branchPlan((await readSettings({ root })).values)
  const resolve = async ref => (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [1]))?.trim() || null
  const remotes = (await git(root, ['remote'])).split('\n').filter(Boolean)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  // Land `current` or undecided: the branch the checkout is on.
  async function tip(branch) {
    if (!branch) return resolve('HEAD')
    const [local, far] = await Promise.all([resolve(`refs/heads/${branch}`), remote ? resolve(`refs/remotes/${remote}/${branch}`) : null])
    if (!local || !far || local === far) return local ?? far
    return await git(root, ['merge-base', '--is-ancestor', far, local], [1]) === null ? far : local
  }
  // 128: the commit has no such file, or the server no longer has the commit.
  const text = async at => at ? git(root, ['show', `${at}:${FILE}`], [128]) : null
  const [land, release] = await Promise.all([tip(plan.land), tip(plan.deploy ?? plan.land)])
  const [landText, releaseText, published] = await Promise.all([text(land), release === land ? undefined : text(release), text(commit)])
  return { land: landText, release: releaseText === undefined ? landText : releaseText, published }
}

const named = release => release ? { name: release.name, date: release.date } : null

// Pure: the answer from the three texts. `before`: the name of the last release the client holds.
export function releaseView({ land = null, release = null, published = null }, { before, pageSize = RELEASES.pageSize } = {}) {
  if (land === null && release === null) return { record: false, newest: null, published: null, waiting: [], releases: [], next: null }
  const { releases } = parseReleases(release)
  const newest = releases[0] ?? null, hosted = parseReleases(published).releases[0] ?? null
  const from = before === undefined ? 0 : releases.findIndex(({ name }) => name === before) + 1 || releases.length
  const page = releases.slice(from, from + pageSize)
  return {
    record: true, newest: named(newest),
    published: hosted && hosted.name !== newest?.name ? named(hosted) : null,
    waiting: parseReleases(land).waiting, releases: page,
    next: from + page.length < releases.length ? page.at(-1).name : null,
  }
}

export function create({ env, deps = {}, services }) {
  const store = deps.liveStore ?? createLiveStore({ env })
  // The published version. A room that hosts nothing, or whose Live record cannot be read, has none.
  function publishedVersion(project) {
    try {
      const record = store.read(project)
      return record.versions.find(version => version.id === record.published) ?? null
    } catch { return null }
  }
  async function read({ id, root }, before) {
    const users = await (deps.projectAccess ?? projectAccess)({ env }), version = publishedVersion(id), commit = version?.commit ?? null
    const texts = await (users ? users.invoke('./web-releases.mjs', 'readReleaseTexts', root, commit) : (deps.readReleaseTexts ?? readReleaseTexts)(root, commit))
    // With the time the client can tell whether `published` is of the version its Live card shows.
    return { ...releaseView(texts, { before, pageSize: deps.pageSize }), publishedAt: version?.publishedAt ?? null }
  }

  return {
    /** @returns {Promise<import('./web-contract.mjs').RoomReleases>} */
    async releases(id, before) {
      const entry = await services.projects.find(id)
      if (!entry) throw refuse(404, 'There is no such room.')
      let timer
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(refuse(424, 'Reading the release record took too long. Try again.', { reason: 'timeout' })), deps.readMs ?? RELEASES.readMs)
      })
      try { return await Promise.race([read(entry, before), late]) } catch (error) {
        if (error.data?.reason) throw error
        throw refuse(424, `The release record could not be read: ${String(error.message).split('\n')[0].slice(0, REASON_CHARS)}`, { reason: 'failed' })
      } finally { clearTimeout(timer) }
    },
  }
}

export function routes(context, service) {
  return [{ ...CONTRACT.routes.roomReleases, handler: ({ params, query }) => service.releases(params.id, query?.get('before') ?? undefined) }]
}
