// How the commands that serve a screen reach the preview registry of a running hyper orchestrator.
import { callLocal } from './hyper-cli.mjs'
import { CONTRACT, projectId } from './hyper-contract.mjs'

const TIMEOUT_MS = 15_000
const ROUTE = CONTRACT.localRoutes.preview

// A preview belongs to the project's main checkout, whichever worktree serves it.
export const mainRoot = workspace => workspace.git.worktrees.find(tree => !tree.bare)?.path ?? workspace.git.root

const send = (body, { env, path = ROUTE } = {}) => callLocal(path, body, { env, signal: AbortSignal.timeout(TIMEOUT_MS) })

// Every open preview of the project. Throws when no hyper orchestrator runs.
export const previewsOf = (root, options) => send(undefined, { ...options, path: `${ROUTE}?project=${projectId(root)}` })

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
