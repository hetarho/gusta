// How the commands that serve a screen reach the preview registry of a running hyper orchestrator.
import { readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT, conversationOfEnv, PROJECT_ENV, projectId } from './hyper-contract.mjs'
import { callProject } from './hyper-project-channel.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const TIMEOUT_MS = 15_000
const ROUTE = CONTRACT.localRoutes.preview

// A preview belongs to the project's main checkout, whichever worktree serves it.
export const mainRoot = workspace => workspace.git.worktrees.find(tree => !tree.bare)?.path ?? workspace.git.root

// The local route names the project in each step. On the project route the token names it.
const named = (body, project) => Object.fromEntries(Object.entries(body).map(([step, fields]) => [step, { project, ...fields }]))
const FOREIGN = 'HYPER_FOREIGN_FOLDER'

// A project session uses its project channel only (ARCH-18). Any other caller uses the local route.
// The session opens previews of its own project only (HYPER-6): a folder of another project sends nothing.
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
    throw Object.assign(new SkillPackageError(t('No hyper orchestrator answers on the project channel.', '프로젝트 채널에서 응답하는 hyper orchestrator가 없습니다.')), { code: 'HYPER_NOT_RUNNING' })
  }
}

// What a foreign folder gets instead of an answer.
const unlessForeign = (answer, instead) => answer.catch(error => {
  if (error.code === FOREIGN) return instead
  throw error
})

// Every open preview of the project: none from a folder of another project. Throws when no hyper orchestrator runs.
export const previewsOf = (root, options) => unlessForeign(send(root, undefined, options), [])

// Registers a served screen and returns it with its `url`, or null when no hyper orchestrator runs.
// The request names the conversation of the session's environment: the closing is told there (HYPER-6).
export async function announce({ root, kind, name, port, stop }, options) {
  try { return await send(root, { open: { kind, name, port, stop, conversation: conversationOfEnv(options?.env ?? process.env) } }, options) }
  catch (error) {
    if (error.code === 'HYPER_NOT_RUNNING' || error.code === FOREIGN) return null
    throw error
  }
}

// The fields a serve command adds to its JSON: none without a hyper orchestrator. The screen is up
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

// Dropped from a folder of another project.
export const announceFailure = ({ root, name, reason }, options) => unlessForeign(send(root, { failed: { name, reason } }, options), null)
