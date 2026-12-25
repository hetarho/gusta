// Whether a project's GUSTA fits the server's, and its install or update (HYPER-46). A project whose GUSTA is missing or
// older is held: its room starts nothing new. The version comes from the project's lock, and no model is called.
import { chmod, lstat, mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { LOCK_FILE } from './constants.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { projectAccess } from './hyper-users.mjs'
import { installSkills, readLock } from './installer.mjs'
import { getPackageInfo } from './package-info.mjs'
import { gitAt } from './project-git.mjs'
import { PROVIDERS, SHARED_CLIENTS } from './providers.mjs'
import { runRemote } from './session-publish.mjs'
import { SEMVER } from './spec-format.mjs'
import { compareVersions } from './toolkit-manifest.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'
import { vibeSession } from './vibe-session.mjs'
import { gitOperation } from './workspace.mjs'

/** @typedef {import('./hyper-contract.mjs').KitState} KitState */
/** @typedef {import('./hyper-contract.mjs').KitChange} KitChange */

// The version of GUSTA installed in a project, or null without one. Files changed locally do not count. The server calls
// it as the project user when there is one. It throws for a lock that names no version.
export async function installedVersion(root) {
  const { files, packageVersion } = await readLock(root)
  if (!Object.keys(files).length) return null
  if (!SEMVER.test(packageVersion ?? '')) throw new Error('The project\'s GUSTA lock names no version.')
  return packageVersion
}

/** @returns {KitState} */
export function kitState(installed, server) {
  const order = installed === null ? null : compareVersions(installed, server)
  return { state: order === null ? 'missing' : order < 0 ? 'older' : order > 0 ? 'newer' : 'current', installed, server }
}

/** @returns {Promise<KitState>} */
export async function readKit({ root, users, server }) {
  return kitState(await (users ? users.invoke('./hyper-kit.mjs', 'installedVersion', root) : installedVersion(root)), server)
}

// null: the state could not be read. Such a room is not held, and says what is wrong when it opens.
export const isHeld = kit => kit?.state === 'missing' || kit?.state === 'older'

// Why a held room takes no message, for the owner. The message returns to the input box with it.
export const heldReason = (t, { state, installed, server }) => state === 'missing'
  ? t('GUSTA is not installed in this project. Install it first, then send the message again.',
    '이 프로젝트에 GUSTA가 설치되어 있지 않습니다. 먼저 설치한 뒤 다시 보내세요.')
  : t(`This project's GUSTA ${installed} is older than the server's ${server}. Update it first, then send the message again.`,
    `이 프로젝트의 GUSTA ${installed}이 서버의 ${server}보다 오래되었습니다. 먼저 업데이트한 뒤 다시 보내세요.`)

// Why a conversation takes no message although its room is not held: its folder has no GUSTA for its tool, or an older one.
// `kit`: the state of its workspace. `shared`: it works in the project's folder, whose state the room shows.
export function unfitReason(t, { kit, provider, shared }) {
  if (shared) return t(`GUSTA is not installed for ${provider} in this project. Choose another tool for this conversation, or run gusta install --agent ${provider} in the project's folder. Then send the message again.`,
    `이 프로젝트에 ${provider}용 GUSTA가 설치되어 있지 않습니다. 이 대화의 도구를 바꾸거나 프로젝트 폴더에서 gusta install --agent ${provider}를 실행한 뒤 다시 보내세요.`)
  const found = kit?.state === 'older'
    ? t(`The workspace of this conversation has GUSTA ${kit.installed}, which is older than the server's ${kit.server}.`,
      `이 대화의 작업 공간에 있는 GUSTA ${kit.installed}이 서버의 ${kit.server}보다 오래되었습니다.`)
    : t(`The workspace of this conversation has no GUSTA for ${provider}.`, `이 대화의 작업 공간에 ${provider}용 GUSTA가 없습니다.`)
  return `${found} ${t('Ask in the first conversation of this room to commit the GUSTA files on the land branch, and to merge that branch into the branch of this conversation when it has work that has not landed. Then send the message again.',
    '이 방의 첫 대화에서 GUSTA 파일을 land 브랜치에 커밋해 달라고 하고, 이 대화에 아직 반영되지 않은 작업이 있으면 land 브랜치를 이 대화의 브랜치에 병합해 달라고 요청하세요. 그런 다음 다시 보내세요.')}`
}

// The same for an external session, which learns nothing of the tools and the setup (HYPER-32).
export const unfitOutside = t => t('GUSTA is not ready in the folder of this conversation. Prepare it from a trusted device, then send the message again.',
  '이 대화의 폴더에 GUSTA가 준비되어 있지 않습니다. 신뢰 기기에서 준비한 뒤 다시 보내세요.')

const DETAIL_CHARS = 300, NAMED_FILES = 3
// The line of Git that says what is wrong, without a sign-in that an address carries.
function oneLine(error) {
  const lines = String(error.stderr || error.message).trim().split('\n')
  const line = lines.find(text => /^(?:fatal|error|\s*!)/.test(text)) ?? lines.find(text => !text.startsWith('Command failed')) ?? lines[0]
  return line.trim().replace(/\/\/[^/@\s]+@/g, '//').slice(0, DETAIL_CHARS)
}
// For Git's --pathspec-from-file. A name is never a pattern.
const FROM_FILE = ['--pathspec-from-file=-', '--pathspec-file-nul']
const pathspecs = names => names.map(name => `:(top,literal)${name}\0`).join('')

// What the files hold now, and the function that puts it back.
async function keepFiles(root, names) {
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

// Installs GUSTA in a project's folder and commits the files of the installer alone, on the branch the folder is on.
// Runs as the project user when there is one. `layout` is for a project without GUSTA. A project that has it keeps the
// agents its lock names. It answers {commit, publish}, or {refused, files?, detail?}. After a refusal, and after an error
// it throws, the folder is as before. `broken` alone says that it is not.
export async function changeKit(root, { version, layout }) {
  // The package on disk can be another version after an update of the server that waits for its restart.
  if ((await getPackageInfo()).version !== version) return { refused: 'version' }
  const git = gitAt(root), { files } = await readLock(root), first = !Object.keys(files).length
  const options = { targetRoot: root, agents: first && layout ? [layout] : undefined }
  const session = await vibeSession({ targetRoot: root }, { unborn: true }), { branch, remote } = session
  if (!branch || await gitOperation(root)) return { refused: 'branch' }

  // A conflict names its file before the first colon.
  const plan = await installSkills({ ...options, dryRun: true }).catch(error => {
    if (!error.details?.length) throw error
    return { conflicts: error.details.map(detail => detail.split(': ')[0]) }
  })
  const own = new Set([LOCK_FILE, ...Object.keys(files), ...plan.conflicts ?? plan.actions.map(({ relativePath }) => relativePath)])
  // Files that were never committed are no change of the owner's: the installer refuses those it did not write.
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames'])
  const uncommitted = status.split('\0').map(row => row.slice(3)).filter(name => own.has(name))
  if (uncommitted.length) return { refused: 'uncommitted', files: uncommitted }
  if (plan.conflicts) return { refused: 'changed', files: plan.conflicts }

  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => null), ref = `refs/heads/${branch}`
  const publishes = Boolean(remote) && session.target === branch
  const tip = async () => (await runRemote(session, ['ls-remote', remote, ref])).split('\t')[0] || null
  // Another commit on one side alone is not this action's to publish or to take in.
  const alone = publishes && head !== null && await tip() === head

  const changes = plan.actions.filter(({ type }) => type !== 'unchanged').map(({ relativePath }) => relativePath)
  const restore = await keepFiles(root, [LOCK_FILE, ...changes])
  let names, staged = false, commit = null
  try {
    await installSkills(options)
    const tracked = new Set((await git(['ls-files', '-z'])).split('\0'))
    names = [LOCK_FILE, ...plan.actions.filter(({ type, relativePath }) => type !== 'remove' || tracked.has(relativePath)).map(({ relativePath }) => relativePath)]
    // A project can ignore these folders. Its other conversations get GUSTA from the commit alone.
    await git(['add', '--force', '--all', ...FROM_FILE], pathspecs(names))
    staged = true
    // --only leaves out what the owner has staged.
    await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '--only', '-m', first ? `Install GUSTA ${version}` : `Update GUSTA to ${version}`, ...FROM_FILE], pathspecs(names))
    commit = await git(['rev-parse', '--verify', 'HEAD'])
    if (alone) await runRemote(session, ['push', '--quiet', '--no-follow-tags', remote, `${commit}:${ref}`]).catch(async error => {
      // The answer of a push can be lost after the remote took it.
      if (await tip().catch(() => null) !== commit) throw error
    })
    return { commit, publish: alone ? 'published' : publishes ? 'apart' : 'off' }
  } catch (error) {
    const detail = oneLine(error)
    try {
      // The branch first: when it moved on meanwhile, the files stay as its commits have them.
      if (commit) await git(head ? ['update-ref', ref, head, commit] : ['update-ref', '-d', ref, commit])
      try { if (staged) await git(['reset', '--quiet', ...FROM_FILE], pathspecs(names)) } finally { await restore() }
    } catch (left) { return { refused: 'broken', detail: `${detail} / ${oneLine(left)}` } }
    return { refused: 'failed', detail }
  }
}

// Why nothing was installed or updated, for the owner.
function refusalText(t, { refused, files = [], detail }) {
  const named = files.slice(0, NAMED_FILES).join(', ') + (files.length > NAMED_FILES ? t(` and ${files.length - NAMED_FILES} more`, ` 외 ${files.length - NAMED_FILES}개`) : '')
  return {
    'not-held': () => t('The GUSTA of this project needs no install and no update.', '이 프로젝트의 GUSTA는 설치하거나 업데이트할 필요가 없습니다.'),
    working: () => t('A turn or a run works in this room. Try again when it has ended.', '이 방에서 작업이 진행 중입니다. 끝난 뒤 다시 누르세요.'),
    uncommitted: () => t(`Nothing was changed. These GUSTA files have changes that are not committed: ${named}. Commit or undo them first.`,
      `아무것도 바꾸지 않았습니다. 커밋하지 않은 변경이 있는 GUSTA 파일: ${named}. 먼저 커밋하거나 되돌리세요.`),
    changed: () => t(`Nothing was changed. These files are not as GUSTA installed them: ${named}. Move your changes elsewhere first.`,
      `아무것도 바꾸지 않았습니다. GUSTA가 설치한 내용과 다른 파일: ${named}. 먼저 바꾼 내용을 다른 곳으로 옮기세요.`),
    branch: () => t('Nothing was changed. The project folder is on no branch, or a merge or rebase is not finished there.',
      '아무것도 바꾸지 않았습니다. 프로젝트 폴더가 브랜치 위에 있지 않거나 끝나지 않은 병합·리베이스가 있습니다.'),
    version: () => t('Nothing was changed. The server was updated and has to restart first.', '아무것도 바꾸지 않았습니다. 서버가 업데이트되어 먼저 다시 시작해야 합니다.'),
    failed: () => t(`Nothing was changed. A step failed: ${detail}`, `아무것도 바꾸지 않았습니다. 실패한 단계: ${detail}`),
    broken: () => t(`A step failed, and the project folder could not be put back: ${detail}`, `한 단계가 실패했고 프로젝트 폴더를 되돌리지 못했습니다: ${detail}`),
    // Its process can have ended before it said what it did.
    unknown: () => t(`It did not finish: ${detail}`, `끝내지 못했습니다: ${detail}`),
  }[refused]()
}

const refuse = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data })
const layoutOf = tool => SHARED_CLIENTS[tool] || PROVIDERS[tool]?.layout === 'shared' ? 'shared' : tool

export function create({ env, services, journal, clock = Date.now, deps = {} }) {
  /** @type {Map<string, KitChange>} Project id → the change that runs, or the last one of this server. */
  const changes = new Map()
  // Project id → the press that works.
  const working = new Map()

  async function projectOf(id) {
    const entry = await services.projects.find(id)
    if (!entry) throw refuse(404, 'There is no such room.')
    return entry
  }

  function tell(id, change) {
    changes.set(id, { ...change, at: new Date(clock()).toISOString() })
    journal.append('system', 'kit', { id, ...changes.get(id) })
  }

  async function run({ id, root }, { state, installed, server }) {
    const change = { action: state === 'missing' ? 'install' : 'update', from: installed, to: server }
    tell(id, { state: 'running', ...change })
    const result = await (async () => {
      const users = await (deps.projectAccess ?? projectAccess)({ env })
      const tool = state === 'missing' ? (await services.rooms.model(id).catch(() => null))?.tool : null
      const options = { version: server, layout: tool ? layoutOf(tool) : null }
      return users ? users.invoke('./hyper-kit.mjs', 'changeKit', root, options) : changeKit(root, options)
    })().catch(error => ({ refused: 'unknown', detail: oneLine(error) }))
    if (!result.refused) return tell(id, { state: 'done', ...change, commit: result.commit, publish: result.publish })
    const reason = CONTRACT.kitRefusals.includes(result.refused) ? result.refused : 'failed', files = result.files ?? []
    const error = refusalText(translator(await readUiLanguage()), result)
    tell(id, { state: 'failed', ...change, reason, files, error })
    throw refuse(reason === 'failed' ? 424 : 409, error, { reason, files })
  }

  async function press(project) {
    try { await services.rooms.changeKit(project.id, kit => run(project, kit)) } catch (error) {
      const { refused } = error
      throw refused ? refuse(409, refusalText(translator(await readUiLanguage()), { refused }), { reason: refused, files: [] }) : error
    }
    return changes.get(project.id)
  }

  return {
    /** @returns {Promise<KitChange>} */
    read: async id => changes.get((await projectOf(id)).id) ?? { state: 'idle' },
    /** Installs or updates, and answers when that has ended. A press while one works starts nothing and gets its answer.
     * @returns {Promise<KitChange>} */
    async change(id) {
      const project = await projectOf(id)
      if (!working.has(project.id)) working.set(project.id, press(project).finally(() => working.delete(project.id)))
      return working.get(project.id)
    },
    // A stop of the server would cut the install between two files.
    dispose: async () => { await Promise.allSettled(working.values()) },
  }
}

export function routes(context, service) {
  return [
    { ...CONTRACT.routes.roomKit, handler: ({ params }) => service.read(params.id) },
    { ...CONTRACT.routes.changeRoomKit, handler: ({ params }) => service.change(params.id) },
  ]
}
