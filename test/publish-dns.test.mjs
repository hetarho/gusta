import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DNS_PROVIDERS, checkToken, putRecord, putWildcard, removeRecord, removeWildcard } from '../src/publish-dns.mjs'

const TOKEN = 'made-up-token-0123456789'
const API = DNS_PROVIDERS.cloudflare.api
const zone = { id: 'z1', name: 'example.com' }
const base = 'preview.example.com'
const name = `*.${base}`
const MARK = 'gusta hyper preview'
const mine = (id, type, content, extra = {}) => ({ id, type, name, content, proxied: false, ttl: 1, comment: MARK, ...extra })

const reply = (result, extra = {}) => new Response(JSON.stringify({ success: true, errors: [], result, ...extra }), { status: 200 })
// The provider's text repeats the token, so a reason that quoted it would be caught.
const refuse = (status, code) => new Response(JSON.stringify({ success: false, errors: [{ code, message: `bad ${TOKEN}` }], result: null }), { status })

function fake({ status = 'active', zones = [zone], records = [], on } = {}) {
  const sent = []
  const fetch = async (url, init) => {
    const { pathname, search, searchParams } = new URL(url)
    const request = { method: init.method, path: pathname.slice(new URL(API).pathname.length), body: init.body && JSON.parse(init.body) }
    assert.ok(url.startsWith(`${API}/`))
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(`${url}${init.body ?? ''}`.includes(TOKEN), false)
    sent.push(request)
    const scripted = await on?.(request, { search, searchParams })
    if (scripted) return scripted
    if (request.path === '/user/tokens/verify') return reply({ status })
    if (request.path === '/zones') return reply(zones, { result_info: { total_count: zones.length } })
    return reply(request.method === 'GET' ? records : { id: 'new' })
  }
  return { deps: { fetch }, sent, writes: () => sent.filter(request => request.method !== 'GET') }
}

test('an active token of the one zone that holds the base is accepted', async () => {
  for (const candidate of [base, 'example.com', 'Preview.Example.com.']) {
    const { deps, sent } = fake()
    assert.deepEqual(await checkToken({ token: `${TOKEN}\n`, base: candidate }, deps), { ok: true, zone })
    assert.deepEqual(sent.map(request => request.path), ['/user/tokens/verify', '/zones'])
  }
})

test('each refusal of a token or base has its own reason', async () => {
  const reasonOf = async (options, candidate = base) => {
    const result = await checkToken({ token: TOKEN, base: candidate }, fake(options).deps)
    assert.equal(result.ok, false)
    assert.equal(result.reason.includes(TOKEN), false)
    return result.reason
  }
  const inactive = await reasonOf({ status: 'disabled' })
  assert.equal(await reasonOf({ on: () => refuse(401, 1000) }), inactive)
  const many = await reasonOf({ zones: [zone, { id: 'z2', name: 'example.org' }] })
  assert.match(many, /Edit zone DNS/)
  const reasons = [
    inactive, many,
    await reasonOf({ zones: [] }),
    await reasonOf({}, 'preview.example.org'),
    await reasonOf({}, 'preview.notexample.com'),
    await reasonOf({}, 'https://preview.example.com'),
  ]
  assert.equal(new Set(reasons.slice(0, 4)).size, 4)
  assert.match(reasons[3], /outside/)
})

test('put creates marked address records that are not proxied', async () => {
  const other = { id: 'o', type: 'TXT', name, content: 'note' }
  const { deps, sent, writes } = fake({ records: [other] })
  assert.deepEqual(await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1', '2001:db8::1'] }, deps), { ok: true })
  assert.equal(sent[0].path, '/zones/z1/dns_records')
  const body = (type, content) => ({ type, name, content, proxied: false, ttl: 1, comment: MARK })
  assert.deepEqual(writes(), [
    { method: 'POST', path: '/zones/z1/dns_records', body: body('A', '192.0.2.1') },
    { method: 'POST', path: '/zones/z1/dns_records', body: body('AAAA', '2001:db8::1') },
  ])
})

test('put updates its own records, drops the stale ones and leaves the rest', async () => {
  const records = [mine('a', 'A', '192.0.2.1'), mine('six', 'AAAA', '2001:db8::1'), mine('else', 'A', '192.0.2.9', { name: 'www.example.com' })]
  const changed = fake({ records })
  assert.deepEqual(await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.2'] }, changed.deps), { ok: true })
  assert.deepEqual(changed.writes().map(({ method, path, body }) => [method, path, body?.content]), [
    ['PATCH', '/zones/z1/dns_records/a', '192.0.2.2'],
    ['DELETE', '/zones/z1/dns_records/six', undefined],
  ])
  const same = fake({ records })
  await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1', '2001:db8::1'] }, same.deps)
  assert.deepEqual(same.writes().map(({ method, body }) => [method, body.content]), [['PATCH', '192.0.2.1'], ['PATCH', '2001:db8::1']])
  const proxied = fake({ records: [mine('a', 'A', '192.0.2.1', { proxied: true })] })
  await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1'] }, proxied.deps)
  assert.deepEqual(proxied.writes().map(({ method, body }) => [method, body.proxied]), [['PATCH', false]])
})

test('a wildcard record made by hand is a conflict and is left alone', async () => {
  for (const type of ['A', 'AAAA', 'CNAME']) {
    const { deps, writes } = fake({ records: [{ id: 'hand', type, name, content: 'x', comment: null }] })
    const result = await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1'] }, deps)
    assert.equal(result.ok, false)
    assert.match(result.reason, /did not make/)
    assert.deepEqual(writes(), [])
  }
})

test('remove deletes only the records this module made', async () => {
  const records = [
    mine('a', 'A', '192.0.2.1'), mine('six', 'AAAA', '2001:db8::1'),
    { id: 'hand', type: 'A', name, content: '192.0.2.9' },
    { id: 'txt', type: 'TXT', name, content: 'note', comment: MARK },
    mine('else', 'A', '192.0.2.9', { name: 'www.example.com' }),
  ]
  const { deps, writes } = fake({ records })
  const result = await removeWildcard({ token: TOKEN, zone, base }, deps)
  assert.equal(result.ok, true)
  assert.match(result.conflict, /did not make/)
  assert.deepEqual(writes().map(({ method, path }) => `${method} ${path}`), ['DELETE /zones/z1/dns_records/a', 'DELETE /zones/z1/dns_records/six'])
  assert.deepEqual(await removeWildcard({ token: TOKEN, zone, base }, fake().deps), { ok: true })
})

const paged = (pages, failing) => fake({
  on: (request, { searchParams }) => {
    if (request.method !== 'GET' || !request.path.endsWith('/dns_records')) return
    const page = Number(searchParams.get('page'))
    return page === failing ? refuse(500, 1234) : reply(pages[page - 1] ?? [], { result_info: { page, total_pages: pages.length } })
  },
})
const sentTo = writes => writes().map(({ method, path }) => `${method} ${path.replace('/zones/z1/dns_records', '')}`)

test('records on later pages are updated, removed and seen as conflicts', async () => {
  const first = [mine('a', 'A', '192.0.2.1')], later = [mine('b', 'A', '192.0.2.2')]
  const hand = { id: 'hand', type: 'CNAME', name, content: 'x' }
  const put = deps => putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.2'] }, deps)

  const updated = paged([first, later])
  assert.deepEqual(await put(updated.deps), { ok: true })
  assert.deepEqual(sentTo(updated.writes), ['PATCH /b', 'DELETE /a'])

  const foreign = paged([first, [...later, hand]])
  assert.match((await put(foreign.deps)).reason, /did not make/)
  assert.deepEqual(foreign.writes(), [])

  const removed = paged([first, [...later, hand]])
  assert.match((await removeWildcard({ token: TOKEN, zone, base }, removed.deps)).conflict, /did not make/)
  assert.deepEqual(sentTo(removed.writes), ['DELETE /a', 'DELETE /b'])

  const broken = paged([first, later], 2)
  assert.equal((await removeWildcard({ token: TOKEN, zone, base }, broken.deps)).ok, false)
  assert.deepEqual(broken.writes(), [])
})

const calls = deps => [
  checkToken({ token: TOKEN, base }, deps),
  putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1'] }, deps),
  removeWildcard({ token: TOKEN, zone, base }, deps),
]

test('network failures and provider errors are short results without the token', async () => {
  const failures = [
    () => { throw new TypeError(`fetch failed for Bearer ${TOKEN}`) },
    () => refuse(500, 1234),
    () => new Response(`<html>${TOKEN}</html>`, { status: 502 }),
    () => reply(null),
  ]
  for (const on of failures) {
    for (const result of await Promise.all(calls(fake({ on }).deps))) {
      assert.deepEqual(Object.keys(result), ['ok', 'reason'])
      assert.equal(result.ok, false)
      assert.ok(result.reason.length < 200 && !result.reason.includes('\n'))
      assert.equal(JSON.stringify(result).includes(TOKEN), false)
    }
  }
  const malformed = await checkToken({ token: `${TOKEN}\nsecond`, base }, fake().deps)
  assert.equal(malformed.ok, false)
  assert.equal(malformed.reason.includes(TOKEN), false)
})

test('a permission error on the records says how to limit the token', async () => {
  const records = [mine('a', 'A', '192.0.2.1')]
  const readOnly = fake({ records, on: request => request.method !== 'GET' && refuse(403, 10000) })
  assert.equal((await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1'] }, readOnly.deps)).ok, false)
  const many = (await checkToken({ token: TOKEN, base }, fake({ zones: [zone, zone] }).deps)).reason
  const write = fake({ on: request => request.method === 'POST' && refuse(403, 10000) })
  assert.deepEqual(await putWildcard({ token: TOKEN, zone, base, addresses: ['192.0.2.1'] }, write.deps), { ok: false, reason: many })
  const read = fake({ on: () => refuse(403, 10000) })
  assert.deepEqual(await removeWildcard({ token: TOKEN, zone, base }, read.deps), { ok: false, reason: many })
})

test('one exact name keeps the token check, mark and conflict rule of the wildcard', async () => {
  // Below the zone and the zone itself.
  for (const host of ['home.example.com', 'example.com']) {
    const own = (id, content) => mine(id, 'A', content, { name: host })
    const wildcard = mine('w', 'A', '192.0.2.1', { name: `*.${host}` })
    const input = { token: TOKEN, zone, host: `${host.toUpperCase()}.` }
    assert.deepEqual(await checkToken({ token: TOKEN, base: host }, fake().deps), { ok: true, zone })

    const made = fake({ records: [wildcard] })
    assert.deepEqual(await putRecord({ ...input, addresses: ['192.0.2.1'] }, made.deps), { ok: true })
    assert.deepEqual(made.writes().map(({ method, body }) => [method, body]), [['POST', { type: 'A', name: host, content: '192.0.2.1', proxied: false, ttl: 1, comment: MARK }]])

    const changed = fake({ records: [own('a', '192.0.2.1'), own('b', '192.0.2.3'), wildcard] })
    assert.deepEqual(await putRecord({ ...input, addresses: ['192.0.2.2'] }, changed.deps), { ok: true })
    assert.deepEqual(sentTo(changed.writes), ['PATCH /a', 'DELETE /b'])

    const hand = { id: 'hand', type: 'CNAME', name: host, content: 'x' }
    const taken = fake({ records: [hand] })
    const refused = await putRecord({ ...input, addresses: ['192.0.2.1'] }, taken.deps)
    assert.equal(refused.ok, false)
    assert.ok(refused.reason.includes(`A record for ${host} that GUSTA did not make`), refused.reason)
    assert.deepEqual(taken.writes(), [])

    const removed = fake({ records: [own('a', '192.0.2.1'), wildcard, hand] })
    const result = await removeRecord(input, removed.deps)
    assert.ok(result.ok && result.conflict.includes(host))
    assert.deepEqual(sentTo(removed.writes), ['DELETE /a'])
  }
  const outside = await putRecord({ token: TOKEN, zone, host: 'home.example.org', addresses: ['192.0.2.1'] }, fake().deps)
  assert.match(outside.reason, /outside the zone/)
  const readOnly = fake({ on: request => request.method === 'POST' && refuse(403, 10000) })
  assert.match((await putRecord({ token: TOKEN, zone, host: 'home.example.com', addresses: ['192.0.2.1'] }, readOnly.deps)).reason, /Edit zone DNS/)
})
