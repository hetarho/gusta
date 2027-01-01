// How the commands that serve a screen reach the preview registry of the running server.
import { readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './web-cli.mjs'
import { CONTRACT, conversationOfEnv, PROJECT_ENV, projectId } from './web-contract.mjs'
import { callProject } from './web-project-channel.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const TIMEOUT_MS = 15_000
const ROUTE = CONTRACT.localRoutes.preview

// A preview belongs to the project's main checkout, whichever worktree serves it.
export const mainRoot = workspace => workspace.git.worktrees.find(tree => !tree.bare)?.path ?? workspace.git.root

// The local route names the project in each step. On the project route the token names it.
const named = (body, project) => Object.fromEntries(Object.entries(body).map(([step, fields]) => [step, { project, ...fields }]))
const FOREIGN = 'PUBLISH_FOREIGN_FOLDER'

// A project session uses its project channel only (ARCH-18). Any other caller uses the local route.
// The session opens previews of its own project only (WEB-6): a folder of another project sends nothing.
async function send(root, body, { env = process.env, request } = {}) {
  const options = { env, request, signal: AbortSignal.timeout(TIMEOUT_MS) }
  const project = projectId(root)
  if (!readEnv(env, PROJECT_ENV.token)) return callLocal(ROUTE + (body ? '' : `?project=${project}`), body && named(body, project), options)
  const own = readEnv(env, PROJECT_ENV.project)
  if (own && own !== project) throw Object.assign(new SkillPackageError('This folder is no checkout of the session\'s project.'), { code: FOREIGN })
  try { return await callProject(CONTRACT.projectRoutes.preview, body, options) }
  catch (error) {
    if (error.code !== 'ECONNREFUSED') throw error
    const t = translator(await readUiLanguage())
    throw Object.assign(new SkillPackageError(t('No server answers on the project channel.', '프로젝트 채널에서 응답하는 서버가 없습니다.')), { code: 'WEB_NOT_RUNNING' })
  }
}

// What a foreign folder gets instead of an answer.
const unlessForeign = (answer, instead) => answer.catch(error => {
  if (error.code === FOREIGN) return instead
  throw error
})

// Every open preview of the project: none from a folder of another project. Throws when no server runs.
export const previewsOf = (root, options) => unlessForeign(send(root, undefined, options), [])

// Registers a served screen and returns it with its `url`, or null when no server runs.
// The request names the conversation of the session's environment: the closing is told there (WEB-6).
// `keepPrevious`: this open closes none of the conversation's earlier landed showcases.
export async function announce({ root, kind, name, port, stop, keepPrevious }, options) {
  try { return await send(root, { open: { kind, name, port, stop, keepPrevious, conversation: conversationOfEnv(options?.env ?? process.env) } }, options) }
  catch (error) {
    if (error.code === 'WEB_NOT_RUNNING' || error.code === FOREIGN) return null
    throw error
  }
}

// The fields a serve command adds to its JSON: none without a server. The screen is up
// locally either way, so a refused preview is reported here and in the room and does not fail the command.
export async function previewFields(preview, options) {
  try {
    const opened = await announce(preview, options)
    return opened ? { preview: opened.url } : {}
  } catch (error) {
    await announceFailure({ ...preview, reason: error.message }, options).catch(() => {})
    return { preview: null, previewError: error.message }
  }
}

// Closes by {id} or by {kind, name}. null = not delivered: the registry drops a preview whose server ended by itself.
export async function withdraw({ root, ...which }, options) {
  try { return await send(root, { close: which }, options) }
  catch { return null }
}

// Closes the project's branch showcases whose work has landed and returns the ids of the closed ones. Unlike `withdraw` it throws
// whatever goes wrong: the caller reports how many closed.
export async function closeLanded(root, options) {
  let answer
  try { answer = await send(root, { closeLanded: {} }, options) }
  // What a server that does not know this request answers.
  catch (error) { if (error.message !== 'Send one of open, close or failed.') throw error }
  if (Array.isArray(answer?.closed)) return answer.closed
  const t = translator(await readUiLanguage())
  throw new SkillPackageError(t('The running server cannot close landed showcases: it is older than this command. Update and restart it.',
    '실행 중인 서버가 이 명령보다 오래되어 반영된 쇼케이스를 한 번에 닫지 못합니다. 서버를 업데이트하고 다시 시작하세요.'))
}

const LANDING = {
  landed: ['landed', '반영됨'],
  ahead: ['not landed', '미반영'],
  unknown: ['landing unknown', '확인 불가'],
  'land-branch': ['land branch', '기준 브랜치'],
  'not-applicable': ['landing does not apply', '해당 없음'],
}
const CLOSES_ON = {
  landing: ['closes when it lands', '반영 시 닫힘'],
  unknown: ['closing condition unknown', '닫힘 조건 미확인'],
  settlement: ['closes when the comparison ends', '비교 종료 시 닫힘'],
}
// What an older server leaves out of its list.
const UNTOLD = { landing: 'unknown', closesOn: 'unknown', replaceable: false }

// What `gusta web preview list` answers, for each caller alike: the previews for --json, and one line for each.
export function previewList(previews, t, now = Date.now()) {
  const told = previews.map(preview => ({ ...UNTOLD, ...preview }))
  const closing = ({ closesOn, idleUntil }) => {
    if (closesOn !== 'idle') return t(...CLOSES_ON[closesOn] ?? CLOSES_ON.unknown)
    const hours = Math.max(1, Math.ceil((Date.parse(idleUntil) - now) / 3_600_000))
    return t(`closes in ${hours} hour${hours === 1 ? '' : 's'}`, `${hours}시간 뒤 닫힘`)
  }
  const line = preview => [t(...LANDING[preview.landing] ?? LANDING.unknown), closing(preview),
    ...(preview.replaceable ? [t('closes on the next showcase in this conversation', '같은 대화에서 새 쇼케이스를 열면 닫힘')] : [])].join(' · ')
  return {
    previews: told,
    text: told.map(preview => `${preview.id}  ${preview.kind}  ${preview.name}  ${preview.url}  ${line(preview)}`).join('\n') || t('No open previews.', '열린 미리보기가 없습니다.'),
  }
}

// `gusta web preview stop --landed`, for each caller alike. `others`: what else the command names to stop.
export async function stopLanded(root, others, t, options) {
  if (others.some(other => other !== undefined)) throw new SkillPackageError(t('--landed takes no id or branch: it closes every landed showcase of this project.', '--landed는 id나 브랜치와 함께 쓸 수 없습니다. 이 프로젝트의 반영된 쇼케이스를 모두 닫습니다.'))
  const closed = await closeLanded(root, options)
  return { closed, text: t(`Landed showcases closed: ${closed.length}`, `반영된 쇼케이스 ${closed.length}개를 닫음`) }
}

// Dropped from a folder of another project.
export const announceFailure = ({ root, name, reason }, options) => unlessForeign(send(root, { failed: { name, reason } }, options), null)
