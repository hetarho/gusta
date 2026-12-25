// `gusta hyper live`: a project session reads what its project hosts (HYPER-48) over the project's channel.
// No step here publishes or changes anything, and the server's answer holds no saved value.
import { parseArgs } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { CONTRACT } from './hyper-contract.mjs'
import { callProject } from './hyper-project-channel.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// The state waits some seconds for the remote. A server that hangs must not hold the command past the tool's time limit.
export const LIVE_CLI = { timeoutMs: 30_000 }
const USAGE = 'gusta hyper live status [--json]'

const listed = values => values.join(', ') || '-'

function statusText(state, t) {
  const { commit, lastBuild } = state
  const why = state.reason ?? (lastBuild?.ok === false ? lastBuild.reason : null)
  return [
    `${t('State', '상태')}: ${state.state}${why ? ` — ${why.trim().replace(/\s*\n\s*/g, ' ')}` : ''}`,
    `${t('Address', '주소')}: ${listed(state.addresses)}`,
    `${t('Published commit', '공개한 커밋')}: ${commit ? `${commit.id.slice(0, 12)} ${commit.subject ?? ''}`.trim() : '-'}`,
    `${t('Commits ahead', '앞선 커밋 수')}: ${state.ahead ?? (commit ? t('unknown', '알 수 없음') : '-')}`,
    `${t('Host names', '호스트 이름')}: ${listed(state.hosts)}`,
    `${t('Value names', '환경 값 이름')}: ${listed(state.valueNames)}`,
  ].join('\n')
}

export async function liveCLI(command, args, deps = {}) {
  const { env = process.env, callProject: call = callProject, write = text => process.stdout.write(text) } = deps
  const t = translator(await readUiLanguage())
  let parsed
  try { parsed = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true }) }
  catch { throw new SkillPackageError(USAGE) }
  // The project is the channel's: no argument names one.
  if (parsed.positionals.join(' ') !== 'status') throw new SkillPackageError(USAGE)
  const state = await call(CONTRACT.projectRoutes.live, undefined, { env, signal: AbortSignal.timeout(LIVE_CLI.timeoutMs) })
  if (!state) {
    throw new SkillPackageError(t(
      'gusta hyper live works only in a project session of the hyper orchestrator: the coordinator of a room, or a session it starts.',
      'gusta hyper live는 hyper orchestrator의 프로젝트 세션(방의 조정자와 조정자가 시작한 세션)에서만 실행됩니다.',
    ))
  }
  write(`${parsed.values.json ? JSON.stringify(state) : statusText(state, t)}\n`)
}
