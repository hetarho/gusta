import { SkillPackageError } from './errors.mjs'
import { modelContainsKey, validChatModel } from './providers.mjs'

const fail = message => { throw new SkillPackageError('Ollama: ' + message) }
const origin = 'http://127.0.0.1:11434'
const remote = record => record.remote_host || record.remote_model

// Use the project machine's loopback daemon only. No endpoint from the
// workspace, implicit model downloads, provider credentials or redirects.
async function request(route, data, { fetch = globalThis.fetch, signal, timeoutMs } = {}) {
  if (signal?.aborted) fail('실행이 중단됐습니다.')
  const timeout = AbortSignal.timeout(Math.min(timeoutMs ?? 120000, 2147483647))
  try {
    const response = await fetch(origin + '/api/' + route, {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 404) fail('설치된 모델을 ollama list로 확인하세요.')
      fail('요청을 처리할 수 없습니다. 모델과 컨텍스트 크기를 확인하세요. HTTP ' + response.status)
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > 1024 * 1024) fail('응답이 1 MiB를 초과했습니다.')
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch (error) {
    if (error instanceof SkillPackageError) throw error
    if (signal?.aborted) fail('실행이 중단됐습니다.')
    if (timeout.aborted) fail('응답 제한 시간을 초과했습니다.')
    fail('프로젝트 컴퓨터에서 ollama serve와 ollama list를 확인하세요.')
  }
}

export async function ollamaModels(options = {}) {
  const { models } = await request('tags', undefined, { timeoutMs: 3000, fetch: options.fetch, signal: options.signal })
  if (!Array.isArray(models)) fail('모델 목록을 읽을 수 없습니다.')
  return [...new Set(models.filter(m => m && !remote(m) && m.size > 0 && validChatModel('ollama', m.name) && !modelContainsKey(m.name, options.env)).map(m => m.name))]
}

export async function ollamaStatus(options) {
  try {
    const models = await ollamaModels(options)
    return { available: true, explicitOnly: true, installed: models.length }
  } catch {
    return { available: false, explicitOnly: true, installed: 0 }
  }
}

// An installed alias may still name a cloud model. Check the backing
// model before passing any question or repository text to the daemon.
export async function checkOllama(model, options = {}) {
  const info = await request('show', { model }, { timeoutMs: 5000, fetch: options.fetch, signal: options.signal })
  if (!info || remote(info) || !info.details?.format || !Array.isArray(info.capabilities) || !info.capabilities.includes('completion')) {
    fail('로컬에서 대화를 지원하는 모델만 사용할 수 있습니다.')
  }
}

export async function ollamaCompletion({ model, messages, schema, fetch, timeoutMs, signal, guard }) {
  await checkOllama(model, { fetch, signal })
  const body = { model, messages, format: schema, stream: false, think: false, truncate: false, options: { temperature: 0, num_ctx: 8192, num_predict: 4096 } }
  guard(JSON.stringify(body))
  const result = await request('chat', body, { fetch, timeoutMs, signal })
  if (!result?.done || result.done_reason !== 'stop' || result.error || remote(result) ||
      result.message?.role !== 'assistant' || typeof result.message.content !== 'string' || result.message.tool_calls?.length) {
    fail('완료된 구조화 응답이 없습니다. 모델과 컨텍스트 크기를 확인하세요.')
  }
  guard(result.message.content)
  let value
  try { value = JSON.parse(result.message.content) } catch { fail('올바른 JSON 응답이 아닙니다.') }
  return { value, model, input: result.prompt_eval_count, output: result.eval_count }
}
