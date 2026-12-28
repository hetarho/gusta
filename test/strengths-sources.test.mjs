import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRankings, SOURCES, SOURCE_LIMITS } from '../src/strengths-sources.mjs'

const catalog = { tools: [
  { tool: 'claude', models: [{ model: 'opus' }, { model: 'unknown' }] },
  { tool: 'codex', models: [{ model: 'gpt-6.3-astra' }] },
  { tool: 'agy', models: [{ model: 'gemini-helium' }, { model: 'gemini-4-neon' }, { model: 'claude-opus-5-6' }] },
] }
const date = '2026-12-23'
const row = (model_name, rank, fields = {}) => ({
  model_name, rank, organization: 'Maker', license: 'Proprietary', category: 'overall',
  leaderboard_publish_date: date, score: 0, ...fields,
})
const page = rows => ({ rows: rows.map(row => ({ row })), num_rows_total: rows.length })
const boardOf = url => new URL(url).searchParams.get('config')
const other = row('Claude Sonnet 5.6 (High)', 1)
const answers = {
  agent: [row('Claude Opus 5.6 (High)', 4), row('GPT-6.3 Astra (Max)', 2), row('GPT-6.3 Astra (Medium)', 8), other],
  webdev: [row('Gemini Helium (xHigh)', 11), row('Gemini 4 Neon', 9, { score: undefined, rating: 1200 })],
  agent_task_outcome: [row('Claude Opus 5.6 (High)', 4, { score: undefined, index_score: 1412.5, raw_score: null })],
  text: [row('GPT-6.3 Astra (Max)', 1, { leaderboard_publish_date: '2026-12-24' }), row('GPT-6.4 Astra (Max)', 3)],
  vision: [row('Claude Unknown 5.6', 1), row('Claude Opus 5.6 extra', 2), row('GPT-6.3 Astra (Max) extra', 3)],
  document: [row('Gemini Helium (ignore)', 1), row('Gemini Helium', 101)],
}
const serve = boards => url => Response.json(page(boards[boardOf(url)] ?? [other]))
const stored = serve(answers)

test('only listed versions and whole model names yield figures, one per board and effort', async () => {
  const { rows, digest } = await collectRankings(catalog, { fetch: stored })
  const reordered = { ...answers, agent: [...answers.agent].reverse() }
  assert.equal((await collectRankings(catalog, { fetch: serve(reordered) })).digest, digest)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
  assert.deepEqual(rows.map(({ id, ...figure }) => {
    assert.ok(typeof id === 'string' && id.length)
    return figure
  }), [
    { source: 'arena', board: 'agent_task_outcome', family: 'opus', version: '5.6', effort: 'high', rank: 4, date },
    { source: 'arena', board: 'agent', family: 'astra', version: '6.3', effort: 'max', rank: 2, date },
    { source: 'arena', board: 'agent', family: 'astra', version: '6.3', effort: 'medium', rank: 8, date },
    { source: 'arena', board: 'agent', family: 'opus', version: '5.6', effort: 'high', rank: 4, date },
    { source: 'arena', board: 'text', family: 'astra', version: '6.3', effort: 'max', rank: 1, date: '2026-12-24' },
    { source: 'arena', board: 'webdev', family: 'helium', version: null, effort: 'xhigh', rank: 11, date },
    { source: 'arena', board: 'webdev', family: 'neon', version: '4', effort: null, rank: 9, date },
  ])
})

test('an alias resolves once across boards and the digest depends only on the selected figures', async () => {
  const aliases = { tools: [catalog.tools[0]] }
  const collect = (agent, text) => collectRankings(aliases, { fetch: serve({ agent, text }) })
  const newest = row('Claude Opus 5.10', 2)
  const agent = [row('Claude Opus 5.9', 1), other]
  const text = [newest, row('Claude Opus 5.10', 4)]
  const first = await collect(agent, text)
  assert.deepEqual(first.rows.map(r => [r.board, r.version, r.rank]), [['text', '5.10', 2]])
  assert.deepEqual(await collect([...agent].reverse(), [...text].reverse()), first)
  assert.equal((await collect([other], text)).digest, first.digest)
  assert.notEqual((await collect(agent, [{ ...newest, rank: 3 }])).digest, first.digest)
})

test('nine sequential public requests carry only fixed source parameters and no credentials', async () => {
  const calls = []
  let active = 0
  await collectRankings(catalog, { fetch: async (url, options) => {
    calls.push({ url: new URL(url), options, active: ++active })
    await Promise.resolve()
    active--
    return Response.json(page([other]))
  } })
  const boards = ['agent', 'agent_task_outcome', 'agent_tool_efficiency', 'agent_steerability', 'webdev', 'text', 'document', 'vision', 'search']
  assert.deepEqual(calls.map(({ url }) => boardOf(url)), boards)
  assert.equal(SOURCES[0].license, 'CC BY 4.0')
  assert.ok(SOURCES[0].credit)
  for (const { url, options, active } of calls) {
    assert.equal(active, 1)
    assert.equal(url.href.split('?')[0], 'https://datasets-server.huggingface.co/filter')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      dataset: 'lmarena-ai/leaderboard-dataset', config: boardOf(url), split: 'latest',
      where: `"category"='overall'`, orderby: '"rank"', offset: '0', length: '100',
    })
    assert.ok(options.signal instanceof AbortSignal)
    assert.deepEqual(options, { signal: options.signal, redirect: 'error', credentials: 'omit', headers: { 'user-agent': 'gusta' } })
  }
})

test('a redirect never sends a second request to a different host', async () => {
  const hosts = []
  await assert.rejects(collectRankings(catalog, { fetch: url => {
    hosts.push(new URL(url).host)
    return Response.redirect('https://example.org/')
  } }), /Arena agent:/)
  assert.deepEqual(hosts, Array(SOURCE_LIMITS.tries).fill('datasets-server.huggingface.co'))
})

test('a late answer and an HTTP failure retry just their board, until the last try', async () => {
  let clock = 0, tries = 0
  const { rows } = await collectRankings(catalog, { now: () => clock, fetch: url => {
    if (boardOf(url) === 'text') {
      tries++
      if (tries === 1) {
        clock += SOURCE_LIMITS.requestMs
        return Response.json(page([other]))
      }
      if (tries === 2) return new Response(null, { status: 503 })
    }
    return stored(url)
  } })
  assert.equal(tries, SOURCE_LIMITS.tries)
  assert.ok(rows.some(row => row.board === 'text'))
})

test('exhaustion fails the collection at that board and respects the shared deadline', async () => {
  let tries = 0
  await assert.rejects(collectRankings(catalog, { fetch: url => {
    if (boardOf(url) !== 'vision') return stored(url)
    tries++
    throw new Error('private details')
  } }), /^Error: Arena vision: request failed$/)
  assert.equal(tries, SOURCE_LIMITS.tries)

  let clock = 0, attempts = 0
  await assert.rejects(collectRankings(catalog, { now: () => clock, fetch: url => {
    clock += SOURCE_LIMITS.requestMs - 1
    if (boardOf(url) === 'agent' && ++attempts < SOURCE_LIMITS.tries) throw new Error()
    return stored(url)
  } }), /Arena search: collection timed out/)
})

test('a different page or row shape fails the whole collection with the board name', async () => {
  const invalidRows = [
    { rank: '1' }, { category: 'style' }, { score: '0' }, { organization: {} }, { license: null },
    { leaderboard_publish_date: '2026-02-30' }, { model_name: 'x'.repeat(1000) },
  ].map(patch => page([{ ...other, ...patch }]))
  for (const answer of [{ rows: [] }, { num_rows_total: 2, rows: [{ row: other }] }, ...invalidRows]) {
    await assert.rejects(collectRankings(catalog, {
      fetch: url => boardOf(url) === 'webdev' ? Response.json(answer) : stored(url),
    }), /Arena webdev: invalid/)
  }
})

test('an oversized stream without a length is cancelled before it finishes', async () => {
  let cancelled = false
  const chunk = new Uint8Array(8192)
  let bytes = 0
  const body = new ReadableStream({
    pull(controller) {
      bytes += chunk.length
      if (bytes > SOURCE_LIMITS.maxBytes + 2 * chunk.length) controller.close()
      else controller.enqueue(chunk)
    },
    cancel() { cancelled = true },
  })
  await assert.rejects(collectRankings(catalog, { fetch: () => new Response(body) }), /Arena agent: answer too large/)
  assert.equal(cancelled, true)
})
