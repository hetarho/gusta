// `gusta web live`: a project session reads what its project hosts (WEB-48) over the project's channel and asks the
// owner to publish, names the environment values the product needs and sets the open ones. No step here publishes or
// takes a secret value, and the server's answers hold the saved values of open ones only.
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT, conversationOfEnv } from './web-contract.mjs'
import { liveRequestEnded, liveRequestMessage } from './publish-live-requests.mjs'
import { callProject } from './web-project-channel.mjs'
import { REQUEST } from './host-request-cli.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// The state waits some seconds for the remote. A server that hangs must not hold the command past the tool's time limit.
export const LIVE_CLI = { timeoutMs: 30_000 }
// `gusta web request` ends with the same code when the owner has not answered: the session ends its turn.
const LATER = 75
const FIELDS = 'name, needed, open, about, form, without'
const USAGE = `gusta web live status [--json] | publish [--build <command> --serve <command>] [--values '<JSON list>'] | values --set '<JSON list>' | values --name <NAME> --value <text> (an open value)
  <JSON list>: the environment values the product needs, each an object with ${FIELDS}. Without needed a value is needed, and without open it is secret. It replaces the earlier list, and [] empties it.`

const listed = values => values.join(', ') || '-'

// The argument is checked for its shape only: every other rule is the server's refusal. A value is needed unless the
// list says otherwise: the server takes no entry without `needed`, so the default is written here and a stated one is kept.
function namedList(text, t) {
  let list
  try { list = JSON.parse(text) } catch { /* Refused below. */ }
  if (Array.isArray(list) && list.every(entry => entry && typeof entry === 'object' && !Array.isArray(entry))) return list.map(entry => ({ needed: true, ...entry }))
  throw new SkillPackageError(t(
    `Give the environment values as a JSON list of objects with the fields ${FIELDS}, for example '[{"name":"API_KEY","about":"The key of the payment API"}]'.`,
    `환경 값은 ${FIELDS} 필드를 가진 객체의 JSON 목록으로 주세요. 예: '[{"name":"API_KEY","about":"결제 API의 키"}]'`,
  ))
}

// A value as a JSON string on one line. JSON leaves DEL, the C1 controls and the two line separators as they are.
const quoted = value => JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

// One line for each value, with the value of an open one alone, then the count of needed ones the owner has not entered.
function valueLines(values, t) {
  if (!values.length) return [`${t('Environment values', '환경 값')}: -`]
  const kind = ({ asked, needed }) => asked === false ? t('no longer asked for', '더 이상 요청하지 않음') : needed === false ? t('optional', '선택') : t('needed', '필수')
  // An answer without `open` is of a secret value.
  const held = ({ open, saved, value }) => !saved ? t('empty', '비어 있음') : `${t('saved', '저장됨')}${open === true ? `: ${quoted(value)}` : ''}`
  return [
    `${t('Environment values', '환경 값')}:`,
    ...values.map(value => `  ${value.name}: ${kind(value)}, ${value.open === true ? `${t('open', '공개')}, ` : ''}${held(value)}`),
    `${t('Needed values that are empty', '비어 있는 필수 값')}: ${values.filter(({ asked, needed, saved }) => asked !== false && needed !== false && !saved).length}`,
  ]
}

function statusText(state, t) {
  const { commit, lastBuild, request } = state
  const why = state.reason ?? (lastBuild?.ok === false ? lastBuild.reason : null)
  return [
    `${t('State', '상태')}: ${state.state}${why ? ` — ${why.trim().replace(/\s*\n\s*/g, ' ')}` : ''}`,
    `${t('Address', '주소')}: ${listed(state.addresses)}`,
    `${t('Published commit', '공개한 커밋')}: ${commit ? `${commit.id.slice(0, 12)} ${commit.subject ?? ''}`.trim() : '-'}`,
    `${t('Commits ahead', '앞선 커밋 수')}: ${state.ahead ?? (commit ? t('unknown', '알 수 없음') : '-')}`,
    `${t('Host names', '호스트 이름')}: ${listed(state.hosts)}`,
    ...valueLines(state.values ?? [], t),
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
  try { parsed = parseArgs({ args, options: { json: { type: 'boolean' }, build: { type: 'string' }, serve: { type: 'string' }, values: { type: 'string' }, set: { type: 'string' }, name: { type: 'string' }, value: { type: 'string' } }, allowPositionals: true }) }
  catch { throw new SkillPackageError(USAGE) }
  const { positionals, values: { json, set, values, name, value, ...commands } } = parsed, [step] = positionals
  // The project is the channel's: no argument names one.
  const bare = !Object.keys(commands).length && values === undefined
  // One open value is changed with both its name and its value, and never together with a list.
  const one = name !== undefined && value !== undefined, none = name === undefined && value === undefined
  const fits = positionals.length === 1 && (step === 'status' ? bare && none && set === undefined
    : step === 'values' ? bare && !json && (set === undefined ? one : none)
      : step === 'publish' && !json && none && set === undefined && (commands.build === undefined) === (commands.serve === undefined))
  if (!fits) throw new SkillPackageError(USAGE)
  // Refused before any request.
  const list = set ?? values
  const named = list === undefined ? undefined : namedList(list, t)
  // A server that hangs must not hold the command past the tool's time limit.
  const call = async (route, body, limitMs, method) => {
    const answer = await ask(route, body, { env, signal: AbortSignal.timeout(limitMs), ...(method && { method }) })
    if (answer) return answer
    throw new SkillPackageError(t(
      'gusta web live works only in a project session of the server: the coordinator of a room, or a session it starts.',
      'gusta web live는 서버의 프로젝트 세션(방의 조정자와 조정자가 시작한 세션)에서만 실행됩니다.',
    ))
  }
  if (step === 'publish') return publish({ ...commands, ...(named && { values: named }) }, { env, call, clock, sleep, write, exit, t })
  if (step === 'values') {
    let answer
    const [body, method] = named ? [{ values: named }, 'PUT'] : [{ name, value }, 'POST']
    try { answer = await call(CONTRACT.projectRoutes.liveValues, body, LIVE_CLI.timeoutMs, method) }
    catch (error) {
      // The server's reason is the instruction: what was kept before stays.
      if (!(error.statusCode >= 400 && error.statusCode < 500)) throw error
      write(`${error.message}\n`)
      return exit(1)
    }
    return write(`${valueLines(answer.values, t).join('\n')}\n`)
  }
  const state = await call(CONTRACT.projectRoutes.live, undefined, LIVE_CLI.timeoutMs)
  write(`${json ? JSON.stringify(state) : statusText(state, t)}\n`)
}
