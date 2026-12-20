import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { SkillPackageError } from './errors.mjs'
import { validChatModel } from './providers.mjs'

const execute = promisify(execFile)
const required = ['--input-format', '--output-format', '--json-schema', '--disable-slash-commands', '--mode', '--sandbox', '--model']
const fail = message => { throw new SkillPackageError(`Google: ${message}`) }

// Antigravity owns login. Pass the desktop session and OS essentials, never
// switch to an API key, ADC, or a project-supplied model endpoint.
function loginEnv(env) {
  const keep = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TERM|TMPDIR|TEMP|TMP|SYSTEMROOT|USERPROFILE|APPDATA|LOCALAPPDATA|PATHEXT|COMSPEC|HOMEDRIVE|HOMEPATH|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$/i
  return Object.fromEntries(Object.entries(env).filter(([name]) => keep.test(name)))
}

// A project session is only created by the approved Yammy path. Keep it
// separate from ordinary chat, which never gives agy a project directory.
export function agyYammyLaunch(env, model, access, prompt) {
  const permissions = access === 'bypass' ? ['--dangerously-skip-permissions']
    : ['--mode', 'accept-edits', '--sandbox', '--settings', '{"toolPermission":"proceed-in-sandbox","allowNonWorkspaceAccess":false}']
  return {
    args: ['--no-server', '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands',
      ...permissions, ...(model ? ['--model', model] : [])],
    env: loginEnv(env),
    input: JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
  }
}

export function googleModel(options, model) {
  const env = options.env ?? process.env
  const value = model ?? options.googleModel ?? env.GUSTA_GOOGLE_MODEL ?? null
  if (value && [env.OPENROUTER_API_KEY, env.GOOGLE_API_KEY, env.GEMINI_API_KEY].some(key => key?.trim() === value)) fail('모델 ID를 확인하세요.')
  if (value !== null && (typeof value !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,127}$/.test(value))) fail('agy models에 표시되는 모델 ID를 지정하세요.')
  return value
}

export async function googleStatus(env = process.env) {
  const options = { cwd: os.tmpdir(), env: loginEnv(env), timeout: 5000, maxBuffer: 256 * 1024, windowsHide: true }
  const status = { provider: 'google', command: 'agy', available: false, compatible: false, authentication: 'not-checked', explicitOnly: true }
  try {
    const [{ stdout }, help] = await Promise.all([execute('agy', ['--version'], options), execute('agy', ['--help'], options)])
    const usage = help.stdout + help.stderr
    const missing = required.filter(flag => !usage.includes(flag))
    Object.assign(status, { available: true, compatible: !missing.length, version: stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null, missing })
    if (/^\s*login\s+/m.test(usage)) {
      try { await execute('agy', ['login', '--status'], options); status.authentication = 'signed-in' }
      catch (error) { if (error.code === 1) status.authentication = 'signed-out' }
    }
  } catch (error) {
    status.error = error.code === 'ENOENT' ? 'not-installed' : 'probe-failed'
  }
  return status
}

export function requireGoogle(status, dryRun) {
  if (!status.available || !status.compatible) fail('호환되는 Antigravity CLI(agy)를 설치하거나 업데이트하고 agy에서 로그인하세요.')
  if (!dryRun && status.authentication === 'signed-out') fail('agy에서 Google 계정으로 먼저 로그인하세요.')
}

// Only query the signed-in account after the user chooses Google. Forward
// IDs from tab-separated model rows, never account details or diagnostics.
export async function googleModels(env = process.env) {
  const { stdout } = await execute('agy', ['models'], { cwd: os.tmpdir(), env: loginEnv(env), timeout: 15000,
    windowsHide: true, maxBuffer: 256 * 1024 })
  const ids = new Set()
  for (const line of stdout.split(/\r?\n/)) {
    const [id, title] = line.split('\t')
    if (!title?.trim() || !validChatModel('google', id)) continue
    if ([env.GOOGLE_API_KEY, env.GEMINI_API_KEY, env.OPENROUTER_API_KEY].some(key => key?.trim() === id)) continue
    ids.add(id)
    if (ids.size === 64) break
  }
  return [...ids]
}

function rejected(text) {
  if (/function_declarations|json[_ -]?schema|response_schema/i.test(text) && /invalid.argument|cannot be empty|code 400/i.test(text)) {
    fail('Google이 요청의 응답 형식을 거부했습니다. 프로젝트의 GUSTA CLI와 확장 버전을 확인하세요.')
  }
  if (/unknown model|invalid model|model.{0,100}(not found|not available|not supported)|model_not_found/i.test(text)) {
    fail('사용할 수 없는 모델입니다. agy models에서 확인한 ID 또는 기본값을 선택하세요.')
  }
  const kind = /authenticat|sign[ -]?in|log[ -]?in|unauthorized|credentials/i.test(text) ? 'auth'
    : /quota|resource.exhausted|rate.limit|429/i.test(text) ? 'rate-limit' : null
  if (!kind) fail('agy 실행이 실패했습니다. agy 로그인, 모델 ID와 CLI 버전을 확인하세요.')
  const message = kind === 'auth' ? 'agy에서 Google 계정으로 로그인하세요.' : 'Google 계정의 사용 한도를 확인하세요.'
  throw Object.assign(new SkillPackageError(message), { failure: { tool: 'google', kind, message } })
}

// One NDJSON request per fresh process. No prompt in argv, shell, CLI
// conversation resumption, or project directory exposed to the CLI.
export async function googleCompletion({ env, model, schema, messages, timeoutMs, signal }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gusta-agy-'))
  try {
    // Gemini rejects an empty string in an enum (e.g. no reviewer).
    // Keep the field required and typed. structuredReply checks the original
    // enum locally before any proposal can be displayed or run.
    const wireSchema = JSON.stringify(schema, (key, values) =>
      key === 'enum' && Array.isArray(values) && values.includes('') ? undefined : values)
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--json-schema', wireSchema,
      '--disable-slash-commands', '--mode', 'plan', '--sandbox', ...(model ? ['--model', model] : [])]
    const content = messages.map(({ role, content }) => `${role.toUpperCase()}\n${content}`).join('\n\n')
    const run = execute('agy', args, { cwd: dir, env: { ...loginEnv(env), GUSTA_ROLE: 'google' }, signal, windowsHide: true,
      timeout: Math.min(timeoutMs ?? 120000, 2147483647), maxBuffer: 4 * 1024 * 1024 })
    run.child.stdin?.on('error', () => {})
    run.child.stdin?.end(JSON.stringify({ event: 'user', message: { content } }) + '\n')
    const { stdout } = await run.catch(error => {
      if (signal?.aborted) fail('실행이 중단됐습니다.')
      if (error.code === 'ENOENT') fail('Antigravity CLI(agy)가 없습니다.')
      if (error.killed) fail('응답 제한 시간을 초과했습니다.')
      rejected(String(error.stderr ?? '') + String(error.stdout ?? '').slice(-2048))
    })
    let result
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue
      let event
      try { event = JSON.parse(line) } catch { fail('agy 응답을 읽을 수 없습니다.') }
      if (event?.event !== 'result') continue
      if (result) fail('응답이 두 번 수신됐습니다.')
      result = event.result
    }
    if (result?.status !== 'SUCCESS') rejected(String(result?.error ?? ''))
    if (!result.structured_output) fail('구조화된 결과가 없습니다.')
    const usage = result.usage ?? {}
    return {
      value: result.structured_output, model: result.model ?? model,
      input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_tokens,
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
}
