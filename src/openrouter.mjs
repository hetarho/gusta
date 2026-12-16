import { SkillPackageError } from './errors.mjs'

const URL_API = 'https://openrouter.ai/api/v1/chat/completions'
const fail = message => { throw new SkillPackageError(`OpenRouter: ${message}`) }
function serviceError(code, retry) {
  const status = Number(code)
  const kind = ({ 401: 'auth', 403: 'auth', 429: 'rate-limit', 503: 'overloaded' })[status]
  const message = `OpenRouter HTTP ${Number.isInteger(status) ? status : 'error'}`
  const error = new SkillPackageError(message)
  if (kind) {
    const reset = /^\d+$/.test(retry ?? '') ? Date.now() + Number(retry) * 1000 : Date.parse(retry)
    const resetAt = reset > Date.now() && reset <= 8640000000000000 ? new Date(reset).toISOString() : null
    error.failure = { tool: 'openrouter', kind, message, ...(resetAt ? { resetAt } : {}) }
  }
  throw error
}

// Do not include upstream error bodies or transport diagnostics in any receipt.
async function completion(fetch, key, body, timeoutMs, parent) {
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  if (parent?.aborted) fail('실행이 중단됐습니다.')
  parent?.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, Math.min(timeoutMs ?? 120000, 2147483647))
  timer.unref()
  try {
    const response = await fetch(URL_API, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body,
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      serviceError(response.status, response.headers.get('retry-after'))
    }
    let size = 0
    const chunks = []
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > 1024 * 1024) fail('응답이 1 MiB를 초과했습니다.')
      chunks.push(chunk)
    }
    const result = JSON.parse(Buffer.concat(chunks).toString())
    if (result?.error) serviceError(result.error.code, response.headers.get('retry-after'))
    return result
  } catch (error) {
    if (error instanceof SkillPackageError) throw error
    if (parent?.aborted) fail('실행이 중단됐습니다.')
    fail(signal.aborted ? '응답 제한 시간을 초과했습니다.' : '요청 또는 응답 처리에 실패했습니다.')
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort', stop)
  }
}

export async function openRouterCompletion({ model, messages, name, schema, env, fetch, timeoutMs, signal, guard }) {
  const key = env.OPENROUTER_API_KEY.trim()
  const body = JSON.stringify({
    model, messages, stream: false, provider: { require_parameters: true, data_collection: 'deny' },
    response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
  })
  guard(body)
  const raw = await completion(fetch, key, body, timeoutMs, signal)
  guard(JSON.stringify(raw))
  const choice = raw?.choices?.[0]
  if (choice?.finish_reason !== 'stop' || choice.message?.refusal || typeof choice.message?.content !== 'string') fail('완료된 구조화 응답이 없습니다.')
  guard(choice.message.content)
  let value
  try { value = JSON.parse(choice.message.content) } catch { fail('올바른 JSON 응답이 아닙니다.') }
  const usage = raw.usage
  return { value, model: raw.model, input: usage?.prompt_tokens, output: usage?.completion_tokens,
    cacheRead: usage?.prompt_tokens_details?.cached_tokens, cacheWrite: usage?.prompt_tokens_details?.cache_write_tokens, cost: usage?.cost }
}
