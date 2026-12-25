// The DNS provider's API for the preview domain and the external host name: check a token, keep and remove
// the address records of the wildcard or of one exact name.
// Every export answers with a result. A reason carries our own words and numbers only, never the
// provider's text or an exception's, either of which can repeat the token.
import { isIP } from 'node:net'
import { translator } from './ui-language.mjs'

const TIMEOUT_MS = 15_000
const MARK = 'gusta hyper preview'
const ADDRESS_TYPES = ['A', 'AAAA']

export const DNS_PROVIDERS = {
  cloudflare: {
    name: 'Cloudflare',
    api: 'https://api.cloudflare.com/client/v4',
    verify: '/user/tokens/verify',
    zones: '/zones?per_page=50',
    records: zone => `/zones/${encodeURIComponent(zone)}/dns_records`,
    zoneLimited: [
      'The token must be limited to DNS edits of the one zone: in Cloudflare, create a token from the "Edit zone DNS" template and select only that zone.',
      '토큰은 zone 하나의 DNS 편집만 할 수 있어야 합니다. Cloudflare에서 "Edit zone DNS" 템플릿으로 토큰을 만들고 그 zone만 선택하세요.',
    ],
  },
}
const PROVIDER = DNS_PROVIDERS.cloudflare

class Refusal extends Error {
  constructor(reason, status) { super(reason); this.status = status }
}

const hostName = base => String(base).toLowerCase().replace(/\.$/, '')
const isHostName = name => name.length <= 251 && name.split('.').every(label => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))
export const inZone = (name, zone) => name === zone || name.endsWith(`.${zone}`)

function client(token, { fetch = globalThis.fetch, language } = {}) {
  const t = translator(language)
  const secret = String(token).trim()

  async function call(route, { method = 'GET', body } = {}) {
    if (!/^[!-~]+$/.test(secret)) throw new Refusal(t('This is not an API token.', 'API 토큰 형식이 아닙니다.'))
    let response, answer
    try {
      response = await fetch(`${PROVIDER.api}${route}`, {
        method,
        headers: { Authorization: `Bearer ${secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw new Refusal(t(`Could not reach ${PROVIDER.name}.`, `${PROVIDER.name}에 연결하지 못했습니다.`))
    }
    try { answer = await response.json() } catch { answer = null }
    if (response.ok && answer?.success === true) return answer
    const code = answer?.errors?.[0]?.code
    const detail = `HTTP ${Number(response.status)}${Number.isInteger(code) ? `, code ${code}` : ''}`
    throw new Refusal(t(`${PROVIDER.name} refused the request (${detail}).`, `${PROVIDER.name}가 요청을 거절했습니다 (${detail}).`), response.status)
  }

  async function list(route) {
    const answer = await call(route)
    if (!Array.isArray(answer.result)) throw new Refusal(t(`${PROVIDER.name} sent an answer that cannot be read.`, `${PROVIDER.name}의 응답을 읽을 수 없습니다.`))
    return answer
  }

  // Edit rights show only when the zone's records are used.
  async function onRecords(work) {
    try { return await work() } catch (error) {
      if (error.status === 401 || error.status === 403) throw new Refusal(t(...PROVIDER.zoneLimited))
      throw error
    }
  }

  // The address records of one name, split into those this module made and those it did not.
  async function recordsOf(zone, name) {
    const route = PROVIDER.records(zone.id)
    // Every page is read before anything is written, so no change shifts the pages still to come.
    const result = []
    for (let page = 1, pages = 1; page <= pages; page++) {
      const query = new URLSearchParams({ name, per_page: '100', page: String(page) })
      const answer = await onRecords(() => list(`${route}?${query}`))
      result.push(...answer.result)
      pages = answer.result.length ? answer.result_info?.total_pages ?? 1 : page
    }
    const records = result.filter(record => hostName(record.name) === name && [...ADDRESS_TYPES, 'CNAME'].includes(record.type))
    const ours = records.filter(record => record.comment === MARK && ADDRESS_TYPES.includes(record.type))
    return { route, ours, foreign: records.filter(record => !ours.includes(record)) }
  }

  const write = (method, route, body) => onRecords(() => call(route, { method, body }))
  const conflict = name => t(
    `A record for ${name} that GUSTA did not make already exists. It was left alone: remove it in ${PROVIDER.name} or choose another name.`,
    `GUSTA가 만들지 않은 ${name} 레코드가 이미 있어 그대로 두었습니다. ${PROVIDER.name}에서 지우거나 다른 이름을 고르세요.`,
  )

  return { t, call, list, recordsOf, write, conflict }
}

async function answered(work) {
  try { return await work() } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message }
    throw error
  }
}

export function checkToken({ token, base }, deps) {
  const { t, call, list } = client(token, deps)
  return answered(async () => {
    const name = hostName(base)
    if (!isHostName(name)) throw new Refusal(t('This is not a host name.', '호스트 이름이 아닙니다.'))
    const inactive = () => new Refusal(t(`${PROVIDER.name} does not accept this token as active.`, `${PROVIDER.name}가 이 토큰을 활성 상태로 인정하지 않습니다.`))
    const verified = await call(PROVIDER.verify).catch(error => { throw [400, 401, 403].includes(error.status) ? inactive() : error })
    if (verified.result?.status !== 'active') throw inactive()
    const zones = await list(PROVIDER.zones)
    const count = Math.max(zones.result.length, zones.result_info?.total_count ?? 0)
    if (count === 0) throw new Refusal(t('The token sees no zone. Give it DNS edit rights on the zone of the host name.', '토큰으로 보이는 zone이 없습니다. 호스트 이름이 속한 zone의 DNS 편집 권한을 주세요.'))
    if (count > 1) throw new Refusal(t(...PROVIDER.zoneLimited))
    const zone = { id: zones.result[0].id, name: hostName(zones.result[0].name) }
    if (!inZone(name, zone.name)) throw new Refusal(t(`${name} is outside the token's zone ${zone.name}.`, `${name}은(는) 토큰의 zone ${zone.name} 밖에 있습니다.`))
    return { ok: true, zone }
  })
}

// A failure partway can leave some records made: putting again converges and removing clears them.
// `host` is checked against the zone; `name` is the record's own name, the host or the wildcard under it.
function put({ token, zone, host, name, addresses }, deps) {
  const { t, recordsOf, write, conflict } = client(token, deps)
  return answered(async () => {
    if (!isHostName(host) || !inZone(host, zone.name)) throw new Refusal(t('The host name is outside the zone.', '호스트 이름이 zone 밖에 있습니다.'))
    if (!addresses?.length || !addresses.every(address => isIP(address))) throw new Refusal(t('A public IP address is needed.', '공개 IP 주소가 필요합니다.'))
    const { route, ours, foreign } = await recordsOf(zone, name)
    if (foreign.length) throw new Refusal(conflict(name))
    const stale = []
    for (const [type, family] of [['A', 4], ['AAAA', 6]]) {
      const wanted = new Set(addresses.filter(address => isIP(address) === family))
      const spare = []
      const kept = []
      for (const record of ours.filter(record => record.type === type)) (wanted.delete(record.content) ? kept : spare).push(record)
      const body = content => ({ type, name, content, proxied: false, ttl: 1, comment: MARK })
      // Written even when unchanged: only a write shows that the token may edit DNS.
      for (const record of kept) await write('PATCH', `${route}/${encodeURIComponent(record.id)}`, body(record.content))
      for (const content of wanted) {
        const record = spare.shift()
        if (record) await write('PATCH', `${route}/${encodeURIComponent(record.id)}`, body(content))
        else await write('POST', route, body(content))
      }
      stale.push(...spare)
    }
    // Last, so the name keeps an address while the others change.
    for (const record of stale) await write('DELETE', `${route}/${encodeURIComponent(record.id)}`)
    return { ok: true }
  })
}

// A record the owner made does not fail the removal: it stays and is named in `conflict`.
function removeRecords({ token, zone, name }, deps) {
  const { recordsOf, write, conflict } = client(token, deps)
  return answered(async () => {
    const { route, ours, foreign } = await recordsOf(zone, name)
    for (const record of ours) await write('DELETE', `${route}/${encodeURIComponent(record.id)}`)
    return { ok: true, ...(foreign.length ? { conflict: conflict(name) } : {}) }
  })
}

const wildcard = base => `*.${hostName(base)}`
export const putWildcard = ({ base, ...input }, deps) => put({ ...input, host: hostName(base), name: wildcard(base) }, deps)
export const removeWildcard = ({ base, ...input }, deps) => removeRecords({ ...input, name: wildcard(base) }, deps)
export const putRecord = ({ host, ...input }, deps) => put({ ...input, host: hostName(host), name: hostName(host) }, deps)
export const removeRecord = ({ host, ...input }, deps) => removeRecords({ ...input, name: hostName(host) }, deps)
