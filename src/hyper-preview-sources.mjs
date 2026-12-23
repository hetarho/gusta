// How the commands that serve a screen reach the preview registry of a running hyper orchestrator.
import { SkillPackageError } from './errors.mjs'
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT, PROJECT_ENV, projectId } from './hyper-contract.mjs'
import { callProject } from './hyper-project-channel.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

const TIMEOUT_MS = 15_000
const ROUTE = CONTRACT.localRoutes.preview

// A preview belongs to the project's main checkout, whichever worktree serves it.
export const mainRoot = workspace => workspace.git.worktrees.find(tree => !tree.bare)?.path ?? workspace.git.root

// The token names the project on the project route.
const unnamed = body => Object.fromEntries(Object.entries(body).map(([step, { project, ...rest }]) => [step, rest]))

// A project session uses its project channel only (ARCH-18). Any other caller uses the local route.
async function send(body, { env = process.env, request, query = '' } = {}) {
  const options = { env, request, signal: AbortSignal.timeout(TIMEOUT_MS) }
  if (!env[PROJECT_ENV.token]) return callLocal(ROUTE + query, body, options)
  try { return await callProject(CONTRACT.projectRoutes.preview, body && unnamed(body), options) }
  catch (error) {
    if (error.code !== 'ECONNREFUSED') throw error
    const t = translator(await readUiLanguage())
    throw Object.assign(new SkillPackageError(t('No hyper orchestrator answers on the project channel.', '프로젝트 채널에서 응답하는 hyper orchestrator가 없습니다.')), { code: 'HYPER_NOT_RUNNING' })
  }
}

// Every open preview of the project. Throws when no hyper orchestrator runs.
export const previewsOf = (root, options) => send(undefined, { ...options, query: `?project=${projectId(root)}` })

// Registers a served screen and returns it with its `url`, or null when no hyper orchestrator runs.
export async function announce({ root, kind, name, port, stop }, options) {
  try { return await send({ open: { project: projectId(root), kind, name, port, stop } }, options) }
  catch (error) {
    if (error.code === 'HYPER_NOT_RUNNING') return null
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
  try { return await send({ close: { project: projectId(root), ...which } }, options) }
  catch { return null }
}

export const announceFailure = ({ root, name, reason }, options) => send({ failed: { project: projectId(root), name, reason } }, options)
