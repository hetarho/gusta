import assert from 'node:assert/strict'
import test from 'node:test'
import { strengthsCLI } from '../src/agent-strengths-cli.mjs'
import { SHIPPED_STRENGTHS as shipped } from '../src/agent-strengths-table.mjs'
import { readStrengths, strengthErrors, strengthOf, strengthsFile } from '../src/agent-strengths.mjs'
import { machineFile } from '../src/project-registry.mjs'

const opus = strengthOf(shipped, 'claude', 'opus')
const astra = strengthOf(shipped, 'codex', 'gpt-6.3-astra')
const record = entries => JSON.stringify({ schemaVersion: 1, date: '2026-12-29', entries })

test('all twelve models carry dated advice, overall Arena ranks and individual coding scores', () => {
  assert.deepEqual(Object.fromEntries(shipped.entries.map(entry => [entry.family, entry.version])), {
    fable: '5.2', opus: '5.6', sonnet: '5.6', haiku: '5.5', astra: '6.3', sol: '6.2',
    terra: '6.1', luna: '6', helium: null, neon: '4', carbon: '4', hydrogen: '4',
  })
  assert.equal(shipped.entries.length, 12)
  const dates = { text: '2026-12-24', search: '2026-11-19' }
  for (const entry of shipped.entries) {
    assert.deepEqual(strengthErrors(entry), [], entry.family)
    assert.equal(entry.date, '2026-12-28')
    const ranks = entry.figures.filter(figure => figure.source === 'arena')
    assert.ok(ranks.length)
    for (const figure of ranks) {
      assert.ok(figure.rank && figure.effort)
      assert.equal(figure.date, dates[figure.board] ?? '2026-12-23')
    }
    const scores = entry.figures.filter(figure => figure.source === 'terminal-bench')
    assert.equal(scores.length, 1)
    assert.equal(scores[0].board, 'Terminal-Bench 4.1')
    assert.equal(scores[0].date, '2026-12-27')
    assert.equal(scores[0].effort, entry.family === 'carbon' ? 'high' : 'max')
    assert.ok(Number.isFinite(scores[0].value))
  }
  assert.deepEqual(astra.figures.filter(f => f.board === 'agent').map(f => [f.effort, f.rank]), [['max', 2], ['medium', 8]])
})

test('aliases and cross-tool IDs use family words, with no substitution for an explicit version', () => {
  assert.equal(opus.family, 'opus')
  assert.equal(astra.family, 'astra')
  assert.equal(strengthOf(shipped, 'agy', 'gemini-4-neon').family, 'neon')
  assert.equal(strengthOf(shipped, 'agy', 'gemini-helium').family, 'helium')
  assert.equal(strengthOf(shipped, 'agy', 'claude-opus-5-6'), opus)
  assert.equal(strengthOf(shipped, 'claude', 'claude-opus-5-6-20261101[1m]'), opus)
  for (const id of ['claude-opus-5-5', 'gemini-5-neon', 'gemini-pro-orchestrator-neon', 'octopus']) {
    assert.equal(strengthOf(shipped, 'agy', id), null, id)
  }
})

test('dates choose entries independently and an alias picks the highest numeric version', async () => {
  const updated = { ...opus, good: 'revised advice', date: '2026-12-29' }
  const older = { ...astra, weak: 'older advice', date: '2026-12-27' }
  const next = { ...opus, version: '5.10', date: '2026-12-27' }
  const neon = strengthOf(shipped, 'agy', 'gemini-4-neon')
  const table = await readStrengths({ read: file => {
    assert.equal(file, strengthsFile())
    return record([updated, older, next, { ...neon, good: 'same day' }])
  } })
  assert.equal(table.date, updated.date)
  assert.deepEqual(strengthOf(table, 'agy', 'claude-opus-5-6'), updated)
  assert.deepEqual(strengthOf(table, 'claude', 'opus'), next)
  assert.deepEqual(strengthOf(table, 'codex', 'gpt-6.3-astra'), astra)
  assert.deepEqual(strengthOf(table, 'agy', 'gemini-4-neon'), neon)
  assert.equal(table.entries.length, shipped.entries.length + 1)
})

test('missing, unreadable or malformed machine data leaves the complete shipped table', async () => {
  assert.equal(strengthsFile(), machineFile('strengths.json'))
  const invalid = record([{ ...opus, date: '2026-12-29' }, { ...astra, fits: '/run' }])
  for (const data of [null, '{', '{}', record({}), record([null]), invalid]) {
    assert.deepEqual(await readStrengths({ read: () => data }), shipped)
  }
  assert.deepEqual(await readStrengths({ read: () => { throw new Error('unreadable') } }), shipped)
})

test('advice is bounded plain text and figures require a source, day and numeric result', () => {
  assert.deepEqual(strengthErrors({ ...opus, good: 'a'.repeat(160) }), [])
  for (const field of ['good', 'weak', 'fits']) {
    for (const text of ['', 'a'.repeat(161), 'new\nline', 'rank 1', 'https://example.org', '[link](path)', 'a`b', '/run', ' $run']) {
      assert.ok(strengthErrors({ ...opus, [field]: text }).includes(field), text)
    }
  }
  for (const patch of [{ source: '' }, { date: undefined }, { date: '2026-02-30' }, { rank: undefined }, { rank: 0 }, { rank: 'first' }]) {
    assert.ok(strengthErrors({ ...opus, figures: [{ ...opus.figures[0], ...patch }] }).includes('figures'))
  }
  assert.ok(strengthErrors({ ...opus, figures: [] }).length)
})

test('agents strengths prints the table, source credits and dates in text and JSON', async () => {
  const run = async (...args) => {
    let text = ''
    await strengthsCLI(args, { read: () => shipped, output: { write: chunk => { text += chunk } } })
    return text
  }
  assert.match(await run('--help'), /gusta agents strengths \[--json\]/)
  assert.deepEqual(JSON.parse(await run('--json')), shipped)
  const text = await run()
  assert.ok(text.includes(shipped.date))
  assert.match(text, /CC BY 4\.0/)
  assert.match(text, /Terminal-Bench 4\.1 +70\.3@max · 2026-12-27/)
  assert.deepEqual(shipped.sources.map(s => s.name), ['Arena', 'Terminal-Bench 4.1', 'Artificial Analysis'])
  for (const source of shipped.sources) {
    assert.equal(new URL(source.url).protocol, 'https:')
    for (const value of [source.name, source.url, source.credit]) assert.ok(text.includes(value))
  }
  for (const entry of shipped.entries) {
    for (const field of ['family', 'good', 'weak', 'fits']) assert.ok(text.includes(entry[field]))
  }
})
