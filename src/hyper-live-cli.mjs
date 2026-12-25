// `gusta hyper live`: a project session reads what its project hosts (HYPER-48) over the project's channel and asks the
// owner to publish. No step here publishes or changes anything, and the server's answers hold no saved value.
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT, conversationOfEnv } from './hyper-contract.mjs'
import { liveRequestEnded, liveRequestMessage } from './hyper-live-requests.mjs'
import { callProject } from './hyper-project-channel.mjs'
import { REQUEST } from './hyper-request-cli.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// The state waits some seconds for the remote. A server that hangs must not hold the command past the tool's time limit.
export const LIVE_CLI = { timeoutMs: 30_000 }
// `gusta hyper request` ends with the same code when the owner has not answered: the session ends its turn.
const LATER = 75
const USAGE = 'gusta hyper live status [--json] | publish [--build <command> --serve <command>]'

const listed = values => values.join(', ') || '-'

function statusText(state, t) {
  const { commit, lastBuild, request } = state
  const why = state.reason ?? (lastBuild?.ok === false ? lastBuild.reason : null)
  return [
    `${t('State', '상태')}: ${state.state}${why ? ` — ${why.trim().replace(/\s*\n\s*/g, ' ')}` : ''}`,
    `${t('Address', '주소')}: ${listed(state.addresses)}`,
    `${t('Published commit', '공개한 커밋')}: ${commit ? `${commit.id.slice(0, 12)} ${commit.subject ?? ''}`.trim() : '-'}`,
    `${t('Commits ahead', '앞선 커밋 수')}: ${state.ahead ?? (commit ? t('unknown', '알 수 없음') : '-')}`,
    `${t('Host names', '호스트 이름')}: ${listed(state.hosts)}`,
    `${t('Value names', '환경 값 이름')}: ${listed(state.valueNames)}`,
    ...(request ? [`${t('Last request', '마지막 요청')}: ${liveRequestMessage(request)}`] : []),
  ].join('\n')
}

async function publish(commands, { env, call, clock, sleep, write, exit, t }) {
  const route = CONTRACT.projectRoutes.live, started = clock(), conversation = conversationOfEnv(env)
  let request = await call(route, { ...commands, ...(conversation && { conversation }) }, LIVE_CLI.timeoutMs)
  while (!liveRequestEnded(request)) {
    if (clock() - started >= REQUEST.waitMs) {
      const { id, state } = request
      write(state === 'waiting' ? t(
        `Publish request ${id} waits for the owner's press on its card in the room. Nothing is published yet. The end will be told in the conversation. End your turn now and do not ask again.\n`,
        `공개 요청 ${id}은 방의 카드에서 소유자가 누르기를 기다립니다. 아직 공개된 것은 없습니다. 끝은 대화에 알려집니다. 다시 요청하지 말고 지금 턴을 마치세요.\n`,
      ) : t(
        `Publish request ${id} is being published. The end will be told in the conversation. End your turn now and do not ask again.\n`,
        `공개 요청 ${id}을 공개하는 중입니다. 끝은 대화에 알려집니다. 다시 요청하지 말고 지금 턴을 마치세요.\n`,
      ))
      return exit(LATER)
    }
    await sleep(REQUEST.pollMs)
    try { request = await call(`${route}?request=${encodeURIComponent(request.id)}`, undefined, REQUEST.pollMs * 5) }
    // A server that restarts answers again. A refusal does not change.
    catch (error) { if (error.statusCode >= 400 && error.statusCode < 500) throw error }
  }
  write(`${liveRequestMessage(request)}\n`)
  exit(request.state === 'published' ? 0 : 1)
}

export async function liveCLI(command, args, deps = {}) {
  const {
    env = process.env, callProject: ask = callProject, clock = Date.now, sleep = delay,
    write = text => process.stdout.write(text), exit = code => { process.exitCode = code },
  } = deps
  const t = translator(await readUiLanguage())
  let parsed
  try { parsed = parseArgs({ args, options: { json: { type: 'boolean' }, build: { type: 'string' }, serve: { type: 'string' } }, allowPositionals: true }) }
  catch { throw new SkillPackageError(USAGE) }
  const { positionals, values: { json, ...commands } } = parsed, [step] = positionals
  // The project is the channel's: no argument names one.
  const fits = positionals.length === 1 && (step === 'status' ? !Object.keys(commands).length
    : step === 'publish' && !json && (commands.build === undefined) === (commands.serve === undefined))
  if (!fits) throw new SkillPackageError(USAGE)
  // A server that hangs must not hold the command past the tool's time limit.
  const call = async (route, body, limitMs) => {
    const answer = await ask(route, body, { env, signal: AbortSignal.timeout(limitMs) })
    if (answer) return answer
    throw new SkillPackageError(t(
      'gusta hyper live works only in a project session of the hyper orchestrator: the coordinator of a room, or a session it starts.',
      'gusta hyper live는 hyper orchestrator의 프로젝트 세션(방의 조정자와 조정자가 시작한 세션)에서만 실행됩니다.',
    ))
  }
  if (step === 'publish') return publish(commands, { env, call, clock, sleep, write, exit, t })
  const state = await call(CONTRACT.projectRoutes.live, undefined, LIVE_CLI.timeoutMs)
  write(`${json ? JSON.stringify(state) : statusText(state, t)}\n`)
}
