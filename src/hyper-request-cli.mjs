// `gusta hyper request`: a project session asks the owner for administrator rights and waits for the end.
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT, conversationOfEnv, RIGHTS_FINISHED } from './hyper-contract.mjs'
import { callProject } from './hyper-project-channel.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// `waitMs` stays under the command time limit of the agent tools.
export const REQUEST = { waitMs: 90_000, pollMs: 2000, confirmTries: 3 }
// No answer yet: the session ends its turn, so no model is called while the owner decides.
const LATER = 75

// How a request ended, in the one form both this command and the room message use.
export function rightsMessage({ id, kind, state, words, result }) {
  const text = state === 'refused' ? words : result
  return `Rights request ${id} (${kind}): ${state}${text ? ` — ${text}` : ''}`
}

export async function requestCLI(command, args, deps = {}) {
  const {
    env = process.env, callProject: call = callProject, clock = Date.now, sleep = delay,
    write = text => process.stdout.write(text), exit = code => { process.exitCode = code },
  } = deps
  const t = translator(await readUiLanguage())
  const usage = `gusta hyper request --kind <${CONTRACT.rightsKinds.join('|')}> --reason <text>`
  let values
  try { ({ values } = parseArgs({ args, options: { kind: { type: 'string' }, reason: { type: 'string' } } })) }
  catch { throw new SkillPackageError(usage) }
  const { kind, reason } = values
  if (kind === undefined || reason === undefined) throw new SkillPackageError(usage)
  if (!CONTRACT.rightsKinds.includes(kind)) throw new SkillPackageError(t(`Unknown kind: ${kind}. Use: ${usage}`, `알 수 없는 종류입니다: ${kind}. 사용법: ${usage}`))

  const route = CONTRACT.projectRoutes.rights
  // A server that hangs must not hold the command past the tool's time limit.
  const options = () => ({ env, signal: AbortSignal.timeout(REQUEST.pollMs * 5) })
  const started = clock()
  const conversation = conversationOfEnv(env)
  let request = await call(route, { kind, reason, ...(conversation && { conversation }) }, options())
  if (!request) {
    throw new SkillPackageError(t(
      'gusta hyper request works only in a project session of the hyper orchestrator: the coordinator of a room, or a session it starts.',
      'gusta hyper request는 hyper orchestrator의 프로젝트 세션(방의 조정자와 조정자가 시작한 세션)에서만 실행됩니다.',
    ))
  }
  while (!RIGHTS_FINISHED.has(request.state)) {
    if (clock() - started >= REQUEST.waitMs) {
      write(t(
        `No answer yet for rights request ${request.id} (${kind}). The answer will arrive in the room as a message. End your turn now and do not ask again.\n`,
        `권한 요청 ${request.id} (${kind})의 답이 아직 없습니다. 답은 방에 메시지로 옵니다. 다시 요청하지 말고 지금 턴을 마치세요.\n`,
      ))
      return exit(LATER)
    }
    await sleep(REQUEST.pollMs)
    try { request = await call(`${route}?id=${encodeURIComponent(request.id)}`, undefined, options()) }
    // A server that restarts answers again. A refusal does not change.
    catch (error) { if (error.statusCode >= 400 && error.statusCode < 500) throw error }
  }
  write(`${rightsMessage(request)}\n`)
  exit(request.state === 'done' ? 0 : 1)
  // The server sends the end into the room unless the command confirms that it has it.
  for (let attempt = 0; attempt < REQUEST.confirmTries; attempt += 1) {
    if (attempt) await sleep(REQUEST.pollMs)
    try { return void await call(route, { received: request.id }, { env, signal: AbortSignal.timeout(REQUEST.pollMs) }) }
    catch (error) { if (error.statusCode >= 400 && error.statusCode < 500) return }
  }
}
