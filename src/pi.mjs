import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify, stripVTControlCharacters } from 'node:util'
import { modelContainsKey, validChatModel, withoutRouterKey } from './providers.mjs'
import { SkillPackageError } from './errors.mjs'

const execute = promisify(execFile)
// Embedded Pi gets only its built-in tools. Never run project extensions
// while listing models or let one add tools to a read-only conversation.
const isolated = ['--offline', '--no-extensions', '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-themes']

export async function piModels(env = process.env, signal) {
  const run = execute('pi', [...isolated, '--list-models'], {
    cwd: tmpdir(), env: { ...withoutRouterKey(env), NO_COLOR: '1' }, signal, timeout: 8000, maxBuffer: 1024 * 1024, windowsHide: true,
  })
  run.child.stdin?.end()
  const { stdout, stderr } = await run
  const models = new Set()
  // Pipe mode can put the table on stderr. Do not expose diagnostic lines.
  let table = false
  for (const line of stripVTControlCharacters(stdout + '\n' + stderr).split(/\r?\n/)) {
    const [provider, model, context, output] = line.trim().split(/\s+/)
    if (provider === 'provider' && model === 'model' && context === 'context') { table = true; continue }
    if (!table || !/^\d+(?:\.\d+)?[KM]?$/.test(context) || !/^\d+(?:\.\d+)?[KM]?$/.test(output)) { table = false; continue }
    const id = provider + '/' + model
    if (validChatModel('pi', id) && !modelContainsKey(id, env)) models.add(id)
  }
  return [...models]
}

function piSelection(model) {
  if (!validChatModel('pi', model)) throw new SkillPackageError('Pi에서 사용할 제공사/모델 ID를 선택하세요.')
  const slash = model.indexOf('/')
  return ['--provider', model.slice(0, slash), '--model', model.slice(slash + 1)]
}

export async function checkedPiSelection(model, env, signal) {
  const selection = piSelection(model)
  // Pi accepts fuzzy matches. Only allow an exact pair from its local list.
  const models = await piModels(env, signal).catch(() => [])
  signal?.throwIfAborted()
  if (!models.includes(model)) throw new SkillPackageError('프로젝트 터미널에서 pi --list-models로 사용 가능한 모델 ID와 로그인을 확인하세요.')
  return selection
}

export async function piArguments({ model, access, session, env, signal }) {
  const selection = await checkedPiSelection(model, env, signal)
  const tools = ['read', 'grep', 'find', 'ls']
  if (access === 'acceptEdits' || access === 'bypass') tools.push('edit', 'write')
  if (access === 'bypass') tools.push('bash')
  return [...isolated, '--mode', 'json', '--print', ...selection, '--tools', tools.join(','), ...(session ? ['--session', session] : [])]
}

export function piAnswer(event) {
  const last = Array.isArray(event.messages) && event.messages.at(-1)
  if (event.willRetry || last?.role !== 'assistant' || last.stopReason !== 'stop' || !Array.isArray(last.content)) return ''
  return last.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
}
