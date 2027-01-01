// `vibe task gaps`: one gap reading for each named open task, before it is handed to implementation (ARCH-46).
// The question and the answer's shape are the adapter's (role gaps). Nothing is written: the planner reads the result.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { executeAgentAdapter, compactUsage, validateAgentResult } from './agent-adapter.mjs'
import { EFFORTS, TASK_ID } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'
import { readSettings } from './settings.mjs'
import { readTaskBoard } from './task-board.mjs'
import { checkoutChange, checkoutState } from './work-scout.mjs'
import { readRanking } from './route-score.mjs'
import { inspectProviders, providerFlags, sessionRoute } from './work-providers.mjs'
import { runtimeRoot } from './work-runtime.mjs'

export const GAPS_PARALLEL = 3
export const GAPS_TIMEOUT_MS = 600000
export const GAPS_USAGE = 'vibe task gaps <T###> ... [--request-file <path>] [--provider auto|claude|codex|agy] [--model <id>] [--effort <level>] [--parallel 3] [--timeout-ms 600000] [--dry-run]'
const STOPPED = '빈틈 읽기가 중단됐습니다.'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }

// The owner's words: no error, log or result repeats them. A relative path is taken from the current directory.
async function readRequest(file) {
  const resolved = path.resolve(file)
  const text = await readFile(resolved, 'utf8').catch((error) => fail(`--request-file을 읽지 못했습니다: ${resolved} (${error.code ?? error.message})`, [GAPS_USAGE]))
  if (!text.trim()) fail(`--request-file이 비어 있습니다: ${resolved}`, [GAPS_USAGE])
  return text.trim()
}

// options: tasks (IDs), requestFile, targetRoot, provider, model, effort, parallel, timeoutMs, dryRun, env, signal.
// A reading that fails is its task's result and never the command's. Only a stop (signal) makes ok false.
export async function taskGaps(options = {}, injected = {}) {
  const deps = { inspect: inspectProviders, execute: executeAgentAdapter, flags: providerFlags, ranking: readRanking, now: Date.now, ...injected }
  const ids = [...new Set(options.tasks ?? [])]
  if (!ids.length) fail(`읽을 태스크 ID가 필요합니다: ${GAPS_USAGE}`)
  const parallel = Number(options.parallel ?? GAPS_PARALLEL), timeoutMs = Number(options.timeoutMs ?? GAPS_TIMEOUT_MS)
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8) fail('--parallel은 1~8 사이 정수입니다.')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) fail('timeout-ms는 양의 정수입니다.')
  if (options.effort !== undefined && !EFFORTS.includes(options.effort)) fail(`--effort는 ${EFFORTS.join('|')} 중 하나입니다.`)
  const board = await readTaskBoard({ targetRoot: options.targetRoot })
  const files = new Map(board.tasks.map(({ id, file }) => [id, file]))
  const unknown = ids.filter((id) => !TASK_ID.test(id) || !files.has(id))
  if (unknown.length) fail(`spec/tasks/에 열린 태스크가 없습니다: ${unknown.join(', ')}. 완료된 태스크는 읽지 않습니다.`, [GAPS_USAGE])
  const request = options.requestFile === undefined ? null : await readRequest(options.requestFile)

  const workspace = path.resolve(board.root), repository = board.workspace.git
  const settings = (await readSettings({ targetRoot: workspace })).values
  const env = options.env ?? process.env
  // Every reading asks for the same route, so it is chosen once.
  const { tool: provider, model = null, effort = null, account } = await sessionRoute(options, 'gaps',
    { root: workspace, runtime: repository ? runtimeRoot(board.workspace) : null, inspect: deps.inspect, catalog: deps.catalog, ranking: deps.ranking, now: deps.now })
  const route = { provider, model, ...(effort ? { effort } : {}) }
  const running = Math.min(parallel, ids.length)
  if (options.dryRun) return { schemaVersion: 1, ok: true, dryRun: true, request: request !== null, parallel: running, timeoutMs, modelRequests: 0,
    tasks: ids.map((id) => ({ id, ...route, ...(account ? { account } : {}) })) }
  const flags = await deps.flags(provider, { cwd: workspace, env })

  async function read(id) {
    const started = deps.now()
    const job = { schemaVersion: 1, role: 'gaps', workspace, task: files.get(id),
      ...(request === null ? {} : { request, siblings: ids.filter((other) => other !== id).map((other) => files.get(other)) }), timeoutMs, headlessMcp: settings['headless-mcp'], ...(account ? { account } : {}) }
    const result = await deps.execute({ provider, model: model ?? undefined, effort, job, env, signal: options.signal, log: () => {}, flags })
    const { open, conflicts, narrowed } = validateAgentResult('gaps', result)
    // Without a request the question was not asked, so nothing listed there is returned.
    return { id, ok: true, open, conflicts, narrowed: request === null ? [] : narrowed, ...route, ms: deps.now() - started, usage: compactUsage(result.usage),
      ...(result.reportedUsd != null ? { reportedUsd: result.reportedUsd } : {}) }
  }
  // The owner and other sessions may write in this checkout meanwhile: a change is named, never reverted.
  async function watched(id) {
    if (options.signal?.aborted) return { id, ok: false, error: STOPPED }
    const before = repository ? await checkoutState(workspace) : null
    // The stop may have come while the checkout was read.
    const answer = options.signal?.aborted ? { id, ok: false, error: STOPPED }
      : await read(id).catch((error) => ({ id, ok: false, error: error.message }))
    const changed = before ? await checkoutChange(workspace, before).catch((error) => {
      process.stderr.write(`Checkout not compared: ${error.message}\n`)
      return null
    }) : null
    return changed ? { ...answer, checkoutChanged: changed } : answer
  }
  const tasks = []
  let next = 0
  const take = async () => { while (next < ids.length) { const index = next++; tasks[index] = await watched(ids[index]) } }
  await Promise.all(Array.from({ length: running }, take))
  return { schemaVersion: 1, ok: !options.signal?.aborted, request: request !== null, tasks }
}
