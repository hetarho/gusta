// A project session's one way to the server (ARCH-18): the routes of its own project, opened by its token.
import http from 'node:http'
import { isIP } from 'node:net'
import { readEnv } from './env-names.mjs'
import { SkillPackageError } from './errors.mjs'
import { PROJECT_ENV, PROJECT_TOKEN_HEADER } from './hyper-contract.mjs'

// The recorded IP literal and port, or null when the token must not be sent there.
function endpoint(control) {
  let url
  try { url = new URL(control) } catch { return null }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (url.protocol !== 'http:' || !isIP(host) || ['0.0.0.0', '::', '::ffff:0:0'].includes(host)) return null
  return { host, port: Number(url.port || 80) }
}

/**
 * Calls a `/project/` route: GET without a body, POST with one, or `method` when a route names another. Resolves to its JSON, or to null outside a
 * project session, so a caller can fall back. A refusal throws with the answer's `statusCode`.
 * As `callLocal` it uses no proxy, looks up no name and follows no redirect.
 */
export async function callProject(path, body, { env = process.env, request = http.request, signal, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const token = readEnv(env, PROJECT_ENV.token)
  if (!token) return null
  const target = endpoint(readEnv(env, PROJECT_ENV.control))
  if (!target) throw new SkillPackageError(`${PROJECT_ENV.control} holds no usable control address.`)
  const options = {
    ...target,
    path,
    method,
    headers: { [PROJECT_TOKEN_HEADER]: token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    agent: new http.Agent(),
    signal,
  }
  const response = await new Promise((resolve, reject) => {
    request(options, resolve).on('error', reject).end(body === undefined ? undefined : JSON.stringify(body))
  })
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  let result = null
  try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* The status decides. */ }
  if (response.statusCode < 200 || response.statusCode > 299) {
    const error = new SkillPackageError(result?.error ?? `The hyper orchestrator refused the request (${response.statusCode}).`)
    error.statusCode = response.statusCode
    throw error
  }
  return result
}
